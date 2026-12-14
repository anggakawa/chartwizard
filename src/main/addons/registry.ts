// Dynamic Add-on Registry: lifecycle management, capability routing, consent & entitlement gating,
// schema-driven settings/secret updates, and MCP read-policy enforcement. Imports no `electron`.
import {
  ADDON_CAPABILITIES,
  ADDON_IDS,
  isAddonCapabilityKind,
  validateManifest,
  type AddonCapabilityKind,
  type AddonId,
  type AddonLifecycleState,
  type AddonRuntimeStatus,
  type AddonSummary,
  type BuildFlavor,
  type CapabilityBindings,
} from '../../shared/addon-sdk';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import type { Log } from '../log';
import type { FetchFn } from '../providers/types';
import { loadSecret, maskToken, saveSecret, type SafeStorageLike } from '../secrets';
import {
  createAddonContext,
  type AddonEntitlementProvider,
  type AddonInstance,
  type AddonSinks,
  type ChartwizardAddon,
} from './context';
import {
  resolveAddonEnabledKey,
  resolveAddonNoticeKey,
  resolveAddonSettingKey,
  resolveCapabilityBindingKey,
} from './legacy-keys';

export type AddonRegistryDeps = {
  flavor: BuildFlavor;
  db: Db;
  safe: SafeStorageLike;
  userDataDir: string;
  appVersion: string;
  isHeadless: boolean;
  log: Log;
  fetch: FetchFn;
  auth: AddonEntitlementProvider;
  sinks?: AddonSinks;
  openExternal: (url: string) => Promise<void>;
  onChange?: () => void;
};

type Entry = {
  addon: ChartwizardAddon;
  instance: AddonInstance | null;
  lastError: string | null;
  external: boolean;
};

export interface AddonRegistry {
  readonly flavor: BuildFlavor;
  register(addon: ChartwizardAddon, opts?: { external?: boolean }): void;
  unregister(id: AddonId): Promise<void>;
  has(id: AddonId): boolean;
  activateAll(): Promise<void>;
  deactivateAll(): Promise<void>;
  reconcileEntitlements(): Promise<void>;
  listSummaries(): AddonSummary[];
  getSummary(id: AddonId): AddonSummary;
  getInstance(id: AddonId): AddonInstance | null;
  /** Returns the verified on-disk ESM entry for an active external add-on, or null if inactive/built-in. */
  getExternalEntry(id: AddonId): { entryPath: string; cacheKey: string; entrySha256: string } | null;
  providersFor(capability: AddonCapabilityKind): AddonId[];
  activeFor(capability: AddonCapabilityKind): { id: AddonId; instance: AddonInstance } | null;
  getCapabilityBindings(): CapabilityBindings;
  setCapabilityBinding(capability: AddonCapabilityKind, addonId: AddonId | null): CapabilityBindings;
  isEnabled(id: AddonId): boolean;
  setEnabled(id: AddonId, enabled: boolean): Promise<AddonSummary>;
  /**
   * Sets what the Settings card says about this add-on's install, or clears it with `null`. Kept in memory only, so it
   * survives an unregister and register of the same id (a failed install that came back), and a successful install of a
   * different version clears it.
   */
  setInstallNote(id: AddonId, note: string | null): void;
  isNoticeAccepted(id: AddonId): boolean;
  acceptNotice(id: AddonId): Promise<AddonSummary>;
  setSetting(id: AddonId, key: string, value: string | number | boolean): AddonSummary;
  setSecret(id: AddonId, key: string, value: string): AddonSummary;
  clearSecret(id: AddonId, key: string): AddonSummary;
  invokeAction(id: AddonId, action: string, args?: unknown): Promise<unknown>;
  /** True when local MCP AI agents are permitted to read data supplied by this add-on. */
  canMcpReadSource(id: AddonId): boolean;
}

