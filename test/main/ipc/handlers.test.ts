import Database from 'better-sqlite3';
import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENGINE_VERSION, scanSeries } from '../../../src/engine';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { artharaUniverse, newestSessions } from '../../../src/main/arthara/universe';
import { CLASSIFICATION_STAMP, openArtharaDb, setBrokerMetrics, setStamp, storeBrokerPage, storeFlowPage } from '../../../src/main/db/arthara';
import type { ScreenerRow } from '../../../src/shared/screener';
import type { ArtharaAccount } from '../../../src/shared/arthara';
import { backupTo, journalSibling } from '../../../src/main/db/backup';
import { openJournalDb } from '../../../src/main/db/journal';
import { avgTradedValue20, getBars, liquidityStats20, upsertBars, volumeRatio20 } from '../../../src/main/db/bars';
import { getSnapshotInfo, replaceSnapshot, setSnapshotInfo } from '../../../src/main/db/companies';
import { replaceLiveBars } from '../../../src/main/db/live';
import { openIntradayStoreDb, setStoreStamp, upsertBars as storeBars } from '../../../src/main/db/intraday-store';
import { checkDbFile, openDb } from '../../../src/main/db/open';
import { newestIndexDates, storeFlowDay } from '../../../src/main/db/foreign-flow';
import { replaceTimeframePatterns, staleTickers } from '../../../src/main/db/patterns';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { finishRun, startRun } from '../../../src/main/db/sync-runs';
import { recordFullFetch } from '../../../src/main/db/sync-state';
import { ensureTicker, setUniverse, upsertSymbols } from '../../../src/main/db/tickers';
import { DEFAULT_BACKTEST_FILTER } from '../../../src/shared/backtest';
import { DEFAULT_EXIT_RULES, DEFAULT_STRATEGY_REQUEST } from '../../../src/shared/strategy';
import { createAddonStatus, type AddonStatus } from '../../../src/main/arthara-addon/status';
import type { AddonView } from '../../../src/shared/arthara-addon';
import { backtestVersion, cacheVersion } from '../../../src/main/engine-settings';
import { createHandlers, type Dialogs, type HandlerDeps } from '../../../src/main/ipc/handlers';
import { chartFlow } from '../../../src/main/flow/chart';
import { enableFlow } from '../../../src/main/flow/settings';
import { screenerFlow } from '../../../src/main/screener/flow-metrics';
import { registerIpc } from '../../../src/main/ipc/register';
import { createProvider } from '../../../src/main/providers/registry';
import type { Log } from '../../../src/main/log';
import { KEYS } from '../../../src/main/settings-keys';
import { LICENSE_LINKS } from '../../../src/main/license/config';
import { ProRequiredError } from '../../../src/main/license/gate';
import type { ArtharaAddonClient } from '../../../src/main/arthara-addon/arthara-client';
import type { AddonInstance } from '../../../src/main/addons/context';
import type { AddonRegistry } from '../../../src/main/addons/registry';
import { ADDON_IDS } from '../../../src/shared/addon-sdk';
import { INDEX_CODE } from '../../../src/shared/data-types';
import type { IntradayScanOutcome, ReplaySessionRecord } from '../../../src/shared/ipc';
import { marketOf } from '../../../src/shared/markets';
import type { LicenseResult, LicenseView } from '../../../src/shared/license';
import type { InstallResult, UpdateStatus } from '../../../src/shared/update';
import { REG_BULL_ANCHORS, seedTickers } from '../../helpers/app-db';
import { makeAppEnv, type AppEnv } from '../../helpers/app-env';
import { fakeClient, row as brokerRow } from '../../helpers/fake-arthara-client';
import { fakeSafe } from '../../helpers/fake-safe';
import { NOW } from '../../helpers/sync-env';
import { synth } from '../../helpers/synth';

// Counts the liquidity scans while still running them.
vi.mock('../../../src/main/db/bars', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/main/db/bars')>();
  return {
    ...actual,
    avgTradedValue20: vi.fn(actual.avgTradedValue20),
    volumeRatio20: vi.fn(actual.volumeRatio20),
    liquidityStats20: vi.fn(actual.liquidityStats20),
  };
});

const REGB = synth(REG_BULL_ANCHORS);
const NOTICES = fileURLToPath(new URL('../../../THIRD_PARTY_NOTICES.md', import.meta.url));
/** One file written three ways: as given, upper-cased, and through an un-normalised `..` segment. */
const spellings = (file: string): string[] => [file, file.toUpperCase(), `${dirname(file)}${sep}sub${sep}..${sep}${basename(file).toUpperCase()}`];
const dialogs = (o: Partial<Dialogs> = {}): Dialogs => ({ saveFile: async () => null, openFile: async () => null, confirm: async () => false, openExternal: async () => {}, ...o });

const VIEW: LicenseView = { state: 'active', email: 'a@b.c', plan: 'monthly', paidUntil: null, validUntil: null, deviceId: 'dev-1', key: 'IDXC-7KQ2-M9XA-4TRB-H3WD' }; // gitleaks:allow (example key)
const OK: LicenseResult = { ok: true, license: VIEW };
/** A licence fake whose Pro-ness is fixed. Every test here runs as Pro unless it passes `FREE`. */
const licenseFake = (isPro: boolean): HandlerDeps['license'] => ({
  view: () => VIEW, isPro: () => isPro, activate: vi.fn(async () => OK), claim: vi.fn(async () => OK), activateDeveloper: vi.fn(async () => OK), release: vi.fn(async () => OK), refresh: vi.fn(async () => OK), signOut: vi.fn(() => VIEW),
});
/** An update service fake that records its calls and answers with fixed values. */
const UPDATE_STATUS: UpdateStatus = { auto: true, current: '0.3.0', state: { kind: 'idle' } };
const updateFake = () => ({
  check: vi.fn(async () => UPDATE_STATUS),
  install: vi.fn((): InstallResult => 'restarting'),
  setAuto: vi.fn((on: boolean): UpdateStatus => ({ ...UPDATE_STATUS, auto: on })),
});
const PRO = licenseFake(true);
const ADDON_VIEW: AddonView = { enabled: false, state: 'none', currentPeriodEnd: null, autoRenew: null, signedIn: true, snapshot: { last: null, missed30: 0 } };
/** An add-on service fake that answers a fixed view. */
const addonFake = (): AddonStatus => ({
  view: () => ADDON_VIEW, serves: () => false, decisive: () => 'none', refresh: vi.fn(async () => ADDON_VIEW), activate: vi.fn(async () => ADDON_VIEW), start: vi.fn(), stop: vi.fn(),
});
/** A registry fake whose Pro Research add-on is installed, or not installed at all. */
const addonsFake = (proResearch: boolean): AddonRegistry => ({
  getInstance: id => (proResearch && id === ADDON_IDS.proResearch ? ({} as AddonInstance) : null),
} as AddonRegistry);
const FREE = licenseFake(false);
/** An MCP host fake: records each toggle and reports a fixed last use. */
const SNIPPETS = { desktopConfig: '{ "mcpServers": {} }', codeCommand: 'claude mcp add chartwizard -- x' };
const mcpFake = (lastUsed: Date | null = null) => ({
  setEnabled: vi.fn(async (_on: boolean) => {}),
  lastUsed: () => lastUsed,
  snippets: SNIPPETS,
});

let env: AppEnv;
let restarts: string[];
let tmp: string;
const extraStores: { close(): void }[] = [];

/** Handlers over a fresh seeded environment (REGB and TLKM, both `REGB`'s bars); the previous test environment is cleaned up first. */
function setup(o: Partial<HandlerDeps> = {}, envOpts?: Parameters<typeof makeAppEnv>[0]) {
  env?.cleanup();
  env = makeAppEnv(envOpts);
  restarts = [];
  seedTickers(env.db, { REGB, TLKM: REGB });
  return createHandlers({
    db: env.db, ax: env.ax, ctrl: env.ctrl, worker: env.worker, dialogs: dialogs(), safe: fakeSafe, appVersion: '0.1.0', noticesFile: NOTICES,
    log: env.deps.log,
    now: () => NOW, restart: f => { restarts.push(f); }, license: PRO, addon: addonFake(), update: updateFake(), mcp: mcpFake(),
    // Pro Research is an add-on: the default Pro test app has it installed, as the app's Pro profiles do.
    addons: addonsFake((o.license ?? PRO).isPro()), ...o,
  });
}

beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'idxc-ipc-')); });
afterEach(async () => {
  await env?.ctrl.whenIdle();
  env?.cleanup();
  for (const store of extraStores.splice(0)) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

it('listTickers returns JKSE.INDX first, then active common stocks', async () => {
  const h = setup();
  upsertSymbols(env.db, [...['REGB', 'TLKM'].map(code => ({ code, name: `${code} Tbk`, type: 'Common Stock', isin: null })),
    { code: 'XWAR', name: 'X Warrant', type: 'Warrant', isin: null }], '2026-10-12T11:00:00.000Z');
  expect(await h.listTickers()).toEqual([
    { code: 'JKSE.INDX', name: 'IHSG (Jakarta Composite Index)', lastDate: 20200522, market: 'IDX' },
    { code: 'REGB', name: 'REGB Tbk', lastDate: 20200522, market: 'IDX' }, { code: 'TLKM', name: 'TLKM Tbk', lastDate: 20200522, market: 'IDX' }]);
});
it('listTickers keeps the index first ahead of stocks that sort before it, and skips a stock the symbol list dropped', async () => {
  const h = setup();
  // ADRO sorts before JKSE.INDX; TLKM is not listed any more, so the upsert deactivates it.
  upsertSymbols(env.db, ['ADRO', 'REGB'].map(code => ({ code, name: `${code} Tbk`, type: 'Common Stock', isin: null })), '2026-10-13T11:00:00.000Z');
  expect((await h.listTickers()).map(t => t.code)).toEqual(['JKSE.INDX', 'ADRO', 'REGB']);
});
it('listTickers ends with the active US then crypto tickers, by code, only while EODHD is the provider', async () => {
  const h = setup();
  const at = '2026-10-12T11:00:00.000Z';
  upsertSymbols(env.db, [{ code: 'MSFT.US', name: 'Microsoft', type: 'Common Stock', isin: null }, { code: 'AAPL.US', name: 'Apple', type: 'Common Stock', isin: null }], at, 'US');
  upsertSymbols(env.db, [{ code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Crypto', isin: null }], at, 'CC');
  const all = await h.listTickers();
  expect(all.slice(-3)).toEqual([
    { code: 'AAPL.US', name: 'Apple', lastDate: null, market: 'US' }, { code: 'MSFT.US', name: 'Microsoft', lastDate: null, market: 'US' },
    { code: 'BTC-USD.CC', name: 'Bitcoin', lastDate: null, market: 'CC' }]);
  expect(all[0]).toMatchObject({ code: 'JKSE.INDX', market: 'IDX' });
  env.ctrl.setProvider('yahoo');
  expect((await h.listTickers()).map(t => t.code)).toEqual(['JKSE.INDX', 'REGB', 'TLKM']);
  // Crypto's own provider serves CC whatever the active one is, once its data notice is agreed to.
  await h.setCryptoProvider('crypto');
  expect((await h.listTickers()).map(t => t.code)).toEqual(['JKSE.INDX', 'REGB', 'TLKM']);
  await h.acceptDataNotice('crypto');
  expect((await h.listTickers()).map(t => t.code)).toEqual(['JKSE.INDX', 'REGB', 'TLKM', 'BTC-USD.CC']);
});
it('loadChart refreshes a US code once before reading its bars and returns the notice; an IDX code never refreshes', async () => {
  const h = setup();
  const ensureFresh = vi.spyOn(env.ctrl, 'ensureFresh').mockResolvedValue('Could not refresh AAPL: boom');
  const us = await h.loadChart({ code: 'AAPL.US', tf: 'D', adjusted: false });
  expect(ensureFresh).toHaveBeenCalledTimes(1);
  expect(ensureFresh).toHaveBeenCalledWith('AAPL.US');
  expect(us).toMatchObject({ code: 'AAPL.US', notice: 'Could not refresh AAPL: boom', live: null, bars: [] });
  const idx = await h.loadChart({ code: 'REGB', tf: 'D', adjusted: true });
  expect(idx.notice).toBeNull();
  expect(ensureFresh).toHaveBeenCalledTimes(1);
});
it('loadChart returns adjusted daily bars or weekly aggregates with the worker\'s hits', async () => {
  const h = setup();
  const d = await h.loadChart({ code: 'REGB', tf: 'D', adjusted: true });
  expect(d).toMatchObject({ code: 'REGB', name: 'REGB Tbk', tf: 'D', adjusted: true, rsiPeriod: 14, detectorErrors: [] });
  expect(d.flow).toEqual({ state: 'off' });
  expect(d.bars).toHaveLength(102);
  expect(d.hits).toEqual(scanSeries(REGB));
  const w = await h.loadChart({ code: 'REGB', tf: 'W', adjusted: false });
  expect(w.bars).toHaveLength(21);
  expect(w.bars[0].t).toBe(20200102);
});
it('a code without bars opens as an empty chart', async () => {
  expect(await setup().loadChart({ code: 'NEWC', tf: 'D', adjusted: true }))
    .toEqual({ code: 'NEWC', name: 'NEWC', tf: 'D', adjusted: true, rsiPeriod: 14, bars: [], hits: [], detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false }, book: { state: 'ok', barSec: null, minutes: [], arthara: false } });
});
/** Three minute bars of 2026-11-10 (09:00, 09:15, 09:30 WIB). */
const MINUTES = [202611100900, 202611100915, 202611100930];
const BARS = MINUTES.map((t, i) => ({ t, o: 5000 + i * 10, h: 5020 + i * 10, l: 4990 + i * 10, c: 5000 + i * 10, v: 100 + i }));
const SESSION = new Date('2026-11-10T04:00:00Z');   // 11:00 WIB
const AFTER_CLOSE = new Date('2026-11-10T10:00:00Z');   // 17:00 WIB
const AS_OF = 1794286140;

it('loadChart refuses an unknown timeframe and loads intraday bars on every plan (open core)', async () => {
  const h = setup();
  const loadIntraday = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  await expect(h.loadChart({ code: 'REGB', tf: '2m' as never, adjusted: false })).rejects.toThrow('Invalid chart request');
  expect(loadIntraday).not.toHaveBeenCalled();
  const free = setup({ license: FREE });
  const freeLoad = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await free.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).tf).toBe('15m');
  expect(freeLoad).toHaveBeenCalledWith('REGB', '15m');
  const h2 = setup();
  const again = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  await h2.loadChart({ code: 'REGB', tf: 'D', adjusted: false });
  await h2.loadChart({ code: 'REGB', tf: 'W', adjusted: false });
  expect(again).not.toHaveBeenCalled();
});
it('an intraday chart whose bars came from the add-on says so, for the legend to credit', async () => {
  const h = setup();
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null, vendor: 'arthara' });
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).historyVendor).toBe('arthara');
  const yahoo = setup();
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await yahoo.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).historyVendor).toBeUndefined();
});
it('an intraday chart on the free plan loads whichever source is picked, with or without the add-on serving', async () => {
  const serving: AddonStatus = { ...addonFake(), serves: () => true };
  const h = setup({ license: FREE, addon: serving });
  const loadIntraday = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).tf).toBe('15m');
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).tf).toBe('15m');
  expect(loadIntraday).toHaveBeenCalledTimes(2);
  const neither = setup({ license: FREE });
  const plain = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await neither.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).tf).toBe('15m');
  expect(plain).toHaveBeenCalledWith('REGB', '15m');
});
it('the intraday scan and its list stay Pro only, with the add-on serving', async () => {
  const serving: AddonStatus = { ...addonFake(), serves: () => true };
  const h = setup({ license: FREE, addon: serving });
  await expect(h.scanIntraday('1h', 5e9)).rejects.toBeInstanceOf(ProRequiredError);
});
it('setIntradayStore stores the choice, refuses without Pro Research, and settings show the summary', async () => {
  const store = openIntradayStoreDb(':memory:');
  extraStores.push(store);
  const file = join(tmp, 'intraday.sqlite');
  writeFileSync(file, 'abc');
  writeFileSync(`${file}-wal`, 'de');
  storeBars(store, 'BBCA', '5m', 'arthara', [{ t: 202610120900, o: 1, h: 2, l: 1, c: 2, v: 10 }]);
  storeBars(store, 'BBCA', '1h', 'arthara', [{ t: 202610120900, o: 1, h: 2, l: 1, c: 2, v: 10 }]);
  storeBars(store, 'TLKM', '5m', 'yahoo', [{ t: 202610130900, o: 1, h: 2, l: 1, c: 2, v: 10 }]);
  setStoreStamp(store, 'lastRun', JSON.stringify({ ended: 'done', source: 'arthara', series: 2, stored: 2, failed: 0, message: null, at: 123 }));
  const history: ArtharaAddonClient['intradayHistory'] = async () => ({ rows: [], meta: { asOf: null, cost: 0, nextCursor: null, from: null, to: null } });
  const h = setup({}, { deps: { intradayStore: { store, file, arthara: () => history } } });
  expect((await h.getSettings()).intradayStore).toEqual({
    enabled: false, available: true, refusal: null, stocks: 2, firstDay: 20261012, firstDays: { '5m': 20261012, '1h': 20261012 }, bytes: 5, source: 'arthara',
    lastRun: { ended: 'done', source: 'arthara', series: 2, stored: 2, failed: 0, message: null, at: 123 },
  });
  const on = await h.setIntradayStore(true);
  expect(on.intradayStore.enabled).toBe(true);
  expect(getSetting(env.db, KEYS.intradayStore)).toBe('on');
  const off = await h.setIntradayStore(false);
  expect(off.intradayStore.enabled).toBe(false);
  expect(getSetting(env.db, KEYS.intradayStore)).toBeNull();
  await env.ctrl.whenIdle();
  // Without Pro Research the store is unavailable and turning it on is refused.
  const freeStore = openIntradayStoreDb(':memory:');
  extraStores.push(freeStore);
  const free = setup({}, { deps: { proResearch: () => null, intradayStore: { store: freeStore, file, arthara: () => history } } });
  expect((await free.getSettings()).intradayStore).toMatchObject({ enabled: false, available: false });
  await expect(free.setIntradayStore(true)).rejects.toThrow('Needs Pro Research');
  expect(getSetting(env.db, KEYS.intradayStore)).toBeNull();
});
it('setIntradaySource stores the choice, refuses the add-on while its switch is off, and settings show it', async () => {
  const h = setup();
  expect((await h.getSettings()).intradaySource).toBe('yahoo');
  expect((await h.setIntradaySource('yahoo')).intradaySource).toBe('yahoo');
  await expect(h.setIntradaySource('artharaAddon')).rejects.toThrow('The Arthara add-on is not available.');
  await expect(h.setIntradaySource('both' as never)).rejects.toThrow('Intraday prices come from Yahoo or the Arthara add-on.');
  const on = setup({ addon: { ...addonFake(), view: () => ({ ...ADDON_VIEW, enabled: true }) } });
  const push = vi.spyOn(env.ctrl, 'pushStatus');
  expect((await on.setIntradaySource('artharaAddon')).intradaySource).toBe('artharaAddon');
  expect(push).toHaveBeenCalledTimes(1);                       // the open chart's intraday buttons follow the pick
  expect(getSetting(env.db, KEYS.intradaySource)).toBe('artharaAddon');
  expect((await on.getSettings()).intradaySource).toBe('artharaAddon');
});
it('loadChart returns intraday bars with the forming bar marked during the session', async () => {
  const h = setup({ now: () => SESSION });
  const loadIntraday = vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  const p = await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false });
  expect(loadIntraday).toHaveBeenCalledWith('REGB', '15m');
  expect(p).toMatchObject({ code: 'REGB', name: 'REGB Tbk', tf: '15m', adjusted: false, rsiPeriod: 14, bars: BARS, live: { date: 20261110, asOf: AS_OF }, notice: null });
  expect(p.flow).toEqual({ state: 'intraday' });
  expect(Array.isArray(p.hits)).toBe(true);
  expect(Array.isArray(p.detectorErrors)).toBe(true);
});
it('loadChart marks no forming bar once the session is over, or when the quote time is unknown', async () => {
  const closed = setup({ now: () => AFTER_CLOSE });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await closed.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).live).toBeNull();
  const open = setup({ now: () => SESSION });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: null, notice: null });
  expect((await open.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).live).toBeNull();
});
it('loadChart marks no forming bar inside the session when the last bar is from an earlier day', async () => {
  const h = setup({ now: () => SESSION });
  const monday = BARS.map(b => ({ ...b, t: b.t - 10000 })); // 2026-11-09, the trading day before
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: monday, asOf: AS_OF, notice: null });
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).live).toBeNull();
});
it('loadChart passes the refresh notice on', async () => {
  const h = setup({ now: () => SESSION });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: 1, notice: 'Could not refresh REGB: offline' });
  expect((await h.loadChart({ code: 'REGB', tf: '30m', adjusted: false })).notice).toBe('Could not refresh REGB: offline');
});
it('loadChart returns no hits and no live bar for an empty intraday result', async () => {
  const h = setup({ now: () => SESSION });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: [], asOf: 1, notice: null });
  const chart = vi.spyOn(env.worker, 'chart');
  const p = await h.loadChart({ code: 'REGB', tf: '1h', adjusted: true });
  expect(p).toMatchObject({ bars: [], hits: [], detectorErrors: [], live: null, notice: null, tf: '1h' });
  expect(chart).not.toHaveBeenCalled();
});
it('loadChart runs the worker on intraday bars, labelled with the code and timeframe', async () => {
  const h = setup({ now: () => SESSION });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  const chart = vi.spyOn(env.worker, 'chart');
  await h.loadChart({ code: 'REGB', tf: '4h', adjusted: false });
  expect(chart).toHaveBeenCalledTimes(1);
  expect(chart.mock.calls[0][0]).toEqual(BARS);
  expect(chart.mock.calls[0][2]).toBe('REGB 4h');
});
it('loadChart scales intraday bars by the stored day factor when adjusted', async () => {
  const h = setup({ now: () => SESSION });
  upsertBars(env.db, [{ code: 'REGB', date: 20261110, open: 200, high: 210, low: 190, close: 200, adjClose: 100, volume: 1000, suspect: false }]);
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: true })).bars.map(b => b.c)).toEqual([2500, 2505, 2510]);
  expect((await h.loadChart({ code: 'REGB', tf: '15m', adjusted: false })).bars.map(b => b.c)).toEqual([5000, 5010, 5020]);
  expect(BARS.map(b => b.c)).toEqual([5000, 5010, 5020]);      // the loader's bars are not mutated
});
it('loadChart leaves intraday bars as they are when the code has no stored bars from that day', async () => {
  const h = setup({ now: () => SESSION });
  vi.spyOn(env.ctrl, 'loadIntraday').mockResolvedValue({ bars: BARS, asOf: AS_OF, notice: null });
  const p = await h.loadChart({ code: 'TLKM', tf: '15m', adjusted: true });
  expect(p.bars.map(b => b.c)).toEqual([5000, 5010, 5020]);
});
it('malformed chart requests are rejected', async () => {
  const h = setup();
  await expect(h.loadChart({ code: '../etc', tf: 'D', adjusted: true })).rejects.toThrow('Invalid chart request');
  await expect(h.loadChart({ code: 'BBCA', tf: 'M' as never, adjusted: true })).rejects.toThrow('Invalid chart request');
  await expect(h.loadChart({ code: 7 as never, tf: 'D', adjusted: true })).rejects.toThrow('Invalid chart request');
  await expect(h.loadChart(null as never)).rejects.toThrow('Invalid chart request');
});
it('listScanner joins cached live hits with names, 20-day traded value and the latest volume ratio', async () => {
  const h = setup(); await env.ctrl.requestRescan();
  const regb = (await h.listScanner('D')).rows.find(r => r.code === 'REGB' && r.hit.name === 'double_bottom');
  expect(regb).toMatchObject({ name: 'REGB Tbk', tf: 'D', startDate: 20200326, endDate: 20200520, avgValue20: 106100 });
  expect(regb?.volRatio20).toBe(volumeRatio20(env.db).get('REGB'));
  expect(regb?.volRatio20).toBeGreaterThan(0);
  const weekly = (await h.listScanner('W')).rows;
  expect(weekly.length).toBeGreaterThan(0);                           // so that `every` below is not vacuous
  expect(weekly.every(r => r.tf === 'W')).toBe(true);
});
/** AAPL.US and BTC-USD.CC (a member and the crypto benchmark at once) with REGB's bars, and a flat GSPC.INDX, all fully fetched. */
function seedForeign(): void {
  const at = '2026-10-12T11:00:00.000Z';
  ensureTicker(env.db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, at);
  ensureTicker(env.db, { code: 'AAPL.US', name: 'Apple', type: 'Common Stock', market: 'US' }, at);
  ensureTicker(env.db, { code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Currency', market: 'CC' }, at);
  setUniverse(env.db, 'US', ['AAPL.US'], at);
  setUniverse(env.db, 'CC', ['BTC-USD.CC'], at);
  for (const code of ['GSPC.INDX', 'AAPL.US', 'BTC-USD.CC']) {
    const flat = code === 'GSPC.INDX';
    upsertBars(env.db, REGB.map(b => ({ code, date: b.t, open: flat ? 5000 : b.o, high: flat ? 5010 : b.h, low: flat ? 4990 : b.l, close: flat ? 5000 : b.c, adjClose: flat ? 5000 : b.c, volume: flat ? 0 : b.v, suspect: false })));
    recordFullFetch(env.db, code, { firstDate: REGB[0].t, lastDate: REGB.at(-1)!.t, atIso: at });
  }
}
it('listScanner returns one market\'s hits with that market\'s liquidity, and IDX when no market is given', async () => {
  const h = setup(); seedForeign(); await env.ctrl.requestRescan();
  const idx = (await h.listScanner('D')).rows;
  expect(idx.length).toBeGreaterThan(0);
  expect(idx.every(r => marketOf(r.code) === 'IDX')).toBe(true);
  expect(await h.listScanner('D', 'IDX')).toEqual(await h.listScanner('D'));
  const us = (await h.listScanner('D', 'US')).rows;
  expect(us.length).toBeGreaterThan(0);
  expect(us.every(r => r.code === 'AAPL.US' && r.name === 'Apple')).toBe(true);
  const dbl = us.find(r => r.hit.name === 'double_bottom');
  expect(dbl).toMatchObject({ startDate: 20200326, endDate: 20200520, avgValue20: 106100 });
  expect(dbl?.volRatio20).toBe(volumeRatio20(env.db, undefined, 'US').get('AAPL.US'));
  const cc = (await h.listScanner('D', 'CC')).rows;
  expect(cc.length).toBeGreaterThan(0);
  expect(cc.every(r => r.code === 'BTC-USD.CC')).toBe(true);                       // the benchmark is a Scanner row too
  expect(cc[0].avgValue20).toBeGreaterThan(0);
  expect((await h.listScanner('W', 'US')).rows.every(r => r.tf === 'W' && r.code === 'AAPL.US')).toBe(true);
});
it('listScanner refuses a market it does not know', async () => {
  const h = setup();
  await expect(h.listScanner('D', 'JP' as never)).rejects.toThrow('Unknown market');
  await expect(h.listScanner('D', null as never)).rejects.toThrow('Unknown market');
});
it('each market has its own liquidity maps, computed once per sync state', async () => {
  const h = setup(); seedForeign(); await env.ctrl.requestRescan();
  const spy = vi.mocked(liquidityStats20); spy.mockClear();
  await h.listScanner('D'); await h.listScanner('D', 'US'); await h.listScanner('W', 'US'); await h.listScanner('D', 'CC'); await h.listScanner('D');
  expect(spy.mock.calls.map(c => c[2])).toEqual(['IDX', 'US', 'CC']);
});
it('the traded-value map is computed once per sync run, and again when that run finishes', async () => {
  const h = setup(); await env.ctrl.requestRescan();
  const spy = vi.mocked(liquidityStats20); spy.mockClear();
  await h.listScanner('D'); await h.listScanner('W'); await h.listScanner('D');
  expect(spy).toHaveBeenCalledTimes(1);
  const run = startRun(env.db, '2026-10-12T11:05:00.000Z');           // a new sync_runs row, still running
  await h.listScanner('D'); await h.listScanner('D');
  expect(spy).toHaveBeenCalledTimes(2);
  finishRun(env.db, run, { kind: 'sync', finishedIso: '2026-10-12T11:06:00.000Z', apiCalls: 0, status: 'ok', message: 'done' });
  await h.listScanner('D'); await h.listScanner('D');                 // what a call during the run cached is replaced once, then kept
  expect(spy).toHaveBeenCalledTimes(3);
  upsertBars(env.db, [{ code: INDEX_CODE, date: 20200525, open: 7000, high: 7010, low: 6990, close: 7000, adjClose: 7000, volume: 0, suspect: false }]);
  await h.listScanner('D'); await h.listScanner('D');                 // a new latest trading date, with no new run row
  expect(spy).toHaveBeenCalledTimes(4);                               // traded values and volume ratios are computed together in one pass
});
it('settings round-trip: masked token, validated auto-sync time, normalised watchlist', async () => {
  const h = setup();
  expect(await h.getSettings()).toEqual({ provider: 'eodhd', hasToken: true, tokenMask: '••••••••T123', acceptedNotices: ['eodhd', 'yahoo'], cryptoProvider: '', autoSyncTime: '17:00', engineOverrides: {}, watchlist: [], appVersion: '0.1.0', sectorMinValue: 1e9, sectorLevel: 'sector', flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null }, arthara: null, extraSource: 'arthara', artharaAddonEnabled: false, intradaySource: 'yahoo', intradayStore: { enabled: false, available: false, refusal: 'The intraday store could not be opened; see the log.', stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null }, bytes: 0, source: null, lastRun: null }, invezgo: null, orderflow: null, fundamentals: null });
  expect((await h.setAutoSyncTime('18:30')).autoSyncTime).toBe('18:30');
  await expect(h.setAutoSyncTime('6pm')).rejects.toThrow('Auto-sync time must be HH:MM (24-hour, WIB)');
  await expect(h.setAutoSyncTime(1830 as never)).rejects.toThrow('Auto-sync time must be HH:MM (24-hour, WIB)');
  await expect(h.setAutoSyncTime('16:30')).rejects.toThrow('Auto-sync time must be 17:00 or later (WIB)');
  expect((await h.getSettings()).autoSyncTime).toBe('18:30');
  expect((await h.setWatchlist(['bbca', 'TLKM', 'BBCA'])).watchlist).toEqual(['BBCA', 'TLKM']);
  await expect(h.setWatchlist('BBCA' as never)).rejects.toThrow('Watchlist must be a list of ticker codes');
  await expect(h.setWatchlist(['BBCA', '../etc'])).rejects.toThrow('Watchlist must be a list of ticker codes');
  await expect(h.setWatchlist(['BBCA', 7 as never])).rejects.toThrow('Watchlist must be a list of ticker codes');
  expect((await h.getSettings()).watchlist).toEqual(['BBCA', 'TLKM']);
  expect(await h.clearToken()).toMatchObject({ hasToken: false, tokenMask: null });
});

