import { describe, expect, it } from 'vitest';
import type { AddonInstaller } from '../../../src/main/addons/installer';
import type { AddonRegistry } from '../../../src/main/addons/registry';
import { UPDATE_INTERVAL_MS, createAddonUpdater, type AddonInstallState } from '../../../src/main/addons/updater';
import { ADDON_IDS, type AddonManifest, type AddonSummary } from '../../../src/shared/addon-sdk';
import type { CatalogAddonV2, CatalogRelease, CatalogV2, RevokedRelease } from '../../../src/shared/addon-registry-v2';
import { ENTITLEMENT_IDS } from '../../../src/shared/entitlements';

const ID = ADDON_IDS.proResearch;
const NOW = 1_780_000_000_000;
const quietLog = { info() {}, warn() {}, error() {} };

const manifestOf = (version: string): AddonManifest => ({
  sdkVersion: 2,
  id: ID,
  name: 'Pro Research (Scanner & Backtest)',
  version,
  publisher: 'Chartwizard',
  description: 'Scanner and backtest engine',
  tier: 'paid',
  entitlementId: ENTITLEMENT_IDS.proResearch,
  capabilities: ['research.scanner', 'research.backtest'],
  markets: ['IDX'],
  permissions: [],
  settingsSchema: [],
  main: 'index.mjs',
});

function releaseOf(version: string): CatalogRelease {
  return {
    version, sdkVersion: 2, minAppVersion: '0.9.0', flavors: ['commercial'],
    size: 1024, sha256: 'a'.repeat(64), publishedAt: NOW, channel: 'stable',
  };
}

function addonOf(releases: readonly string[], overrides: Partial<CatalogAddonV2> = {}): CatalogAddonV2 {
  return {
    id: ID,
    name: 'Pro Research (Scanner & Backtest)',
    publisher: 'Chartwizard',
    description: 'Scanner and backtest engine',
    tier: 'paid',
    entitlementId: ENTITLEMENT_IDS.proResearch,
    classification: 'official-partner',
    capabilities: ['research.scanner', 'research.backtest'],
    markets: ['IDX'],
    releases: releases.map(releaseOf),
    ...overrides,
  };
}

function catalogOf(addons: readonly CatalogAddonV2[], revoked: readonly RevokedRelease[] = []): CatalogV2 {
  return { schema: 2, issuedAt: NOW, expiresAt: NOW + 7 * 24 * 3600, addons, revoked, kid: 'k', sig: 's' };
}

function summaryOf(version: string, note?: string): AddonSummary {
  return {
    manifest: manifestOf(version),
    enabled: true,
    state: 'active',
    noticeAccepted: true,
    entitled: true,
    mcpReadAllowed: true,
    status: { ready: true },
    external: true,
    settings: {},
    secretMasks: {},
    ...(note === undefined ? {} : { installNote: note }),
  };
}

/** The registry calls the updater makes, kept in memory so a check's writes can be read back. */
function fakeRegistry(installed: Record<string, string> = {}) {
  const versions = new Map(Object.entries(installed));
  const notes = new Map<string, string>();
  const enables: { id: string; enabled: boolean }[] = [];
  const registry: Pick<AddonRegistry, 'has' | 'getSummary' | 'setEnabled' | 'setInstallNote'> = {
    has: id => versions.has(id),
    getSummary: id => summaryOf(versions.get(id) ?? '0.0.0', notes.get(id)),
    async setEnabled(id, enabled) {
      enables.push({ id, enabled });
      return summaryOf(versions.get(id) ?? '0.0.0', notes.get(id));
    },
    setInstallNote(id, note) {
      if (note === null) notes.delete(id);
      else notes.set(id, note);
    },
  };
  return { registry, notes, enables };
}

type CatalogSource = CatalogV2 | Error | (() => Promise<CatalogV2>);

/** The installer calls the updater makes; a scripted `install`/`rollback` overrides the default answer. */
function fakeInstaller(o: {
  catalog?: CatalogSource;
  install?: (id: string, version?: string) => Promise<AddonSummary>;
  rollback?: (id: string) => Promise<AddonSummary | null>;
} = {}) {
  const installs: { id: string; version?: string }[] = [];
  const rollbacks: string[] = [];
  let fetches = 0;
  const installer: Pick<AddonInstaller, 'fetchCatalog' | 'installFromRegistry' | 'rollback'> = {
    async fetchCatalog() {
      fetches++;
      if (typeof o.catalog === 'function') return o.catalog();
      if (o.catalog instanceof Error) throw o.catalog;
      return o.catalog ?? catalogOf([]);
    },
    async installFromRegistry(id, version) {
      installs.push({ id, version });
      return o.install ? o.install(id, version) : summaryOf(version ?? '0.0.0');
    },
    async rollback(id) {
      rollbacks.push(id);
      return o.rollback ? o.rollback(id) : summaryOf('2.0.0');
    },
  };
  return { installer, installs, rollbacks, fetches: () => fetches };
}

