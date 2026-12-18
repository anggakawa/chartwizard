import { rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULTS, ENGINE_VERSION } from '../../src/engine';
import { listBackups } from '../../src/main/db/backup';
import { getSnapshotInfo, listSnapshot, setSnapshotInfo } from '../../src/main/db/companies';
import { replaceLiveBars } from '../../src/main/db/live';
import { getIntradayScan, replaceTimeframePatterns, staleTickers } from '../../src/main/db/patterns';
import { deleteSetting, getSetting, setSetting } from '../../src/main/db/settings';
import { getStoreStamp, openIntradayStoreDb } from '../../src/main/db/intraday-store';
import { backtestVersion, cacheVersion } from '../../src/main/engine-settings';
import type { ProResearchRuntime } from '../../src/main/addons/research-contract';
import type { ControllerDeps } from '../../src/main/controller';
import { enableFlow } from '../../src/main/flow/settings';
import { NEEDS_NOTICE, NEEDS_YAHOO } from '../../src/main/intraday/load';
import { SCAN_NO_STOCKS } from '../../src/shared/intraday';
import type { IntradayScanOutcome } from '../../src/shared/ipc';
import { NEEDS_EODHD } from '../../src/main/ondemand/fresh';
import { ProRequiredError } from '../../src/main/license/gate';
import { createProvider } from '../../src/main/providers/registry';
import type { DataProvider } from '../../src/main/providers/types';
import { KEYS } from '../../src/main/settings-keys';
import type { WorkerClient } from '../../src/main/worker-client';
import type { LicenseStatus } from '../../src/shared/license';
import type { UpdateStatus } from '../../src/shared/update';
import { ArtharaError, type ArtharaPage, type FundamentalRow } from '../../src/main/arthara/client';
import { writeFundamentalsSource } from '../../src/main/arthara/fundamentals';
import { saveInvezgoKey, writeExtraSource, writeInvezgoSettings } from '../../src/main/invezgo/settings';
import { fakeInvezgo } from '../helpers/fake-invezgo-client';
import { BROKER_NAMES_STAMP } from '../../src/main/arthara/collect';
import { saveArtharaKey, writeArtharaSettings } from '../../src/main/arthara/settings';
import { openArtharaDb, setStamp } from '../../src/main/db/arthara';
import { lastRun } from '../../src/main/db/sync-runs';
import { ARTHARA_ATTEMPT_STAMP, type ArtharaAttempt } from '../../src/shared/arthara';
import type { Bar } from '../../src/shared/types';
import { makeAppEnv, ARTHARA_KEY, type AppEnv } from '../helpers/app-env';
import { fakeProRuntime, proRuntime } from '../helpers/pro-engine';
import { seedTickers } from '../helpers/app-db';
import { DATES, NOW as ARTHARA_NOW, fakeClient, oneDay, today } from '../helpers/fake-arthara-client';
import type { ArtharaAddonClient } from '../../src/main/arthara-addon/arthara-client';
import { fakeSafe } from '../helpers/fake-safe';
import { createFakeYahoo, screenerRow } from '../helpers/fake-yahoo';
import { liveRow, NOW, TOKEN, withoutForeignBars } from '../helpers/sync-env';

type RescanResult = { scanned: number; failed: number };
/** A worker whose `rescan` the test scripts; `chart` is never used here. */
/** The backtest calls of a scripted worker: a build after each rescan finds nothing to build; the three reads are never reached here. */
const UNUSED_BACKTEST: Pick<WorkerClient, 'backtest' | 'backtestStats' | 'backtestSignals' | 'backtestSummary' | 'backtestStrategy' | 'backtestStrategyTrades'> = {
  backtest: async () => ({ built: 0, failed: 0 }), backtestStats: async () => { throw new Error('unused'); },
  backtestSignals: async () => { throw new Error('unused'); }, backtestSummary: async () => ({}),
  backtestStrategy: async () => { throw new Error('unused'); }, backtestStrategyTrades: async () => { throw new Error('unused'); },
};
/** `backtest` replaces the build the worker runs after each rescan. */
const scriptedWorker = (rescan: WorkerClient['rescan'], backtest?: WorkerClient['backtest']): WorkerClient => ({ chart: async () => ({ hits: [], detectorErrors: [] }), dispose: () => {}, screener: async () => [], sectors: async () => { throw new Error('unused'); }, rotation: async () => { throw new Error('unused'); }, rescan, ...UNUSED_BACKTEST, ...(backtest ? { backtest } : {}) });
const NONE: RescanResult = { scanned: 0, failed: 0 };

let env: AppEnv;
const extraStores: { close(): void }[] = [];
afterEach(async () => {
  await env?.ctrl.whenIdle();
  env?.cleanup();
  for (const store of extraStores.splice(0)) store.close();
  vi.restoreAllMocks();
});

/** The add-on's real runtime (the scan tests run its scanner); null when this checkout has no `addons-pro/`. */
const realProRuntime = await proRuntime();

