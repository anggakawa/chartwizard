// Main-process runtime context and capability interfaces for Chartwizard add-ons.
// Enforces manifest permissions (`allowedHosts`, scoped settings/secrets, validated sinks). Imports no `electron`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AddonId,
  AddonManifest,
  AddonPermission,
  AddonRuntimeStatus,
} from '../../shared/addon-sdk';
import type { FlowSource } from '../../shared/foreign-flow';
import type { LiveFocus } from '../../shared/ipc';
import type { LiveBridgeIngest } from '../../shared/live-feed';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import type { InvezgoClient } from '../invezgo/client';
import type { Log } from '../log';
import type { DataProvider, FetchFn } from '../providers/types';
import { loadSecret, maskToken, saveSecret, type SafeStorageLike } from '../secrets';
import { resolveAddonSettingKey } from './legacy-keys';
import type { ProResearchRuntime } from './research-contract';

export class AddonPermissionError extends Error {
  readonly addonId: AddonId;
  readonly permission: string;

  constructor(addonId: AddonId, permission: string, detail: string) {
    super(`Add-on "${addonId}" denied (${permission}): ${detail}`);
    this.name = 'AddonPermissionError';
    this.addonId = addonId;
    this.permission = permission;
  }
}

export interface AddonEntitlementProvider {
  isEntitled(entitlementId: string): boolean;
  hasScope(entitlementId: string, scope: string): boolean;
  getAccessToken(): Promise<string | null>;
}

export interface AddonSinks {
  liveFeed?: {
    ingest(source: string, payload: LiveBridgeIngest): void;
    clear(source: string, codes?: readonly string[]): void;
  };
}

export interface AddonContext {
  readonly addonId: AddonId;
  readonly appVersion: string;
  readonly isHeadless: boolean;
  readonly log: Log;
  readonly dataDir: string;
  readonly settings: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    delete(key: string): void;
  };
  readonly secrets: {
    get(key: string): string | null;
    set(key: string, value: string, label?: string): void;
    clear(key: string): void;
    mask(key: string): string | null;
  };
  /** Host-enforced HTTP client: blocks outbound calls unless permitted by manifest.permissions and manifest.allowedHosts. */
  readonly fetch: FetchFn;
  readonly auth: AddonEntitlementProvider;
  readonly sinks: {
    liveFeed?: {
      ingest(payload: LiveBridgeIngest): void;
      clear(codes?: readonly string[]): void;
    };
  };
  emitStatusChange(): void;
  openExternal(url: string): Promise<void>;
}

export interface AddonInstance {
  deactivate(): Promise<void> | void;
  getStatus(): AddonRuntimeStatus;
  /** Daily / live / intraday price provider factory (for `prices.daily` / `prices.intraday` / `prices.live-quotes`). */
  createPriceProvider?(opts?: { rateLimitPerMinute?: number; timeoutMs?: number }): DataProvider;
  /** Estimated foreign-flow source factory (for `flow.estimated`). */
  createFlowSource?(): FlowSource;
  /** Optional BYOK Invezgo client factory (kept out of co-branded Arthara flavor bundles). */
  createInvezgoClient?(opts: { key: string; userAgent: string }): InvezgoClient;
  /** Downloaded Pro Research runtime, apiVersion 2 (Intraday Scanner + the backtest rules' version). */
  proResearch?: ProResearchRuntime;
  /** Realtime focus notification (for `stream.realtime`). */
  setLiveFocus?(focus: LiveFocus): void;
  /** Named custom actions invoked via `invokeAddonAction(id, action, args)`. */
  actions?: Record<string, (args: unknown) => Promise<unknown>>;
}

export interface ChartwizardAddon {
  readonly manifest: AddonManifest;
  /** Populated by `loadExternalAddonDir` for verified on-disk external bundles: the pattern worker loads the engine from it. */
  readonly externalMeta?: { readonly entryPath: string; readonly cacheKey: string; readonly entrySha256: string };
  activate(ctx: AddonContext): Promise<AddonInstance> | AddonInstance;
}

