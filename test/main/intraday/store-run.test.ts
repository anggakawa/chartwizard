import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ArtharaAddonClient } from '../../../src/main/arthara-addon/arthara-client';
import { ArtharaError } from '../../../src/main/arthara/client';
import { markSeries, openIntradayStoreDb, readStoredBars, seriesInfo, upsertBars } from '../../../src/main/db/intraday-store';
import type { Db } from '../../../src/main/db/open';
import { createStoreRun, STORE_CONCURRENCY, STORE_MAX_PAGES, STORE_RUNNING, type StoreRunDeps } from '../../../src/main/intraday/store-run';
import type { Log } from '../../../src/main/log';
import type { DataProvider, IntradayBars } from '../../../src/main/providers/types';
import type { IntradayTf, StoredTf } from '../../../src/shared/intraday';
import type { Bar } from '../../../src/shared/types';

const NOW = new Date('2026-12-18T02:30:00Z'); // 09:30 WIB
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

const bar = (t: number, c = 100): Bar => ({ t, o: c, h: c + 1, l: c - 1, c, v: 1000 });

type HistoryQuery = Parameters<ArtharaAddonClient['intradayHistory']>[0];
type HistoryPage = Awaited<ReturnType<ArtharaAddonClient['intradayHistory']>>;

const page = (rows: { code: string; bar: Bar }[], nextCursor: string | null = null): HistoryPage => ({
  rows,
  meta: { asOf: null, cost: 0, nextCursor, from: null, to: null },
});

function fakeHistory(handler: (q: HistoryQuery) => HistoryPage | Promise<HistoryPage>) {
  const calls: HistoryQuery[] = [];
  const fn: ArtharaAddonClient['intradayHistory'] = async (q) => {
    calls.push({ ...q, codes: [...q.codes] });
    return handler(q);
  };
  return { calls, fn };
}

function fakeYahoo(handler: (code: string, tf: StoredTf) => IntradayBars | Promise<IntradayBars>) {
  const calls: { code: string; tf: IntradayTf }[] = [];
  const intraday = async (code: string, tf: IntradayTf): Promise<IntradayBars> => {
    calls.push({ code, tf });
    return handler(code, tf as StoredTf);
  };
  const provider: Required<Pick<DataProvider, 'intraday'>> = { intraday };
  return { calls, provider };
}

let store: Db;
let infos: string[];
let warns: string[];
let progress: [number, number][];

beforeEach(() => {
  store = openIntradayStoreDb(':memory:');
  infos = [];
  warns = [];
  progress = [];
});
afterEach(() => store.close());

const log: Log = {
  info(msg) { infos.push(msg); },
  warn(msg) { warns.push(msg); },
  error() {},
};

const deps = (over: Partial<StoreRunDeps>): StoreRunDeps => ({
  store,
  codes: () => ['BBCA'],
  arthara: () => null,
  yahoo: () => 'Needs Pro Research',
  now: () => NOW,
  log,
  onProgress: (done, total) => progress.push([done, total]),
  ...over,
});

it('backfills a new Arthara series with every page oldest first', async () => {
  const bars = [bar(202612170900), bar(202612170905), bar(202612170910)];
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    if (q.cursor === undefined) {
      return page([{ code: 'BBCA', bar: bars[0] }, { code: 'BBCA', bar: bars[1] }], 'c1');
    }
    return page([{ code: 'BBCA', bar: bars[2] }], null);
  });
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 3, failed: 0, message: null });
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual(bars);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({
    source: 'arthara', firstT: 202612170900, lastT: 202612170910, complete: true,
  });
  const calls5 = h.calls.filter(c => c.interval === '5m');
  expect(calls5).toHaveLength(2);
  expect(calls5[0].codes).toEqual(['BBCA']);
  expect(calls5[0].to).toBe(20261218);
  expect('from' in calls5[0]).toBe(false);
  expect(calls5[0].cursor).toBeUndefined();
  expect(calls5[1].codes).toEqual(['BBCA']);
  expect(calls5[1].cursor).toBe('c1');
  expect('from' in calls5[1]).toBe(false);
});

it('ends a backfill on an empty page and marks the series complete', async () => {
  const h = fakeHistory(() => page([], 'never-followed'));
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({ source: 'arthara', firstT: null, lastT: null, complete: true });
  expect(seriesInfo(store, 'BBCA', '1h')).toMatchObject({ source: 'arthara', firstT: null, lastT: null, complete: true });
  expect(h.calls).toHaveLength(2);
  expect(h.calls.some(c => c.cursor !== undefined)).toBe(false);
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 0, failed: 0 });
});