it('syncNow backfills with the stored token, backs up, fetches the company snapshot, rescans the new bars and reports status', async () => {
  env = makeAppEnv();
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(env.fake.requests.every(u => u.searchParams.get('api_token') === 'SECRET123')).toBe(true);
  expect(listBackups(env.backupDir).map(f => basename(f))).toEqual(['market-20261012.sqlite']);
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);
  expect(staleTickers(env.db, 'W', ENGINE_VERSION)).toEqual([]);
  // The company snapshot is one screener page (5 calls), charged to the same run; the US snapshot asks NYSE and NASDAQ once each and gets no rows.
  expect(listSnapshot(env.db).map(s => s.code)).toEqual(['ASII', 'BBCA', 'TLKM']);
  expect(getSnapshotInfo(env.db)).toMatchObject({ count: 3, error: null });
  expect(env.ctrl.status()).toMatchObject({ latestDate: 20261009, callsToday: 8 + 5 + 2 * 5, banner: null, engineVersion: ENGINE_VERSION,
    sync: { running: false }, scan: { running: false }, lastRun: { status: 'ok' } });
  expect(env.statuses.some(s => s.sync.running && s.sync.phase === 'backfill')).toBe(true);
  expect(env.statuses.some(s => s.scan.running && s.scan.total === 6)).toBe(true);   // BBCA, TLKM, ASII × D, W
});
it('after a sync the US company snapshot is fetched next to the IDX one', async () => {
  env = makeAppEnv();
  env.fake.data.screener = [...env.fake.data.screener!, ...['AAPL', 'MSFT'].map((c, i) => ({
    code: c, name: c, exchange: 'NASDAQ', market_capitalization: (3 - i) * 1e12, earnings_share: 5, dividend_yield: 0.01, sector: 'Technology', industry: 'Software',
  }))];
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(listSnapshot(env.db, 'IDX').map(s => s.code)).toEqual(['ASII', 'BBCA', 'TLKM']);
  expect(listSnapshot(env.db, 'US').map(s => s.code)).toEqual(['AAPL.US', 'MSFT.US']);
  expect(getSnapshotInfo(env.db, 'US')).toMatchObject({ count: 2, error: null });
  const exchanges = env.fake.requests.filter(u => u.pathname === '/api/screener').map(u => JSON.parse(u.searchParams.get('filters')!)[0][2]);
  expect(exchanges).toEqual(['JK', 'NYSE', 'NASDAQ']);
  expect(env.ctrl.status().callsToday).toBe(8 + 5 + 2 * 5);
});
it('the status carries the licence, with the grace banner, and pushStatus sends it to the window', () => {
  let license: LicenseStatus = { state: 'active', paidUntil: null };
  env = makeAppEnv({ deps: { license: () => license } });
  expect(env.ctrl.status()).toMatchObject({ license: { state: 'active', paidUntil: null }, banner: null });
  license = { state: 'grace', paidUntil: Date.UTC(2026, 10, 23, 5) / 1000 };
  env.statuses.length = 0;
  env.ctrl.pushStatus();
  expect(env.statuses).toHaveLength(1);
  expect(env.statuses[0]).toMatchObject({ license, banner: { kind: 'grace', text: 'Your Pro plan ended on 2026-11-23. Renew to keep it.' } });
});
it('the status carries the foreign-flow view, and the push after a sync carries the flow step that just ran', async () => {
  env = makeAppEnv();
  expect(env.ctrl.status().flow).toEqual({ enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null });
  enableFlow(env.db);
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  const attempt = { at: Math.floor(NOW.getTime() / 1000), outcome: 'failed', stored: 0, message: 'no flow source in tests' };
  expect(env.ctrl.status().flow).toMatchObject({ enabled: true, lastAttempt: attempt });
  const last = env.statuses.at(-1)!;
  expect(last.flow).toMatchObject({ enabled: true, lastAttempt: attempt });
});
it('the status carries the update status', () => {
  const update: UpdateStatus = { auto: true, current: '0.3.0', state: { kind: 'idle' } };
  env = makeAppEnv({ deps: { update: () => update } });
  expect(env.ctrl.status().update).toEqual(update);
});
it('ensureFresh needs the EODHD provider, its token and its agreed notice before it fetches a US code', async () => {
  env = makeAppEnv({ accepted: [] });
  expect(await env.ctrl.ensureFresh('AAPL.US')).toBe(NEEDS_EODHD);
  expect(env.fake.requests).toHaveLength(0);
  expect(await env.ctrl.ensureFresh('BBCA')).toBeNull();             // IDX is never its work
});
it('loadIntraday needs a provider that has intraday bars, with its data notice accepted', async () => {
  const B = { t: 202611100900, o: 5000, h: 5010, l: 4990, c: 5005, v: 100 };
  const made: [string, string][] = [];
  const yahoo = { id: 'yahoo', intraday: async () => ({ bars: [B], asOf: 100 }) } as unknown as DataProvider;
  env = makeAppEnv({ accepted: ['eodhd'], deps: { makeProvider: (id, t) => { made.push([id, t]); return yahoo; } } });
  // eodhd is active, its notice accepted
  await expect(env.ctrl.loadIntraday('BBCA', '15m')).rejects.toThrow(NEEDS_YAHOO);
  expect(made).toEqual([]);
  // yahoo is active, its notice not accepted
  env.ctrl.setProvider('yahoo');
  await expect(env.ctrl.loadIntraday('BBCA', '15m')).rejects.toThrow(NEEDS_NOTICE);
  expect(made).toEqual([]);
  // yahoo, accepted: the made provider answers, with an empty token
  env.ctrl.acceptNotice('yahoo');
  expect(await env.ctrl.loadIntraday('BBCA', '15m')).toEqual({ bars: [B], asOf: 100, notice: null });
  expect(made).toEqual([['yahoo', '']]);
});
it('syncNow without a token reports no_token and makes no request', async () => {
  env = makeAppEnv({ token: null });
  expect(await env.ctrl.syncNow()).toEqual({ status: 'no_token', message: 'Add your EODHD API token in Settings to download data.' });
  expect(env.fake.requests).toHaveLength(0);
  expect(env.ctrl.status().banner?.kind).toBe('no_token');
});
it('no sync, manual or automatic, downloads from a provider until its data notice is agreed to', async () => {
  env = makeAppEnv({ accepted: [] });
  expect(env.ctrl.status()).toMatchObject({ noticeAccepted: false,
    banner: { kind: 'notice', text: 'Agree to the EODHD data notice in Settings to download data.' } });
  expect(await env.ctrl.syncNow()).toEqual({ status: 'no_notice', message: 'Agree to the EODHD data notice in Settings to download data.' });
  expect(await env.ctrl.maybeAutoSync()).toBeNull();                 // due otherwise: 18:00 WIB and no data yet
  expect(env.fake.requests).toHaveLength(0);
  env.statuses.length = 0;
  env.ctrl.acceptNotice('eodhd');
  expect(env.statuses.at(-1)).toMatchObject({ noticeAccepted: true, banner: null });
  expect(env.ctrl.noticeAccepted('yahoo')).toBe(false);              // agreed per provider
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
});
it('a sync that fails part-way still rescans the tickers it stored', async () => {
  env = makeAppEnv();
  env.fake.override = u => { if (u.pathname === '/api/eod/TLKM.JK') throw new TypeError('fetch failed'); return undefined; };
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'network_error' });
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);   // without the rescan: ['ASII', 'BBCA'], stored before the failure
});
it('a partial run after the close is retried an hour later, not every 10 minutes', async () => {
  env = makeAppEnv(); await env.ctrl.syncNow();                     // NOW = Monday 18:00 WIB; data through 2026-10-09
  env.addTradingDay('2026-10-12'); const ready = env.fake.data.bulk['2026-10-12'];
  env.fake.data.bulk['2026-10-12'] = [];                             // EODHD has not published the bulk file yet
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'partial' });
  env.fake.requests.length = 0;
  env.setNow(new Date(NOW.getTime() + 10 * 60_000));
  expect(await env.ctrl.maybeAutoSync()).toBeNull();
  expect(env.fake.requests).toHaveLength(0);
  env.fake.data.bulk['2026-10-12'] = ready;
  env.setNow(new Date(NOW.getTime() + 61 * 60_000));
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'ok' });
  expect(env.ctrl.status().latestDate).toBe(20261012);
});
it('a network error shows the offline banner and does not count as an auto-sync attempt', async () => {
  env = makeAppEnv(); await env.ctrl.syncNow();
  env.fake.override = () => { throw new TypeError('fetch failed'); };
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'network_error' });
  expect(env.ctrl.status().banner).toEqual({ kind: 'offline', text: 'Offline — data up to 2026-10-09.' });
  env.fake.override = null;
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'ok' });
  expect(env.ctrl.status().banner).toBeNull();
});
it('a 401 shows the token banner; a new token and a manual sync clear it', async () => {
  env = makeAppEnv();
  env.fake.override = () => new Response('Unauthorized', { status: 401 });
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'auth_error' });
  expect(env.ctrl.status().banner?.kind).toBe('auth');
  expect(await env.ctrl.maybeAutoSync()).toBeNull();
  env.fake.override = null;
  env.ctrl.saveToken('NEWTOKEN9');
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  expect(env.fake.requests.at(-1)!.searchParams.get('api_token')).toBe('NEWTOKEN9');
  expect(env.ctrl.status().banner).toBeNull();
});
it('two syncNow calls at once share one run (one sync_runs row, one backup), and auto-sync stays out meanwhile', async () => {
  env = makeAppEnv();
  const first = env.ctrl.syncNow(), second = env.ctrl.syncNow();
  expect(second).toBe(first);
  expect(await env.ctrl.maybeAutoSync()).toBeNull();                 // due otherwise: 18:00 WIB and no data yet
  expect(await second).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(env.db.prepare('SELECT COUNT(*) FROM sync_runs').pluck().get()).toBe(1);
  expect(listBackups(env.backupDir)).toHaveLength(1);
});
it('after a 401 run and a network-error run, the token is in no status pushed, no outcome and no log line', async () => {
  const token = 'TKN-7c41e9d2-never-shown';
  const lines: string[] = [];
  // Unlike env.logs, these lines keep the error's text and stack too. No scrubber: nothing may log the token at all.
  const at = (level: string) => (msg: string, err?: unknown) => {
    lines.push(`${level} ${msg}${err === undefined ? '' : ` ${err instanceof Error ? err.stack : String(err)}`}`);
  };
  env = makeAppEnv({ token, deps: { log: { info: at('info'), warn: at('warn'), error: at('error'), setSecrets: () => {} } } });
  env.fake.override = () => new Response('Unauthorized', { status: 401 });
  const auth = await env.ctrl.syncNow();
  env.fake.override = () => { throw new TypeError('fetch failed'); };
  const offline = await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  expect([auth.status, offline.status]).toEqual(['auth_error', 'network_error']);
  expect(env.fake.requests.some(u => u.searchParams.get('api_token') === token)).toBe(true);   // the token was sent
  expect(lines.some(l => l.startsWith('error') || l.startsWith('warn'))).toBe(true);
  for (const s of env.statuses) expect(JSON.stringify(s)).not.toContain(token);
  for (const l of [...lines, ...env.logs]) expect(l).not.toContain(token);
  expect(JSON.stringify([auth, offline])).not.toContain(token);
});
it('saving or clearing the token updates the log scrubber', () => {
  env = makeAppEnv();
  env.ctrl.saveToken('  NEWTOKEN9 '); env.ctrl.clearToken();
  expect(env.secrets).toEqual([['NEWTOKEN9'], []]);
});
it('the provider defaults to EODHD, a no-op switch changes nothing, and no switch is allowed while a sync runs', async () => {
  env = makeAppEnv();
  expect(env.ctrl.provider()).toBe('eodhd');
  expect(env.ctrl.status().provider).toBe('eodhd');
  const pushed = env.statuses.length;
  env.ctrl.setProvider('eodhd');
  expect(env.statuses).toHaveLength(pushed);
  expect(env.secrets).toEqual([]);
  const run = env.ctrl.syncNow();
  expect(() => env.ctrl.setProvider('eodhd')).toThrow('Wait for the sync to finish before switching the data provider.');
  await run;
});
it('switching to Yahoo Finance needs no token, syncs from it, and keeps the EODHD token for a switch back', async () => {
  const yahoo = createFakeYahoo({
    bars: { '^JKSE': [], 'BBCA.JK': [], 'TLKM.JK': [], 'ASII.JK': [] }, splits: {}, quotes: ['BBCA', 'TLKM', 'ASII'].map(c => screenerRow(c)), live: {}, noAdjClose: ['^JKSE'],
  });
  for (const [i, date] of ['2026-10-08', '2026-10-09'].entries()) {
    for (const [s, bars] of Object.entries(yahoo.data.bars)) bars.push({ date, open: 1000 + i, high: 1010 + i, low: 990 + i, close: 1000 + i, volume: s === '^JKSE' ? 0 : 500 });
  }
  const made: [string, string][] = [];
  env = makeAppEnv({ deps: { makeProvider: (id, t) => {
    made.push([id, t]);
    return createProvider(id, { token: t, fetch: id === 'yahoo' ? yahoo.fetch : env.fake.fetch, sleep: async () => {} });
  } } });
  setSnapshotInfo(env.db, { date: 20261012, count: 3, error: null });
  env.ctrl.setProvider('yahoo');
  expect(env.ctrl.provider()).toBe('yahoo');
  expect(env.ctrl.hasToken()).toBe(true);
  expect(env.ctrl.status()).toMatchObject({ provider: 'yahoo', banner: null });
  expect(env.secrets.at(-1)).toEqual([]);
  expect(getSnapshotInfo(env.db)).toEqual({ date: 0, count: 3, error: null });     // the next sync fetches Yahoo's
  expect(() => env.ctrl.saveToken('NEWTOKEN9')).toThrow('Yahoo Finance needs no API token.');
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(made).toEqual([['yahoo', '']]);
  expect(env.fake.requests).toHaveLength(0);
  expect(listSnapshot(env.db).map(s => [s.code, s.sector])).toEqual([['ASII', null], ['BBCA', null], ['TLKM', null]]);
  env.ctrl.setProvider('eodhd');
  expect(env.ctrl.hasToken()).toBe(true);
  expect(env.secrets.at(-1)).toEqual(['SECRET123']);
});
it('a hand-edited or unknown stored provider reads as EODHD, with EODHD\'s token', () => {
  env = makeAppEnv();
  setSetting(env.db, KEYS.provider, 'gone');
  expect(env.ctrl.provider()).toBe('eodhd');
  expect(env.ctrl.hasToken()).toBe(true);
});
it('rescan requests during a rescan coalesce into one follow-up run', async () => {
  let calls = 0; const gates: (() => void)[] = [];
  const worker: WorkerClient = { chart: async () => ({ hits: [], detectorErrors: [] }), dispose: () => {}, screener: async () => [], sectors: async () => { throw new Error('unused'); }, rotation: async () => { throw new Error('unused'); },
    rescan: () => { calls++; return new Promise(r => gates.push(() => r({ scanned: 0, failed: 0 }))); }, ...UNUSED_BACKTEST };
  env = makeAppEnv({ worker });
  const first = env.ctrl.requestRescan(); env.ctrl.requestRescan(); env.ctrl.requestRescan();
  expect(calls).toBe(1);
  gates[0]();
  await vi.waitFor(() => expect(calls).toBe(2));
  gates[1](); await first; await env.ctrl.whenIdle();
  expect(calls).toBe(2);
  expect(env.ctrl.status().scan.running).toBe(false);
});
it('new engine thresholds are validated, stored, and rescan every ticker under the new cache version', async () => {
  env = makeAppEnv(); await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  const o = { double: { ...DEFAULTS.double, peakTolAtr: 1 } };
  expect(env.ctrl.setEngineOverrides(o)).toEqual(o);
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', cacheVersion(o))).toEqual([]);
  expect(env.ctrl.engineOverrides()).toEqual(o);
  expect(() => env.ctrl.setEngineOverrides({ foo: 1 })).toThrow('Unknown engine setting: foo');
});
it('the status carries the cache version of the stored thresholds, and a threshold save pushes the new one', async () => {
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE) });
  expect(env.ctrl.status().engineVersion).toBe(ENGINE_VERSION);
  const o = { double: { ...DEFAULTS.double, peakTolAtr: 1 } };
  env.ctrl.setEngineOverrides(o);
  expect(cacheVersion(o)).not.toBe(ENGINE_VERSION);
  expect(env.ctrl.status().engineVersion).toBe(cacheVersion(o));
  expect(env.statuses.at(-1)!.engineVersion).toBe(cacheVersion(o));   // the chart tab reloads on it
  await env.ctrl.whenIdle();
});