const safeDirSegment = (id: AddonId): string => id.replace(/[^a-z0-9._-]/gi, '_');

function hasPermission(manifest: AddonManifest, perm: AddonPermission): boolean {
  return manifest.permissions.includes(perm);
}

/** Validates that a URL targets an allowed HTTPS/HTTP host declared in `manifest.allowedHosts`. */
export function assertAllowedHost(manifest: AddonManifest, urlString: string): void {
  if (!hasPermission(manifest, 'network:outbound')) {
    throw new AddonPermissionError(manifest.id, 'network:outbound', 'Outbound network permission is not declared');
  }
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Invalid URL: ${urlString}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Unsupported protocol: ${parsed.protocol}`);
  }
  const allowed = manifest.allowedHosts ?? [];
  const host = parsed.hostname.toLowerCase();
  const ok = allowed.some(h => h.toLowerCase() === host);
  if (!ok) {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Host "${host}" is not in allowedHosts`);
  }
}

export type CreateAddonContextDeps = {
  manifest: AddonManifest;
  db: Db;
  safe: SafeStorageLike;
  userDataDir: string;
  appVersion: string;
  isHeadless: boolean;
  log: Log;
  fetch: FetchFn;
  auth: AddonEntitlementProvider;
  sinks?: AddonSinks;
  emitStatusChange: () => void;
  openExternal: (url: string) => Promise<void>;
};

export function createAddonContext(d: CreateAddonContextDeps): AddonContext {
  const { manifest, db, safe } = d;
  const addonId = manifest.id;
  const dataDir = join(d.userDataDir, 'addons', 'data', safeDirSegment(addonId));

  const guardedFetch: FetchFn = async (url, init) => {
    assertAllowedHost(manifest, url);
    return d.fetch(url, init);
  };

  return {
    addonId,
    appVersion: d.appVersion,
    isHeadless: d.isHeadless,
    log: d.log,
    get dataDir() {
      if (!hasPermission(manifest, 'storage:own')) {
        throw new AddonPermissionError(addonId, 'storage:own', 'Local storage permission is not declared');
      }
      mkdirSync(dataDir, { recursive: true });
      return dataDir;
    },
    settings: {
      get(key) {
        return getSetting(db, resolveAddonSettingKey(addonId, key));
      },
      set(key, value) {
        setSetting(db, resolveAddonSettingKey(addonId, key), value);
      },
      delete(key) {
        deleteSetting(db, resolveAddonSettingKey(addonId, key));
      },
    },
    secrets: {
      get(key) {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        return loadSecret(db, safe, resolveAddonSettingKey(addonId, key));
      },
      set(key, value, label = 'API key') {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        saveSecret(db, safe, resolveAddonSettingKey(addonId, key), value, label);
      },
      clear(key) {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        deleteSetting(db, resolveAddonSettingKey(addonId, key));
      },
      mask(key) {
        if (!hasPermission(manifest, 'secrets:own')) return null;
        return maskToken(loadSecret(db, safe, resolveAddonSettingKey(addonId, key)));
      },
    },
    fetch: guardedFetch,
    auth: d.auth,
    sinks: {
      ...(hasPermission(manifest, 'stream:ingest') && d.sinks?.liveFeed
        ? {
            liveFeed: {
              ingest: payload => d.sinks!.liveFeed!.ingest(addonId, payload),
              clear: codes => d.sinks!.liveFeed!.clear(addonId, codes),
            },
          }
        : {}),
    },
    emitStatusChange: d.emitStatusChange,
    async openExternal(url) {
      if (!hasPermission(manifest, 'browser:open-url')) {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Browser open URL permission is not declared');
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Invalid external URL');
      }
      if (parsed.protocol !== 'https:') {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Only HTTPS URLs may be opened externally');
      }
      await d.openExternal(url);
    },
  };
}