it('resumes an incomplete Arthara backfill from its first stored day', async () => {
  const oldA = bar(202601150950, 100);
  const oldB = bar(202601150955, 101);
  upsertBars(store, 'BBCA', '5m', 'arthara', [oldA, oldB]);
  const replacement = bar(202601150950, 105);
  const newBar = bar(202601151000, 106);
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    return page([
      { code: 'BBCA', bar: replacement },
      { code: 'BBCA', bar: oldB },
      { code: 'BBCA', bar: newBar },
    ], null);
  });
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  const calls5 = h.calls.filter(c => c.interval === '5m');
  expect(calls5).toHaveLength(1);
  expect('from' in calls5[0]).toBe(false);
  expect(calls5[0].to).toBe(20260115);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([replacement, oldB, newBar]);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({
    source: 'arthara', firstT: 202601150950, lastT: 202601151000, complete: true,
  });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 3, failed: 0 });
});

it('tops up complete Arthara series in batches of 25 from the oldest last day', async () => {
  const codes = Array.from({ length: 30 }, (_, i) => `C${String(i + 1).padStart(2, '0')}`);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const day = 20261230 - i;
    for (const tf of ['5m', '1h'] as const) {
      upsertBars(store, code, tf, 'arthara', [bar(day * 10000 + 900)]);
      markSeries(store, code, tf, { complete: true });
    }
  }
  const h = fakeHistory(() => page([]));
  const out = await createStoreRun(deps({ codes: () => codes, arthara: () => h.fn })).run();
  const calls5 = h.calls.filter(c => c.interval === '5m');
  const reversed = [...codes].reverse();
  expect(calls5).toHaveLength(2);
  expect(calls5[0].codes).toEqual(reversed.slice(0, 25));
  expect(calls5[0].codes).toHaveLength(25);
  expect(calls5[0].from).toBe(20261201);
  expect(calls5[0].to).toBe(20261218);
  expect(calls5[1].codes).toEqual(reversed.slice(25));
  expect(calls5[1].codes).toHaveLength(5);
  expect(calls5[1].from).toBe(20261226);
  expect(calls5[1].to).toBe(20261218);
  expect(seriesInfo(store, codes[0], '5m')).toMatchObject({ complete: true, toppedUpAt: NOW_SEC });
  expect(seriesInfo(store, codes[0], '1h')).toMatchObject({ complete: true, toppedUpAt: NOW_SEC });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 60, stored: 0, failed: 0 });
});

it('re-backfills a Yahoo series from Arthara and replaces its bars', async () => {
  upsertBars(store, 'BBCA', '5m', 'yahoo', [bar(202612160900, 50)]);
  markSeries(store, 'BBCA', '5m', { complete: true });
  const fresh = bar(202612170900, 100);
  const h = fakeHistory((q) => (q.interval === '5m' ? page([{ code: 'BBCA', bar: fresh }], null) : page([], null)));
  const y = fakeYahoo(() => ({ bars: [], asOf: null }));
  const out = await createStoreRun(deps({ arthara: () => h.fn, yahoo: () => y.provider })).run();
  expect(y.calls).toHaveLength(0);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([fresh]);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({ source: 'arthara', complete: true });
  const calls5 = h.calls.filter(c => c.interval === '5m');
  expect(calls5).toHaveLength(1);
  expect('from' in calls5[0]).toBe(false);
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 1, failed: 0 });
});

it('does not top up an Arthara series from Yahoo while the add-on is not serving', async () => {
  const stored = bar(202612170900, 100);
  for (const tf of ['5m', '1h'] as const) {
    upsertBars(store, 'BBCA', tf, 'arthara', [stored]);
    markSeries(store, 'BBCA', tf, { complete: true });
  }
  const y = fakeYahoo(() => ({ bars: [bar(202612180900, 200)], asOf: null }));
  const out = await createStoreRun(deps({ arthara: () => null, yahoo: () => y.provider })).run();
  expect(y.calls).toHaveLength(0);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([stored]);
  expect(readStoredBars(store, 'BBCA', '1h')).toEqual([stored]);
  expect(out).toMatchObject({ ended: 'done', source: 'yahoo', series: 0, stored: 0, failed: 0 });
});