// Controller rulings beyond the brief's cases (Plan 2 T12-PROG and P2T13-ORDER, Plan 3 C14 and T3-FB).

it('after a 401, auto-sync waits for a manual sync even once the hourly retry is due', async () => {
  env = makeAppEnv();
  env.fake.override = () => new Response('Unauthorized', { status: 401 });
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'auth_error' });
  env.fake.override = null; env.fake.requests.length = 0;
  env.setNow(new Date(NOW.getTime() + 61 * 60_000));
  expect(await env.ctrl.maybeAutoSync()).toBeNull();
  expect(env.fake.requests).toHaveLength(0);
});
it('a status push that throws (a closed window) never fails a sync or its rescan, and is logged once', async () => {
  env = makeAppEnv({ deps: { emit: () => { throw new Error('Object has been destroyed'); } } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);
  expect(env.logs.filter(l => l.startsWith('warn status update failed'))).toHaveLength(1);
});
it('a log write that fails never fails a sync, its backup or the rescan', async () => {
  const fail = (): never => { throw new Error('disk full'); };
  env = makeAppEnv({ deps: { log: { info: fail, warn: fail, error: fail, setSecrets: () => {} } } });
  rmSync(env.backupDir, { recursive: true }); writeFileSync(env.backupDir, '');   // a file where the folder was: the backup fails
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);
});
it('the daily backup is taken after the sync and before the rescan starts writing', async () => {
  const backupsAtRescan: number[] = [];
  env = makeAppEnv({ worker: scriptedWorker(async () => { backupsAtRescan.push(listBackups(env.backupDir).length); return NONE; }) });
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  expect(backupsAtRescan).toEqual([1]);
});
it('callsToday counts a finished run once while its backup is written', async () => {
  env = makeAppEnv();
  const seen: number[] = []; let settled = false;
  const run = env.ctrl.syncNow().finally(() => { settled = true; });
  while (!settled) { seen.push(env.ctrl.status().callsToday); await new Promise(r => setImmediate(r)); }
  await run;
  expect(Math.max(...seen)).toBe(8);
});
it('hasToken decrypts once and again only after the token changes; the change is pushed', () => {
  env = makeAppEnv();
  const decrypt = vi.spyOn(fakeSafe, 'decryptString');
  for (let i = 0; i < 3; i++) env.ctrl.status();
  expect(decrypt).toHaveBeenCalledTimes(1);
  env.ctrl.clearToken();
  expect(env.ctrl.hasToken()).toBe(false);
  expect(env.statuses.at(-1)!.banner?.kind).toBe('no_token');
  env.ctrl.saveToken('NEWTOKEN9');
  expect(env.ctrl.hasToken()).toBe(true);
  expect(env.statuses.at(-1)!.banner).toBeNull();
  expect(decrypt).toHaveBeenCalledTimes(2);
});
it('rescan progress is pushed at most every 250 ms, plus the first and the final count', async () => {
  env = makeAppEnv({ worker: scriptedWorker(async (_v, _cfg, onProgress) => {
    for (let done = 1; done <= 2000; done++) onProgress?.(done, 2000);
    return { scanned: 2000, failed: 0 };
  }) });
  await env.ctrl.requestRescan();
  const pushed = env.statuses.filter(s => s.scan.total === 2000).map(s => s.scan.done);
  expect(pushed[0]).toBe(1);
  expect(pushed.at(-1)).toBe(2000);
  expect(pushed.length).toBeLessThan(10);
  expect(env.statuses.at(-1)!.scan).toEqual({ running: false, done: 0, total: 0 });
});
it('a rescan requested while a pass fails still runs', async () => {
  let calls = 0; const gates: ((e?: Error) => void)[] = [];
  env = makeAppEnv({ worker: scriptedWorker(() => {
    calls++;
    return new Promise((resolve, reject) => gates.push(e => (e ? reject(e) : resolve(NONE))));
  }) });
  const first = env.ctrl.requestRescan(); env.ctrl.requestRescan();
  gates[0](new Error('pattern worker exited with code 1'));
  await vi.waitFor(() => expect(calls).toBe(2));
  gates[1](); await first;
  expect(env.logs).toContain('error pattern rescan failed');
});
it('a rescan requested just as a pass ends still runs', async () => {
  let calls = 0; let release!: () => void;
  const firstPass = new Promise<RescanResult>(r => { release = () => r(NONE); });
  env = makeAppEnv({ worker: scriptedWorker(() => (++calls === 1 ? firstPass : Promise.resolve(NONE))) });
  void env.ctrl.requestRescan();
  void firstPass.then(() => env.ctrl.requestRescan());   // runs right after the pass's last look at pending requests
  release(); await env.ctrl.whenIdle();
  expect(calls).toBe(2);
});
it('an invalid stored threshold row is logged once, and scans fall back to the defaults', async () => {
  const versions: string[] = [];
  env = makeAppEnv({ worker: scriptedWorker(async v => { versions.push(v); return NONE; }) });
  setSetting(env.db, KEYS.engineOverrides, '{"foo":1}');
  expect(env.ctrl.engineOverrides()).toEqual({});
  await env.ctrl.requestRescan();
  expect(versions).toEqual([ENGINE_VERSION]);
  expect(env.logs.filter(l => l.includes('engine settings'))).toEqual(['warn stored engine settings ignored: Unknown engine setting: foo']);
});

it('a build follows each rescan, with the current version and overrides, and the status carries its progress', async () => {
  const backtest = vi.fn<WorkerClient['backtest']>(async (_v, _cfg, onProgress) => { onProgress?.(1, 2); return { built: 2, failed: 0 }; });
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { proResearch: () => fakeProRuntime() } });
  await env.ctrl.requestRescan(); await env.ctrl.whenIdle();
  expect(backtest).toHaveBeenCalledTimes(1);
  expect(backtest).toHaveBeenCalledWith(backtestVersion('bt-7', {}), {}, expect.any(Function));
  expect(env.statuses.some(s => s.backtest.running && s.backtest.done === 1 && s.backtest.total === 2)).toBe(true);
  expect(env.statuses.at(-1)!.backtest).toEqual({ running: false, done: 0, total: 0 });
  expect(env.logs).toContain('info backtest build: 2 built, 0 failed');
});
it('starts no backtest build and no intraday scan without the add-on', async () => {
  const backtest = vi.fn<WorkerClient['backtest']>(async () => ({ built: 0, failed: 0 }));
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { proResearch: () => null } });
  expect(env.ctrl.backtestVersion()).toBeNull();
  await env.ctrl.requestBacktest();
  expect(backtest).not.toHaveBeenCalled();
  await expect(env.ctrl.scanIntraday('1h', 1e9)).rejects.toThrow(ProRequiredError);
});
it('builds with the add-on engine version', async () => {
  const backtest = vi.fn<WorkerClient['backtest']>(async () => ({ built: 0, failed: 0 }));
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { proResearch: () => fakeProRuntime() } });
  await env.ctrl.requestBacktest();
  expect(env.ctrl.backtestVersion()).toBe(`bt-7:${cacheVersion({})}`);
  expect(backtest).toHaveBeenCalledWith(`bt-7:${cacheVersion({})}`, {}, expect.any(Function));
});
it('runs backtest build on free plan to power the 5-pattern Backtest free preview', async () => {
  const backtest = vi.fn<WorkerClient['backtest']>(async () => ({ built: 0, failed: 0 }));
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { license: () => ({ state: 'none', paidUntil: null }), proResearch: () => fakeProRuntime() } });
  await env.ctrl.requestBacktest(); await env.ctrl.whenIdle();
  expect(backtest).toHaveBeenCalledTimes(1);
  expect(env.ctrl.status().proResearch).toBe(false);
  expect(env.ctrl.status().backtest.running).toBe(false);
});
it('status().proResearch follows hasProResearch or licence state changes', async () => {
  let state: LicenseStatus['state'] = 'none';
  const backtest = vi.fn<WorkerClient['backtest']>(async () => ({ built: 0, failed: 0 }));
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { license: () => ({ state, paidUntil: null }) } });
  expect(env.ctrl.status().proResearch).toBe(false);
  state = 'active';
  expect(env.ctrl.status().proResearch).toBe(true);
});
it('folds: requests during a build become one follow-up pass, which reads the overrides again', async () => {
  const versions: string[] = []; let running = 0; let overlapped = false; let release!: () => void;
  const first = new Promise<void>(r => { release = r; });
  const backtest: WorkerClient['backtest'] = async v => {
    versions.push(v); running++; if (running > 1) overlapped = true;
    if (versions.length === 1) await first;
    running--;
    return { built: 0, failed: 0 };
  };
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { proResearch: () => fakeProRuntime() } });
  const run = env.ctrl.requestBacktest();
  void env.ctrl.requestBacktest(); void env.ctrl.requestBacktest();
  env.ctrl.setEngineOverrides({ liveBars: 5 });
  release(); await run; await env.ctrl.whenIdle();
  expect(versions[0]).toBe(backtestVersion('bt-7', {}));
  expect(versions.at(-1)).toBe(backtestVersion('bt-7', { liveBars: 5 }));
  expect(overlapped).toBe(false);
});
it('a failing build is logged and leaves the controller idle', async () => {
  let fail = true;
  const backtest = vi.fn<WorkerClient['backtest']>(async () => {
    if (fail) throw new Error('pattern worker exited with code 1');
    return { built: 0, failed: 0 };
  });
  env = makeAppEnv({ worker: scriptedWorker(async () => NONE, backtest), deps: { proResearch: () => fakeProRuntime() } });
  await env.ctrl.requestBacktest();
  expect(env.logs).toContain('error backtest build failed');
  expect(env.ctrl.status().backtest.running).toBe(false);
  fail = false;
  await env.ctrl.requestBacktest();
  expect(backtest).toHaveBeenCalledTimes(2);
});

it('a manual sync mid-session stores live bars, and the status shows them', async () => {
  env = makeAppEnv();
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  const T = Date.parse('2026-10-12T06:27:00Z') / 1000;
  env.fake.data.live = Object.fromEntries(['JKSE.INDX', 'BBCA.JK', 'TLKM.JK', 'ASII.JK'].map(s => [s, [liveRow(s, T, 5000)]]));
  env.setNow(new Date('2026-10-12T06:42:00Z'));
  expect(await env.ctrl.syncNow({ live: true })).toMatchObject({ status: 'ok', message: 'live: 3 codes at 13:27 WIB, data through 20261009' });
  expect(env.ctrl.status()).toMatchObject({ latestDate: 20261009, live: { date: 20261012, asOf: T, count: 3 } });
});