it('the crypto prices pick is its own setting, and the crypto pair never becomes the main provider', async () => {
  const h = setup();
  expect((await h.setCryptoProvider('crypto')).cryptoProvider).toBe('crypto');
  expect((await h.setCryptoProvider('')).cryptoProvider).toBe('');
  await expect(h.setCryptoProvider('acme' as never)).rejects.toThrow('Unknown data provider');
  await expect(h.setProvider('crypto')).rejects.toThrow('Unknown data provider');
});
it('a hand-edited watchlist row reads as an empty list instead of failing the settings', async () => {
  const h = setup();
  for (const bad of ['{not json', '{"a":1}', '["BBCA",7]']) {
    setSetting(env.db, KEYS.watchlist, bad);
    expect((await h.getSettings()).watchlist, bad).toEqual([]);
  }
});
it('a database error while reading the watchlist is not hidden as an empty list', async () => {
  const h = setup();
  const prepare = env.db.prepare.bind(env.db);
  // Only the watchlist lookup fails; every other settings read (the token, the auto-sync time) passes through.
  vi.spyOn(env.db, 'prepare').mockImplementation(((sql: string) => sql.startsWith('SELECT value FROM settings')
    ? { pluck: () => ({ get: (key: string) => {
      if (key === KEYS.watchlist) throw new Error('disk I/O error');
      return prepare(sql).pluck().get(key);
    } }) }
    : prepare(sql)) as never);
  await expect(h.getSettings()).rejects.toThrow('disk I/O error');
});
it('setProvider takes a known provider id and refuses anything else', async () => {
  const h = setup();
  expect(await h.setProvider('eodhd')).toMatchObject({ provider: 'eodhd', hasToken: true });
  for (const bad of ['acme', 'EODHD', 7, null]) await expect(h.setProvider(bad as never)).rejects.toThrow('Unknown data provider');
  expect((await h.getSettings()).provider).toBe('eodhd');
  expect(env.ctrl.status().sync.running).toBe(false);                 // choosing the provider already in use starts nothing
});
it('switching to a provider that is ready starts a sync; one still missing its token does not', async () => {
  const synced: string[] = [];
  const h = setup({}, { token: null, deps: { makeProvider: (id, t) => {
    synced.push(id);
    return createProvider(id, { token: t, fetch: async () => { throw new TypeError('fetch failed'); }, sleep: async () => {} });
  } } });
  expect(await h.setProvider('yahoo')).toMatchObject({ provider: 'yahoo', hasToken: true, tokenMask: null });
  await env.ctrl.whenIdle();
  expect(synced).toEqual(['yahoo']);
  expect(await h.setProvider('eodhd')).toMatchObject({ provider: 'eodhd', hasToken: false });
  await env.ctrl.whenIdle();
  expect(synced).toEqual(['yahoo']);
});
it('acceptDataNotice records the agreement per provider, and starts the active provider\'s held-back sync', async () => {
  const h = setup({}, { accepted: [] });
  expect((await h.getSettings()).acceptedNotices).toEqual([]);
  expect(await h.acceptDataNotice('yahoo')).toMatchObject({ provider: 'eodhd', acceptedNotices: ['yahoo'] });
  await env.ctrl.whenIdle();
  expect(env.fake.requests).toHaveLength(0);                         // not the active provider: nothing to start
  expect(await h.acceptDataNotice('eodhd')).toMatchObject({ acceptedNotices: ['eodhd', 'yahoo'] });
  await env.ctrl.whenIdle();
  expect(env.fake.requests.length).toBeGreaterThan(0);
  expect(env.ctrl.status().lastRun).not.toBeNull();
  for (const bad of ['acme', 7, null]) await expect(h.acceptDataNotice(bad as never)).rejects.toThrow('Unknown data provider');
});
it('a raised notice version asks again', async () => {
  const h = setup();
  setSetting(env.db, 'eodhd.noticeAccepted', '0');
  expect((await h.getSettings()).acceptedNotices).toEqual(['yahoo']);
  expect(env.ctrl.status().noticeAccepted).toBe(false);
});
it('saveToken stores the trimmed token and starts a sync with it', async () => {
  const h = setup();
  const saved = await h.saveToken('  NEWTOKEN9 ');
  expect(saved).toMatchObject({ hasToken: true, tokenMask: '••••••••KEN9' });
  expect(JSON.stringify(saved)).not.toContain('NEWTOKEN9');
  await env.ctrl.whenIdle();
  expect(env.fake.requests[0].searchParams.get('api_token')).toBe('NEWTOKEN9');
});
it('a saveToken that fails starts no sync and puts the token in neither the error nor the log', async () => {
  const h = setup({}, { deps: { safe: { ...fakeSafe, isEncryptionAvailable: () => false } } });
  const logged: unknown[][] = [];
  const log: Log = { info: () => {}, warn: () => {}, error: (...a) => { logged.push(a); } };
  const bound = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  registerIpc({ handle: (channel, fn) => { bound.set(channel, fn); } }, h, log);
  for (const token of ['  LEAKME1234 ', '   ']) {
    const err = await Promise.resolve(bound.get('settings:save-token')!({}, token)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain('LEAKME1234');
  }
  expect(logged.map(([msg, e]) => `${String(msg)}: ${(e as Error).message}`).join('\n')).not.toContain('LEAKME1234');
  expect(logged).toHaveLength(2);
  expect(env.fake.requests).toHaveLength(0);
  expect(await h.getSettings()).toMatchObject({ hasToken: true, tokenMask: '••••••••T123' });   // the stored token is untouched
});
it('engine overrides drive the chart scan and the scanner\'s cache version', async () => {
  const h = setup(); await env.ctrl.requestRescan();
  const before = (await h.listScanner('D')).rows.length;
  expect(before).toBeGreaterThan(0);
  const overrides = { rsiPeriod: 10 };
  expect((await h.setEngineOverrides(overrides)).engineOverrides).toEqual(overrides);
  expect(await h.listScanner('D')).toEqual({ rows: [], hidden: 0, scan: null });                     // the rows of the old version are not served under the new one
  const d = await h.loadChart({ code: 'REGB', tf: 'D', adjusted: true });
  expect(d.rsiPeriod).toBe(10);
  expect(d.hits).toEqual(scanSeries(REGB, { cfg: overrides }));
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', cacheVersion(overrides))).toEqual([]);
  expect((await h.listScanner('D')).rows.length).toBeGreaterThan(0);
  await expect(h.setEngineOverrides({ nope: 1 } as never)).rejects.toThrow('Unknown engine setting: nope');
  expect((await h.getSettings()).engineOverrides).toEqual(overrides);
  expect((await h.setEngineOverrides({})).engineOverrides).toEqual({});
});
it('syncNow runs a sync with the stored token, or reports that there is none', async () => {
  // REGB and TLKM are not in the fake EODHD's symbol list, so the run itself may end `partial`.
  expect(await setup().syncNow()).toMatchObject({ status: expect.stringMatching(/^(ok|partial)$/) });
  expect(env.fake.requests.length).toBeGreaterThan(0);
  expect(env.fake.requests.every(u => u.searchParams.get('api_token') === 'SECRET123')).toBe(true);
  await env.ctrl.whenIdle();
  expect(await setup({}, { token: null }).syncNow()).toEqual({ status: 'no_token', message: 'Add your EODHD API token in Settings to download data.' });
  expect(env.fake.requests).toHaveLength(0);
});
it('exportCsv writes UTF-8 with a BOM to the chosen file, or returns null when cancelled', async () => {
  const file = join(tmp, 'scan.csv');
  const offered: unknown[][] = [];
  const saveFile: Dialogs['saveFile'] = async (...a) => { offered.push(a); return file; };
  expect(await setup({ dialogs: dialogs({ saveFile }) }).exportCsv('a,b\r\n1,2\r\n', 'scan.csv')).toBe(file);
  expect(offered).toEqual([['scan.csv', [{ name: 'CSV', extensions: ['csv'] }]]]);
  expect(readFileSync(file, 'utf8')).toBe('\uFEFFa,b\r\n1,2\r\n');
  rmSync(file);
  expect(await setup().exportCsv('x', 'scan.csv')).toBeNull();
  expect(() => readFileSync(file)).toThrow();
});
it('backupDb copies the database to the chosen file', async () => {
  const file = join(tmp, 'b.sqlite');
  const offered: unknown[][] = [];
  const saveFile: Dialogs['saveFile'] = async (...a) => { offered.push(a); return file; };
  expect(await setup({ dialogs: dialogs({ saveFile }) }).backupDb()).toBe(file);
  expect(offered).toEqual([['chartwizard-backup-20261012.sqlite', [{ name: 'SQLite database', extensions: ['sqlite'] }]]]);
  expect(checkDbFile(file)).toBe('ok');
  expect(await setup().backupDb()).toBeNull();
});
it('backupDb refuses the open database file itself, however the path is written, and leaves it alone', async () => {
  const live = join(tmp, 'market.sqlite'), other = join(tmp, 'copy.sqlite'), alias = join(tmp, 'alias.sqlite');
  const fileDb = openDb(live);
  linkSync(live, alias);                                              // a hard link is the same file under another name
  try {
    for (const chosen of [...spellings(live), alias]) {
      const h = setup({ db: fileDb, dialogs: dialogs({ saveFile: async () => chosen }) });
      await expect(h.backupDb(), chosen).rejects.toThrow('Choose a different file than the open database');
    }
    expect(readdirSync(tmp).filter(n => n.endsWith('.tmp'))).toEqual([]);
    expect(await setup({ db: fileDb, dialogs: dialogs({ saveFile: async () => other }) }).backupDb()).toBe(other);
    expect(checkDbFile(other)).toBe('ok');
  } finally {
    fileDb.close();
  }
});
it('backupDb also copies the open trading journal beside the market backup, and never over the live journal', async () => {
  const file = join(tmp, 'with-journal.sqlite');
  const journalFile = join(tmp, 'journal.sqlite');
  const jdb = openJournalDb(journalFile);
  const live = join(tmp, 'live-journal.sqlite');
  const jdb2 = openJournalDb(live);
  try {
    const h = setup({ journalDb: jdb, dialogs: dialogs({ saveFile: async () => file }) });
    await h.paperGetState();
    expect(await h.backupDb()).toBe(file);
    expect(checkDbFile(file)).toBe('ok');
    expect(checkDbFile(journalSibling(file))).toBe('ok');
    const copy = openJournalDb(journalSibling(file));
    expect((copy.prepare('SELECT count(*) FROM trading_books').pluck().get() as number)).toBeGreaterThanOrEqual(2);
    copy.close();

    const clash = setup({ journalDb: jdb, dialogs: dialogs({ saveFile: async () => journalFile }) });
    await expect(clash.backupDb()).rejects.toThrow('Choose a different file than the open database');
    // Saving live.sqlite would write live-journal.sqlite, which is the open journal itself.
    const siblingClash = setup({ journalDb: jdb2, dialogs: dialogs({ saveFile: async () => join(tmp, 'live.sqlite') }) });
    await expect(siblingClash.backupDb()).rejects.toThrow('Choose a different file than the open database');
  } finally {
    if (jdb.open) jdb.close();
    if (jdb2.open) jdb2.close();
  }
});
it('restoreDb refuses the open database file itself, before it asks the user anything', async () => {
  const live = join(tmp, 'market.sqlite'), alias = join(tmp, 'alias.sqlite');
  const fileDb = openDb(live);
  fileDb.pragma('wal_checkpoint(TRUNCATE)');                          // so that the alias, which has no -wal of its own, is a whole database
  linkSync(live, alias);
  try {
    expect(checkDbFile(live)).toBe('ok');                             // it passes the health check, so only the self check can refuse it
    const asked: string[][] = [];
    const confirm: Dialogs['confirm'] = async (...a) => { asked.push(a); return true; };
    for (const chosen of [...spellings(live), alias]) {
      const h = setup({ db: fileDb, dialogs: dialogs({ openFile: async () => chosen, confirm }) });
      expect(await h.restoreDb(), chosen).toBe('invalid');
      expect(restarts, chosen).toEqual([]);                           // `restarts` is replaced by every `setup`, so check each round
    }
    expect(asked).toEqual([]);
  } finally {
    fileDb.close();
  }
});
it('restoreDb restarts only for a valid Chartwizard backup the user confirms', async () => {
  const good = join(tmp, 'good.sqlite'), bad = join(tmp, 'bad.sqlite'), foreign = join(tmp, 'foreign.sqlite');
  writeFileSync(bad, 'garbage '.repeat(500));
  const f = new Database(foreign); f.exec('CREATE TABLE notes (x)'); f.close();   // a healthy SQLite file of another program
  expect(await setup().restoreDb()).toBe('canceled');
  expect(await setup({ dialogs: dialogs({ openFile: async () => bad }) }).restoreDb()).toBe('invalid');
  expect(await setup({ dialogs: dialogs({ openFile: async () => foreign, confirm: async () => true }) }).restoreDb()).toBe('invalid');
  let h = setup({ dialogs: dialogs({ openFile: async () => good }) }); await backupTo(env.db, good);
  expect(await h.restoreDb()).toBe('canceled');
  h = setup({ dialogs: dialogs({ openFile: async () => good, confirm: async () => true }) });
  expect(await h.restoreDb()).toBe('restarting');
  expect(restarts).toEqual([good]);
});
it('restoreDb needs a sound file, an applied migration and the bars table, and shows the user the file it would restore', async () => {
  const good = join(tmp, 'good.sqlite'), damaged = join(tmp, 'damaged.sqlite'), missing = join(tmp, 'missing.sqlite');
  const unmigrated = join(tmp, 'unmigrated.sqlite'), noBars = join(tmp, 'no-bars.sqlite');
  setup(); await backupTo(env.db, good);
  const bytes = readFileSync(good); bytes.fill(0xff, 8192, 12288); writeFileSync(damaged, bytes);
  expect(checkDbFile(damaged)).toBe('corrupt');                       // its header and schema are intact: only the integrity check sees it
  const a = new Database(unmigrated); a.exec('CREATE TABLE bars_daily (x)'); a.close();                          // user_version 0
  const b = new Database(noBars); b.exec('CREATE TABLE notes (x)'); b.pragma('user_version = 1'); b.close();    // no bars_daily
  const asked: string[][] = [];
  const confirm: Dialogs['confirm'] = async (...a) => { asked.push(a); return true; };
  for (const file of [damaged, unmigrated, noBars, missing]) {
    expect(await setup({ dialogs: dialogs({ openFile: async () => file, confirm }) }).restoreDb(), file).toBe('invalid');
  }
  expect(asked).toEqual([]);
  expect(restarts).toEqual([]);
  const h = setup({ dialogs: dialogs({ openFile: async () => good, confirm }) });
  expect(await h.restoreDb()).toBe('restarting');
  expect(asked).toEqual([['Restore this backup?', 'Chartwizard will restart and replace the current database with good.sqlite.']]);
});
it('rebuildPatternCache clears the cache and rescans every ticker', async () => {
  const h = setup(); await env.ctrl.requestRescan();
  await h.rebuildPatternCache();
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual(['REGB', 'TLKM']);
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);
});
it('getNotices returns the notices file and getStatus the controller status', async () => {
  const h = setup();
  expect(await h.getNotices()).toContain('neurotrader888');
  expect(await h.getStatus()).toEqual(env.ctrl.status());
});

it('listScreener computes the rows in the worker once per sync and snapshot, joined with the company data', async () => {
  const h = setup();
  const spy = vi.spyOn(env.worker, 'screener');
  replaceSnapshot(env.db, [{ code: 'REGB', name: 'Regb', sector: 'Energy', industry: 'Coal', marketCap: 3e12, eps: 10, dividendYield: 0.05 }]);
  const p = await h.listScreener();
  expect(p.rows.map(r => r.code)).toEqual(['REGB', 'TLKM']);
  expect(p.rows[0]).toMatchObject({ sector: 'Energy', metrics: { marketCap: 3e12, dividendYield: 5 } });
  expect(p.rows[1].metrics.marketCap).toBeNull();
  expect(p.latestDate).toBe(REGB.at(-1)!.t);
  expect(p.snapshot).toBeNull();
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(1);
  setSnapshotInfo(env.db, { date: 20261019, count: 1, error: null });
  expect((await h.listScreener()).snapshot).toEqual({ date: 20261019, count: 1, error: null });
  expect(spy).toHaveBeenCalledTimes(2);
});