it('stores Yahoo bars for a new series and drops the forming bar', async () => {
  const y = fakeYahoo((_code, tf) => ({
    bars: tf === '5m'
      ? [bar(202612180925, 100), bar(202612180930, 101)]
      : [bar(202612180800, 90), bar(202612180900, 91)],
    asOf: null,
  }));
  const out = await createStoreRun(deps({ arthara: () => null, yahoo: () => y.provider })).run();
  expect(y.calls).toEqual([{ code: 'BBCA', tf: '5m' }, { code: 'BBCA', tf: '1h' }]);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([bar(202612180925, 100)]);
  expect(readStoredBars(store, 'BBCA', '1h')).toEqual([bar(202612180800, 90)]);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({
    source: 'yahoo', firstT: 202612180925, lastT: 202612180925, complete: true, toppedUpAt: NOW_SEC,
  });
  expect(seriesInfo(store, 'BBCA', '1h')).toMatchObject({
    source: 'yahoo', firstT: 202612180800, lastT: 202612180800, complete: true, toppedUpAt: NOW_SEC,
  });
  expect(out).toMatchObject({ ended: 'done', source: 'yahoo', series: 2, stored: 2, failed: 0, message: null });
});

it("refuses with the provider's text when no source is available", async () => {
  const out = await createStoreRun(deps({ arthara: () => null, yahoo: () => 'Needs Pro Research' })).run();
  expect(out).toEqual({
    ended: 'refused', source: null, series: 0, stored: 0, failed: 0, message: 'Needs Pro Research',
  });
  expect(seriesInfo(store, 'BBCA', '5m')).toBeNull();
  expect(progress).toEqual([]);
});

it('stops at once on daily_cap', async () => {
  const err = new ArtharaError('daily_cap', 'The daily cap is used up', { stop: true });
  const h = fakeHistory(() => { throw err; });
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  expect(h.calls).toHaveLength(1);
  expect(out).toMatchObject({
    ended: 'aborted', source: 'arthara', series: 0, stored: 0, failed: 1, message: 'The daily cap is used up',
  });
  expect(warns).toEqual(['intraday store BBCA 5m: The daily cap is used up']);
  expect(seriesInfo(store, 'BBCA', '5m')).toBeNull();
});

it('aborts after five failures in a row and counts them', async () => {
  let n = 0;
  const h = fakeHistory(() => {
    n += 1;
    throw new Error(`failure ${n}`);
  });
  const out = await createStoreRun(deps({ codes: () => ['AAAA', 'BBBB', 'CCCC'], arthara: () => h.fn })).run();
  expect(h.calls).toHaveLength(6);
  expect(out).toMatchObject({ ended: 'aborted', source: 'arthara', series: 0, stored: 0, failed: 6, message: 'failure 5' });
  expect(warns).toEqual([
    'intraday store AAAA 5m: failure 1',
    'intraday store AAAA 1h: failure 2',
    'intraday store BBBB 5m: failure 3',
    'intraday store BBBB 1h: failure 4',
    'intraday store CCCC 5m: failure 5',
    'intraday store CCCC 1h: failure 6',
  ]);
});

it('stop() ends the run as stopped after the call in flight', async () => {
  const stored = bar(202612170900, 100);
  const calls: HistoryQuery[] = [];
  let run: ReturnType<typeof createStoreRun>;
  const fn: ArtharaAddonClient['intradayHistory'] = async (q) => {
    calls.push({ ...q, codes: [...q.codes] });
    run.stop();
    return q.interval === '5m' ? page([{ code: 'AAAA', bar: stored }], null) : page([], null);
  };
  run = createStoreRun(deps({ codes: () => ['AAAA', 'BBBB'], arthara: () => fn }));
  const out = await run.run();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ codes: ['AAAA'], interval: '5m' });
  expect(readStoredBars(store, 'AAAA', '5m')).toEqual([stored]);
  expect(seriesInfo(store, 'AAAA', '5m')).toMatchObject({ source: 'arthara', complete: true });
  expect(out).toMatchObject({ ended: 'stopped', source: 'arthara', series: 1, stored: 1, failed: 0, message: null });
  expect(run.running()).toBe(false);
});

it('does nothing when there are no codes', async () => {
  const h = fakeHistory(() => page([]));
  const out = await createStoreRun(deps({ codes: () => [], arthara: () => h.fn })).run();
  expect(out).toEqual({ ended: 'done', source: 'arthara', series: 0, stored: 0, failed: 0, message: null });
  expect(h.calls).toEqual([]);
  expect(progress).toEqual([[0, 0]]);
});