it("the 10-minute check prunes yesterday's live bars before any sync", async () => {
  env = makeAppEnv();
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  replaceLiveBars(env.db, [{ code: 'BBCA', date: 20261012, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, asOf: 1 }]);
  expect(env.ctrl.status().live).not.toBeNull();
  env.setNow(new Date('2026-10-13T01:00:00Z'));   // Tuesday 08:00 WIB
  const pushed = env.statuses.length;
  expect(await env.ctrl.maybeAutoSync()).toBeNull();
  expect(env.db.prepare('SELECT COUNT(*) FROM bars_live').pluck().get()).toBe(0);
  expect(env.statuses.length).toBeGreaterThan(pushed);
  expect(env.statuses[pushed].live).toBeNull();
});

it('the 10-minute prune rescans the codes whose live bar it removed', async () => {
  const rescan = vi.fn(async () => NONE);
  env = makeAppEnv({ worker: scriptedWorker(rescan) });
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  replaceLiveBars(env.db, [{ code: 'BBCA', date: 20261012, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, asOf: 1 }]);
  env.setNow(new Date('2026-10-13T01:00:00Z'));   // Tuesday 08:00 WIB
  const before = rescan.mock.calls.length;
  await env.ctrl.maybeAutoSync();
  await env.ctrl.whenIdle();
  expect(rescan.mock.calls.length).toBe(before + 1);
});

/**
 * A controller with the fake EODHD's data synced, every stock trading over Rp30B a day, and Yahoo active. The provider made for
 * Yahoo is the fake EODHD one (so a sync still works) plus `intraday`, whose fetches each wait for `release()` and return no bars.
 * `syncs()` counts the sync runs started since the set-up.
 */
async function scanEnv(o: { deps?: Partial<ControllerDeps> } = {}) {
  let release!: () => void;
  const released = new Promise<void>(r => { release = r; });
  const fetches: string[] = [];
  const intraday = async (code: string) => { fetches.push(code); await released; return { bars: [], asOf: 1 }; };
  env = makeAppEnv({ deps: {
    proResearch: () => realProRuntime,
    makeProvider: id => {
      const p = withoutForeignBars(createProvider('eodhd', { token: TOKEN, fetch: env.fake.fetch, sleep: async () => {} }), env.fake);
      return id === 'yahoo' ? Object.assign(p, { intraday }) : p;
    },
    ...o.deps,
  } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  env.db.exec('UPDATE bars_daily SET volume = volume * 10');
  env.ctrl.setProvider('yahoo');
  const runs = (): number => env.db.prepare('SELECT COUNT(*) FROM sync_runs').pluck().get() as number;
  const before = runs();
  return { release, fetches, syncs: () => runs() - before };
}
const IDLE_SCAN = { running: false, tf: null, done: 0, total: 0 };

it.skipIf(realProRuntime === null)('scanIntraday refuses during a sync', async () => {
  const s = await scanEnv();
  const sync = env.ctrl.syncNow();
  await expect(env.ctrl.scanIntraday('1h', 5e9)).rejects.toThrow('Wait for the sync to finish before scanning.');
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
  expect(s.fetches).toEqual([]);
  s.release(); await sync;                                            // the scans the sync starts need the fetches released
});
it.skipIf(realProRuntime === null)('a sync with the add-on stores a 1h and a 4h scan', async () => {
  const s = await scanEnv();
  s.release();
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  for (const tf of ['1h', '4h'] as const) expect(getIntradayScan(env.db, tf)).toMatchObject({ ended: 'done', scanned: 3, total: 3, minAvgValue: 5e9 });
});
it.skipIf(realProRuntime === null)('scanIntraday refuses during another scan, and reports progress in the status', async () => {
  const s = await scanEnv();
  env.statuses.length = 0;
  const run = env.ctrl.scanIntraday('1h', 5e9);
  expect(env.ctrl.status().intradayScan).toEqual({ running: true, tf: '1h', done: 0, total: 3 });
  expect(env.statuses.at(-1)!.intradayScan).toEqual({ running: true, tf: '1h', done: 0, total: 3 });   // pushed when it starts
  await expect(env.ctrl.scanIntraday('4h', 5e9)).rejects.toThrow('A scan is already running.');
  expect(env.ctrl.status().intradayScan).toEqual({ running: true, tf: '1h', done: 0, total: 3 });      // the refusal leaves it alone
  s.release();
  expect(await run).toEqual({ ended: 'done', scanned: 3, failed: 0, total: 3 });
  expect(s.fetches.sort()).toEqual(['ASII', 'BBCA', 'TLKM']);
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
  expect(env.statuses.at(-1)!.intradayScan).toEqual(IDLE_SCAN);                                        // pushed when it ends
  expect(env.statuses.some(st => st.intradayScan.running && st.intradayScan.done === 3)).toBe(true);   // and the final count
});
it.skipIf(realProRuntime === null)('a scan the runner refuses leaves the status idle and rejects with the runner\'s own text', async () => {
  await scanEnv();
  await expect(env.ctrl.scanIntraday('1h', 1e15)).rejects.toThrow(SCAN_NO_STOCKS);
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
  expect(env.statuses.at(-1)!.intradayScan).toEqual(IDLE_SCAN);
  env.ctrl.setProvider('eodhd');
  await expect(env.ctrl.scanIntraday('1h', 5e9)).rejects.toThrow(NEEDS_YAHOO);
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
});
it.skipIf(realProRuntime === null)('Sync now during a scan runs once, after the scan, however often it is pressed', async () => {
  const s = await scanEnv();
  const run = env.ctrl.scanIntraday('1h', 5e9);
  const a = env.ctrl.syncNow(), b = env.ctrl.syncNow();
  expect(b).toBe(a);
  await new Promise(r => setImmediate(r));
  expect(s.syncs()).toBe(0);
  expect(env.ctrl.status().sync.running).toBe(false);
  s.release();
  await run;
  expect((await Promise.all([a, b])).map(o => o.status)).toEqual(['ok', 'ok']);
  expect(s.syncs()).toBe(1);
  await env.ctrl.whenIdle();
  expect(s.syncs()).toBe(1);
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });       // after the scan, Sync now syncs at once again
  expect(s.syncs()).toBe(2);
});
it.skipIf(realProRuntime === null)('Sync now pressed during a scan that is then stopped syncs once, after the scan', async () => {
  const s = await scanEnv();
  const run = env.ctrl.scanIntraday('4h', 5e9);
  const a = env.ctrl.syncNow();
  env.ctrl.stopIntradayScan();
  expect(env.ctrl.syncNow()).toBe(a);
  s.release();
  expect((await run).ended).toBe('stopped');
  expect(await a).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(s.syncs()).toBe(1);
});
it.skipIf(realProRuntime === null)('the auto-sync check counts a running scan as a sync in progress', async () => {
  const s = await scanEnv();
  env.addTradingDay('2026-10-12');                                    // the check is due otherwise: 18:00 WIB, data through 2026-10-09
  const run = env.ctrl.scanIntraday('1h', 5e9);
  expect(await env.ctrl.maybeAutoSync()).toBeNull();
  expect(s.syncs()).toBe(0);
  s.release(); await run;
  expect(await env.ctrl.maybeAutoSync()).toMatchObject({ status: 'ok' });
  expect(s.syncs()).toBe(1);
});
it.skipIf(realProRuntime === null)('the provider cannot be switched during a scan, and a stopped scan ends as stopped', async () => {
  const s = await scanEnv();
  const run = env.ctrl.scanIntraday('1h', 5e9);
  expect(() => env.ctrl.setProvider('eodhd')).toThrow('Wait for the scan to finish before switching the data provider.');
  expect(env.ctrl.provider()).toBe('yahoo');
  env.ctrl.stopIntradayScan();
  s.release();
  expect((await run).ended).toBe('stopped');
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
  env.ctrl.setProvider('eodhd');                                      // once it ended, the switch works
  expect(env.ctrl.provider()).toBe('eodhd');
});
/** A relay that answers one 5-bar page of 1h history and records each call; with `serves` the add-on is serving. */
function addonDeps(serves: boolean) {
  const calls: { path: string; query: Record<string, string> }[] = [];
  const rows = [2, 3, 4].map(h => ({ ts: `2026-10-09T0${h}:00:00Z`, open: 5, high: 6, low: 4, close: 5, volume: 10 }));
  const addonRelay = {
    link: async () => { throw new Error('unused'); }, status: async () => { throw new Error('unused'); },
    get: async (path: string, query: Record<string, string>) => { calls.push({ path, query }); return { status: 200, body: { data: rows, meta: { next_cursor: null } } }; },
  };
  return { calls, deps: { addonRelay, addonServes: () => serves } as Partial<ControllerDeps> };
}
it('the status says addonIntraday only when the pick is the add-on and it serves (so never with the switch off)', () => {
  env = makeAppEnv({ deps: addonDeps(true).deps });
  expect(env.ctrl.status().addonIntraday).toBe(false);                 // serving, but Yahoo is picked
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  expect(env.ctrl.status().addonIntraday).toBe(true);
  env = makeAppEnv({ deps: addonDeps(false).deps });                   // not serving: the switch is off, or the plan ended
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  expect(env.ctrl.status().addonIntraday).toBe(false);
  env = makeAppEnv({});
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  expect(env.ctrl.status().addonIntraday).toBe(false);                 // no add-on wired at all
});
it('the status says whether the add-on serves, for the scalp panel', () => {
  env = makeAppEnv({ deps: addonDeps(true).deps });
  expect(env.ctrl.status().addonServes).toBe(true);
  env = makeAppEnv({ deps: addonDeps(false).deps });
  expect(env.ctrl.status().addonServes).toBe(false);
  env = makeAppEnv({});
  expect(env.ctrl.status().addonServes).toBe(false);
});
it('the status carries the closing snapshot status when wired, so Settings follows each pass', () => {
  let snap: { last: number | null; missed30: number } | null = { last: null, missed30: 0 };
  env = makeAppEnv({ deps: { addonSnapshot: () => snap } });
  expect(env.ctrl.status().addonSnapshot).toEqual({ last: null, missed30: 0 });
  snap = null;
  expect(env.ctrl.status().addonSnapshot).toBeNull();
  env = makeAppEnv({});
  expect('addonSnapshot' in env.ctrl.status()).toBe(false);
});
it('loadIntraday asks the add-on when it is picked and serves, with no Yahoo provider or notice needed', async () => {
  const { calls, deps } = addonDeps(true);
  env = makeAppEnv({ accepted: [], deps });
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  const r = await env.ctrl.loadIntraday('BBCA', '1h');
  expect(calls).toHaveLength(1);
  expect(calls[0].path).toBe('/v1/prices/intraday');
  expect(r.bars.map(b => b.t)).toEqual([202610090900, 202610091000, 202610091100]);
  expect(r.bars[0].v).toBe(10);
});
it('loadIntraday stays on the provider while the add-on is picked but does not serve, or serves but is not picked', async () => {
  const notServing = addonDeps(false);
  env = makeAppEnv({ accepted: [], deps: notServing.deps });
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  await expect(env.ctrl.loadIntraday('BBCA', '1h')).rejects.toThrow(NEEDS_YAHOO);
  expect(notServing.calls).toHaveLength(0);
  const notPicked = addonDeps(true);
  env = makeAppEnv({ accepted: [], deps: notPicked.deps });
  await expect(env.ctrl.loadIntraday('BBCA', '1h')).rejects.toThrow(NEEDS_YAHOO);
  expect(notPicked.calls).toHaveLength(0);
});
it('a failed add-on load rejects with a sentence naming the add-on and its code, not with Yahoo bars', async () => {
  const { deps } = addonDeps(true);
  deps.addonRelay = { ...deps.addonRelay!, get: async () => ({ status: 402, body: { error: { code: 'plan_upgrade_required' } } }) };
  env = makeAppEnv({ deps });
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  await expect(env.ctrl.loadIntraday('BBCA', '1h')).rejects.toThrow('Arthara live (add-on) could not load intraday bars (plan_upgrade_required)');
});
it.skipIf(realProRuntime === null)('the intraday scanner still asks Yahoo with the add-on picked and serving', async () => {
  const { calls, deps } = addonDeps(true);
  const s = await scanEnv({ deps });
  setSetting(env.db, KEYS.intradaySource, 'artharaAddon');
  const run = env.ctrl.scanIntraday('1h', 5e9);
  s.release();
  expect(await run).toEqual({ ended: 'done', scanned: 3, failed: 0, total: 3 });
  expect(s.fetches.sort()).toEqual(['ASII', 'BBCA', 'TLKM']);
  expect(calls).toHaveLength(0);
});
it.skipIf(realProRuntime === null)('a status push that throws mid-scan never fails the scan', async () => {
  let failing = false;
  const s = await scanEnv({ deps: { emit: () => { if (failing) throw new Error('Object has been destroyed'); } } });
  failing = true;
  const run = env.ctrl.scanIntraday('1h', 5e9);
  s.release();
  expect(await run).toEqual({ ended: 'done', scanned: 3, failed: 0, total: 3 });
  expect(env.ctrl.status().intradayScan).toEqual(IDLE_SCAN);
});
it.skipIf(realProRuntime === null)('intraday scan progress is pushed at most every 250 ms, plus the start and the final count', async () => {
  const s = await scanEnv();
  vi.spyOn(performance, 'now').mockReturnValue(1000);                 // the clock stands still: only the start and the final count may push
  env.statuses.length = 0;
  const run = env.ctrl.scanIntraday('1h', 5e9);
  s.release(); await run;
  expect(env.statuses.map(st => st.intradayScan.done)).toEqual([0, 3, 0]);
  expect(env.statuses.map(st => st.intradayScan.running)).toEqual([true, true, false]);
});