function makeUpdater(o: {
  catalog?: CatalogSource;
  installed?: Record<string, string>;
  entitled?: boolean;
  autoUpdate?: boolean;
  /** The versions the app has blocked: the worker refused the engine, so the updater must not pick them again. */
  blocked?: readonly string[];
  install?: (id: string, version?: string) => Promise<AddonSummary>;
  rollback?: (id: string) => Promise<AddonSummary | null>;
} = {}) {
  const { registry, notes, enables } = fakeRegistry(o.installed);
  const inst = fakeInstaller({ catalog: o.catalog, install: o.install, rollback: o.rollback });
  const states: { id: string; state: AddonInstallState }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const cleared: unknown[] = [];
  const updater = createAddonUpdater({
    installer: inst.installer,
    registry,
    isEntitled: () => o.entitled ?? true,
    ...(o.blocked === undefined ? {} : { isBlocked: (_id: string, version: string) => o.blocked!.includes(version) }),
    autoUpdate: () => o.autoUpdate ?? true,
    appVersion: '0.9.0',
    now: () => NOW,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: t => { cleared.push(t); },
    onState: (id, state) => { states.push({ id, state }); },
    log: quietLog,
  });
  return { updater, states, timers, cleared, notes, enables, ...inst };
}

describe('add-on updater', () => {
  it('installs the newest release for an entitled user who has none, reporting installing then idle', async () => {
    const t = makeUpdater({ catalog: catalogOf([addonOf(['2.0.0'])]) });

    await t.updater.checkNow();

    expect(t.installs).toEqual([{ id: ID, version: '2.0.0' }]);
    expect(t.states).toEqual([
      { id: ID, state: { state: 'installing' } },
      { id: ID, state: { state: 'idle' } },
    ]);
  });

  it('installs nothing when the user is not entitled', async () => {
    const t = makeUpdater({ catalog: catalogOf([addonOf(['2.0.0'])]), entitled: false });

    await t.updater.checkNow();

    expect(t.installs).toEqual([]);
    expect(t.states).toEqual([]);
  });

  it('reports the exact copy when the install fails', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.0'])]),
      install: async () => { throw new Error('Add-on package is unreadable'); },
    });

    await t.updater.checkNow();

    expect(t.states).toEqual([
      { id: ID, state: { state: 'installing' } },
      { id: ID, state: { state: 'failed', message: 'Pro Research could not be installed: Add-on package is unreadable. It will try again.' } },
    ]);
  });

  it('updates an installed add-on when a newer release is out', async () => {
    const t = makeUpdater({ catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])]), installed: { [ID]: '2.0.0' } });

    await t.updater.checkNow();

    expect(t.installs).toEqual([{ id: ID, version: '2.0.1' }]);
    expect(t.states.map(s => s.state)).toEqual([{ state: 'installing' }, { state: 'idle' }]);
  });

  it('does not update to a version the app has blocked', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['1.1.0', '1.0.0'])]),
      installed: { [ID]: '1.0.0' },
      blocked: ['1.1.0'],
    });

    await t.updater.checkNow();

    expect(t.installs).toEqual([]);
    expect(t.states).toEqual([]);
  });

  it('updates to the newest version that is not blocked', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['1.2.0', '1.1.0', '1.0.0'])]),
      installed: { [ID]: '1.0.0' },
      blocked: ['1.2.0'],
    });

    await t.updater.checkNow();

    expect(t.installs).toEqual([{ id: ID, version: '1.1.0' }]);
  });

  it('does not install a missing add-on whose only release is blocked', async () => {
    const t = makeUpdater({ catalog: catalogOf([addonOf(['2.0.0'])]), blocked: ['2.0.0'] });

    await t.updater.checkNow();

    expect(t.installs).toEqual([]);
    expect(t.states).toEqual([]);
  });

  it('leaves an installed add-on alone with auto-update off, and still installs it when missing', async () => {
    const installed = makeUpdater({ catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])]), installed: { [ID]: '2.0.0' }, autoUpdate: false });
    await installed.updater.checkNow();
    expect(installed.installs).toEqual([]);
    expect(installed.states).toEqual([]);

    const missing = makeUpdater({ catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])]), autoUpdate: false });
    await missing.updater.checkNow();
    expect(missing.installs).toEqual([{ id: ID, version: '2.0.1' }]);
  });

  it('replaces a revoked version with the newest release the registry still allows', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])], [{ id: ID, version: '2.0.1', reason: 'broken engine' }]),
      installed: { [ID]: '2.0.1' },
    });

    await t.updater.checkNow();

    expect(t.installs).toEqual([{ id: ID, version: '2.0.0' }]);
    expect(t.rollbacks).toEqual([]);
  });

  it('replaces a revoked version even with auto-update off', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])], [{ id: ID, version: '2.0.1', reason: 'broken engine' }]),
      installed: { [ID]: '2.0.1' },
      autoUpdate: false,
    });

    await t.updater.checkNow();

    expect(t.installs).toEqual([{ id: ID, version: '2.0.0' }]);
  });

  it('rolls a revoked version back for an add-on the user is not entitled to', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.1', '2.0.0'])], [{ id: ID, version: '2.0.1', reason: 'broken engine' }]),
      installed: { [ID]: '2.0.1' },
      entitled: false,
    });

    await t.updater.checkNow();

    expect(t.installs).toEqual([]);
    expect(t.rollbacks).toEqual([ID]);
  });

  it('rolls back a revoked version when no other release is offered', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.1'])], [{ id: ID, version: '2.0.1', reason: 'broken engine' }]),
      installed: { [ID]: '2.0.1' },
    });

    await t.updater.checkNow();

    expect(t.rollbacks).toEqual([ID]);
    expect(t.installs).toEqual([]);
    expect(t.enables).toEqual([]);
    expect(t.states.map(s => s.state)).toEqual([{ state: 'idle' }]);
  });

  it('disables an add-on that cannot be replaced or rolled back, with an install note', async () => {
    const t = makeUpdater({
      catalog: catalogOf([addonOf(['2.0.1'])], [{ id: ID, version: '2.0.1', reason: 'broken engine' }]),
      installed: { [ID]: '2.0.1' },
      rollback: async () => null,
    });

    await t.updater.checkNow();

    expect(t.enables).toEqual([{ id: ID, enabled: false }]);
    expect(t.notes.get(ID)).toContain('2.0.1');
    expect(t.notes.get(ID)).toContain('withdrawn');
    expect(t.states.at(-1)?.state.state).toBe('failed');
  });

  it('reports offline for a missing add-on the user is entitled to when the catalog cannot be read', async () => {
    const t = makeUpdater({ catalog: new Error('Could not reach the add-on catalog. Check your connection and try again.') });

    await t.updater.checkNow();

    expect(t.states).toEqual([{ id: ID, state: { state: 'offline' } }]);
    expect(t.installs).toEqual([]);
  });

  it('never touches an installed add-on when the catalog cannot be read', async () => {
    const t = makeUpdater({ catalog: new Error('offline'), installed: { [ID]: '2.0.0' } });

    await t.updater.checkNow();

    expect(t.states).toEqual([]);
    expect(t.installs).toEqual([]);
    expect(t.rollbacks).toEqual([]);
    expect(t.enables).toEqual([]);
  });

  it('reads the catalog once for two concurrent checks', async () => {
    let answer!: (c: CatalogV2) => void;
    const pending = new Promise<CatalogV2>(resolve => { answer = resolve; });
    const t = makeUpdater({ catalog: () => pending });

    const first = t.updater.checkNow();
    const second = t.updater.checkNow();
    expect(second).toBe(first);

    answer(catalogOf([addonOf(['2.0.0'])]));
    await Promise.all([first, second]);

    expect(t.fetches()).toBe(1);
    expect(t.installs).toEqual([{ id: ID, version: '2.0.0' }]);
  });

  it('acts on nothing from an expired catalog', async () => {
    const t = makeUpdater({
      catalog: new Error('Add-on catalog has expired'),
      installed: { [ID]: '2.0.1' },
    });

    await t.updater.checkNow();

    expect(t.states).toEqual([]);
    expect(t.installs).toEqual([]);
    expect(t.rollbacks).toEqual([]);
    expect(t.enables).toEqual([]);
  });

  it('checks at start and schedules the next check a day later', async () => {
    const t = makeUpdater({ catalog: catalogOf([addonOf(['2.0.0'])]) });

    t.updater.start();
    expect(UPDATE_INTERVAL_MS).toBe(86_400_000);
    expect(t.timers.map(timer => timer.ms)).toEqual([86_400_000]);
    await t.updater.checkNow();
    expect(t.fetches()).toBe(1);
    expect(t.installs).toHaveLength(1);

    t.timers[0].fn();
    await t.updater.checkNow();
    expect(t.fetches()).toBe(2);

    t.updater.stop();
    expect(t.cleared).toEqual([1]);
  });
});