it('rejects a second run while one is running', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  const h = fakeHistory(async () => {
    if (first) {
      first = false;
      await gate;
    }
    return page([], null);
  });
  const run = createStoreRun(deps({ codes: () => ['AAAA'], arthara: () => h.fn }));
  const active = run.run();
  expect(run.running()).toBe(true);
  await expect(run.run()).rejects.toThrow(STORE_RUNNING);
  release();
  await active;
  expect(run.running()).toBe(false);
});

it('leaves a top-up chunk unchanged when it throws and counts one failure', async () => {
  const old = bar(202612170900, 100);
  upsertBars(store, 'AAAA', '5m', 'arthara', [old]);
  markSeries(store, 'AAAA', '5m', { complete: true });
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    if (q.cursor === undefined) return page([{ code: 'AAAA', bar: bar(202612180900, 999) }], 'c1');
    throw new Error('top-up failed');
  });
  const out = await createStoreRun(deps({ codes: () => ['AAAA'], arthara: () => h.fn })).run();
  expect(readStoredBars(store, 'AAAA', '5m')).toEqual([old]);
  expect(seriesInfo(store, 'AAAA', '5m')).toMatchObject({ complete: true, toppedUpAt: null });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 1, stored: 0, failed: 1, message: null });
  expect(warns).toEqual(['intraday store AAAA 5m: top-up failed']);
  expect(progress).toEqual([[0, 2], [1, 2], [2, 2]]);
});

it('a resumed Arthara backfill reads older bars, ending at the first stored day', async () => {
  const older = bar(202612090900, 90);
  const first = bar(202612100900, 100);
  const newest = bar(202612170900, 110);
  upsertBars(store, 'BBCA', '5m', 'arthara', [first, newest]);
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    return page([{ code: 'BBCA', bar: older }, { code: 'BBCA', bar: first }], null);
  });
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  const calls5 = h.calls.filter(c => c.interval === '5m');
  expect(calls5).toHaveLength(1);
  expect(calls5[0].to).toBe(20261210);
  expect('from' in calls5[0]).toBe(false);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([older, first, newest]);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({
    source: 'arthara', firstT: 202612090900, lastT: 202612170900, complete: true,
  });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 2, failed: 0 });
});

it('a new series backfills from today with no from', async () => {
  const fresh = bar(202612170900, 100);
  const h = fakeHistory((q) => (q.interval === '5m' ? page([{ code: 'BBCA', bar: fresh }], null) : page([], null)));
  const out = await createStoreRun(deps({ arthara: () => h.fn })).run();
  const calls5 = h.calls.filter(c => c.interval === '5m');
  expect(calls5).toHaveLength(1);
  expect(calls5[0].to).toBe(20261218);
  expect('from' in calls5[0]).toBe(false);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([fresh]);
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 1, failed: 0 });
});

it('a top-up that reaches STORE_MAX_PAGES stores nothing and counts a failure', async () => {
  const old = bar(202612170900, 100);
  upsertBars(store, 'AAAA', '5m', 'arthara', [old]);
  markSeries(store, 'AAAA', '5m', { complete: true });
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    return page([{ code: 'AAAA', bar: bar(202612180900, 999) }], 'c1');
  });
  const out = await createStoreRun(deps({ codes: () => ['AAAA'], arthara: () => h.fn })).run();
  expect(h.calls.filter(c => c.interval === '5m')).toHaveLength(STORE_MAX_PAGES);
  expect(readStoredBars(store, 'AAAA', '5m')).toEqual([old]);
  expect(seriesInfo(store, 'AAAA', '5m')).toMatchObject({ lastT: old.t, complete: true, toppedUpAt: null });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', failed: 1 });
  expect(warns).toEqual([
    `intraday store AAAA 5m: Top-up of 1 series needs more than ${STORE_MAX_PAGES} pages`,
  ]);
});

it('runs up to STORE_CONCURRENCY series at once', async () => {
  const gates: (() => void)[] = [];
  let active = 0;
  let peak = 0;
  const h = fakeHistory(() => {
    active += 1;
    peak = Math.max(peak, active);
    return new Promise<HistoryPage>((resolve) => {
      gates.push(() => {
        active -= 1;
        resolve(page([], null));
      });
    });
  });
  const run = createStoreRun(deps({ codes: () => ['AAAA', 'BBBB', 'CCCC'], arthara: () => h.fn }));
  const outcome = run.run();
  let resolved = 0;
  while (resolved < 6) {
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    const batch = gates.splice(0);
    expect(batch.length).toBeGreaterThan(0);
    resolved += batch.length;
    for (const release of batch) release();
  }
  const out = await outcome;
  expect(peak).toBe(STORE_CONCURRENCY);
  expect(h.calls).toHaveLength(6);
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 6, failed: 0 });
});