/**
 * A controller on the fake data with Yahoo active and an add-on whose scan the test scripts: `runs` lists each scan asked for, and
 * `outcome(tf)` decides how it ends. No scan has run when it returns: the set-up sync used EODHD, which has no intraday bars.
 */
async function autoScanEnv(o: { outcome?: (tf: string) => Promise<IntradayScanOutcome>; deps?: Partial<ControllerDeps>; worker?: WorkerClient } = {}) {
  const runs: [string, number][] = [];
  const runtime: ProResearchRuntime = { ...fakeProRuntime(), createIntradayScan: () => ({
    run: (tf, floor) => { runs.push([tf, floor]); return o.outcome?.(tf) ?? Promise.resolve(SCANNED); }, stop: () => {}, running: false,
  }) };
  env = makeAppEnv({ ...(o.worker ? { worker: o.worker } : {}), deps: {
    proResearch: () => runtime,
    makeProvider: () => withoutForeignBars(createProvider('eodhd', { token: TOKEN, fetch: env.fake.fetch, sleep: async () => {} }), env.fake),
    ...o.deps,
  } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(runs).toEqual([]);
  env.ctrl.setProvider('yahoo');
  return { runs };
}
const SCANNED: IntradayScanOutcome = { ended: 'done', scanned: 3, failed: 0, total: 3 };

it('a finished sync scans 1h and then 4h at the default traded-value floor', async () => {
  const s = await autoScanEnv();
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(s.runs).toEqual([['1h', 5e9], ['4h', 5e9]]);
});
it('the scan after a sync keeps the floor of the timeframe\'s last scan', async () => {
  const s = await autoScanEnv();
  replaceTimeframePatterns(env.db, '4h', [], { ...SCANNED, at: 1, minAvgValue: 2e9, engineVersion: ENGINE_VERSION });
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  expect(s.runs).toEqual([['1h', 5e9], ['4h', 2e9]]);
});
it('the scan after a sync waits for the pattern rescan', async () => {
  let finishRescan!: () => void;
  let gate: Promise<void> = Promise.resolve();
  const s = await autoScanEnv({ worker: scriptedWorker(async () => { await gate; return NONE; }) });
  gate = new Promise(r => { finishRescan = r; });
  await env.ctrl.syncNow();
  await new Promise(r => setImmediate(r));
  expect(s.runs).toEqual([]);
  finishRescan();
  await env.ctrl.whenIdle();
  expect(s.runs.map(([tf]) => tf)).toEqual(['1h', '4h']);
});
it('a sync scans nothing without the add-on', async () => {
  const s = await autoScanEnv({ deps: { proResearch: () => null } });
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  expect(s.runs).toEqual([]);
  expect(env.logs.filter(l => l.includes('intraday scan'))).toEqual([]);
});
it('a sync from a provider without intraday bars scans nothing', async () => {
  const s = await autoScanEnv();
  env.ctrl.setProvider('eodhd');
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  expect(s.runs).toEqual([]);
  expect(env.logs.filter(l => l.includes('intraday scan'))).toEqual([]);
});
it('a sync that failed scans nothing', async () => {
  const s = await autoScanEnv();
  env.fake.override = () => { throw new TypeError('fetch failed'); };
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'network_error' });
  await env.ctrl.whenIdle();
  expect(s.runs).toEqual([]);
});
it.each(['stopped', 'aborted'] as const)('a 1h scan that ends %s leaves the 4h one out', async ended => {
  const s = await autoScanEnv({ outcome: async () => ({ ended, scanned: 1, failed: 0, total: 3 }) });
  await env.ctrl.syncNow(); await env.ctrl.whenIdle();
  expect(s.runs.map(([tf]) => tf)).toEqual(['1h']);
});
it('a scan after a sync that fails is logged and leaves the sync\'s outcome alone', async () => {
  const s = await autoScanEnv({ outcome: () => Promise.reject(new Error('boom')) });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(s.runs.map(([tf]) => tf)).toEqual(['1h']);
  expect(env.logs.filter(l => l.includes('intraday scan'))).toEqual(['warn intraday scan after the sync: 1h failed']);
});
it('Sync now pressed during the scan after a sync runs before the 4h scan, and both timeframes are scanned after it', async () => {
  let finishScan!: () => void;
  let gate: Promise<void> = new Promise(r => { finishScan = r; });
  const s = await autoScanEnv({ outcome: async () => { await gate; return SCANNED; } });
  await env.ctrl.syncNow();
  await vi.waitFor(() => expect(s.runs).toHaveLength(1));
  const next = env.ctrl.syncNow();
  finishScan();
  gate = Promise.resolve();
  expect(await next).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(s.runs.map(([tf]) => tf)).toEqual(['1h', '1h', '4h']);
  expect(env.logs.filter(l => l.startsWith('warn intraday scan'))).toEqual([]);
});

type HistoryQuery = Parameters<ArtharaAddonClient['intradayHistory']>[0];
type HistoryPage = Awaited<ReturnType<ArtharaAddonClient['intradayHistory']>>;
const EMPTY_HISTORY = (): HistoryPage => ({ rows: [], meta: { asOf: null, cost: 0, nextCursor: null, from: null, to: null } });
/** An in-memory intraday store for the controller, closed after the test, plus a fake add-on history that records its queries. */
function storeHistory(handler?: (q: HistoryQuery) => Promise<HistoryPage> | HistoryPage) {
  const store = openIntradayStoreDb(':memory:');
  extraStores.push(store);
  const calls: HistoryQuery[] = [];
  const history: ArtharaAddonClient['intradayHistory'] = async (q) => {
    calls.push({ ...q, codes: [...q.codes] });
    return (await handler?.(q)) ?? EMPTY_HISTORY();
  };
  return { store, file: ':memory:', arthara: (): ArtharaAddonClient['intradayHistory'] => history, calls };
}