it('listScreener returns the rows of one market against its benchmark, and IDX when no market is given', async () => {
  const h = setup(); seedForeign();
  const idx = await h.listScreener();
  expect(idx.rows.map(r => r.code)).toEqual(['REGB', 'TLKM']);
  expect(await h.listScreener('IDX')).toEqual(idx);
  const us = await h.listScreener('US');
  expect(us.rows.map(r => r.code)).toEqual(['AAPL.US']);
  expect(us).toMatchObject({ latestDate: REGB.at(-1)!.t, snapshot: null });
  setSnapshotInfo(env.db, { date: 20261019, count: 500, error: null }, 'US');
  expect((await h.listScreener('US')).snapshot).toEqual({ date: 20261019, count: 500, error: null });
  expect((await h.listScreener('IDX')).snapshot).toBeNull();
  const cc = await h.listScreener('CC');
  expect(cc.rows.map(r => r.code)).toEqual(['BTC-USD.CC']);        // the benchmark is a row too
  expect(cc.snapshot).toBeNull();                                   // crypto has no fundamentals snapshot
  expect(cc.rows[0].metrics.marketCap).toBeNull();
});
it('listScreener keeps the rows of each market and recomputes only the market whose data changed', async () => {
  const h = setup(); seedForeign();
  const spy = vi.spyOn(env.worker, 'screener');
  await h.listScreener(); await h.listScreener('US'); await h.listScreener('CC'); await h.listScreener(); await h.listScreener('US');
  expect(spy.mock.calls.map(c => c[0])).toEqual(['IDX', 'US', 'CC']);
  setSnapshotInfo(env.db, { date: 20261019, count: 500, error: null }, 'US');
  await h.listScreener(); await h.listScreener('US'); await h.listScreener('CC');
  expect(spy.mock.calls.map(c => c[0])).toEqual(['IDX', 'US', 'CC', 'US']);
  upsertBars(env.db, [{ code: 'GSPC.INDX', date: 20200525, open: 5000, high: 5010, low: 4990, close: 5000, adjClose: 5000, volume: 0, suspect: false }]);
  await h.listScreener(); await h.listScreener('US'); await h.listScreener('CC');
  expect(spy.mock.calls.map(c => c[0])).toEqual(['IDX', 'US', 'CC', 'US', 'US']);   // a new US benchmark date moves the US key only
});
it('listScreener refuses a market it does not know', async () => {
  const h = setup();
  await expect(h.listScreener('JP' as never)).rejects.toThrow('Unknown market');
  await expect(h.listScreener(null as never)).rejects.toThrow('Unknown market');
});
it('listScreener reports the foreign-flow state, and turning it on recomputes the rows', async () => {
  const h = setup();
  const spy = vi.spyOn(env.worker, 'screener');
  const dates = newestIndexDates(env.db, 20).length;
  expect(dates).toBeGreaterThan(0);
  expect((await h.listScreener()).flow).toEqual({ enabled: false, through: null, missing: dates, arthara: false });
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(1);
  await h.enableForeignFlow();
  expect((await h.listScreener()).flow).toEqual({ enabled: true, through: null, missing: dates, arthara: false });
  expect(spy).toHaveBeenCalledTimes(2);
});
it('the footnote counts a session downloaded when half the stocks are covered', async () => {
  const h = setup({}, { arthara: { client: fakeClient(), key: null } });
  for (const code of ['AAAA', 'BBBB']) {                                  // four universe stocks: REGB, TLKM, AAAA, BBBB
    ensureTicker(env.db, { code, name: code, type: 'Common Stock', market: 'IDX' }, '2026-10-12T11:00:00.000Z');
    upsertBars(env.db, REGB.map(b => ({ code, date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false })));
  }
  expect(artharaUniverse(env.db, 1e9).codes).toHaveLength(4);
  writeArtharaSettings(env.db, { flowMode: 'daily' });
  const [before, newest] = newestIndexDates(env.db, 2);
  storeFlowPage(env.ax!, [], [{ code: 'REGB', first: newest, through: newest }, { code: 'TLKM', first: newest, through: newest }]);
  storeFlowPage(env.ax!, [], [{ code: 'AAAA', first: before, through: before }]);
  const p = await h.listScreener();
  expect(p.flow).toEqual({ enabled: true, through: newest, missing: 19, arthara: true });
});
it('the footnote is what it was with Arthara not counting', async () => {
  const h = setup({}, { arthara: { client: fakeClient(), key: null } });
  writeArtharaSettings(env.db, { flowMode: 'off' });
  const [newest] = newestIndexDates(env.db, 1);
  storeFlowPage(env.ax!, [], [{ code: 'REGB', first: newest, through: newest }, { code: 'TLKM', first: newest, through: newest }]);
  const dates = newestIndexDates(env.db, 20).length;
  expect((await h.listScreener()).flow).toEqual({ enabled: false, through: null, missing: dates, arthara: false });
  await h.enableForeignFlow();
  storeFlowDay(env.db, newest, [{ code: 'REGB', buy: 1, sell: 0, avgPrice: 1 }], '2026-10-12T11:00:00.000Z');
  expect((await h.listScreener()).flow).toEqual({ enabled: true, through: newest, missing: dates - 1, arthara: false });
});
it('the screener rows are computed again after exact flow was stored', async () => {
  setup({}, { arthara: { client: fakeClient(), key: null } });
  let version = 0;
  const h = createHandlers({
    db: env.db, ax: env.ax, ctrl: { ...env.ctrl, flowVersion: () => version }, worker: env.worker, dialogs: dialogs(), safe: fakeSafe,
    appVersion: '0.1.0', log: env.deps.log, noticesFile: NOTICES, now: () => NOW, restart: () => {}, license: PRO, addon: addonFake(), update: updateFake(), mcp: mcpFake(),
  });
  const spy = vi.spyOn(env.worker, 'screener');
  const regb = async () => (await h.listScreener()).rows.find(r => r.code === 'REGB')!.metrics.foreignNet1d;
  expect(await regb()).toBeNull();
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(1);                                  // nothing changed: not asked again
  const [newest] = newestIndexDates(env.db, 1);
  storeFlowPage(env.ax!, [{ code: 'REGB', date: newest, buyVal: 9, sellVal: 2 }], [{ code: 'REGB', first: newest, through: newest }]);
  version++;
  expect(await regb()).toBe(7);
  expect(spy).toHaveBeenCalledTimes(2);
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(2);
  writeArtharaSettings(env.db, { flowMode: 'off' });                    // the mode is part of the key too
  expect(await regb()).toBeNull();
  expect(spy).toHaveBeenCalledTimes(3);
});
it('listScreener carries the foreign-flow state on IDX only; US and crypto rows have no foreign-flow metrics', async () => {
  const h = setup(); seedForeign();
  await h.enableForeignFlow();
  expect((await h.listScreener()).flow).not.toBeNull();
  for (const market of ['US', 'CC'] as const) {
    const p = await h.listScreener(market);
    expect(p.flow).toBeNull();
    for (const r of p.rows) expect([r.metrics.foreignNet1d, r.metrics.foreignNet5d, r.metrics.foreignNet20d, r.metrics.foreignStreak]).toEqual([null, null, null, null]);
  }
});

const BROKER_KEYS = ['brokerAccum5d', 'brokerAccum20d', 'foreignDeskNet5d', 'foreignDeskNet20d'] as const;
it('the IDX screener carries broker metrics and their footnote data', async () => {
  const h = withEnsure(async () => ({ state: 'fresh' }));
  const spy = vi.spyOn(env.worker, 'screener');
  const [date] = newestSessions(env.db, 1);
  setBrokerMetrics(env.ax!, 'REGB', { date, accum5: 4.5, accum20: -2, fdesk5: 1e9, fdesk20: -3e9 });
  const p = await h.listScreener();
  const by = new Map(p.rows.map(r => [r.code, r.metrics]));
  expect(by.get('REGB')).toMatchObject({ brokerAccum5d: 4.5, brokerAccum20d: -2, foreignDeskNet5d: 1e9, foreignDeskNet20d: -3e9 });
  expect(BROKER_KEYS.map(k => by.get('TLKM')![k])).toEqual([null, null, null, null]);
  expect(p.brokers).toEqual({ enabled: true, through: date, stale: p.rows.length - 1 });
  // The merge is per call: the worker's cached rows stay as they were, and a change of the metrics shows at once.
  setBrokerMetrics(env.ax!, 'REGB', { date, accum5: 9, accum20: -2, fdesk5: 1e9, fdesk20: -3e9 });
  expect((await h.listScreener()).rows.find(r => r.code === 'REGB')!.metrics.brokerAccum5d).toBe(9);
  expect(spy).toHaveBeenCalledTimes(1);
  const cached = (await spy.mock.results[0].value) as ScreenerRow[];
  expect(BROKER_KEYS.map(k => cached.find(r => r.code === 'REGB')!.metrics[k])).toEqual([null, null, null, null]);
});
it('the IDX screener says the brokers are off without a key or in mode off, and still fills what is stored', async () => {
  const h = withEnsure(async () => ({ state: 'fresh' }));
  const [date] = newestSessions(env.db, 1);
  setBrokerMetrics(env.ax!, 'REGB', { date, accum5: 1, accum20: 2, fdesk5: 3, fdesk20: 4 });
  writeArtharaSettings(env.db, { brokersMode: 'off' });
  expect((await h.listScreener()).brokers).toMatchObject({ enabled: false, through: date });
  const noKey = withEnsure(async () => ({ state: 'fresh' }), null);
  expect((await noKey.listScreener()).brokers).toMatchObject({ enabled: false, through: null });
});
it('the IDX screener has brokers null without the Arthara database', async () => {
  const p = await setup().listScreener();
  expect(p.brokers).toBeNull();
  for (const r of p.rows) expect(BROKER_KEYS.map(k => r.metrics[k])).toEqual([null, null, null, null]);
});
it('the US screener has brokers null and its rows untouched', async () => {
  const h = withEnsure(async () => ({ state: 'fresh' }));
  seedForeign();
  const [date] = newestSessions(env.db, 1);
  setBrokerMetrics(env.ax!, 'AAPL.US', { date, accum5: 1, accum20: 2, fdesk5: 3, fdesk20: 4 });
  for (const market of ['US', 'CC'] as const) {
    const p = await h.listScreener(market);
    expect(p.brokers).toBeNull();
    for (const r of p.rows) expect(BROKER_KEYS.map(k => r.metrics[k])).toEqual([null, null, null, null]);
  }
});

it('saved screens round-trip, and malformed ones are refused or read as none', async () => {
  const h = setup();
  expect(await h.getSavedScreens()).toEqual([]);
  const mine = { id: 'a1', name: 'Mine', description: '', filters: [{ metric: 'pe' as const, op: 'lte' as const, value: 9 }],
    sort: { key: 'pe' as const, dir: 'asc' as const }, columns: ['pe' as const] };
  expect(await h.setSavedScreens([mine])).toEqual([mine]);
  expect(await h.getSavedScreens()).toEqual([mine]);
  await expect(h.setSavedScreens([{ ...mine, columns: ['nope'] }] as never)).rejects.toThrow('malformed');
  setSetting(env.db, KEYS.savedScreens, '{not json');
  expect(await h.getSavedScreens()).toEqual([]);
});

it('listSectors computes once per sync, snapshot and threshold', async () => {
  const h = setup();
  const spy = vi.spyOn(env.worker, 'sectors');
  const p = await h.listSectors(1e9);
  expect(p).toMatchObject({ latestDate: REGB.at(-1)!.t, snapshot: null, minValue: 1e9, sectors: [] });
  await h.listSectors(1e9);
  expect(spy).toHaveBeenCalledTimes(1);
  await h.listSectors(5e8);
  expect(spy).toHaveBeenCalledTimes(2);
  await h.listSectors(1e9);
  expect(spy).toHaveBeenCalledTimes(2);
  setSnapshotInfo(env.db, { date: 20261019, count: 1, error: null });
  expect((await h.listSectors(1e9)).snapshot).toEqual({ date: 20261019, count: 1, error: null });
  expect(spy).toHaveBeenCalledTimes(3);
});

it('listSectors shares one computation between concurrent calls and retries after a failure', async () => {
  const h = setup();
  const spy = vi.spyOn(env.worker, 'sectors');
  await Promise.all([h.listSectors(1e9), h.listSectors(1e9)]);
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRejectedValueOnce(new Error('worker died'));
  await expect(h.listSectors(5e9)).rejects.toThrow('worker died');
  await expect(h.listSectors(5e9)).resolves.toMatchObject({ minValue: 5e9 });
  expect(spy).toHaveBeenCalledTimes(3);
});

it('listSectors refuses a threshold that is not Rp500M, Rp1B or Rp5B', async () => {
  const h = setup();
  await expect(h.listSectors(2e9)).rejects.toThrow('Liquidity threshold must be Rp500M, Rp1B or Rp5B');
  await expect(h.listSectors('1e9' as unknown as number)).rejects.toThrow('Liquidity threshold must be Rp500M, Rp1B or Rp5B');
});

it('listSectors passes the level to the worker and caches per level', async () => {
  const h = setup();
  const spy = vi.spyOn(env.worker, 'sectors');
  expect(await h.listSectors(1e9, 'sector')).toMatchObject({ level: 'sector', source: 'provider' });
  await h.listSectors(1e9, 'industry');
  expect(spy.mock.calls).toEqual([[1e9, 'sector'], [1e9, 'industry']]);
  expect(await h.listSectors(1e9, 'industry')).toMatchObject({ level: 'industry' });
  expect(spy).toHaveBeenCalledTimes(2);
});

it('a new classification stamp recomputes sectors without a sync', async () => {
  const h = setup({}, { arthara: { client: fakeClient(), key: null } });
  const spy = vi.spyOn(env.worker, 'sectors');
  await h.listSectors(1e9, 'sector');
  setStamp(env.ax!, CLASSIFICATION_STAMP, 20261116);
  await h.listSectors(1e9, 'sector');
  expect(spy).toHaveBeenCalledTimes(2);
});

it('listSectors refuses an unknown level', async () => {
  const h = setup();
  await expect(h.listSectors(1e9, 'sub_industry' as never)).rejects.toThrow('Level must be sector, subsector or industry');
});

it('the sector level is saved, and an unknown stored level reads as sector', async () => {
  const h = setup();
  expect((await h.getSettings()).sectorLevel).toBe('sector');
  expect((await h.setSectorLevel('industry')).sectorLevel).toBe('industry');
  expect((await h.getSettings()).sectorLevel).toBe('industry');
  setSetting(env.db, KEYS.sectorLevel, 'sub_industry');
  expect((await h.getSettings()).sectorLevel).toBe('sector');
  await expect(h.setSectorLevel('sub_industry' as never)).rejects.toThrow('Level must be sector, subsector or industry');
});

it('the sector threshold is saved, and an unreadable stored value reads as Rp1B', async () => {
  const h = setup();
  expect((await h.getSettings()).sectorMinValue).toBe(1e9);
  expect((await h.setSectorMinValue(5e9)).sectorMinValue).toBe(5e9);
  expect((await h.getSettings()).sectorMinValue).toBe(5e9);
  setSetting(env.db, KEYS.sectorMinValue, 'abc');
  expect((await h.getSettings()).sectorMinValue).toBe(1e9);
  setSetting(env.db, KEYS.sectorMinValue, '2000000000');
  expect((await h.getSettings()).sectorMinValue).toBe(1e9);
  await expect(h.setSectorMinValue(7)).rejects.toThrow('Liquidity threshold must be Rp500M, Rp1B or Rp5B');
});

const liveRegb = (asOf: number, codes = ['REGB']) => replaceLiveBars(env.db, codes.map(code =>
  ({ code, date: 20200525, open: 100, high: 101, low: 99, close: 100, adjClose: 100, volume: 1000, asOf })));

it('getWatchQuotes gives each code with bars its last close, the change on the bar before and a sparkline', async () => {
  const h = setup();
  const bars = getBars(env.db, 'REGB', { adjusted: true });
  const [last, prev] = [bars.at(-1)!, bars.at(-2)!];
  const quotes = await h.getWatchQuotes(['REGB', 'ZZZZ']);
  expect(quotes).toHaveLength(1);    // ZZZZ has no bars
  expect(quotes[0]).toMatchObject({ code: 'REGB', date: last.t, last: last.c, change: last.c - prev.c, live: false });
  expect(quotes[0].spark).toEqual(bars.slice(-20).map(b => b.c));
});

it('getWatchQuotes takes the live bar while it shows, and refuses a malformed list', async () => {
  const h = setup();
  liveRegb(1_590_400_000);
  const [q] = await h.getWatchQuotes(['REGB']);
  expect(q).toMatchObject({ date: 20200525, last: 100, live: true });
  await expect(h.getWatchQuotes(['../x'])).rejects.toThrow('Invalid watchlist');
  await expect(h.getWatchQuotes('REGB' as never)).rejects.toThrow('Invalid watchlist');
});

it('syncNow from the window asks for live bars', async () => {
  const h = setup();
  const spy = vi.spyOn(env.ctrl, 'syncNow').mockResolvedValue({ status: 'ok', message: '' });
  await h.syncNow();
  expect(spy).toHaveBeenCalledWith({ live: true });
});

it('on the free plan syncNow stores live bars too (open core)', async () => {
  const h = setup({ license: FREE });
  const spy = vi.spyOn(env.ctrl, 'syncNow').mockResolvedValue({ status: 'ok', message: '' });
  await h.syncNow();
  expect(spy).toHaveBeenCalledWith({ live: true });
});

it('gives a free user every daily and weekly scanner row', async () => {
  const pro = setup(); await env.ctrl.requestRescan();
  const daily = (await pro.listScanner('D')).rows;
  const weekly = (await pro.listScanner('W')).rows;
  expect(daily.length).toBeGreaterThan(5);                            // so a 5-row preview would have left rows out
  const free = setup({ license: FREE }); await env.ctrl.requestRescan();
  const list = await free.listScanner('D');
  expect(list.rows).toEqual(daily);
  expect(list.hidden).toBe(0);
  const weeklyList = await free.listScanner('W');
  expect(weeklyList.rows).toEqual(weekly);
  expect(weeklyList.hidden).toBe(0);
});

