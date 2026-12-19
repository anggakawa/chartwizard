import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENGINE_VERSION, scanSeries, type Bar } from '../../src/engine';
import { upsertBars } from '../../src/main/db/bars';
import { openDb, type Db } from '../../src/main/db/open';
import type { LiveBar } from '../../src/main/db/live';
import { replaceLiveBars } from '../../src/main/db/live';
import { getTickerPatterns, invalidateScans, scanMarkerKey, staleTickers } from '../../src/main/db/patterns';
import { getJson } from '../../src/main/db/settings';
import { addDaysYmd } from '../../src/main/sync/dates';
import { recordFullFetch, recordIncrement } from '../../src/main/db/sync-state';
import { rescanStale, scanChart, type JobLog, type RescanOptions, type ScanFn } from '../../src/worker/jobs';
import { REG_BULL_ANCHORS, seedTickers } from '../helpers/app-db';
import { concatBars, flatBars, randomWalk, synth } from '../helpers/synth';

// Lets a test run code right after the job reads a ticker's bars, i.e. between the job's two reads of that ticker.
const afterGetBars = vi.hoisted(() => ({ hook: undefined as (() => void) | undefined }));
vi.mock('../../src/main/db/bars', async importOriginal => {
  const m = await importOriginal<typeof import('../../src/main/db/bars')>();
  return { ...m, getBars: (...a: Parameters<typeof m.getBars>) => { const r = m.getBars(...a); afterGetBars.hook?.(); return r; } };
});

const REGB = synth(REG_BULL_ANCHORS);
let db: Db; const logs: string[] = [];
const log: JobLog = (level, msg) => logs.push(`${level} ${msg}`);
const opts = (o: Partial<RescanOptions> = {}): RescanOptions => ({ db, cacheVersion: ENGINE_VERSION, cfg: {}, log, ...o });
beforeEach(() => { db = openDb(':memory:'); logs.length = 0; afterGetBars.hook = undefined; });
afterEach(() => { db.close(); });