it('the store runs after a sync when the setting is on and Pro Research is unlocked', async () => {
  const h = storeHistory();
  env = makeAppEnv({ deps: { intradayStore: { store: h.store, file: h.file, arthara: h.arthara } } });
  setSetting(env.db, KEYS.intradayStore, 'on');
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(h.calls.map(c => [c.codes, c.interval])).toEqual([
    [['BBCA'], '5m'], [['BBCA'], '1h'], [['ASII'], '5m'], [['ASII'], '1h'],
  ]);
  expect(JSON.parse(getStoreStamp(h.store, 'lastRun')!)).toMatchObject({ ended: 'done', source: 'arthara', series: 4, stored: 0, failed: 0 });
  expect(env.logs).toContain('info intraday store: done, 4 series, 0 bars, 0 failed');
});
it('the store does not run when the setting is off', async () => {
  const h = storeHistory();
  env = makeAppEnv({ deps: { intradayStore: { store: h.store, file: h.file, arthara: h.arthara } } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(h.calls).toEqual([]);
  expect(getStoreStamp(h.store, 'lastRun')).toBeNull();
  expect(env.ctrl.status().intradayStore).toEqual({ running: false, done: 0, total: 0, startedAt: null });
});
it('turning the store on starts a run and status shows its progress', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let first = true;
  const h = storeHistory(async () => {
    if (first) { first = false; await gate; }
    return EMPTY_HISTORY();
  });
  env = makeAppEnv({ deps: { intradayStore: { store: h.store, file: h.file, arthara: h.arthara } } });
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  env.statuses.length = 0;
  env.ctrl.setIntradayStore(true);
  expect(getSetting(env.db, KEYS.intradayStore)).toBe('on');
  expect(env.ctrl.status().intradayStore).toEqual({ running: true, done: 0, total: 4, startedAt: NOW.getTime() });
  expect(env.statuses.at(-1)!.intradayStore).toEqual({ running: true, done: 0, total: 4, startedAt: NOW.getTime() });
  release();
  await env.ctrl.whenIdle();
  expect(env.ctrl.status().intradayStore).toEqual({ running: false, done: 0, total: 0, startedAt: null });
  expect(env.statuses.at(-1)!.intradayStore).toEqual({ running: false, done: 0, total: 0, startedAt: null });
  expect(env.statuses.some(s => s.intradayStore.running && s.intradayStore.done === 4 && s.intradayStore.total === 4)).toBe(true);
  expect(h.calls).toHaveLength(4);
});
it('a sync during a store run stops it and syncs', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let first = true;
  const h = storeHistory(async () => {
    if (first) { first = false; await gate; }
    return EMPTY_HISTORY();
  });
  env = makeAppEnv({ deps: { intradayStore: { store: h.store, file: h.file, arthara: h.arthara } } });
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  const syncs = (): number => env.db.prepare('SELECT COUNT(*) FROM sync_runs').pluck().get() as number;
  const before = syncs();
  env.ctrl.setIntradayStore(true);
  expect(env.ctrl.status().intradayStore).toEqual({ running: true, done: 0, total: 4, startedAt: NOW.getTime() });
  const a = env.ctrl.syncNow();
  expect(env.ctrl.syncNow()).toBe(a);
  await new Promise(r => setImmediate(r));
  expect(syncs()).toBe(before);
  expect(env.ctrl.status().sync.running).toBe(false);
  release();
  expect(await a).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(syncs()).toBe(before + 1);
  expect(env.logs).toContain('info intraday store: stopped, 1 series, 0 bars, 0 failed');
  expect(env.ctrl.status().intradayStore).toEqual({ running: false, done: 0, total: 0, startedAt: null });
});
it('the store is backed up with the daily backups as intraday-YYYYMMDD.sqlite', async () => {
  const h = storeHistory();
  env = makeAppEnv({ deps: { intradayStore: { store: h.store, file: h.file, arthara: h.arthara } } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(listBackups(env.backupDir, 'intraday').map(f => basename(f))).toEqual(['intraday-20261012.sqlite']);
});

it('a prune that fails is logged and the auto-sync check still runs', async () => {
  env = makeAppEnv();
  env.db.exec('DROP VIEW bars_all; DROP TABLE bars_live');
  env.setNow(new Date('2026-10-13T01:00:00Z'));
  await expect(env.ctrl.maybeAutoSync()).resolves.toBeNull();
  expect(env.logs.some(l => l.startsWith('warn could not prune live bars'))).toBe(true);
});

/** A fake Arthara client whose `usage()` waits for `release()`; `usageCalls()` counts the runs that asked. */
function gatedArthara(o: Parameters<typeof fakeClient>[0] = {}) {
  const client = fakeClient(o);
  const usage = client.usage;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let n = 0;
  client.usage = async () => { n++; await gate; return usage(); };
  return { client, release, usageCalls: () => n };
}
/** `lastRun` without what differs between two runs of the same sync: its id and its times. */
const runShape = (e: AppEnv) => {
  const r = lastRun(e.db);
  return r && { kind: r.kind, apiCalls: r.apiCalls, status: r.status, message: r.message };
};
const ARTHARA_IDLE = { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 };
const attemptOf = (asOf: number | null): ArtharaAttempt =>
  ({ at: 1, asOf, calls: 0, brokers: 0, flow: 0, historyLeft: 0, ended: 'idle', message: 'nothing to collect' });
const flat = (v: number): Bar[] => DATES.map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v }));