it('scanIntraday checks its arguments and the licence before the controller is asked', async () => {
  const OUT: IntradayScanOutcome = { ended: 'done', scanned: 2, failed: 0, total: 2 };
  const free = setup({ license: FREE });
  const freeScan = vi.spyOn(env.ctrl, 'scanIntraday').mockResolvedValue(OUT);
  await expect(free.scanIntraday('1h', 5e9)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(free.scanIntraday('15m' as never, 5e9)).rejects.toThrow('Invalid scan request');   // the arguments come first
  expect(freeScan).not.toHaveBeenCalled();
  const h = setup();
  const scanIntraday = vi.spyOn(env.ctrl, 'scanIntraday').mockResolvedValue(OUT);
  await expect(h.scanIntraday('15m' as never, 5e9)).rejects.toThrow('Invalid scan request');
  await expect(h.scanIntraday('D' as never, 5e9)).rejects.toThrow('Invalid scan request');
  await expect(h.scanIntraday('1h', Number.NaN)).rejects.toThrow('Invalid scan request');
  await expect(h.scanIntraday('1h', Number.POSITIVE_INFINITY)).rejects.toThrow('Invalid scan request');
  await expect(h.scanIntraday('1h', -1)).rejects.toThrow('Invalid scan request');
  await expect(h.scanIntraday('1h', '5e9' as never)).rejects.toThrow('Invalid scan request');
  expect(scanIntraday).not.toHaveBeenCalled();
  expect(await h.scanIntraday('4h', 5e9)).toEqual(OUT);
  expect(scanIntraday).toHaveBeenCalledWith('4h', 5e9);
  expect(await h.scanIntraday('1h', 0)).toEqual(OUT);                 // 0 is a valid floor (the runner raises it to its own)
  expect(scanIntraday).toHaveBeenLastCalledWith('1h', 0);
});
it('a refusal from the controller reaches the caller of scanIntraday unchanged', async () => {
  const h = setup();
  vi.spyOn(env.ctrl, 'scanIntraday').mockRejectedValue(new Error('Wait for the sync to finish before scanning.'));
  await expect(h.scanIntraday('1h', 5e9)).rejects.toThrow('Wait for the sync to finish before scanning.');
});
it('stopIntradayScan asks the controller on any plan', async () => {
  const free = setup({ license: FREE });
  const stop = vi.spyOn(env.ctrl, 'stopIntradayScan');
  await free.stopIntradayScan();
  expect(stop).toHaveBeenCalledTimes(1);
});
it('listScanner returns an intraday timeframe\'s rows and scan info, for Pro only', async () => {
  const hit = scanSeries(REGB)[0];
  const store = (): void => replaceTimeframePatterns(env.db, '1h', [{ code: 'REGB', startDate: 202611100900, endDate: 202611101100, computedThrough: 202611101100, hit }],
    { at: 1794300000, minAvgValue: 5e9, total: 1, scanned: 1, failed: 0, ended: 'done', engineVersion: cacheVersion(env.ctrl.engineOverrides()) });
  const free = setup({ license: FREE });
  store();
  await expect(free.listScanner('1h')).rejects.toBeInstanceOf(ProRequiredError);
  await expect(free.listScanner('4h')).rejects.toBeInstanceOf(ProRequiredError);
  expect((await free.listScanner('D')).scan).toBeNull();               // a daily list never carries a scan
  const h = setup();
  store();
  const list = await h.listScanner('1h');
  expect(list.rows.map(r => [r.code, r.tf, r.endDate])).toEqual([['REGB', '1h', 202611101100]]);
  expect(list.rows[0]).toMatchObject({ name: 'REGB Tbk', startDate: 202611100900, avgValue20: 106100, hit });   // the daily traded value
  expect(list.scan).toEqual({ at: 1794300000, minAvgValue: 5e9, total: 1, scanned: 1, failed: 0, ended: 'done', current: true });
  expect(list.hidden).toBe(0);
  expect((await h.listScanner('4h')).scan).toBeNull();                 // never scanned
  expect(await h.listScanner('4h')).toEqual({ rows: [], hidden: 0, scan: null });
  expect((await h.listScanner('D')).scan).toBeNull();
  await h.setEngineOverrides({ rsiPeriod: 10 });                       // a new engine version: the stored scan is not current
  const stale = await h.listScanner('1h');
  expect(stale.rows).toEqual([]);
  expect(stale.scan).toMatchObject({ at: 1794300000, current: false });
});
it('a Pro licence without the add-on does not unlock Pro Research', async () => {
  const addons = addonsFake(false);
  // The app's wiring: the status flag and every Pro Research gate read the installed add-on, never the licence alone.
  const h = setup({ license: PRO, addons }, { deps: { license: () => ({ state: 'active', paidUntil: null }), hasProResearch: () => addons.getInstance(ADDON_IDS.proResearch) !== null } });
  await expect(h.listScanner('1h')).rejects.toBeInstanceOf(ProRequiredError);
  expect((await h.getStatus()).proResearch).toBe(false);
});
it('listScanner rejects a timeframe it does not list', async () => {
  const h = setup();
  await expect(h.listScanner('15m' as never)).rejects.toThrow('Invalid scanner request');
  await expect(h.listScanner(undefined as never)).rejects.toThrow('Invalid scanner request');
  const free = setup({ license: FREE });
  await expect(free.listScanner('M' as never)).rejects.toThrow('Invalid scanner request');
});
it('listScanner serves the intraday timeframes on the IDX market only', async () => {
  const h = setup(); seedForeign();
  expect(await h.listScanner('1h', 'IDX')).toEqual(await h.listScanner('1h'));
  for (const tf of ['1h', '4h'] as const) {
    await expect(h.listScanner(tf, 'US')).rejects.toThrow('Invalid scanner request');
    await expect(h.listScanner(tf, 'CC')).rejects.toThrow('Invalid scanner request');
  }
  expect((await h.listScanner('D', 'US')).scan).toBeNull();            // a daily list of another market is unaffected
});

it('on the free plan the screener, the sectors and the CSV export work (open core)', async () => {
  const saveFile = vi.fn(async () => join(tmp, 'x.csv'));
  const h = setup({ license: FREE, dialogs: dialogs({ saveFile }) });
  await expect(h.listScreener()).resolves.toBeDefined();
  await expect(h.listSectors(1e9)).resolves.toBeDefined();
  await h.exportCsv('x', 'a.csv');
  expect(saveFile).toHaveBeenCalledTimes(1);
});

it('on the free plan the backtest stats, signals and summary refuse before reaching the worker', async () => {
  const h = setup({ license: FREE });
  const stats = vi.spyOn(env.worker, 'backtestStats');
  const signals = vi.spyOn(env.worker, 'backtestSignals');
  const summary = vi.spyOn(env.worker, 'backtestSummary');
  const group = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
  await expect(h.getBacktestStats(DEFAULT_BACKTEST_FILTER)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.getBacktestStats({ ...DEFAULT_BACKTEST_FILTER, horizon: 7 } as never)).rejects.toBeInstanceOf(ProRequiredError);   // the licence comes first
  await expect(h.listBacktestSignals(DEFAULT_BACKTEST_FILTER, group)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.listBacktestSignals({ ...DEFAULT_BACKTEST_FILTER, horizon: 7 } as never, group)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.getBacktestSummary()).rejects.toBeInstanceOf(ProRequiredError);
  expect(stats).not.toHaveBeenCalled();
  expect(signals).not.toHaveBeenCalled();
  expect(summary).not.toHaveBeenCalled();
});
it('the backtest calls refuse a malformed filter or group', async () => {
  const h = setup();
  const signals = vi.spyOn(env.worker, 'backtestSignals');
  await expect(h.getBacktestStats({ ...DEFAULT_BACKTEST_FILTER, horizon: 7 } as never)).rejects.toThrow('Invalid backtest filter');
  await expect(h.getBacktestStats(null as never)).rejects.toThrow('Invalid backtest filter');
  await expect(h.listBacktestSignals({ ...DEFAULT_BACKTEST_FILTER, kind: 'level' } as never, { name: 'bull_flag', status: 'breakout', bias: 'bullish' })).rejects.toThrow('Invalid backtest filter');
  await expect(h.listBacktestSignals(DEFAULT_BACKTEST_FILTER, { name: 'support', status: 'breakout', bias: 'bullish' } as never)).rejects.toThrow('Invalid backtest filter');
  expect(signals).not.toHaveBeenCalled();
});
it('the backtest calls pass the parsed arguments and the current version to the worker', async () => {
  const h = setup();
  const version = backtestVersion('2', env.ctrl.engineOverrides());
  const statsResult = { coverage: { built: 0, total: 0, through: null }, stats: [] } as never;
  const signalsResult = { total: 0, shown: 0, rows: [] } as never;
  const summaryResult = { coverage: { built: 0, total: 0, through: null }, records: [] } as never;
  const stats = vi.spyOn(env.worker, 'backtestStats').mockResolvedValue(statsResult);
  const signals = vi.spyOn(env.worker, 'backtestSignals').mockResolvedValue(signalsResult);
  const summary = vi.spyOn(env.worker, 'backtestSummary').mockResolvedValue(summaryResult);
  const filter = { ...DEFAULT_BACKTEST_FILTER, horizon: 10 as const, sector: 'Banks' };
  const group = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
  expect(await h.getBacktestStats({ ...filter, extra: 1 } as never)).toEqual({ ...(statsResult as object), hidden: 0 });
  expect(stats).toHaveBeenCalledWith(version, filter);
  expect(Object.keys(stats.mock.calls[0]![1]).sort()).toEqual(Object.keys(DEFAULT_BACKTEST_FILTER).sort());
  expect(await h.listBacktestSignals(filter, { ...group, extra: 1 } as never)).toBe(signalsResult);
  expect(signals).toHaveBeenCalledWith(version, filter, group);
  expect(Object.keys(signals.mock.calls[0]![2]).sort()).toEqual(['bias', 'name', 'status']);
  expect(await h.getBacktestSummary()).toBe(summaryResult);
  expect(summary).toHaveBeenCalledWith(version);
});

it('the strategy calls refuse a free licence, even with a malformed request, and never reach the worker', async () => {
  const h = setup({ license: FREE });
  const run = vi.spyOn(env.worker, 'backtestStrategy');
  const trades = vi.spyOn(env.worker, 'backtestStrategyTrades');
  const group = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
  await expect(h.runStrategy(DEFAULT_STRATEGY_REQUEST)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.runStrategy({ filter: null, exit: null } as never)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.listStrategyTrades(DEFAULT_STRATEGY_REQUEST, group)).rejects.toBeInstanceOf(ProRequiredError);
  await expect(h.listStrategyTrades(null as never, null as never)).rejects.toBeInstanceOf(ProRequiredError);
  expect(run).not.toHaveBeenCalled();
  expect(trades).not.toHaveBeenCalled();
});
it('the strategy calls refuse a malformed request or group', async () => {
  const h = setup();
  const run = vi.spyOn(env.worker, 'backtestStrategy');
  const trades = vi.spyOn(env.worker, 'backtestStrategyTrades');
  const group = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
  await expect(h.runStrategy({ ...DEFAULT_STRATEGY_REQUEST, exit: { ...DEFAULT_EXIT_RULES, maxHold: 0 } })).rejects.toThrow('Invalid strategy request');
  await expect(h.runStrategy({ ...DEFAULT_STRATEGY_REQUEST, filter: { ...DEFAULT_STRATEGY_REQUEST.filter, kind: 'level' } } as never)).rejects.toThrow('Invalid strategy request');
  await expect(h.runStrategy(null as never)).rejects.toThrow('Invalid strategy request');
  await expect(h.listStrategyTrades({ ...DEFAULT_STRATEGY_REQUEST, exit: { ...DEFAULT_EXIT_RULES, costPct: 1 } }, group)).rejects.toThrow('Invalid strategy request');
  await expect(h.listStrategyTrades(DEFAULT_STRATEGY_REQUEST, { ...group, name: 'support' })).rejects.toThrow('Invalid strategy request');
  expect(run).not.toHaveBeenCalled();
  expect(trades).not.toHaveBeenCalled();
});
it('the strategy calls pass the parsed request, the current version and the tab lane to the worker', async () => {
  const h = setup();
  const version = backtestVersion('2', env.ctrl.engineOverrides());
  const runResult = { coverage: { built: 0, total: 0, through: null }, total: null, rows: [], leftOut: { open: 0, pending: 0, skipped: 0, noLevel: 0, dropped: 0 }, sectors: [] };
  const tradesResult = { total: 0, rows: [] };
  const run = vi.spyOn(env.worker, 'backtestStrategy').mockResolvedValue(runResult);
  const trades = vi.spyOn(env.worker, 'backtestStrategyTrades').mockResolvedValue(tradesResult);
  const request = { filter: { ...DEFAULT_STRATEGY_REQUEST.filter, sector: 'Banks' }, exit: { ...DEFAULT_EXIT_RULES, stop: { type: 'percent' as const, pct: 0.05 }, maxHold: 40 } };
  const group = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
  expect(await h.runStrategy({ filter: { ...request.filter, horizon: 5, extra: 1 }, exit: { ...request.exit, extra: 1 }, extra: 1 } as never)).toBe(runResult);
  expect(run).toHaveBeenCalledWith(version, request, 'tab');
  expect(Object.keys(run.mock.calls[0]![1].filter).sort()).toEqual(Object.keys(DEFAULT_STRATEGY_REQUEST.filter).sort());
  expect(await h.listStrategyTrades(request, { ...group, extra: 1 } as never)).toBe(tradesResult);
  expect(trades).toHaveBeenCalledWith(version, request, group);
  expect(Object.keys(trades.mock.calls[0]![2]).sort()).toEqual(['bias', 'name', 'status']);
  // A superseded request is a null, passed on as it is.
  run.mockResolvedValue(null); trades.mockResolvedValue(null);
  expect(await h.runStrategy(request)).toBeNull();
  expect(await h.listStrategyTrades(request, group)).toBeNull();
});

it('the licence methods pass through to the service', async () => {
  const license = licenseFake(true);
  const h = setup({ license });
  expect(await h.getLicense()).toBe(VIEW);
  expect(await h.activateLicense('IDXC-7KQ2-M9XA-4TRB-H3WD')).toBe(OK);
  expect(license.activate).toHaveBeenCalledWith('IDXC-7KQ2-M9XA-4TRB-H3WD');
  expect(await h.claimLicense('a@b.c', '1e424e8bbc51a33dae6ae2fa76f803f7')).toBe(OK);
  expect(license.claim).toHaveBeenCalledWith('a@b.c', '1e424e8bbc51a33dae6ae2fa76f803f7');
  expect(await h.releaseDevice('IDXC-7KQ2-M9XA-4TRB-H3WD', 'dev-2')).toBe(OK);
  expect(license.release).toHaveBeenCalledWith('IDXC-7KQ2-M9XA-4TRB-H3WD', 'dev-2');
  expect(await h.refreshLicense()).toBe(OK);
  expect(license.refresh).toHaveBeenCalledTimes(1);
  expect(await h.signOutLicense()).toBe(VIEW);
  expect(license.signOut).toHaveBeenCalledTimes(1);
});

it('openLicenseLink opens the page of a known link and rejects anything else', async () => {
  const openExternal = vi.fn(async () => {});
  const h = setup({ dialogs: dialogs({ openExternal }) });
  await h.openLicenseLink('yearly');
  expect(openExternal).toHaveBeenCalledWith(LICENSE_LINKS.yearly);
  await h.openLicenseLink('support');
  expect(openExternal).toHaveBeenLastCalledWith(LICENSE_LINKS.support);
  openExternal.mockClear();
  await expect(h.openLicenseLink('evil' as never)).rejects.toThrow();
  await expect(h.openLicenseLink('constructor' as never)).rejects.toThrow();
  await expect(h.openLicenseLink(null as never)).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
});

it('loadChart reports the live bar it drew', async () => {
  const h = setup();
  liveRegb(1000);
  const p = await h.loadChart({ code: 'REGB', tf: 'D', adjusted: true });
  expect(p.live).toEqual({ date: 20200525, asOf: 1000 });
  expect(p.bars.at(-1)?.t).toBe(20200525);
  expect((await h.loadChart({ code: 'TLKM', tf: 'D', adjusted: true })).live).toBeNull();
});

it('the screener and sectors read as of the live date, and a live refresh recomputes the screener', async () => {
  const h = setup();
  liveRegb(1000, [INDEX_CODE, 'REGB']);
  const spy = vi.spyOn(env.worker, 'screener');
  expect((await h.listScreener()).latestDate).toBe(20200525);
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(1);
  liveRegb(2000, [INDEX_CODE, 'REGB']);
  await h.listScreener();
  expect(spy).toHaveBeenCalledTimes(2);
  expect((await h.listSectors(1e9)).latestDate).toBe(20200525);
});

it('checkForUpdates and installUpdate return what the update service answers', async () => {
  const update = updateFake();
  const h = setup({ update });
  expect(await h.checkForUpdates()).toBe(UPDATE_STATUS);
  expect(await h.installUpdate()).toBe('restarting');
  expect(update.check).toHaveBeenCalledTimes(1);
  expect(update.install).toHaveBeenCalledTimes(1);
});
it('setAutoUpdate passes a boolean through and rejects anything else before it reaches the service', async () => {
  const update = updateFake();
  const h = setup({ update });
  expect(await h.setAutoUpdate(false)).toEqual({ ...UPDATE_STATUS, auto: false });
  expect(update.setAuto).toHaveBeenCalledWith(false);
  update.setAuto.mockClear();
  await expect(h.setAutoUpdate('off' as never)).rejects.toThrow('Auto-update must be on or off');
  await expect(h.setAutoUpdate(undefined as never)).rejects.toThrow('Auto-update must be on or off');
  expect(update.setAuto).not.toHaveBeenCalled();
});

it('getMcp is off and unused on a fresh database, with the snippets', async () => {
  expect(await setup().getMcp()).toEqual({ enabled: false, write: false, lastUsed: null, ...SNIPPETS });
});
it('getMcp reports the stored toggle and the last use in Unix ms', async () => {
  const h = setup({ mcp: mcpFake(new Date('2026-10-28T07:32:00Z')) });
  setSetting(env.db, KEYS.mcpEnabled, 'on');
  expect(await h.getMcp()).toEqual({ enabled: true, write: false, lastUsed: Date.parse('2026-10-28T07:32:00Z'), ...SNIPPETS });
});
it('setMcpEnabled(true) as Pro stores on and opens the host', async () => {
  const mcp = mcpFake();
  const h = setup({ mcp });
  expect(await h.setMcpEnabled(true)).toMatchObject({ enabled: true });
  expect(getSetting(env.db, KEYS.mcpEnabled)).toBe('on');
  expect(mcp.setEnabled.mock.calls).toEqual([[true]]);
});
it('setMcpEnabled(true) works on the free plan (local MCP is open core)', async () => {
  const mcp = mcpFake();
  const h = setup({ license: FREE, mcp });
  expect(await h.setMcpEnabled(true)).toMatchObject({ enabled: true });
  expect(getSetting(env.db, KEYS.mcpEnabled)).toBe('on');
  expect(mcp.setEnabled.mock.calls).toEqual([[true]]);
});
it('setMcpEnabled(false) works on the free plan, so a lapsed licence can still turn it off', async () => {
  const mcp = mcpFake();
  const h = setup({ license: FREE, mcp });
  setSetting(env.db, KEYS.mcpEnabled, 'on');
  expect(await h.setMcpEnabled(false)).toMatchObject({ enabled: false });
  expect(getSetting(env.db, KEYS.mcpEnabled)).toBe('off');
  expect(mcp.setEnabled.mock.calls).toEqual([[false]]);
});
it('setMcpWrite turns changes by agents on and off, apart from access, and takes only a boolean', async () => {
  const h = setup();
  expect(await h.setMcpWrite(true)).toMatchObject({ enabled: false, write: true });
  expect(await h.setMcpWrite(false)).toMatchObject({ write: false });
  await expect(h.setMcpWrite('on' as never)).rejects.toThrow('Changes by AI agents must be on or off');
  expect(await h.getMcp()).toMatchObject({ write: false });
});
it('setMcpEnabled rejects anything but a boolean before it stores or toggles', async () => {
  const mcp = mcpFake();
  const h = setup({ mcp });
  for (const bad of ['on', 1, null, undefined]) await expect(h.setMcpEnabled(bad as never)).rejects.toThrow('AI agent access must be on or off');
  expect(getSetting(env.db, KEYS.mcpEnabled)).toBeNull();
  expect(mcp.setEnabled).not.toHaveBeenCalled();
});

it('foreign flow is off until enabled, and turning it off keeps the data', async () => {
  const h = setup();
  upsertBars(env.db, [{ code: INDEX_CODE, date: 20261009, open: 7000, high: 7010, low: 6990, close: 7000, adjClose: 7000, volume: 0, suspect: false }]);
  expect((await h.getSettings()).flow.enabled).toBe(false);
  expect((await h.enableForeignFlow()).flow.enabled).toBe(true);
  storeFlowDay(env.db, 20261009, [{ code: 'BBCA', buy: 1, sell: 0, avgPrice: 1 }], '2026-10-09T11:00:00.000Z');
  expect((await h.disableForeignFlow()).flow).toMatchObject({ enabled: false, stored: 1 });
});
it('switching foreign flow on or off pushes the status, so an open chart and Settings see it at once', async () => {
  const h = setup();
  env.statuses.length = 0;
  await h.enableForeignFlow();
  expect(env.statuses.map(s => s.flow.enabled)).toEqual([true]);
  await h.disableForeignFlow();
  expect(env.statuses.map(s => s.flow.enabled)).toEqual([true, false]);
});

// ---- Arthara: settings, key and a stock's broker summary ----
const INVESTOR: ArtharaAccount = {
  plan: 'Investor (1 month)', batchMax: 3, historyYears: 3, market: { limit: 7500, remaining: 7000 },
  financials: { limit: 500, remaining: 500 }, macro: { limit: 500, remaining: 500 }, resetsAt: '2026-12-16T08:58:32Z',
};
/** Handlers over an environment with the Arthara database and no key, whose `usage()` answers `usage`. */
const artharaSetup = (usage: () => Promise<ArtharaAccount> = async () => INVESTOR) =>
  setup({}, { arthara: { client: fakeClient({ usage }), key: null } });
/** Handlers over an Arthara environment whose controller answers `ensureBrokers` with `ensure`. */
function withEnsure(ensure: (code: string) => ReturnType<typeof env.ctrl.ensureBrokers>, key: string | null = 'ak_live_abc1b2') {
  setup({}, { arthara: { client: fakeClient(), key } });
  return createHandlers({
    db: env.db, ax: env.ax, ctrl: { ...env.ctrl, ensureBrokers: ensure }, worker: env.worker, dialogs: dialogs(), safe: fakeSafe, appVersion: '0.1.0',
    log: env.deps.log,
    noticesFile: NOTICES, now: () => NOW, restart: () => {}, license: PRO, addon: addonFake(), update: updateFake(), mcp: mcpFake(),
  });
}
const REQ = { code: 'REGB', window: 5, desk: 'all' } as const;

it('reports the fundamentals view, null without the Arthara dependency', async () => {
  expect((await setup().getSettings()).fundamentals).toBeNull();
  const h = artharaSetup(async () => ({ ...INVESTOR, batchMax: 1 }));
  expect(artharaUniverse(env.db, 0).codes).toEqual(['REGB', 'TLKM']);
  // Before the account is read, a request carries ARTHARA_BATCH (3) stocks: both in one.
  expect((await h.getSettings()).fundamentals).toEqual({ source: 'prices', perRefresh: 1, dueCalls: 1, monthly: 2, toReset: null, stored: 0, lastAttempt: null });
  // The account allows one a request: two requests a refresh. It resets on 16 Dec: from 12 Oct, five reads of each stock, ten requests.
  expect((await h.saveArtharaKey('ak_live_abc1b2')).fundamentals).toEqual({ source: 'prices', perRefresh: 2, dueCalls: 2, monthly: 4, toReset: 10, stored: 0, lastAttempt: null });
  env.ax!.close();
  expect((await h.getSettings()).fundamentals).toBeNull();                   // Settings still load
});
it('expires the snapshot when the source goes back to prices', async () => {
  const client = fakeClient();
  const asked = vi.fn(client.fundamentals);
  client.fundamentals = asked;
  const h = setup({}, { arthara: { client } });
  setSnapshotInfo(env.db, { date: 20261012, count: 3, error: null });
  expect((await h.setFundamentalsSource('arthara')).fundamentals?.source).toBe('arthara');
  expect(getSnapshotInfo(env.db)).toEqual({ date: 20261012, count: 3, error: null });   // nothing expires and nothing starts
  await env.ctrl.whenIdle();
  expect(asked).not.toHaveBeenCalled();
  expect((await h.setFundamentalsSource('prices')).fundamentals?.source).toBe('prices');
  expect(getSnapshotInfo(env.db)).toEqual({ date: 0, count: 3, error: null });          // the next sync takes the price provider's
  setSnapshotInfo(env.db, { date: 20261012, count: 3, error: null });
  await h.setFundamentalsSource('prices');                                                // no change: nothing to expire
  expect(getSnapshotInfo(env.db)?.date).toBe(20261012);
});
it('refuses a source it does not know', async () => {
  const h = artharaSetup();
  for (const bad of ['eodhd', 'Arthara', '', null, 1]) {
    await expect(h.setFundamentalsSource(bad as never)).rejects.toThrow('Fundamentals come from the price provider or Arthara.');
  }
  expect((await h.getSettings()).fundamentals?.source).toBe('prices');
  await expect(setup().setFundamentalsSource('arthara')).rejects.toThrow('Arthara is not available in this app.');
});

it('the settings carry no Arthara view without the Arthara dependency', async () => {
  expect((await setup().getSettings()).arthara).toBeNull();
});
it('Settings still load when the Arthara database cannot be read, and the failure is logged once', async () => {
  const h = artharaSetup();
  env.ax!.close();
  const v = await h.getSettings();
  expect(v.arthara).toBeNull();
  expect(v.provider).toBe('eodhd');
  await h.getSettings();
  expect(env.logs.filter(l => l.startsWith('warn could not read the Arthara settings'))).toHaveLength(1);
});
it('saving a key stores it, agrees and reads the account', async () => {
  const h = artharaSetup();
  expect((await h.getSettings()).arthara).toMatchObject({ hasKey: false, noticeAccepted: false, account: null });
  const v = await h.saveArtharaKey('ak_live_abc1b2');
  expect(v.arthara).toMatchObject({ hasKey: true, keyMask: '••••••••c1b2', noticeAccepted: true });
  expect(v.arthara?.account?.plan).toBe('Investor (1 month)');
  expect((await h.getSettings()).arthara?.account?.plan).toBe('Investor (1 month)');
  expect(JSON.stringify(v)).not.toContain('ak_live_abc1b2');
});
it('saving a bad key rejects and stores nothing', async () => {
  const h = artharaSetup();
  await expect(h.saveArtharaKey('ak live')).rejects.toThrow('The API key holds a space or a control character.');
  await expect(h.saveArtharaKey('   ')).rejects.toThrow();
  expect((await h.getSettings()).arthara).toMatchObject({ hasKey: false, noticeAccepted: false });
});
it('a key whose account cannot be read stays stored; refreshing rejects with the message and keeps the account', async () => {
  let fail = true;
  const h = artharaSetup(async () => { if (fail) throw new Error('Arthara says the key is not valid.'); return INVESTOR; });
  const v = await h.saveArtharaKey('ak_live_abc1b2');
  expect(v.arthara).toMatchObject({ hasKey: true, noticeAccepted: true, account: null });
  await expect(h.refreshArtharaAccount()).rejects.toThrow('Arthara says the key is not valid.');
  fail = false;
  expect((await h.refreshArtharaAccount()).arthara?.account).toEqual(INVESTOR);
  fail = true;
  await expect(h.refreshArtharaAccount()).rejects.toThrow('Arthara says the key is not valid.');
  expect((await h.getSettings()).arthara?.account).toEqual(INVESTOR);
});
it('saving a key makes the controller forget its client and pushes the status', async () => {
  const h = artharaSetup();
  expect(env.ctrl.artharaClient()).toBeNull();
  env.statuses.length = 0;
  await h.saveArtharaKey('ak_live_abc1b2');
  expect(env.ctrl.artharaClient()).not.toBeNull();
  expect(env.statuses.length).toBeGreaterThan(0);
});
it('clearing the key keeps the stored rows and forgets the account', async () => {
  const h = artharaSetup();
  await h.saveArtharaKey('ak_live_abc1b2');
  storeBrokerPage(env.ax!, [brokerRow('REGB', 20200522)], [{ code: 'REGB', first: 20200522, through: 20200522 }]);
  const v = await h.clearArtharaKey();
  expect(v.arthara).toMatchObject({ hasKey: false, keyMask: null, account: null, brokers: { stocks: 1 } });
  expect(env.ctrl.artharaClient()).toBeNull();
  expect(env.ax!.prepare('SELECT count(*) FROM broker_rows').pluck().get()).toBe(1);
});
it('refreshing the account without a key rejects', async () => {
  await expect(artharaSetup().refreshArtharaAccount()).rejects.toThrow();
});
it('a settings change is validated and pushed', async () => {
  const h = artharaSetup();
  env.statuses.length = 0;
  await expect(h.setArtharaSettings({ reserve: -1 })).rejects.toThrow('The reserve is a whole number of requests');
  expect(env.statuses).toHaveLength(0);
  const v = await h.setArtharaSettings({ brokersMode: 'weekly' });
  expect(v.arthara?.settings).toMatchObject({ brokersMode: 'weekly', reserve: 500 });
  expect(env.statuses).toHaveLength(1);
});
it('changing the flow mode raises the flow version once, so an open chart reloads; the same mode or another field does not', async () => {
  const h = artharaSetup();
  const version = () => env.ctrl.status().arthara.flowVersion;
  expect(version()).toBe(0);
  env.statuses.length = 0;
  await h.setArtharaSettings({ flowMode: 'off' });
  expect(version()).toBe(1);
  expect(env.statuses.map(s => s.arthara.flowVersion)).toEqual([1]);   // pushed once, carrying the new version
  await h.setArtharaSettings({ flowMode: 'off' });
  await h.setArtharaSettings({ brokersMode: 'weekly', reserve: 300 });
  expect(version()).toBe(1);
  await h.setArtharaSettings({ flowMode: 'daily', reserve: 200 });
  expect(version()).toBe(2);
});
it('a settings change keeps the shared client: only a key change makes a new one', async () => {
  const ax = openArtharaDb(':memory:');
  try {
    const h = setup({ ax }, { deps: { arthara: { ax, makeClient: () => fakeClient() } } });
    await h.saveArtharaKey('ak_live_abc1b2');
    const client = env.ctrl.artharaClient();
    expect(client).not.toBeNull();
    await h.setArtharaSettings({ brokersMode: 'daily', reserve: 300 });
    expect(env.ctrl.artharaClient()).toBe(client);
    await h.saveArtharaKey('ak_live_abc1b3');
    expect(env.ctrl.artharaClient()).not.toBe(client);
  } finally {
    await env.ctrl.whenIdle();
    ax.close();
  }
});
it('a broker summary request is validated', async () => {
  const h = artharaSetup();
  for (const bad of [{ ...REQ, window: 7 }, { ...REQ, desk: 'x' }, { ...REQ, code: 'not a code' }, null, { code: 'REGB' }]) {
    await expect(h.getBrokerSummary(bad as never)).rejects.toThrow('Invalid broker summary request');
  }
});
it('a broker summary answers noKey without a ready key', async () => {
  expect(await withEnsure(async () => ({ state: 'fresh' }), null).getBrokerSummary(REQ)).toEqual({ state: 'noKey', notice: null });
  expect(await setup().getBrokerSummary(REQ)).toEqual({ state: 'noKey', notice: null });
});
it('a broker summary answers off in mode off, without bringing the stock up to date', async () => {
  const ensure = vi.fn(async () => ({ state: 'fresh' as const }));
  const h = withEnsure(ensure);
  writeArtharaSettings(env.db, { brokersMode: 'off' });
  expect(await h.getBrokerSummary(REQ)).toEqual({ state: 'off', notice: null });
  expect(ensure).not.toHaveBeenCalled();
});
it('a broker summary answers notIdx for a US code, a crypto pair and the index, without bringing anything up to date', async () => {
  const ensure = vi.fn(async () => ({ state: 'fresh' as const }));
  const h = withEnsure(ensure);
  for (const code of ['AAPL.US', 'BTC-USD.CC', INDEX_CODE]) expect(await h.getBrokerSummary({ ...REQ, code })).toEqual({ state: 'notIdx', notice: null });
  expect(ensure).not.toHaveBeenCalled();
});
it('a broker summary answers empty when the stock has no rows', async () => {
  const ensure = vi.fn(async () => ({ state: 'fresh' as const }));
  expect(await withEnsure(ensure).getBrokerSummary(REQ)).toEqual({ state: 'empty', notice: null });
  expect(ensure).toHaveBeenCalledWith('REGB');
});
it('a broker summary answers ok with the stored summary', async () => {
  const h = withEnsure(async () => ({ state: 'updated' }));
  const [date] = newestSessions(env.db, 1);
  storeBrokerPage(env.ax!, [brokerRow('REGB', date)], [{ code: 'REGB', first: date, through: date }]);
  const p = await h.getBrokerSummary(REQ);
  expect(p).toMatchObject({ state: 'ok', notice: null, summary: { through: date, sessions: 1 } });
  if (p.state === 'ok') expect(p.summary.buyers[0]).toMatchObject({ broker: 'YP', net: 5000 });
});
it("carries on-demand's notice with the stored summary", async () => {
  const h = withEnsure(async () => ({ state: 'notice', text: 'Arthara is out of requests this month.' }));
  expect(await h.getBrokerSummary(REQ)).toEqual({ state: 'empty', notice: 'Arthara is out of requests this month.' });
  const [date] = newestSessions(env.db, 1);
  storeBrokerPage(env.ax!, [brokerRow('REGB', date)], [{ code: 'REGB', first: date, through: date }]);
  expect(await h.getBrokerSummary(REQ)).toMatchObject({ state: 'ok', notice: 'Arthara is out of requests this month.' });
});

/** REGB and TLKM with broker rows over `dates` (the newest 20 sessions unless given): YP buys REGB from ZP and sells TLKM to AK, Rp1B a session. */
function seedRotation(dates: number[] = newestSessions(env.db, 20)): number[] {
  const rows = (code: string, buyer: string, seller: string) => dates.flatMap(date => [
    { ...brokerRow(code, date, buyer), buyVal: 1e9, sellVal: 0 }, { ...brokerRow(code, date, seller), buyVal: 0, sellVal: 1e9 },
  ]);
  for (const [code, buyer, seller] of [['REGB', 'YP', 'ZP'], ['TLKM', 'AK', 'YP']]) {
    storeBrokerPage(env.ax!, rows(code, buyer, seller), [{ code, first: dates[0], through: dates[dates.length - 1] }]);
  }
  return dates;
}
const rotationHandlers = () => withEnsure(async () => ({ state: 'fresh' }));

it('the broker rotation works on the free plan (open core)', async () => {
  setup({}, { arthara: { client: fakeClient() } });
  const free = createHandlers({
    db: env.db, ax: env.ax, ctrl: env.ctrl, worker: env.worker, dialogs: dialogs(), safe: fakeSafe, appVersion: '0.1.0', log: env.deps.log,
    noticesFile: NOTICES, now: () => NOW, restart: () => {}, license: FREE, addon: addonFake(), update: updateFake(), mcp: mcpFake(),
  });
  await expect(free.getBrokerRotation()).resolves.not.toBeInstanceOf(ProRequiredError);
  await expect(free.getRotationStock('REGB')).resolves.toBeDefined();
  await expect(free.getRotationBroker('YP')).resolves.toBeDefined();
});
it('the broker rotation answers noKey, off and empty without a computation to show', async () => {
  expect(await setup().getBrokerRotation()).toEqual({ state: 'noKey' });
  expect(await withEnsure(async () => ({ state: 'fresh' }), null).getBrokerRotation()).toEqual({ state: 'noKey' });
  const h = rotationHandlers();
  const spy = vi.spyOn(env.worker, 'rotation');
  expect(await h.getBrokerRotation()).toEqual({ state: 'empty' });
  expect(await h.getRotationStock('REGB')).toEqual({ state: 'empty' });
  expect(await h.getRotationBroker('YP')).toEqual({ state: 'empty' });
  writeArtharaSettings(env.db, { brokersMode: 'off' });
  spy.mockClear();
  expect(await h.getBrokerRotation()).toEqual({ state: 'off' });
  expect(spy).not.toHaveBeenCalled();
});
it('the broker rotation lists the stocks read and every broker with rows', async () => {
  const h = rotationHandlers();
  const dates = seedRotation();
  const p = await h.getBrokerRotation();
  expect(p).toMatchObject({ state: 'ok', asOf: dates[19], windows: { recent: dates.slice(15), base: dates.slice(0, 15), timing: dates.slice(10) }, skipped: 0 });
  if (p.state !== 'ok') return;
  expect(p.stocks.map(s => s.code)).toEqual(['REGB', 'TLKM']);
  expect(p.stocks[0]).toMatchObject({ name: 'REGB Tbk', turnover5: 5e9, buyers: [{ broker: 'YP', net: 5e9 }], sellers: [{ broker: 'ZP', net: -5e9 }], nBuy: 1, nSell: 1 });
  expect('buy' in p.stocks[0]).toBe(false);
  expect(p.brokers.map(b => [b.broker, b.gross5, b.net5])).toEqual([['YP', 10e9, 0], ['AK', 5e9, 5e9], ['ZP', 5e9, -5e9]]);
  expect(p.brokers[0]).toMatchObject({ name: 'YP', topBuys: [{ code: 'REGB', net: 5e9 }], topSells: [{ code: 'TLKM', net: -5e9 }] });
});
it('a rotation stock names its sellers and buyers and where each of them moved', async () => {
  const h = rotationHandlers();
  seedRotation();
  const p = await h.getRotationStock('TLKM');
  expect(p).toMatchObject({ state: 'ok', stock: { code: 'TLKM', nBuy: 1, nSell: 1 }, names: { YP: 'YP', AK: 'AK' } });
  if (p.state !== 'ok') return;
  expect(p.stock.sell.map(f => [f.broker, f.net5, f.net15])).toEqual([['YP', -5e9, -15e9]]);
  expect(p.stock.buy.map(f => f.broker)).toEqual(['AK']);
  // YP sold TLKM and bought REGB; TLKM itself is not listed among its moves.
  expect(p.moves).toEqual({ YP: { buys: [{ code: 'REGB', net: 5e9 }], sells: [] }, AK: { buys: [], sells: [] } });
  expect(await h.getRotationStock('BBCA')).toEqual({ state: 'unknown' });
  for (const bad of ['not a code', '', 7, null]) await expect(h.getRotationStock(bad as never)).rejects.toThrow('Invalid code');
});
it('a rotation broker carries its report and the market row of each stock it names', async () => {
  const h = rotationHandlers();
  seedRotation();
  const p = await h.getRotationBroker('YP');
  expect(p).toMatchObject({ state: 'ok', name: 'YP', report: { broker: 'YP', gross5: 10e9, net5: 0 } });
  if (p.state !== 'ok') return;
  expect(p.report.entries.map(e => [e.code, e.tag])).toEqual([['REGB', 'adding']]);
  expect(Object.keys(p.stocks).sort()).toEqual(['REGB', 'TLKM']);
  expect(p.names).toEqual({ YP: 'YP', ZP: 'ZP', AK: 'AK' });
  expect(await h.getRotationBroker('QQ')).toEqual({ state: 'unknown' });
  for (const bad of ['yp', 'TOOLONG', '', 7, null]) await expect(h.getRotationBroker(bad as never)).rejects.toThrow('Invalid broker');
});
it('the broker rotation computes once per data and broker coverage, shares it between calls and retries after a failure', async () => {
  const h = rotationHandlers();
  const dates = seedRotation(newestSessions(env.db, 20).slice(0, 19));
  const spy = vi.spyOn(env.worker, 'rotation');
  await Promise.all([h.getBrokerRotation(), h.getRotationStock('REGB'), h.getRotationBroker('YP')]);
  await h.getBrokerRotation();
  expect(spy).toHaveBeenCalledTimes(1);
  // A stored session widens the coverage: the next call computes again.
  const [newest] = newestSessions(env.db, 1);
  expect(newest).toBeGreaterThan(dates[dates.length - 1]);
  for (const code of ['REGB', 'TLKM']) storeBrokerPage(env.ax!, [brokerRow(code, newest)], [{ code, first: newest, through: newest }]);
  expect(await h.getBrokerRotation()).toMatchObject({ state: 'ok', asOf: newest });
  expect(spy).toHaveBeenCalledTimes(2);
  spy.mockRejectedValueOnce(new Error('worker died'));
  storeBrokerPage(env.ax!, [], [{ code: 'REGB', first: dates[0] - 1, through: newest }]);
  await expect(h.getBrokerRotation()).rejects.toThrow('worker died');
  await expect(h.getBrokerRotation()).resolves.toMatchObject({ state: 'ok' });
  expect(spy).toHaveBeenCalledTimes(4);
});

it('ensureForeignFlow validates the code and never rejects for an Arthara failure', async () => {
  const ensure = vi.fn(async () => ({ state: 'notice' as const, text: 'Arthara is out of requests this month.' }));
  setup({}, { arthara: { client: fakeClient(), key: 'ak_live_abc1b2' } });
  const h = createHandlers({
    db: env.db, ax: env.ax, ctrl: { ...env.ctrl, ensureFlow: ensure }, worker: env.worker, dialogs: dialogs(), safe: fakeSafe, appVersion: '0.1.0',
    log: env.deps.log, noticesFile: NOTICES, now: () => NOW, restart: () => {}, license: PRO, addon: addonFake(), update: updateFake(), mcp: mcpFake(),
  });
  for (const bad of ['not a code', '', 7, null, undefined]) await expect(h.ensureForeignFlow(bad as never)).rejects.toThrow('Invalid code');
  expect(ensure).not.toHaveBeenCalled();
  await expect(h.ensureForeignFlow('REGB')).resolves.toBeUndefined();
  expect(ensure).toHaveBeenCalledWith('REGB');
});
it('ensureForeignFlow resolves when there is no key and no Arthara database', async () => {
  await expect(setup().ensureForeignFlow('REGB')).resolves.toBeUndefined();
  await expect(artharaSetup().ensureForeignFlow('REGB')).resolves.toBeUndefined();
});
/** An Arthara database every read of which throws, and a log whose warnings are counted. */
function brokenArthara() {
  const ax = openArtharaDb(':memory:');
  ax.close();
  const warn = vi.fn();
  return { ax, log: { info: () => {}, warn, error: () => {} } satisfies Log, warn };
}
it('loadChart answers with the idx.co.id flow alone when arthara.sqlite cannot be read, and warns once', async () => {
  const broken = brokenArthara();
  const h = setup({ ax: broken.ax, log: broken.log });
  enableFlow(env.db);
  const [newest] = newestIndexDates(env.db, 1);
  storeFlowDay(env.db, newest, [{ code: 'REGB', buy: 2, sell: 1, avgPrice: 100 }], '2026-10-12T11:00:00.000Z');
  for (const tf of ['D', 'W'] as const) {
    const p = await h.loadChart({ code: 'REGB', tf, adjusted: false });
    expect(p.flow).toEqual(chartFlow(env.db, null, 'REGB', tf, p.bars));
    expect(p.flow).toMatchObject({ state: 'ok', points: [{ net: 100, est: true }] });
  }
  expect(broken.warn).toHaveBeenCalledTimes(1);
});
it('listScreener answers its rows without broker metrics when arthara.sqlite cannot be read', async () => {
  const broken = brokenArthara();
  const h = setup({ ax: broken.ax, log: broken.log });
  const p = await h.listScreener();
  expect(p.rows.map(r => r.code)).toEqual(['REGB', 'TLKM']);
  for (const r of p.rows) expect(BROKER_KEYS.map(k => r.metrics[k])).toEqual([null, null, null, null]);
  expect(p.brokers).toEqual({ enabled: false, through: null, stale: 2 });
  expect(p.flow).toEqual(screenerFlow(env.db, null));
  await h.listScreener();
  expect(broken.warn).toHaveBeenCalledTimes(1);
});
it('loadChart makes no Arthara call', async () => {
  const client = fakeClient();
  const h = setup({}, { arthara: { client, key: 'ak_live_abc1b2' } });
  const [newest] = newestSessions(env.db, 1);
  storeFlowPage(env.ax!, [], [{ code: 'REGB', first: newest, through: newest }]);   // Arthara counts only with coverage stored
  const p = await h.loadChart({ code: 'REGB', tf: 'D', adjusted: false });
  expect(p.flow).toMatchObject({ state: 'ok' });
  await h.loadChart({ code: 'REGB', tf: 'W', adjusted: false });
  await env.ctrl.whenIdle();
  expect(client.eodCalls).toBe(0);
  expect(client.flowCalls).toEqual([]);
  expect(client.calls).toBe(0);
});

it('the add-on views refresh and activate through the service', async () => {
  const addon = addonFake();
  const h = setup({ addon });
  expect(await h.getArtharaAddon()).toBe(ADDON_VIEW);
  expect(addon.refresh).toHaveBeenCalledTimes(1);
  expect(await h.activateArtharaAddon()).toBe(ADDON_VIEW);
  expect(addon.activate).toHaveBeenCalledTimes(1);
});
it('activateArtharaAddon without a sign-in answers licence_required without a relay call', async () => {
  const relay = { link: vi.fn(), status: vi.fn(), get: vi.fn() };
  const opened: string[] = [];
  const addon = createAddonStatus({
    relay, canLink: () => false, enabled: () => true, now: () => 0, setTimer: setTimeout, openExternal: u => { opened.push(u); }, onChange: () => {},
  });
  const h = setup({ license: FREE, addon });
  expect((await h.activateArtharaAddon()).state).toBe('licence_required');
  expect(relay.link).not.toHaveBeenCalled();
  expect(relay.status).not.toHaveBeenCalled();
  expect(opened).toEqual([]);
});
it('paper requests are dated by the live quote when one streams, and every stored change reaches the watch', async () => {
  let changes = 0;
  const h = setup({ paperWatch: { changed: () => { changes++; }, seenAt: c => (c === 'BUAT' ? 202612150920 : undefined) } });
  const order = { side: 'buy', orderType: 'market', qty: 100, price: 148, currentPrice: 148, barTime: 202612150905 } as const;
  const placed = await h.paperPlaceOrder({ ...order, code: 'BUAT', seenAt: 202612150908 });
  expect(placed.state.positions[0].lastEvalBarTime).toBe(202612150920);
  const other = await h.paperPlaceOrder({ ...order, code: 'TLKM', seenAt: 202612150908 });
  expect(other.state.positions.find(p => p.code === 'TLKM')?.lastEvalBarTime).toBe(202612150908);
  await h.paperUpdateBrackets({ code: 'BUAT', sl: 146, tp: null });
  // New IDR books start strict cash T+2; same-day exits need the visible day-trade toggle.
  await expect(h.paperClosePosition({ code: 'BUAT', price: 148, barTime: 202612150920 })).rejects.toThrow(/settled\/sellable/i);
  await h.paperUpdateBookSettings({ currency: 'IDR', dayTrade: true });
  await h.paperClosePosition({ code: 'BUAT', price: 148, barTime: 202612150920 });
  const queued = await h.paperPlaceOrder({ ...order, code: 'BUAT', orderType: 'limit', price: 140 });
  const moved = await h.paperModifyOrder({ id: queued.state.orders[0].id, price: 141 });
  expect(moved.state.orders[0].lastEvalBarTime).toBe(202612150920);
  await h.paperCancelOrder(queued.state.orders[0].id);
  const reset = await h.paperResetAccount({ currency: 'IDR', feePreset: 'idx-component', dayTrade: false });
  expect(reset.books?.IDR.feeSchedule.id).toBe('idx-component');
  expect(reset.books?.IDR.settlementPolicy).toBe('cash-t2');
  expect(reset.archivedCounts?.IDR).toBe(1);
  expect(changes).toBe(9);
});

it('paper trade journal updates persist through IPC and validate tags/note bounds', async () => {
  let changes = 0;
  const h = setup({ paperWatch: { changed: () => { changes++; }, seenAt: () => undefined } });
  await h.paperPlaceOrder({ code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102 });
  await h.paperClosePosition({ code: 'BBCA', price: 9300, barTime: 20261105 });
  const snap = await h.paperGetState();
  const id = snap.state.trades[0].id;
  const before = changes;
  const updated = await h.paperUpdateTradeJournal(id, { tags: ['Breakout', 'FOMO'], note: 'good entry' });
  expect(updated.state.trades[0]).toMatchObject({ id, tags: ['Breakout', 'FOMO'], note: 'good entry' });
  expect(changes).toBe(before + 1);
  await expect(h.paperUpdateTradeJournal(id, { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).rejects.toThrow(/tag/i);
  await expect(h.paperUpdateTradeJournal(id, { tags: ['x'.repeat(41)] })).rejects.toThrow(/tag/i);
  await expect(h.paperUpdateTradeJournal(id, { note: 'x'.repeat(501) })).rejects.toThrow(/note/i);
  await expect(h.paperUpdateTradeJournal('', { note: 'x' })).rejects.toThrow(/id/i);
});

it('replay session CRUD is exposed over IPC with payload validation', async () => {
  const h = setup();
  const snap = await h.paperGetState();
  const rec: ReplaySessionRecord = {
    id: 'sess-1', name: 'BBCA D · 2026-11-02', code: 'BBCA', tf: 'D', adjusted: true,
    startTime: 20261101, cutTime: 20261102, barsPlayed: 1, hidePatterns: false, hideSymbol: false,
    idxLongOnly: true, respectLimits: true, state: snap.state,
    equityCurve: [{ t: 20261101, equity: 100_000_000, retPct: 0, ddPct: 0, bhPct: 0 }],
    createdAt: 1000, updatedAt: 2000,
  };
  await h.paperSaveReplaySession(rec);
  expect(await h.paperLoadReplaySession('sess-1')).toMatchObject({ id: 'sess-1', name: rec.name, code: 'BBCA', tf: 'D' });
  expect(await h.paperListReplaySessions('BBCA')).toMatchObject([{ id: 'sess-1', barsPlayed: 1, currency: 'IDR' }]);
  expect(await h.paperListReplaySessions()).toHaveLength(1);
  await h.paperDeleteReplaySession('sess-1');
  expect(await h.paperLoadReplaySession('sess-1')).toBeNull();

  await expect(h.paperSaveReplaySession({ ...rec, id: '' })).rejects.toThrow(/id/i);
  await expect(h.paperSaveReplaySession({ ...rec, name: '' })).rejects.toThrow(/name/i);
  await expect(h.paperSaveReplaySession({ ...rec, code: 'not a code' })).rejects.toThrow(/code/i);
  await expect(h.paperSaveReplaySession({ ...rec, tf: 'M' as never })).rejects.toThrow(/timeframe/i);
  await expect(h.paperLoadReplaySession('')).rejects.toThrow(/id/i);
  await expect(h.paperDeleteReplaySession('')).rejects.toThrow(/id/i);
});

it('scanReplayBars forwards zero-lookahead bars to the worker chart lane and validates input', async () => {
  const h = setup();
  const hits = [{ kind: 'classic' as const, name: 'double_bottom', bias: 'bullish' as const, status: 'confirmed' as const, startIdx: 0, endIdx: 2, points: [], score: 0.9 }];
  const chart = vi.spyOn(env.worker, 'chart').mockResolvedValue({ hits, detectorErrors: [] });
  const bars = [
    { t: 20261101, o: 9000, h: 9100, l: 8900, c: 9050, v: 1000 },
    { t: 20261102, o: 9050, h: 9200, l: 9000, c: 9150, v: 1200 },
  ];
  expect(await h.scanReplayBars(bars)).toEqual(hits);
  expect(chart).toHaveBeenCalledWith(bars, env.ctrl.engineOverrides(), 'replay');
  await expect(h.scanReplayBars('nope' as never)).rejects.toThrow(/bars/i);
  await expect(h.scanReplayBars([{ t: 1, o: 1, h: 1, l: 1, c: 1, v: 1 }] as never)).rejects.toThrow(/bar/i);
});

it('setLiveFocus hands the chart focus to the add-on stream, with a bad timeframe read as daily and bad codes as none', async () => {
  const focus: unknown[] = [];
  const h = setup({ setLiveFocus: f => { focus.push(f); } });
  await h.setLiveFocus({ code: 'BBCA', tf: '4h', bookCode: null });
  await h.setLiveFocus({ code: 7, tf: 'nonsense', bookCode: 'BBRI' } as never);
  await h.setLiveFocus(null as never);
  expect(focus).toEqual([
    { code: 'BBCA', tf: '4h', bookCode: null },
    { code: null, tf: 'D', bookCode: 'BBRI' },
    { code: null, tf: 'D', bookCode: null },
  ]);
  // Without a stream the call is a no-op.
  await expect(setup().setLiveFocus({ code: 'BBCA', tf: 'D', bookCode: null })).resolves.toBeUndefined();
});

it('add-on auto-update defaults to on and round-trips the setting', async () => {
  const h = setup();
  expect(await h.getAddonAutoUpdate()).toBe(true);
  expect(await h.setAddonAutoUpdate(false)).toBe(false);
  expect(getSetting(env.db, KEYS.addonAutoUpdate)).toBe('off');
  expect(await h.getAddonAutoUpdate()).toBe(false);
  expect(await h.setAddonAutoUpdate(true)).toBe(true);
  expect(getSetting(env.db, KEYS.addonAutoUpdate)).toBe('on');
  expect(await h.getAddonAutoUpdate()).toBe(true);
  // A hand-edited row is not a switch: anything besides 'off' reads as on.
  setSetting(env.db, KEYS.addonAutoUpdate, 'yes');
  expect(await h.getAddonAutoUpdate()).toBe(true);
  await expect(h.setAddonAutoUpdate('off' as never)).rejects.toThrow('Auto-update must be on or off');
});
it('a saved watchlist reaches the order book watch, whose readings the window can ask for', async () => {
  const seen: string[][] = [];
  const reading = { code: 'BUAT', pressure: -42, minutes: [] };
  const h: ReturnType<typeof setup> = setup({ bookWatch: { changed: () => { void h.getSettings().then(s => { seen.push(s.watchlist); }); }, readings: () => [reading] } });
  await h.setWatchlist(['buat', 'TLKM']);
  await h.getSettings();
  expect(seen).toEqual([['BUAT', 'TLKM']]);
  expect(await h.getBookReadings()).toEqual([reading]);
});

it('journal handlers list paper books, load IDR analytics and persist a trade review', async () => {
  const h = setup();
  const books = await h.journalGetBooks();
  expect(books).toHaveLength(2);
  const idr = books.find(b => b.currency === 'IDR')!;
  const usd = books.find(b => b.currency === 'USD')!;
  expect(idr).toMatchObject({ kind: 'paper', currency: 'IDR', status: 'active', tradeCount: 0, openCount: 0 });
  expect(usd).toMatchObject({ kind: 'paper', currency: 'USD', status: 'active', tradeCount: 0, openCount: 0 });
  expect(idr.id).not.toBe(usd.id);

  const empty = await h.journalGetBook({ bookId: idr.id });
  expect(empty.asOfDate).toBe(20261012);
  expect(empty.book).toEqual(idr);
  expect(empty.analytics.timeframe).toBe('all');
  expect(empty.analytics.trades).toEqual([]);
  expect(empty.analytics.kpi.equity).toBe(100_000_000);
  const ytd = await h.journalGetBook({ bookId: usd.id, timeframe: 'ytd' });
  expect(ytd.book.currency).toBe('USD');
  expect(ytd.analytics.timeframe).toBe('ytd');
  expect(ytd.analytics.fromDate).toBe(20260101);
  expect(ytd.analytics.toDate).toBe(20261012);

  await h.paperUpdateBookSettings({ currency: 'IDR', dayTrade: true });
  await h.paperPlaceOrder({ code: 'BUAT', side: 'buy', orderType: 'market', qty: 100, price: 148, currentPrice: 148, barTime: 202610120905 });
  await h.paperClosePosition({ code: 'BUAT', price: 152, barTime: 202610120915 });

  const detailed = await h.journalGetBook({ bookId: idr.id, timeframe: 'all' });
  expect(detailed.analytics.trades).toHaveLength(1);
  const row = detailed.analytics.trades[0];
  expect(row).toMatchObject({ bookId: idr.id, currency: 'IDR', code: 'BUAT', side: 'long' });
  expect(row.netPnl).toBeGreaterThan(0);
  expect(row.meta).toMatchObject({ tradeId: row.id, bookId: idr.id, setup: null, reviewStatus: 'unreviewed', reviewedAt: null });
  expect(detailed.analytics.kpi).toMatchObject({ tradeCount: 1, winCount: 1, realizedPnl: row.netPnl, fees: row.fees });
  expect(detailed.book).toMatchObject({ id: idr.id, tradeCount: 1, realizedPnl: row.netPnl });
  expect((await h.journalGetBooks()).find(b => b.id === idr.id)).toMatchObject({ tradeCount: 1, realizedPnl: row.netPnl });

  const saved = await h.journalUpdateTradeMeta({
    bookId: idr.id,
    tradeId: row.id,
    patch: {
      setup: ' Breakout ',
      thesis: 'Momentum above resistance',
      notes: 'Followed the plan',
      tags: ['momentum', 'MOMENTUM'],
      mistakes: ['fomo'],
      emotions: ['calm'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'A',
      reviewStatus: 'reviewed',
    },
  });
  expect(saved).toMatchObject({
    tradeId: row.id,
    bookId: idr.id,
    setup: 'Breakout',
    thesis: 'Momentum above resistance',
    notes: 'Followed the plan',
    tags: ['momentum'],
    mistakes: ['fomo'],
    emotions: ['calm'],
    confidence: 4,
    followedPlan: true,
    processGrade: 'A',
    reviewStatus: 'reviewed',
    reviewedAt: NOW.getTime(),
    createdAt: NOW.getTime(),
    updatedAt: NOW.getTime(),
  });

  const reloaded = await h.journalGetBook({ bookId: idr.id, timeframe: 'all' });
  expect(reloaded.analytics.trades[0].meta).toEqual(saved);
  expect(reloaded.analytics.bySetup).toMatchObject([{ key: 'Breakout', label: 'Breakout', trades: 1 }]);
});

it('journal handlers reject invalid requests, timeframes and patches', async () => {
  const h = setup();
  const books = await h.journalGetBooks();
  const idr = books.find(b => b.currency === 'IDR')!;

  await expect(h.journalGetBook({ bookId: idr.id, timeframe: '1y' as never })).rejects.toThrow('Invalid journal timeframe');
  await expect(h.journalGetBook({ bookId: idr.id, timeframe: 30 as never })).rejects.toThrow('Invalid journal timeframe');
  await expect(h.journalGetBook({} as never)).rejects.toThrow('Book ID is required');
  await expect(h.journalGetBook({ bookId: '   ' })).rejects.toThrow('Book ID is required');
  await expect(h.journalGetBook(null as never)).rejects.toThrow('Invalid journal request');
  await expect(h.journalGetBook({ bookId: 'no-such-book' })).rejects.toThrow('Journal book not found');
  const d30 = await h.journalGetBook({ bookId: idr.id, timeframe: '30d' });
  expect(d30.analytics.fromDate).toBe(20260913);

  await expect(h.journalUpdateTradeMeta(null as never)).rejects.toThrow('Invalid journal request');
  await expect(h.journalUpdateTradeMeta({} as never)).rejects.toThrow('Book ID is required');
  await expect(h.journalUpdateTradeMeta({ bookId: idr.id } as never)).rejects.toThrow('Trade ID is required');
  await expect(h.journalUpdateTradeMeta({ bookId: idr.id, tradeId: '  ', patch: {} })).rejects.toThrow('Trade ID is required');
  await expect(h.journalUpdateTradeMeta({ bookId: idr.id, tradeId: 't1', patch: [] as never })).rejects.toThrow(/expected an object/);
  await expect(h.journalUpdateTradeMeta({ bookId: idr.id, tradeId: 't1', patch: { confidence: 9 } })).rejects.toThrow(/confidence/);
  await expect(h.journalUpdateTradeMeta({ bookId: 'no-such-book', tradeId: 't1', patch: { setup: 'X' } })).rejects.toThrow('Journal book not found');
  await expect(h.journalUpdateTradeMeta({ bookId: idr.id, tradeId: 'no-such-trade', patch: { setup: 'X' } })).rejects.toThrow('Trade not found in book');
});

it('journal playbook and checklist handlers round-trip through journal.sqlite', async () => {
  const h = setup();
  expect(await h.journalListPlaybooks()).toEqual([]);

  const created = await h.journalSavePlaybook({ name: ' Breakout ', checklist: [' Setup ', 'setup', 'Risk'] });
  expect(created).toMatchObject({
    name: 'Breakout',
    description: '',
    checklist: [
      { id: 'item-1', label: 'Setup' },
      { id: 'item-2', label: 'Risk' },
    ],
    version: 1,
    createdAt: NOW.getTime(),
    updatedAt: NOW.getTime(),
    archivedAt: null,
  });
  expect(created.id).toMatch(/^pb-/);
  expect(await h.journalListPlaybooks()).toEqual([created]);
  expect(await h.journalListPlaybooks({ includeArchived: false })).toEqual([created]);

  const updated = await h.journalSavePlaybook({
    id: created.id,
    name: 'Breakout v2',
    checklist: ['Setup', 'Risk', 'Volume'],
  });
  expect(updated).toMatchObject({
    id: created.id,
    name: 'Breakout v2',
    version: 2,
    createdAt: NOW.getTime(),
    updatedAt: NOW.getTime(),
    archivedAt: null,
  });

  const books = await h.journalGetBooks();
  const idr = books.find(b => b.currency === 'IDR')!;
  expect((await h.journalGetBook({ bookId: idr.id })).checklists).toEqual({});
  await h.paperUpdateBookSettings({ currency: 'IDR', dayTrade: true });
  await h.paperPlaceOrder({ code: 'BUAT', side: 'buy', orderType: 'market', qty: 100, price: 148, currentPrice: 148, barTime: 202610120905 });
  await h.paperClosePosition({ code: 'BUAT', price: 152, barTime: 202610120915 });
  const detailed = await h.journalGetBook({ bookId: idr.id, timeframe: 'all' });
  const tradeId = detailed.analytics.trades[0].id;

  const saved = await h.journalSaveTradeChecklist({
    bookId: idr.id,
    tradeId,
    playbookId: created.id,
    items: [
      { id: 'item-1', label: 'Setup', checked: true },
      { id: 'item-2', label: 'Risk', checked: false },
      { id: 'item-3', label: 'Volume', checked: false },
    ],
  });
  expect(saved).toMatchObject({
    bookId: idr.id,
    tradeId,
    playbookId: created.id,
    playbookVersion: 2,
    updatedAt: NOW.getTime(),
  });
  expect(saved.items[0]).toEqual({ id: 'item-1', label: 'Setup', checked: true });
  const withChecklist = await h.journalGetBook({ bookId: idr.id });
  expect(withChecklist.checklists).toEqual({ [tradeId]: saved });

  const toggled = await h.journalSaveTradeChecklist({
    bookId: idr.id,
    tradeId,
    playbookId: null,
    items: [{ id: 'item-1', label: 'Setup', checked: true }, { id: 'custom', label: 'Manual', checked: true }],
  });
  expect(toggled).toMatchObject({ playbookId: null, playbookVersion: null });
  expect((await h.journalGetBook({ bookId: idr.id })).checklists![tradeId]).toEqual(toggled);

  const archived = await h.journalArchivePlaybook(` ${created.id} `);
  expect(archived).toMatchObject({ id: created.id, archivedAt: NOW.getTime(), updatedAt: NOW.getTime() });
  expect(await h.journalListPlaybooks()).toEqual([]);
  expect(await h.journalListPlaybooks({ includeArchived: true })).toEqual([archived]);
  expect(await h.journalListPlaybooks({ includeArchived: true })).toEqual(await h.journalListPlaybooks({ includeArchived: true }));
  const archivedAgain = await h.journalArchivePlaybook(created.id);
  expect(archivedAgain).toEqual(archived);
});

it('journal playbook and checklist handlers reject invalid requests', async () => {
  const h = setup();
  const books = await h.journalGetBooks();
  const idr = books.find(b => b.currency === 'IDR')!;
  const usd = books.find(b => b.currency === 'USD')!;
  const playbook = await h.journalSavePlaybook({ name: 'Breakout', checklist: ['Setup'] });

  await expect(h.journalListPlaybooks(null as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalListPlaybooks([] as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalListPlaybooks('all' as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalListPlaybooks({ includeArchived: 'yes' } as never)).rejects.toThrow('includeArchived must be true or false');

  await expect(h.journalSavePlaybook(null as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalSavePlaybook([] as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalSavePlaybook('Breakout' as never)).rejects.toThrow('Invalid playbook request');
  await expect(h.journalSavePlaybook({ name: '  ', checklist: [] })).rejects.toThrow(/Invalid playbook: name/);
  await expect(h.journalSavePlaybook({ name: 'X', checklist: 'nope' as never })).rejects.toThrow(/Invalid playbook: checklist/);
  await expect(h.journalSavePlaybook({ id: 'pb-missing', name: 'X', checklist: [] })).rejects.toThrow('Playbook not found');

  await expect(h.journalArchivePlaybook('  ')).rejects.toThrow('Playbook ID is required');
  await expect(h.journalArchivePlaybook(null as never)).rejects.toThrow('Playbook ID is required');
  await expect(h.journalArchivePlaybook('pb-missing')).rejects.toThrow('Playbook not found');

  await expect(h.journalSaveTradeChecklist(null as never)).rejects.toThrow('Invalid checklist request');
  await expect(h.journalSaveTradeChecklist([] as never)).rejects.toThrow('Invalid checklist request');
  await expect(h.journalSaveTradeChecklist('checklist' as never)).rejects.toThrow('Invalid checklist request');
  await expect(h.journalSaveTradeChecklist({ bookId: idr.id } as never)).rejects.toThrow(/Invalid trade checklist: tradeId/);
  await expect(h.journalSaveTradeChecklist({ bookId: '', tradeId: 't1', playbookId: null, items: [] })).rejects.toThrow(/Invalid trade checklist: bookId/);
  await expect(h.journalSaveTradeChecklist({ bookId: idr.id, tradeId: 't1', playbookId: null, items: 'x' as never })).rejects.toThrow(/Invalid trade checklist: items/);
  await expect(h.journalSaveTradeChecklist({ bookId: 'no-such-book', tradeId: 't1', playbookId: null, items: [] })).rejects.toThrow('Journal book not found');
  await expect(h.journalSaveTradeChecklist({ bookId: idr.id, tradeId: 'no-such-trade', playbookId: null, items: [] })).rejects.toThrow('Trade not found in book');
  await expect(h.journalSaveTradeChecklist({ bookId: usd.id, tradeId: 'no-such-trade', playbookId: null, items: [] })).rejects.toThrow('Trade not found in book');

  // A trade in the IDR book cannot be checked off against the USD book, nor reference an unknown playbook.
  await h.paperUpdateBookSettings({ currency: 'IDR', dayTrade: true });
  await h.paperPlaceOrder({ code: 'BUAT', side: 'buy', orderType: 'market', qty: 100, price: 148, currentPrice: 148, barTime: 202610120905 });
  await h.paperClosePosition({ code: 'BUAT', price: 152, barTime: 202610120915 });
  const tradeId = (await h.journalGetBook({ bookId: idr.id })).analytics.trades[0].id;
  await expect(h.journalSaveTradeChecklist({ bookId: usd.id, tradeId, playbookId: null, items: [] })).rejects.toThrow('Trade not found in book');
  await expect(h.journalSaveTradeChecklist({ bookId: idr.id, tradeId, playbookId: 'pb-missing', items: [] })).rejects.toThrow('Playbook not found');
  await expect(h.journalSaveTradeChecklist({
    bookId: idr.id,
    tradeId,
    playbookId: null,
    items: [{ id: 'a', label: 'A', checked: 'yes' as never }],
  })).rejects.toThrow(/checked must be a boolean/);
  // Archived playbooks cannot be edited.
  await h.journalArchivePlaybook(playbook.id);
  await expect(h.journalSavePlaybook({ id: playbook.id, name: 'Again', checklist: [] })).rejects.toThrow('Archived playbooks cannot be edited');
});
