// The add-on updater: reads the registry-signed catalog at start and every 24 h, installs a paid add-on the user is
// entitled to, updates it when a newer release is out, and replaces or rolls back a version the registry revoked. One
// catalog read and one install at a time. Imports no `electron`.
import { ADDON_IDS, type AddonId } from '../../shared/addon-sdk';
import {
  compareVersions, type CatalogAddonV2, type CatalogRelease, type CatalogV2, type CommunityAddonV3, type CommunityCatalogV3, type CommunityReleaseV3,
} from '../../shared/addon-registry-v2';
import { ENTITLEMENT_IDS } from '../../shared/entitlements';
import type { Log } from '../log';
import type { AddonInstaller } from './installer';
import type { AddonRegistry } from './registry';

/** How often the catalog is read after the start-up check (24 h). */
export const UPDATE_INTERVAL_MS = 86_400_000;

/** What the updater is doing with one add-on, as the tabs that need it and the Settings card show it. */
export type AddonInstallState = { state: 'idle' | 'installing' | 'failed' | 'offline'; message?: string };

/**
 * A failed catalog read names no add-ons, so the ones the app knows it wants are named here: a missing one the user is
 * entitled to reports `offline`, while an installed one is never touched.
 */
const KNOWN_PAID_ADDONS: readonly { id: AddonId; entitlementId: string }[] = [
  { id: ADDON_IDS.proResearch, entitlementId: ENTITLEMENT_IDS.proResearch },
];

/** A catalog the app ignores whole: nothing is installed and no revocation from it is acted on. */
const IGNORED_CATALOG = new Set([
  'Add-on catalog has expired',
  'Add-on catalog signature is not valid',
  'Community add-on catalog has expired',
  'Community add-on catalog signature is not valid',
]);

export type AddonUpdaterDeps = {
  /** The installer's catalog read, install and rollback; the two writes are the ones the updater makes. */
  installer: Pick<AddonInstaller, 'fetchCatalog' | 'installFromRegistry' | 'rollback'> & Partial<Pick<AddonInstaller, 'fetchCommunityCatalog' | 'installFromCommunityRegistry'>>;
  /** What is installed now: `has` and the summary's `manifest.version`, and the writes a revocation needs. */
  registry: Pick<AddonRegistry, 'has' | 'getSummary' | 'setEnabled' | 'setInstallNote'>;
  /** Whether the user is entitled to `entitlementId`: a paid add-on is only installed for one who is. */
  isEntitled(entitlementId: string): boolean;
  /**
   * Whether the app has blocked this exact version (the worker refused its engine); absent, nothing is blocked. A blocked
   * release is never chosen again, so the updater does not reinstall one the app already switched away from.
   */
  isBlocked?(id: AddonId, version: string): boolean;
  /** Optional; absent, offline is seen only as the catalog read failing. */
  isOnline?(): boolean;
  /** The `addons.autoUpdate` setting: with it off an installed add-on is left alone (an install and a revocation still run). */
  autoUpdate(): boolean;
  /** `app.getVersion()`, which the installer's catalog read is already filtered to. */
  appVersion: string;
  /** Unix milliseconds; the catalog's own expiry is enforced by the installer. */
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  /** Called for every add-on the updater acts on, in the order it acts. */
  onState(id: AddonId, state: AddonInstallState): void;
  log: Log;
};

export type AddonUpdater = {
  /** Reads the catalog now, then every `UPDATE_INTERVAL_MS`; does nothing when already started. */
  start(): void;
  /** Stops the timer; a read already running finishes. */
  stop(): void;
  /** One check at a time: a call while one runs returns the running promise. Never rejects. */
  checkNow(): Promise<void>;
};