it('scanChart returns full-history hits', () => {
  expect(scanChart(REGB, {}, { label: 'REGB D', log })).toEqual({ hits: scanSeries(REGB), detectorErrors: [] });
});
it('scanChart reports each failing detector once, logs every failure and keeps the other hits', () => {
  const scan: ScanFn = (bars, o) => { o?.onError?.('cup', new Error('x')); o?.onError?.('cup', new Error('y')); return scanSeries(bars, o); };
  const r = scanChart(REGB, {}, { label: 'REGB D', log, scan });
  expect(r.detectorErrors).toEqual(['cup']);
  expect(logs).toEqual(['warn detector cup failed on REGB D: x', 'warn detector cup failed on REGB D: y']);
  expect(r.hits.some(h => h.name === 'double_bottom')).toBe(true);
});
it('rescanStale stores live daily and weekly hits with bar dates and marks the ticker fresh', async () => {
  seedTickers(db, { REGB });
  const progress: number[][] = [];
  expect(await rescanStale(opts({ onProgress: (d, t) => progress.push([d, t]) }))).toEqual({ scanned: 2, failed: 0 });
  expect(progress).toEqual([[1, 2], [2, 2]]);
  const daily = getTickerPatterns(db, 'REGB', 'D');
  expect(daily.find(p => p.hit.name === 'double_bottom'))
    .toMatchObject({ startDate: 20200326, endDate: 20200520, computedThrough: 20200522, engineVersion: ENGINE_VERSION });
  expect(daily.every(p => p.hit.endIdx >= 102 - 20)).toBe(true);
  expect(getTickerPatterns(db, 'REGB', 'W').every(p => p.computedThrough === 20200522)).toBe(true);
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual([]);
  expect(staleTickers(db, 'W', ENGINE_VERSION)).toEqual([]);
  expect(await rescanStale(opts())).toEqual({ scanned: 0, failed: 0 });
});
it('a new cache version rescans every ticker with that version and its live window', async () => {
  seedTickers(db, { REGB }); await rescanStale(opts());
  expect(await rescanStale(opts({ cacheVersion: '1.0.0+deadbeef', cfg: { liveBars: 5 } }))).toEqual({ scanned: 2, failed: 0 });
  expect(getTickerPatterns(db, 'REGB', 'D').every(p => p.engineVersion === '1.0.0+deadbeef' && p.hit.endIdx >= 97)).toBe(true);
});
it('a ticker whose scan throws is logged, skipped and left stale; the others are stored', async () => {
  seedTickers(db, { BADX: concatBars(flatBars(7, 50)), REGB });
  const scan: ScanFn = (bars, o) => { if (bars[0].c === 7) throw new Error('boom'); return scanSeries(bars, o); };
  expect(await rescanStale(opts({ scan }))).toEqual({ scanned: 2, failed: 2 });
  expect(logs).toEqual(['error scan failed for BADX D: boom', 'error scan failed for BADX W: boom']);
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['BADX']);
  expect(getTickerPatterns(db, 'REGB', 'D').length).toBeGreaterThan(0);
});
it('a hit outside the bar dates fails the store for that ticker only, which stays stale for the next pass', async () => {
  seedTickers(db, { BADX: concatBars(flatBars(7, 50)), REGB });
  const [anyHit] = scanSeries(REGB);
  const scan: ScanFn = (bars, o) => (bars[0].c === 7 ? [{ ...anyHit, startIdx: 0, endIdx: bars.length }] : scanSeries(bars, o));
  expect(await rescanStale(opts({ scan }))).toEqual({ scanned: 2, failed: 2 });
  expect(logs).toEqual([
    'error scan failed for BADX D: pattern index 50 is outside the 50 bars of BADX',
    'error scan failed for BADX W: pattern index 11 is outside the 11 bars of BADX',
  ]);
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['BADX']);
  expect(staleTickers(db, 'W', ENGINE_VERSION)).toEqual(['BADX']);
  expect(getTickerPatterns(db, 'BADX', 'D')).toEqual([]);
  expect(getTickerPatterns(db, 'REGB', 'D').length).toBeGreaterThan(0);
});
it('detector errors are logged with ticker and timeframe and the scan continues', async () => {
  seedTickers(db, { REGB });
  const scan: ScanFn = (bars, o) => { o?.onError?.('lines', new Error('bad fit')); return scanSeries(bars, o); };
  expect(await rescanStale(opts({ scan }))).toEqual({ scanned: 2, failed: 0 });
  expect(logs).toEqual(['warn detector lines failed on REGB D: bad fit', 'warn detector lines failed on REGB W: bad fit']);
});
it('an interrupted rescan resumes with only the unscanned tickers', async () => {
  seedTickers(db, { AAAA: REGB, BBBB: REGB, CCCC: REGB });
  await expect(rescanStale(opts({ onProgress: d => { if (d === 3) throw new Error('killed'); } }))).rejects.toThrow('killed');
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['CCCC']);           // AAAA D, AAAA W, BBBB D were written
  expect(staleTickers(db, 'W', ENGINE_VERSION)).toEqual(['BBBB', 'CCCC']);
  expect(await rescanStale(opts())).toEqual({ scanned: 3, failed: 0 });
});
it('a full refetch that lands during a scan leaves the ticker stale instead of marking old-basis hits fresh', async () => {
  seedTickers(db, { REGB });
  const scan: ScanFn = (bars, o) => {
    recordFullFetch(db, 'REGB', { firstDate: 20200102, lastDate: 20200522, atIso: '2026-10-13T11:00:00.000Z' }); invalidateScans(db, 'REGB');
    return scanSeries(bars, o);
  };
  expect(await rescanStale(opts({ scan }))).toEqual({ scanned: 0, failed: 0 });
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['REGB']);
});
const appendNextBar = () => {
  upsertBars(db, [{ code: 'REGB', date: 20200525, open: 115, high: 116.5, low: 114.5, close: 116, adjClose: 116, volume: 1000, suspect: false }]);
  recordIncrement(db, 'REGB', 20200525);
};
it('a daily sync that lands during a scan stores nothing, so the new bar is scanned next pass', async () => {
  seedTickers(db, { REGB });
  const scan: ScanFn = (bars, o) => { appendNextBar(); return scanSeries(bars, o); };
  expect(await rescanStale(opts({ scan }))).toEqual({ scanned: 0, failed: 0 });
  expect(getTickerPatterns(db, 'REGB', 'D')).toEqual([]);
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['REGB']);
});
it('a sync that commits right after the bars are read cannot mark the older bars as scanned through the new date', async () => {
  seedTickers(db, { REGB });
  afterGetBars.hook = () => { afterGetBars.hook = undefined; appendNextBar(); };
  await rescanStale(opts());
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['REGB']);
  expect(staleTickers(db, 'W', ENGINE_VERSION)).toEqual(['REGB']);
});
it('every scan gets a bars array of its own', async () => {
  seedTickers(db, { AAAA: REGB, BBBB: REGB });
  const seen: Bar[][] = [];
  const scan: ScanFn = (bars, o) => { seen.push(bars); return scanSeries(bars, o); };
  await rescanStale(opts({ scan }));
  await rescanStale(opts({ scan, cacheVersion: '1.0.0+deadbeef' }));
  expect(seen).toHaveLength(8);
  expect(new Set(seen).size).toBe(8);
});
it('rescan throughput fits the 2-minute full-exchange budget (950 tickers × D + W)', async () => {
  seedTickers(db, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`RW${String(i).padStart(2, '0')}`, randomWalk(i + 1, 2700)])));
  // Warm the JIT over the whole rescan path, not just scanSeries: a cold pass spends over 1 s of CPU compiling on V8's
  // background threads, a one-off cost that the × 95 below would inflate. Then the best of 3 passes (each under a new
  // cache version, so all 20 jobs run), as the engine's budget test takes its best sample.
  await rescanStale(opts({ cacheVersion: 'warm-up' }));
  let best = Infinity;
  for (const cacheVersion of ['1.0.0+aaaaaaaa', '1.0.0+bbbbbbbb', ENGINE_VERSION]) {
    const c0 = process.cpuUsage();                                // CPU time, so parallel Vitest workers do not count
    expect(await rescanStale(opts({ cacheVersion }))).toEqual({ scanned: 20, failed: 0 });
    const d = process.cpuUsage(c0);
    best = Math.min(best, (d.user + d.system) / 1000);
  }
  expect((best / 10) * 950).toBeLessThan(120_000);
}, 60_000);
it('rescanStale scans through the live bar, records its quote time, and stores nothing when a live refresh lands mid-scan', async () => {
  seedTickers(db, { REGB });
  const day = addDaysYmd(REGB.at(-1)!.t, 1);
  const live = (asOf: number): LiveBar => ({ code: 'REGB', date: day, open: 100, high: 101, low: 99, close: 100, adjClose: 100, volume: 1000, asOf });
  replaceLiveBars(db, [live(1000)]);
  expect(await rescanStale(opts())).toEqual({ scanned: 2, failed: 0 });
  expect(getJson(db, scanMarkerKey('D', 'REGB'))).toMatchObject({ computedThrough: day, liveAsOf: 1000 });
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual([]);

  replaceLiveBars(db, [live(2000)]);
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['REGB']);
  afterGetBars.hook = () => { afterGetBars.hook = undefined; replaceLiveBars(db, [live(3000)]); };
  expect(await rescanStale(opts())).toEqual({ scanned: 0, failed: 0 });
  expect(staleTickers(db, 'D', ENGINE_VERSION)).toEqual(['REGB']);
});