it('stop lets calls in flight finish and starts no new series', async () => {
  const gates: (() => void)[] = [];
  let active = 0;
  const h = fakeHistory(() => {
    active += 1;
    return new Promise<HistoryPage>((resolve) => {
      gates.push(() => {
        active -= 1;
        resolve(page([], null));
      });
    });
  });
  const run = createStoreRun(deps({ codes: () => ['AAAA', 'BBBB', 'CCCC'], arthara: () => h.fn }));
  const outcome = run.run();
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
  expect(active).toBe(STORE_CONCURRENCY);
  run.stop();
  for (const release of gates.splice(0)) release();
  const out = await outcome;
  expect(h.calls).toHaveLength(STORE_CONCURRENCY);
  expect(out.ended).toBe('stopped');
  expect(seriesInfo(store, 'AAAA', '5m')).toMatchObject({ complete: true });
});

it('a backfill of a ticker Arthara does not list stores it as empty and complete', async () => {
  const h = fakeHistory(() => {
    throw new ArtharaError('invalid_params', 'unknown ticker: ARDO. The list of tickers is at /v1/tickers.', { status: 400 });
  });
  const run = createStoreRun(deps({ codes: () => ['ARDO'], arthara: () => h.fn }));
  const out = await run.run();
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 2, stored: 0, failed: 0, message: null });
  expect(seriesInfo(store, 'ARDO', '5m')).toMatchObject({
    source: 'arthara', firstT: null, lastT: null, complete: true,
  });
  expect(seriesInfo(store, 'ARDO', '1h')).toMatchObject({
    source: 'arthara', firstT: null, lastT: null, complete: true,
  });
  expect(infos).toHaveLength(2);
  expect(infos).toContain('intraday store ARDO 5m: Arthara does not list it; stored as empty');
  expect(infos).toContain('intraday store ARDO 1h: Arthara does not list it; stored as empty');
  const calls = h.calls.length;
  const again = await run.run();
  expect(h.calls).toHaveLength(calls);
  expect(again).toMatchObject({ ended: 'done', source: 'arthara', series: 0, failed: 0, message: null });
});

it('a top-up drops a ticker Arthara no longer lists and retries the rest', async () => {
  const oldBca = bar(202612170900, 100);
  const oldArdo = bar(202612170905, 101);
  for (const [code, b] of [['BBCA', oldBca], ['ARDO', oldArdo]] as const) {
    upsertBars(store, code, '5m', 'arthara', [b]);
    markSeries(store, code, '5m', { complete: true });
  }
  const fresh = bar(202612180900, 105);
  const h = fakeHistory((q) => {
    if (q.interval === '1h') return page([], null);
    if (q.codes.includes('ARDO')) {
      throw new ArtharaError('invalid_params', 'unknown ticker: ARDO. The list of tickers is at /v1/tickers.', { status: 400 });
    }
    return page([{ code: 'BBCA', bar: fresh }], null);
  });
  const out = await createStoreRun(deps({ codes: () => ['BBCA', 'ARDO'], arthara: () => h.fn })).run();
  const calls5 = h.calls.filter((c) => c.interval === '5m');
  expect(calls5).toHaveLength(2);
  expect(calls5[0].codes).toEqual(['ARDO', 'BBCA']);
  expect(calls5[1].codes).toEqual(['BBCA']);
  expect(calls5[1].from).toBe(20261217);
  expect(readStoredBars(store, 'BBCA', '5m')).toEqual([oldBca, fresh]);
  expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({ complete: true, toppedUpAt: NOW_SEC, lastT: fresh.t });
  expect(seriesInfo(store, 'ARDO', '5m')).toMatchObject({
    complete: true, toppedUpAt: NOW_SEC, firstT: oldArdo.t, lastT: oldArdo.t,
  });
  expect(out).toMatchObject({ ended: 'done', source: 'arthara', series: 4, failed: 0, message: null });
  expect(progress.at(-1)).toEqual([4, 4]);
});