it('without the Arthara dependency the status says no run and none starts', async () => {
  env = makeAppEnv();
  expect(env.ctrl.status().arthara).toEqual(ARTHARA_IDLE);
  expect(await env.ctrl.startArthara()).toBeNull();
  expect(await env.ctrl.ensureBrokers('BBCA')).toEqual({ state: 'off' });
  expect(await env.ctrl.ensureFlow('BBCA')).toEqual({ state: 'off' });
  expect(env.ctrl.flowVersion()).toBe(0);
  expect(env.ctrl.artharaClient()).toBeNull();
  await expect(env.ctrl.maybeArthara()).resolves.toBeUndefined();
});
it('a sync has the same outcome, message and follow-ups with a key as without', async () => {
  const plain = makeAppEnv();
  const outcome = await plain.ctrl.syncNow();
  await plain.ctrl.whenIdle();
  try {
    env = makeAppEnv({ arthara: { client: fakeClient() } });
    expect(await env.ctrl.syncNow()).toEqual(outcome);
    await env.ctrl.whenIdle();
    expect(runShape(env)).toEqual(runShape(plain));
    expect(listBackups(env.backupDir).map(f => basename(f))).toEqual(listBackups(plain.backupDir).map(f => basename(f)));
    expect(staleTickers(env.db, 'D', ENGINE_VERSION)).toEqual([]);
    expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ ended: 'idle' });   // a run did follow the sync
  } finally {
    plain.cleanup();
  }
});
it('starts an Arthara run after a sync, without waiting for it', async () => {
  const a = gatedArthara();
  env = makeAppEnv({ arthara: { client: a.client } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  expect(a.usageCalls()).toBe(1);
  expect(env.ctrl.status().arthara).toMatchObject({ running: true });
  expect(env.statuses.at(-1)!.arthara.running).toBe(true);
  a.release();
  await env.ctrl.whenIdle();
  expect(env.ctrl.status().arthara).toMatchObject({ running: false, lastAttempt: { ended: 'idle' } });
  expect(env.statuses.at(-1)!.arthara.running).toBe(false);
});
it('starts none without a key, and none without the agreement', async () => {
  const a = gatedArthara();
  a.release();
  env = makeAppEnv({ arthara: { client: a.client, key: null } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(await env.ctrl.startArthara()).toBeNull();
  expect(env.ctrl.artharaClient()).toBeNull();
  expect(env.ctrl.status().arthara).toEqual(ARTHARA_IDLE);
  env.cleanup();

  env = makeAppEnv({ arthara: { client: a.client } });
  deleteSetting(env.db, KEYS.artharaNotice);
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(await env.ctrl.startArthara()).toBeNull();
  expect(a.usageCalls()).toBe(0);
});
it('does not start a second run while one runs', async () => {
  const a = gatedArthara();
  env = makeAppEnv({ arthara: { client: a.client } });
  const first = env.ctrl.startArthara();
  expect(await env.ctrl.startArthara()).toBeNull();
  a.release();
  expect(await first).toMatchObject({ ended: 'idle' });
  expect(a.usageCalls()).toBe(1);
  expect(await env.ctrl.startArthara()).toMatchObject({ ended: 'idle' });   // once it ended, another may start
  env.ax!.close();                                                          // the app is quitting
  expect(await env.ctrl.startArthara()).toBeNull();
  await env.ctrl.maybeArthara();
  expect(a.usageCalls()).toBe(2);
});
it.skipIf(realProRuntime === null)('a Sync now works while an Arthara run is in flight', async () => {
  const a = gatedArthara();
  env = makeAppEnv({ arthara: { client: a.client }, deps: { proResearch: () => realProRuntime } });
  const run = env.ctrl.startArthara();
  expect(env.ctrl.status()).toMatchObject({ arthara: { running: true }, sync: { running: false } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await expect(env.ctrl.scanIntraday('1h', 5e9)).rejects.toThrow(NEEDS_YAHOO);   // the provider gate refuses it, not the run
  env.ctrl.setProvider('yahoo');
  expect(env.ctrl.provider()).toBe('yahoo');
  a.release();
  await run;
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(1);                                               // the sync's own run was refused: one ran already
});
it('the status carries the run\'s progress and its last attempt', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const client = fakeClient({ answer: async (q, n) => { if (n === 1) await gate; return oneDay(q, n); } });
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  seedTickers(env.db, { AAAA: flat(1e8), BBBB: flat(1e8) });
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, BROKER_NAMES_STAMP, today);
  env.statuses.length = 0;
  const run = env.ctrl.startArthara();
  expect(env.statuses.at(-1)!.arthara).toEqual({ ...ARTHARA_IDLE, running: true });   // pushed when it starts
  while (client.summaryCalls.length === 0) await new Promise(r => setImmediate(r));
  expect(env.ctrl.status().arthara).toEqual({ running: true, calls: 0, done: 0, total: 2, lastAttempt: null, flowVersion: 0 });
  release();
  const attempt = await run;
  expect(attempt).toMatchObject({ ended: 'done', brokers: 2, calls: 1 });
  expect(env.statuses.some(s => s.arthara.running && s.arthara.done === 2 && s.arthara.total === 2 && s.arthara.calls === 1)).toBe(true);
  expect(env.ctrl.status().arthara).toEqual({ ...ARTHARA_IDLE, lastAttempt: attempt });
  expect(env.statuses.at(-1)!.arthara).toEqual({ ...ARTHARA_IDLE, lastAttempt: attempt });   // pushed when it ends
});
/** A run over three stocks a call apart, held at its first broker-summary call until `release()`. */
async function heldRun() {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const client = fakeClient({ batchMax: 1, answer: async (q, n) => { if (n === 1) await gate; return oneDay(q, n); } });
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  seedTickers(env.db, { AAAA: flat(1e8), BBBB: flat(1e8), CCCC: flat(1e8) });
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, BROKER_NAMES_STAMP, today);
  const run = env.ctrl.startArthara();
  while (client.summaryCalls.length === 0) await new Promise(r => setImmediate(r));
  return { client, release, run };
}
it('removing the key stops a run in flight before its next call', async () => {
  const { client, release, run } = await heldRun();
  deleteSetting(env.db, KEYS.artharaKey);
  env.ctrl.artharaChanged();
  release();
  expect(await run).toMatchObject({ ended: 'stopped', calls: 1, message: 'stopped: the key or the collection mode changed' });
  expect(client.summaryCalls).toHaveLength(1);
});
it('leaving the sweep modes stops a run in flight before its next call', async () => {
  const { client, release, run } = await heldRun();
  writeArtharaSettings(env.db, { brokersMode: 'open' });
  release();
  expect(await run).toMatchObject({ ended: 'stopped', calls: 1 });
  expect(client.summaryCalls).toHaveLength(1);
});
it('a run goes on while the key and a sweep mode stay', async () => {
  const { client, release, run } = await heldRun();
  writeArtharaSettings(env.db, { brokersMode: 'weekly', reserve: 400 });
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  release();
  expect(await run).toMatchObject({ ended: 'done', calls: 3 });
  expect(client.summaryCalls).toHaveLength(3);
});
it('setting the flow mode to open mid-run ends the flow part and keeps the broker sweep', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const client = fakeClient({
    batchMax: 1,
    flow: async (q, n) => {
      if (n === 1) await gate;
      return { rows: [], meta: { asOf: DATES[29], cost: 1, nextCursor: null, from: q.from, to: q.to } };
    },
  });
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  seedTickers(env.db, { AAAA: flat(1e8), BBBB: flat(1e8), CCCC: flat(1e8) });
  writeArtharaSettings(env.db, { brokersMode: 'daily', flowMode: 'daily' });
  setStamp(env.ax!, BROKER_NAMES_STAMP, today);
  const run = env.ctrl.startArthara();
  while (client.flowCalls.length === 0) await new Promise(r => setImmediate(r));
  writeArtharaSettings(env.db, { flowMode: 'open' });
  release();
  expect(await run).toMatchObject({ ended: 'done', flow: 1, brokers: 3 });
  expect(client.callOrder).toEqual(['flow', 'brokers', 'brokers', 'brokers']);
});
it('Arthara progress is pushed at most every 250 ms, plus the first and the last', async () => {
  const client = fakeClient({ batchMax: 1 });
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  seedTickers(env.db, { AAAA: flat(1e8), BBBB: flat(1e8), CCCC: flat(1e8) });
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, BROKER_NAMES_STAMP, today);
  vi.spyOn(performance, 'now').mockReturnValue(1000);                 // the clock stands still
  env.statuses.length = 0;
  await env.ctrl.startArthara();
  expect(env.statuses.map(s => [s.arthara.running, s.arthara.done])).toEqual([[true, 0], [true, 0], [true, 3], [false, 0]]);
});
it('the evening check starts a run only when the as-of moved', async () => {
  let brokers = 20261113;
  const a = gatedArthara({ asOf: () => brokers });
  a.release();
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);                                                     // Mon 16 Nov, 20:00 WIB
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, ARTHARA_ATTEMPT_STAMP, attemptOf(20261113));
  await env.ctrl.maybeArthara();
  expect(a.client.eodCalls).toBe(1);
  expect(a.usageCalls()).toBe(0);
  brokers = 20261116;
  await env.ctrl.maybeArthara();
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(1);
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261116 });
  await env.ctrl.maybeArthara();                                               // today is collected: no more asking
  expect(a.client.eodCalls).toBe(3);                                           // the check's two asks and the run's own
  expect(a.usageCalls()).toBe(1);
});
it('the flow version rises after a run that stored flow and after an on-demand fetch that did', async () => {
  const client = fakeClient();
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  seedTickers(env.db, { AAAA: flat(1e8) });
  writeArtharaSettings(env.db, { flowMode: 'daily' });
  expect(env.ctrl.status().arthara.flowVersion).toBe(0);
  env.statuses.length = 0;
  expect(await env.ctrl.startArthara()).toMatchObject({ flow: 1 });
  expect(env.ctrl.flowVersion()).toBe(1);
  expect(env.statuses.at(-1)!.arthara.flowVersion).toBe(1);                   // pushed

  env.statuses.length = 0;
  expect(await env.ctrl.ensureFlow('BBBB')).toEqual({ state: 'updated' });
  expect(env.ctrl.status().arthara.flowVersion).toBe(2);
  expect(env.statuses.at(-1)!.arthara.flowVersion).toBe(2);                   // pushed

  expect(await env.ctrl.ensureFlow('AAAA')).toEqual({ state: 'fresh' });      // the run covered it
  expect(await env.ctrl.startArthara()).toMatchObject({ flow: 0 });           // nothing was due
  expect(env.ctrl.flowVersion()).toBe(2);
});
it('the evening check asks when only the flow mode sweeps', async () => {
  const a = gatedArthara();
  a.release();
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'open', flowMode: 'daily' });
  setStamp(env.ax!, ARTHARA_ATTEMPT_STAMP, attemptOf(20261112));
  await env.ctrl.maybeArthara();
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(1);
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261113 });
});
it('the evening check starts no run while a swept dataset has no as-of', async () => {
  const a = gatedArthara({ asOf: 20261116, flowAsOf: null });                 // brokers published, flow not at all
  a.release();
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily', flowMode: 'daily' });  // no run yet: nothing seen to compare with
  await env.ctrl.maybeArthara();
  await env.ctrl.whenIdle();
  expect(a.client.eodCalls).toBe(1);
  expect(a.usageCalls()).toBe(0);                                              // no run
  expect(env.ctrl.status().arthara.lastAttempt).toBeNull();
  await env.ctrl.maybeArthara();                                               // the check is not over for the day: it asks again
  expect(a.client.eodCalls).toBe(2);
});
it('the evening check starts a second run when flow is published after brokers', async () => {
  let flow = 20261113;
  const a = gatedArthara();
  a.release();
  a.client.eodStatus = async () => {
    a.client.eodCalls++;
    return { today, tradingDay: true, session: 20261116, asOf: { brokers: 20261116, flow } };
  };
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily', flowMode: 'daily' });
  setStamp(env.ax!, ARTHARA_ATTEMPT_STAMP, attemptOf(20261112));
  await env.ctrl.maybeArthara();
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(1);
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261113 });   // run 1 saw the older flow as-of

  await env.ctrl.maybeArthara();                                               // flow is still 20261113: no run
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(1);

  flow = 20261116;
  await env.ctrl.maybeArthara();
  await env.ctrl.whenIdle();
  expect(a.usageCalls()).toBe(2);
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261116 });
  const asked = a.client.eodCalls;
  await env.ctrl.maybeArthara();                                               // the session is collected: no more asking
  expect(a.client.eodCalls).toBe(asked);
});
it('the evening check asks nothing outside a weekday evening, outside a sweep mode, or without a key', async () => {
  const a = gatedArthara();
  a.release();
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);
  await env.ctrl.maybeArthara();                                               // the default mode is open
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  env.setNow(new Date('2026-11-16T09:59:00Z'));                                // 16:59 WIB
  await env.ctrl.maybeArthara();
  env.setNow(ARTHARA_NOW);
  deleteSetting(env.db, KEYS.artharaKey);
  env.ctrl.artharaChanged();
  await env.ctrl.maybeArthara();
  expect(a.client.eodCalls).toBe(0);
});
it('the evening check stops asking for the day once the session is collected or the day is not a trading day', async () => {
  // Not a trading day: asked once, then not again that day.
  const holiday = fakeClient();
  holiday.eodStatus = async () => { holiday.eodCalls++; return { today, tradingDay: false, session: 20261113, asOf: { brokers: 20261113, flow: 20261113 } }; };
  env = makeAppEnv({ arthara: { client: holiday } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, ARTHARA_ATTEMPT_STAMP, attemptOf(20261112));
  await env.ctrl.maybeArthara();
  await env.ctrl.maybeArthara();
  expect(holiday.eodCalls).toBe(1);
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261112 });   // no run
  env.setNow(new Date('2026-11-17T13:00:00Z'));                                // the next weekday asks again
  await env.ctrl.maybeArthara();
  expect(holiday.eodCalls).toBe(2);
  await env.ctrl.whenIdle();
  env.cleanup();

  // The session is collected: a run saw the as-of of the session Arthara names, though that is before today's date.
  const client = fakeClient();
  client.eodStatus = async () => { client.eodCalls++; return { today, tradingDay: true, session: 20261113, asOf: { brokers: 20261113, flow: 20261113 } }; };
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  setStamp(env.ax!, ARTHARA_ATTEMPT_STAMP, attemptOf(20261112));
  await env.ctrl.maybeArthara();
  expect(env.ctrl.status().arthara.lastAttempt).toMatchObject({ asOf: 20261113 });   // a run
  const asked = client.eodCalls;
  await env.ctrl.maybeArthara();
  expect(client.eodCalls).toBe(asked);
});
it('the evening check asks nothing while a sync runs', async () => {
  const a = gatedArthara();
  env = makeAppEnv({ arthara: { client: a.client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  const sync = env.ctrl.syncNow();
  await env.ctrl.maybeArthara();
  expect(a.client.eodCalls).toBe(0);
  await sync;
  a.release();
  await env.ctrl.whenIdle();
});
it('the evening check asks no more that day after a run it started stopped or failed', async () => {
  const usages = [
    () => Promise.reject(new Error('socket hang up')),
    () => Promise.reject(new ArtharaError('invalid_key', 'The API key is not valid', { status: 401, stop: true })),
  ];
  for (const [i, usage] of usages.entries()) {
    if (i > 0) env.cleanup();
    const client = fakeClient({ usage });
    env = makeAppEnv({ arthara: { client } });
    env.setNow(ARTHARA_NOW);
    writeArtharaSettings(env.db, { brokersMode: 'daily' });
    await env.ctrl.maybeArthara();
    expect(env.ctrl.status().arthara.lastAttempt?.ended).toMatch(/^(failed|stopped)$/);
    expect(client.eodCalls).toBe(1);
    await env.ctrl.maybeArthara();
    expect(client.eodCalls).toBe(1);
    env.setNow(new Date('2026-11-17T13:00:00Z'));                               // the next weekday asks again
    await env.ctrl.maybeArthara();
    expect(client.eodCalls).toBe(2);
    await env.ctrl.whenIdle();
  }
});
it('a failing EOD status ends the evening check quietly, and the next check asks again', async () => {
  const client = fakeClient({ eod: () => Promise.reject(new Error('offline')) });
  let asks = 0;
  const failing = client.eodStatus;
  client.eodStatus = () => { asks++; return failing(); };
  env = makeAppEnv({ arthara: { client } });
  env.setNow(ARTHARA_NOW);
  writeArtharaSettings(env.db, { brokersMode: 'daily' });
  await expect(env.ctrl.maybeArthara()).resolves.toBeUndefined();
  await env.ctrl.maybeArthara();
  expect(asks).toBe(2);
  expect(env.logs.some(l => l.startsWith('warn') && l.includes('offline'))).toBe(true);
  expect(env.ctrl.status().arthara.lastAttempt).toBeNull();
});
it('a closed or unreadable Arthara database reads as idle with the last attempt read, and is logged once', async () => {
  env = makeAppEnv({ arthara: { client: fakeClient() } });
  const attempt = await env.ctrl.startArthara();
  expect(env.ctrl.status().arthara).toEqual({ ...ARTHARA_IDLE, lastAttempt: attempt });
  env.ax!.exec('DROP TABLE stamps');
  expect(env.ctrl.status().arthara).toEqual({ ...ARTHARA_IDLE, lastAttempt: attempt });
  env.ctrl.pushStatus();
  expect(env.statuses.at(-1)!.arthara.lastAttempt).toEqual(attempt);
  expect(env.logs.filter(l => l.startsWith('warn could not read the Arthara run outcome'))).toHaveLength(1);
  env.ax!.close();
  expect(env.ctrl.status().arthara).toEqual({ ...ARTHARA_IDLE, lastAttempt: attempt });
});
it('the client is shared and made again after the key changes', () => {
  const made: string[] = [];
  const ax = openArtharaDb(':memory:');
  env = makeAppEnv({ deps: { arthara: { ax, makeClient: key => { made.push(key); return fakeClient(); } } } });
  expect(env.ctrl.artharaClient()).toBeNull();                       // no key yet
  saveArtharaKey(env.db, fakeSafe, 'ak_live_one');
  env.ctrl.artharaChanged();
  const first = env.ctrl.artharaClient();
  expect(first).not.toBeNull();
  expect(env.ctrl.artharaClient()).toBe(first);
  saveArtharaKey(env.db, fakeSafe, 'ak_live_two');
  env.ctrl.artharaChanged();
  expect(env.ctrl.artharaClient()).not.toBe(first);
  expect(made).toEqual(['ak_live_one', 'ak_live_two']);
  ax.close();
});
it('the log scrubber keeps the Arthara key beside the provider token', () => {
  env = makeAppEnv({ arthara: { client: fakeClient() } });
  env.ctrl.artharaChanged();
  expect(env.secrets.at(-1)).toEqual(['SECRET123', ARTHARA_KEY]);
  env.ctrl.saveToken('NEWTOKEN9');
  expect(env.secrets.at(-1)).toEqual(['NEWTOKEN9', ARTHARA_KEY]);
  env.ctrl.clearToken();
  expect(env.secrets.at(-1)).toEqual([ARTHARA_KEY]);
  env.ctrl.setProvider('yahoo');
  expect(env.secrets.at(-1)).toEqual([ARTHARA_KEY]);
  deleteSetting(env.db, KEYS.artharaKey);
  env.ctrl.artharaChanged();
  expect(env.secrets.at(-1)).toEqual([]);
});

// ---- Fundamentals from Arthara ----
const FUNDAMENTALS_META = { asOf: null, cost: 1, nextCursor: null, from: null, to: null };
const fundamentalsPage = (codes: readonly string[]): ArtharaPage<FundamentalRow> =>
  ({ rows: codes.map(code => ({ code, field: 'valuation.shares_outstanding', value: 1e9, currency: null })), meta: FUNDAMENTALS_META });
/** The stock exchanges the price provider's screener was asked for, in order. */
const screenerExchanges = (e: AppEnv): string[] =>
  e.fake.requests.filter(u => u.pathname === '/api/screener').map(u => JSON.parse(u.searchParams.get('filters')!)[0][2]);
/** A fake Arthara client whose fundamentals calls are recorded; the first one waits for `release()`, `asked` resolves once it was sent. */
function gatedFundamentals() {
  const client = fakeClient();
  const asks: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let wasAsked!: () => void;
  const asked = new Promise<void>(r => { wasAsked = r; });
  client.fundamentals = q => {
    asks.push([...q.codes]);
    wasAsked();
    const page = fundamentalsPage(q.codes);
    return asks.length === 1 ? gate.then(() => page) : Promise.resolve(page);
  };
  return { client, asks, release, asked };
}

it('does not start the fundamentals run with the source on prices, without a key, or while another run is going', async () => {
  env = makeAppEnv();
  writeFundamentalsSource(env.db, 'arthara');
  expect(await env.ctrl.startFundamentals()).toBeNull();                       // no Arthara dependency
  env.cleanup();

  const a = gatedArthara();
  env = makeAppEnv({ arthara: { client: a.client, key: null } });
  writeFundamentalsSource(env.db, 'arthara');
  expect(await env.ctrl.startFundamentals()).toBeNull();                       // no key
  env.cleanup();

  env = makeAppEnv({ arthara: { client: a.client } });
  deleteSetting(env.db, KEYS.artharaNotice);
  writeFundamentalsSource(env.db, 'arthara');
  expect(await env.ctrl.startFundamentals()).toBeNull();                       // a key without the agreement is not ready
  env.cleanup();

  env = makeAppEnv({ arthara: { client: a.client } });
  expect(await env.ctrl.startFundamentals()).toBeNull();                       // the source is the price provider (the default)
  writeFundamentalsSource(env.db, 'arthara');
  const collector = env.ctrl.startArthara();                                   // the collector holds the slot
  expect(await env.ctrl.startFundamentals()).toBeNull();
  a.release();
  await collector;
  expect(await env.ctrl.startFundamentals()).toMatchObject({ ended: 'idle' }); // once it ended, the run starts (nothing is due before a sync)
  env.ax!.close();                                                             // the app is quitting
  expect(await env.ctrl.startFundamentals()).toBeNull();
});
it('holds the Arthara slot while the fundamentals run is going, so no collector starts', async () => {
  const f = gatedFundamentals();
  env = makeAppEnv({ arthara: { client: f.client } });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });            // the source is prices: no fundamentals run follows
  await env.ctrl.whenIdle();
  expect(f.asks).toEqual([]);
  const collected = env.ctrl.status().arthara.lastAttempt;
  expect(collected).not.toBeNull();
  const version = env.ctrl.flowVersion();

  writeFundamentalsSource(env.db, 'arthara');
  const run = env.ctrl.startFundamentals();
  await f.asked;
  expect(env.ctrl.status().arthara.running).toBe(true);
  expect(await env.ctrl.startArthara()).toBeNull();                            // no collector beside it
  expect(await env.ctrl.startFundamentals()).toBeNull();                       // nor a second fundamentals run
  f.release();
  expect(await run).toMatchObject({ ended: 'done', stocks: 3, left: 0 });
  expect(f.asks.map(codes => [...codes].sort())).toEqual([['ASII', 'BBCA', 'TLKM']]);
  expect(env.ctrl.status().arthara).toMatchObject({ running: false, lastAttempt: collected });   // not recorded as a collector attempt
  expect(env.ctrl.flowVersion()).toBe(version);
  expect(await env.ctrl.startArthara()).not.toBeNull();                        // once it ended, a collector starts
});
it('skips the price provider IDX snapshot when fundamentals come from Arthara, and keeps the US one', async () => {
  const plain = makeAppEnv();
  const outcome = await plain.ctrl.syncNow();
  await plain.ctrl.whenIdle();
  try {
    const f = gatedFundamentals();
    f.release();
    env = makeAppEnv({ arthara: { client: f.client } });
    writeFundamentalsSource(env.db, 'arthara');
    expect(await env.ctrl.syncNow()).toEqual(outcome);
    await env.ctrl.whenIdle();
    expect(screenerExchanges(env)).toEqual(['NYSE', 'NASDAQ']);
    expect(env.ctrl.status().callsToday).toBe(8 + 2 * 5);
    expect(runShape(env)).toMatchObject({ kind: runShape(plain)!.kind, status: runShape(plain)!.status, message: runShape(plain)!.message });
    expect(f.asks.flat().sort()).toEqual(['ASII', 'BBCA', 'TLKM']);         // the run after the sync read them from Arthara
    expect(listSnapshot(env.db, 'IDX').map(s => s.code).sort()).toEqual(['ASII', 'BBCA', 'TLKM']);
  } finally {
    plain.cleanup();
  }
});
it('still takes the price provider snapshot when Arthara is picked but has no ready key', async () => {
  const f = gatedFundamentals();
  f.release();
  env = makeAppEnv({ arthara: { client: f.client, key: null } });
  writeFundamentalsSource(env.db, 'arthara');
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
  await env.ctrl.whenIdle();
  expect(screenerExchanges(env)).toEqual(['JK', 'NYSE', 'NASDAQ']);
  expect(listSnapshot(env.db, 'IDX').map(s => s.code)).toEqual(['ASII', 'BBCA', 'TLKM']);
  expect(f.asks).toEqual([]);
});
it('the fundamentals run starts after a sync, never from the 10-minute check', async () => {
  const f = gatedFundamentals();
  f.release();
  let usage = 0;
  const accountOf = f.client.usage;
  f.client.usage = () => { usage++; return accountOf(); };
  // An Invezgo run that fails leaves its sessions missing, so the 10-minute check has a chain to start once released.
  const failing = fakeInvezgo({ brokers: ['AA', 'BB', 'CC'], answer: () => { throw new Error('disk full'); } });
  env = makeAppEnv({ arthara: { client: f.client }, invezgo: failing });
  writeExtraSource(env.db, 'invezgo');
  saveInvezgoKey(env.db, fakeSafe, 'ivz_live_test_key');
  writeInvezgoSettings(env.db, { mode: 'daily' });
  expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });            // the source is prices: no fundamentals run follows
  await env.ctrl.whenIdle();
  expect([usage, f.asks.length]).toEqual([0, 0]);

  writeFundamentalsSource(env.db, 'arthara');                                  // the stocks are now due
  env.ctrl.invezgoChanged();                                                   // releases the check the failed run held back
  const asked = failing.asks.length;
  await env.ctrl.maybeExtra();
  await env.ctrl.whenIdle();
  expect(failing.asks.length).toBeGreaterThan(asked);                          // the check did start its chain
  expect([usage, f.asks.length]).toEqual([0, 0]);                              // without fundamentals

  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  expect(usage).toBe(1);                                                       // the run after the sync read the account
  expect(f.asks.flat().sort()).toEqual(['ASII', 'BBCA', 'TLKM']);
});
it('a fundamentals run that ends after the source went back to prices leaves the snapshot expired', async () => {
  const f = gatedFundamentals();
  env = makeAppEnv({ arthara: { client: f.client } });
  await env.ctrl.syncNow();
  await env.ctrl.whenIdle();
  writeFundamentalsSource(env.db, 'arthara');
  const run = env.ctrl.startFundamentals();
  await f.asked;
  writeFundamentalsSource(env.db, 'prices');
  setSnapshotInfo(env.db, { ...getSnapshotInfo(env.db)!, date: 0 });
  f.release();
  await run;
  expect(getSnapshotInfo(env.db)?.date).toBe(0);                               // the next sync takes the price provider's again
});