export function createAddonUpdater(d: AddonUpdaterDeps): AddonUpdater {
  let timer: unknown = null;
  let running: Promise<void> | null = null;

  const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  function report(id: AddonId, state: AddonInstallState): void {
    d.onState(id, state);
  }

  function labelOf(id: AddonId): string {
    if (id === ADDON_IDS.proResearch) return 'Pro Research';
    return d.registry.has(id) ? d.registry.getSummary(id).manifest.name : id;
  }

  /** Installs `version`, reporting `installing` then `idle`; a failure is reported with the copy the tabs show as is. */
  async function install(id: AddonId, version: string, community = false): Promise<boolean> {
    report(id, { state: 'installing' });
    try {
      if (community && d.installer.installFromCommunityRegistry) {
        await d.installer.installFromCommunityRegistry(id, version);
      } else {
        await d.installer.installFromRegistry(id, version);
      }
      report(id, { state: 'idle' });
      return true;
    } catch (e) {
      const reason = messageOf(e);
      const label = labelOf(id);
      d.log.warn(`add-on "${id}" ${version} could not be installed`, e);
      report(id, { state: 'failed', message: `${label} could not be installed: ${reason}. It will try again.` });
      return false;
    }
  }

  /** The newest release the registry has not withdrawn and the app has not blocked, or null when there is none. */
  function newestAllowed(addon: CatalogAddonV2, revoked: ReadonlySet<string>): CatalogRelease | null {
    return addon.releases.find(release =>
      !revoked.has(release.version) && !(d.isBlocked?.(addon.id, release.version) ?? false)) ?? null;
  }

  function revokedVersions(catalog: CatalogV2, id: AddonId): Set<string> {
    return new Set(catalog.revoked.filter(r => r.id === id).map(r => r.version));
  }

  function isRevoked(catalog: CatalogV2, id: AddonId, version: string): boolean {
    return catalog.revoked.some(r => r.id === id && r.version === version);
  }

  /** Puts the previous version back; with none installed, the add-on is disabled and the card says why. */
  async function rollbackOrDisable(id: AddonId, version: string): Promise<void> {
    let previous: Awaited<ReturnType<AddonInstaller['rollback']>> = null;
    try {
      previous = await d.installer.rollback(id);
    } catch (e) {
      d.log.warn(`add-on "${id}" ${version} could not be rolled back`, e);
    }
    if (previous !== null) {
      report(id, { state: 'idle' });
      return;
    }
    const note = `${labelOf(id)} ${version} was withdrawn and could not be replaced.`;
    await d.registry.setEnabled(id, false);
    d.registry.setInstallNote(id, note);
    d.log.warn(`add-on "${id}" ${version} was withdrawn; no version could replace it, so it is disabled`);
    report(id, { state: 'failed', message: note });
  }

  /** One paid add-on the user is entitled to: install, update, or replace a version the registry withdrew. */
  async function reconcileEntitled(addon: CatalogAddonV2, catalog: CatalogV2): Promise<void> {
    const id = addon.id;
    const revoked = revokedVersions(catalog, id);
    if (!d.registry.has(id)) {
      const target = newestAllowed(addon, revoked);
      if (target === null) {
        d.log.info(addon.releases.length === 0
          ? `add-on "${id}" has no release for this app`
          : `add-on "${id}" has no release that is not withdrawn or blocked`);
        return;
      }
      await install(id, target.version);
      return;
    }
    const installed = d.registry.getSummary(id).manifest.version;
    if (revoked.has(installed)) {
      // A withdrawn version is replaced whatever the auto-update setting says.
      const target = newestAllowed(addon, revoked);
      if (target !== null && (await install(id, target.version))) return;
      await rollbackOrDisable(id, installed);
      return;
    }
    const newest = newestAllowed(addon, revoked);
    if (newest === null || compareVersions(newest.version, installed) <= 0 || !d.autoUpdate()) return;
    await install(id, newest.version);
  }

  /** The catalog, or null when it must be ignored whole; an unreadable one reports `offline` for a missing entitled add-on. */
  async function readCatalog(): Promise<CatalogV2 | null> {
    try {
      return await d.installer.fetchCatalog();
    } catch (e) {
      const message = messageOf(e);
      if (IGNORED_CATALOG.has(message)) {
        d.log.warn(`add-on catalog ignored: ${message}`);
        return null;
      }
      for (const known of KNOWN_PAID_ADDONS) {
        if (!d.registry.has(known.id) && d.isEntitled(known.entitlementId)) report(known.id, { state: 'offline' });
      }
      d.log.warn(`add-on catalog could not be read: ${message}`, e);
      return null;
    }
  }

  function newestAllowedCommunity(addon: CommunityAddonV3, revoked: ReadonlySet<string>): CommunityReleaseV3 | null {
    return addon.releases
      .filter(r => !revoked.has(r.version) && !(d.isBlocked?.(addon.id, r.version) ?? false) && compareVersions(r.minAppVersion, d.appVersion) <= 0)
      .slice()
      .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  }

  async function checkCommunity(): Promise<void> {
    if (!d.installer.fetchCommunityCatalog || !d.installer.installFromCommunityRegistry) return;
    let catalog: CommunityCatalogV3;
    try {
      catalog = await d.installer.fetchCommunityCatalog();
    } catch (e) {
      const message = messageOf(e);
      if (IGNORED_CATALOG.has(message)) {
        d.log.warn(`community add-on catalog ignored: ${message}`);
      } else {
        d.log.warn(`community add-on catalog could not be read: ${message}`, e);
      }
      return;
    }
    const handled = new Set<AddonId>();
    for (const addon of catalog.addons) {
      if (!d.registry.has(addon.id)) continue;
      const summary = d.registry.getSummary(addon.id);
      if (summary.trustLevel !== 'community-verified') continue;
      handled.add(addon.id);
      const installed = summary.manifest.version;
      const revoked = new Set((catalog.revoked ?? []).filter(r => r.id === addon.id).map(r => r.version));
      if (revoked.has(installed)) {
        const target = newestAllowedCommunity(addon, revoked);
        if (target !== null && (await install(addon.id, target.version, true))) continue;
        await rollbackOrDisable(addon.id, installed);
        continue;
      }
      const newest = newestAllowedCommunity(addon, revoked);
      if (newest === null || compareVersions(newest.version, installed) <= 0 || !d.autoUpdate()) continue;
      await install(addon.id, newest.version, true);
    }
    for (const id of new Set((catalog.revoked ?? []).map(r => r.id))) {
      if (handled.has(id) || !d.registry.has(id)) continue;
      const summary = d.registry.getSummary(id);
      if (summary.trustLevel !== 'community-verified') continue;
      const installed = summary.manifest.version;
      if (!(catalog.revoked ?? []).some(r => r.id === id && r.version === installed)) continue;
      await rollbackOrDisable(id, installed);
    }
  }

  async function check(): Promise<void> {
    const catalog = await readCatalog();
    if (catalog !== null) {
      const handled = new Set<AddonId>();
      for (const addon of catalog.addons) {
        if (addon.tier !== 'paid' || addon.entitlementId === undefined || !d.isEntitled(addon.entitlementId)) continue;
        handled.add(addon.id);
        await reconcileEntitled(addon, catalog);
      }
      // A withdrawal reaches any installed add-on, entitled or not: an entitled one was replaced above.
      for (const id of new Set(catalog.revoked.map(r => r.id))) {
        if (handled.has(id) || !d.registry.has(id)) continue;
        const installed = d.registry.getSummary(id).manifest.version;
        if (!isRevoked(catalog, id, installed)) continue;
        await rollbackOrDisable(id, installed);
      }
    }
    await checkCommunity();
  }

  /** One check at a time: a caller while one runs gets the running promise. Never rejects. */
  function checkNow(): Promise<void> {
    running ??= check()
      .catch((e: unknown) => { d.log.warn('the add-on update check failed', e); })
      .finally(() => { running = null; });
    return running;
  }

  return {
    start() {
      if (timer !== null) return;
      void checkNow();
      timer = d.setTimer(() => { void checkNow(); }, UPDATE_INTERVAL_MS);
    },
    stop() {
      if (timer === null) return;
      d.clearTimer(timer);
      timer = null;
    },
    checkNow,
  };
}