export function createAddonRegistry(d: AddonRegistryDeps): AddonRegistry {
  const entries = new Map<AddonId, Entry>();
  /** Install notes by id, with the version installed when the note was made; a new version clears the note on register. */
  const installNotes = new Map<AddonId, { note: string; version: string | null }>();
  const notify = (): void => { d.onChange?.(); };

  function mustEntry(id: AddonId): Entry {
    const e = entries.get(id);
    if (!e) throw new Error(`Unknown add-on: ${id}`);
    return e;
  }

  function readEnabled(entry: Entry): boolean {
    const id = entry.addon.manifest.id;
    const raw = getSetting(d.db, resolveAddonEnabledKey(id));
    if (id === ADDON_IDS.artharaLive) return raw !== '0';
    if (id === ADDON_IDS.idxFlow) return raw === 'on';
    if (id === ADDON_IDS.liveBridge) return raw === 'on';
    // Built-in & official-free/community price providers default to enabled unless explicitly turned off.
    return raw !== '0' && raw !== 'off';
  }

  function writeEnabled(id: AddonId, enabled: boolean): void {
    const key = resolveAddonEnabledKey(id);
    if (id === ADDON_IDS.artharaLive) {
      setSetting(d.db, key, enabled ? '1' : '0');
    } else if (id === ADDON_IDS.idxFlow || id === ADDON_IDS.liveBridge) {
      setSetting(d.db, key, enabled ? 'on' : 'off');
    } else {
      setSetting(d.db, key, enabled ? '1' : '0');
    }
  }

  function readNoticeAccepted(entry: Entry): boolean {
    const notice = entry.addon.manifest.legalNotice;
    if (!notice || !notice.requiresExplicitConsent) return true;
    return getSetting(d.db, resolveAddonNoticeKey(entry.addon.manifest.id)) === notice.version;
  }

  function isEntitled(entry: Entry): boolean {
    const m = entry.addon.manifest;
    if (m.tier !== 'paid') return true;
    if (!m.entitlementId) return false;
    return d.auth.isEntitled(m.entitlementId);
  }

  function canMcpReadEntry(entry: Entry): boolean {
    const m = entry.addon.manifest;
    if (m.legalNotice && !m.legalNotice.allowMcpRead) return false;
    if (m.tier === 'paid' && m.entitlementId && d.auth.hasScope(m.entitlementId, 'mcp:disabled')) {
      return false;
    }
    return true;
  }

  function shouldRun(entry: Entry): boolean {
    if (!readEnabled(entry)) return false;
    if (!isEntitled(entry)) return false;
    return true;
  }

  async function activateEntry(entry: Entry): Promise<void> {
    if (entry.instance !== null) return;
    if (!shouldRun(entry)) return;
    const ctx = createAddonContext({
      manifest: entry.addon.manifest,
      db: d.db,
      safe: d.safe,
      userDataDir: d.userDataDir,
      appVersion: d.appVersion,
      isHeadless: d.isHeadless,
      log: d.log,
      fetch: d.fetch,
      auth: d.auth,
      sinks: d.sinks,
      emitStatusChange: notify,
      openExternal: d.openExternal,
    });
    try {
      entry.instance = await entry.addon.activate(ctx);
      entry.lastError = null;
    } catch (e) {
      entry.instance = null;
      entry.lastError = e instanceof Error ? e.message : String(e);
      d.log.warn(`add-on "${entry.addon.manifest.id}" failed to activate`, e);
    }
  }

  async function deactivateEntry(entry: Entry): Promise<void> {
    const inst = entry.instance;
    if (inst === null) return;
    entry.instance = null;
    try {
      await inst.deactivate();
    } catch (e) {
      d.log.warn(`add-on "${entry.addon.manifest.id}" failed to deactivate`, e);
    }
  }

  function lifecycleOf(entry: Entry): AddonLifecycleState {
    if (entry.lastError !== null) return 'error';
    if (!readEnabled(entry)) return 'disabled';
    if (!isEntitled(entry)) return 'unentitled';
    if (!readNoticeAccepted(entry)) return 'awaiting_consent';
    return entry.instance !== null ? 'active' : 'registered';
  }

  function buildSummary(entry: Entry): AddonSummary {
    const m = entry.addon.manifest;
    const settings: Record<string, string | number | boolean | null> = {};
    const secretMasks: Record<string, string | null> = {};
    for (const field of m.settingsSchema) {
      const dbKey = resolveAddonSettingKey(m.id, field.key);
      if (field.type === 'secret' || field.sensitive) {
        secretMasks[field.key] = maskToken(loadSecret(d.db, d.safe, dbKey));
      } else {
        const raw = getSetting(d.db, dbKey);
        if (raw === null) {
          settings[field.key] = field.defaultValue ?? null;
        } else if (field.type === 'boolean') {
          settings[field.key] = raw === 'true' || raw === '1' || raw === 'on';
        } else if (field.type === 'number') {
          const n = Number(raw);
          settings[field.key] = Number.isFinite(n) ? n : (field.defaultValue ?? null);
        } else {
          settings[field.key] = raw;
        }
      }
    }
    const status: AddonRuntimeStatus = entry.instance
      ? entry.instance.getStatus()
      : { ready: false, error: entry.lastError };
    const installNote = installNotes.get(m.id)?.note;
    return {
      manifest: m,
      enabled: readEnabled(entry),
      state: lifecycleOf(entry),
      noticeAccepted: readNoticeAccepted(entry),
      entitled: isEntitled(entry),
      mcpReadAllowed: canMcpReadEntry(entry),
      status,
      external: entry.external,
      ...(installNote === undefined ? {} : { installNote }),
      settings,
      secretMasks,
    };
  }

  function providersFor(capability: AddonCapabilityKind): AddonId[] {
    return [...entries.values()]
      .filter(e => e.addon.manifest.capabilities.includes(capability))
      .sort((a, b) => (b.addon.manifest.autoSwitchPriority ?? 0) - (a.addon.manifest.autoSwitchPriority ?? 0))
      .map(e => e.addon.manifest.id);
  }

  function getCapabilityBindings(): CapabilityBindings {
    const out: CapabilityBindings = {};
    for (const cap of ADDON_CAPABILITIES) {
      const candidates = providersFor(cap);
      if (candidates.length === 0) continue;
      const stored = getSetting(d.db, resolveCapabilityBindingKey(cap));
      if (stored === '__off__') {
        out[cap] = null;
      } else if (stored !== null && candidates.includes(stored)) {
        out[cap] = stored;
      } else {
        // Default to highest-priority active candidate, or first registered candidate.
        const active = candidates.find(id => entries.get(id)?.instance !== null);
        out[cap] = active ?? candidates[0] ?? null;
      }
    }
    return out;
  }

  return {
    flavor: d.flavor,

    register(addon, opts) {
      const checked = validateManifest(addon.manifest);
      if (!checked.ok) {
        throw new Error(`Invalid add-on manifest "${String((addon.manifest as { id?: unknown })?.id)}": ${checked.errors.join('; ')}`);
      }
      if (entries.has(addon.manifest.id)) {
        throw new Error(`Add-on "${addon.manifest.id}" is already registered`);
      }
      entries.set(addon.manifest.id, { addon, instance: null, lastError: null, external: opts?.external === true });
      // Registering a version is how an install finishes: a note left about another version no longer applies.
      const note = installNotes.get(addon.manifest.id);
      if (note !== undefined && note.version !== addon.manifest.version) installNotes.delete(addon.manifest.id);
    },

    async unregister(id) {
      const entry = entries.get(id);
      if (!entry) return;
      if (!entry.external) throw new Error(`Built-in add-on "${id}" cannot be uninstalled`);
      await deactivateEntry(entry);
      entries.delete(id);
      notify();
    },

    has(id) {
      return entries.has(id);
    },

    async activateAll() {
      for (const entry of entries.values()) {
        await activateEntry(entry);
      }
      notify();
    },

    async deactivateAll() {
      for (const entry of entries.values()) {
        await deactivateEntry(entry);
      }
    },

    async reconcileEntitlements() {
      let changed = false;
      for (const entry of entries.values()) {
        if (shouldRun(entry) && entry.instance === null) {
          await activateEntry(entry);
          changed = true;
        } else if (!shouldRun(entry) && entry.instance !== null) {
          await deactivateEntry(entry);
          changed = true;
        }
      }
      if (changed) notify();
    },

    listSummaries() {
      return [...entries.values()].map(buildSummary);
    },

    getSummary(id) {
      return buildSummary(mustEntry(id));
    },

    getInstance(id) {
      return entries.get(id)?.instance ?? null;
    },

    getExternalEntry(id) {
      const entry = entries.get(id);
      if (!entry || !entry.external || entry.instance === null || !entry.addon.externalMeta) return null;
      return entry.addon.externalMeta;
    },

    providersFor,

    activeFor(capability) {
      const bindings = getCapabilityBindings();
      const chosen = bindings[capability];
      if (chosen) {
        const entry = entries.get(chosen);
        if (entry?.instance && readNoticeAccepted(entry)) {
          return { id: chosen, instance: entry.instance };
        }
      }
      for (const id of providersFor(capability)) {
        const entry = entries.get(id);
        if (entry?.instance && readNoticeAccepted(entry)) {
          return { id, instance: entry.instance };
        }
      }
      return null;
    },

    getCapabilityBindings,

    setCapabilityBinding(capability, addonId) {
      if (!isAddonCapabilityKind(capability)) throw new Error(`Unknown capability: ${String(capability)}`);
      const key = resolveCapabilityBindingKey(capability);
      if (addonId === null) {
        setSetting(d.db, key, '__off__');
      } else {
        const entry = mustEntry(addonId);
        if (!entry.addon.manifest.capabilities.includes(capability)) {
          throw new Error(`Add-on "${addonId}" does not provide "${capability}"`);
        }
        setSetting(d.db, key, addonId);
      }
      notify();
      return getCapabilityBindings();
    },

    isEnabled(id) {
      return readEnabled(mustEntry(id));
    },

    async setEnabled(id, enabled) {
      const entry = mustEntry(id);
      writeEnabled(id, enabled);
      if (enabled) await activateEntry(entry);
      else await deactivateEntry(entry);
      notify();
      return buildSummary(entry);
    },

    setInstallNote(id, note) {
      if (note === null) {
        installNotes.delete(id);
        return;
      }
      installNotes.set(id, { note, version: entries.get(id)?.addon.manifest.version ?? null });
    },

    isNoticeAccepted(id) {
      return readNoticeAccepted(mustEntry(id));
    },

    async acceptNotice(id) {
      const entry = mustEntry(id);
      const notice = entry.addon.manifest.legalNotice;
      if (notice) {
        setSetting(d.db, resolveAddonNoticeKey(id), notice.version);
      }
      if (shouldRun(entry) && entry.instance === null) {
        await activateEntry(entry);
      }
      notify();
      return buildSummary(entry);
    },

    setSetting(id, key, value) {
      const entry = mustEntry(id);
      const field = entry.addon.manifest.settingsSchema.find(f => f.key === key);
      if (!field) throw new Error(`Unknown setting "${key}" for add-on "${id}"`);
      if (field.type === 'secret' || field.sensitive) {
        throw new Error(`Setting "${key}" is a secret; use setSecret()`);
      }
      if (field.type === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number`);
        if (field.min !== undefined && n < field.min) throw new Error(`${field.label} must be at least ${field.min}`);
        if (field.max !== undefined && n > field.max) throw new Error(`${field.label} must be at most ${field.max}`);
      } else if (field.type === 'select' && field.options && !field.options.some(o => String(o.value) === String(value))) {
        throw new Error(`Invalid option for ${field.label}`);
      }
      setSetting(d.db, resolveAddonSettingKey(id, key), String(value));
      notify();
      return buildSummary(entry);
    },

    setSecret(id, key, value) {
      const entry = mustEntry(id);
      const field = entry.addon.manifest.settingsSchema.find(f => f.key === key && (f.type === 'secret' || f.sensitive));
      if (!field) throw new Error(`Unknown secret "${key}" for add-on "${id}"`);
      saveSecret(d.db, d.safe, resolveAddonSettingKey(id, key), value, field.label);
      notify();
      return buildSummary(entry);
    },

    clearSecret(id, key) {
      const entry = mustEntry(id);
      const field = entry.addon.manifest.settingsSchema.find(f => f.key === key && (f.type === 'secret' || f.sensitive));
      if (!field) throw new Error(`Unknown secret "${key}" for add-on "${id}"`);
      deleteSetting(d.db, resolveAddonSettingKey(id, key));
      notify();
      return buildSummary(entry);
    },

    async invokeAction(id, action, args) {
      const entry = mustEntry(id);
      const fn = entry.instance?.actions?.[action];
      if (!fn) throw new Error(`Add-on "${id}" has no active action "${action}"`);
      return fn(args);
    },

    canMcpReadSource(id) {
      const entry = entries.get(id);
      return entry ? canMcpReadEntry(entry) : true;
    },
  };
}