it('with the add-on as the source, a run goes through the add-on client only while it serves, and no key is made', async () => {
  const made: string[] = [];
  const addonClient = fakeClient();
  let serves = false;
  const ax = openArtharaDb(':memory:');
  env = makeAppEnv({ deps: { arthara: { ax, addonClient, makeClient: key => { made.push(key); return fakeClient(); } }, addonServes: () => serves } });
  saveArtharaKey(env.db, fakeSafe, ARTHARA_KEY);                               // an own key exists, and must stay out of it
  env.ctrl.artharaChanged();
  writeExtraSource(env.db, 'artharaAddon');
  expect(await env.ctrl.startArthara()).toBeNull();                            // not serving: nothing starts
  expect(addonClient.eodCalls).toBe(0);
  serves = true;
  expect(await env.ctrl.startArthara()).toMatchObject({ ended: 'idle' });
  expect(addonClient.eodCalls).toBe(1);                                        // the run asked the add-on client
  expect(made).toEqual([]);                                                    // the own-key client was never made: no key, and no 'addon', went to it
  ax.close();
});

it('reports the Pro Research install state the updater sets and pushes the status on each change', () => {
  env = makeAppEnv();
  expect(env.ctrl.status().proResearchInstall).toEqual({ state: 'idle' });

  env.ctrl.setProResearchInstall({ state: 'installing' });
  expect(env.ctrl.status().proResearchInstall).toEqual({ state: 'installing' });

  const failed = { state: 'failed' as const, message: 'Pro Research could not be installed: no network. It will try again.' };
  env.ctrl.setProResearchInstall(failed);
  expect(env.statuses.at(-1)?.proResearchInstall).toEqual(failed);
});
