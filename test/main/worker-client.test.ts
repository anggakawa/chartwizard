import { afterEach, beforeEach, expect, it } from 'vitest';
import { ENGINE_VERSION, scanSeries } from '../../src/engine';
import { openArtharaDb, storeBrokerPage, storeFlowPage } from '../../src/main/db/arthara';
import { openBacktestDb } from '../../src/main/db/backtest';
import { upsertBars } from '../../src/main/db/bars';
import { newestIndexDates, storeFlowDay } from '../../src/main/db/foreign-flow';
import { enableFlow } from '../../src/main/flow/settings';
import { createWorkerClient, type WorkerPort } from '../../src/main/worker-client';
import { openDb, type Db } from '../../src/main/db/open';
import { ensureTicker, setUniverse } from '../../src/main/db/tickers';
import { createWorkerHandler } from '../../src/worker/handler';
import type { FromWorker, ToWorker } from '../../src/worker/protocol';
import type { ScanFn } from '../../src/worker/jobs';
import { REG_BULL_ANCHORS, seedTickers } from '../helpers/app-db';
import { captureLog } from '../helpers/log';
import { randomWalk, synth } from '../helpers/synth';
import { inProcessPort, inProcessWorker } from '../helpers/worker';

const REGB = synth(REG_BULL_ANCHORS);
let db: Db; let cap: ReturnType<typeof captureLog>;
beforeEach(() => { db = openDb(':memory:'); cap = captureLog(); });
afterEach(() => { db.close(); });

/** A port the test drives by hand: it records what the client posts and emits the replies the test chooses. */
function scriptedPort() {
  const sent: ToWorker[] = [];
  let kills = 0; let message: (m: FromWorker) => void = () => {}; let exit: (code: number) => void = () => {};
  const port: WorkerPort = { post: m => { sent.push(m); }, onMessage: cb => { message = cb; }, onExit: cb => { exit = cb; }, kill: () => { kills++; } };
  return { port, sent, emit: (m: FromWorker) => message(m), exit: (code: number) => exit(code), kills: () => kills };
}

it('chart round-trips through the worker', async () => {
  expect((await inProcessWorker(db, cap.log).chart(REGB, {}, 'REGB D')).hits).toEqual(scanSeries(REGB));
});
it('rescan forwards progress and resolves with its result', async () => {
  seedTickers(db, { REGB }); const p: number[] = [];
  expect(await inProcessWorker(db, cap.log).rescan(ENGINE_VERSION, {}, d => p.push(d))).toEqual({ scanned: 2, failed: 0 });
  expect(p).toEqual([1, 2]);
});
it('a chart request during a rescan is answered before the rescan finishes', async () => {
  seedTickers(db, Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map((c, i) => [`RW${c}`, randomWalk(i + 1, 1000)])));
  const w = inProcessWorker(db, cap.log); const order: string[] = [];
  const rescan = w.rescan(ENGINE_VERSION, {}).then(() => order.push('rescan'));
  const chart = w.chart(REGB, {}, 'REGB D').then(() => order.push('chart'));
  await Promise.all([rescan, chart]);
  expect(order).toEqual(['chart', 'rescan']);
});
it('worker log lines from rescans and chart scans reach the main log', async () => {
  seedTickers(db, { REGB });
  const scan: ScanFn = (b, o) => { o?.onError?.('lines', new Error('bad fit')); return scanSeries(b, o); };
  const w = inProcessWorker(db, cap.log, scan);
  await w.rescan(ENGINE_VERSION, {});
  expect(cap.lines).toContain('warn detector lines failed on REGB D: bad fit');
  cap.lines.length = 0;
  expect((await w.chart(REGB, {}, 'REGB W')).detectorErrors).toEqual(['lines']);
  expect(cap.lines).toEqual(['warn detector lines failed on REGB W: bad fit']);
});
it('a failing chart scan rejects with the worker message', async () => {
  const w = inProcessWorker(db, cap.log, () => { throw new Error('engine broke'); });
  await expect(w.chart(REGB, {}, 'REGB D')).rejects.toThrow('engine broke');
});
it('a scan that throws something other than an Error rejects with its text', async () => {
  const w = inProcessWorker(db, cap.log, () => { throw 'plain text'; });
  await expect(w.chart(REGB, {}, 'REGB D')).rejects.toThrow('plain text');
});
it('a rescan that throws rejects with the worker message', async () => {
  const closed = openDb(':memory:'); closed.close();
  await expect(inProcessWorker(closed, cap.log).rescan(ENGINE_VERSION, {})).rejects.toThrow('not open');
});
it('a scan job that fails is logged at error level in the main log and counted', async () => {
  seedTickers(db, { REGB });
  const w = inProcessWorker(db, cap.log, () => { throw new Error('boom'); });
  expect(await w.rescan(ENGINE_VERSION, {})).toEqual({ scanned: 0, failed: 2 });
  expect(cap.lines).toEqual(['error scan failed for REGB D: boom', 'error scan failed for REGB W: boom']);
});
it('a worker exit rejects pending requests and the next request respawns it', async () => {
  let spawns = 0; let exit: (code: number) => void = () => {};
  const w = createWorkerClient(() => {
    spawns++;
    if (spawns === 1) return { post: () => setImmediate(() => exit(1)), onMessage: () => {}, onExit: cb => { exit = cb; }, kill: () => {} };
    return inProcessPort(db);
  }, cap.log);
  await expect(w.chart(REGB, {}, 'REGB D')).rejects.toThrow('pattern worker exited with code 1');
  expect((await w.chart(REGB, {}, 'REGB D')).hits.length).toBeGreaterThan(0);
  expect(spawns).toBe(2);
});
it('a worker exit rejects every pending request, whatever its kind', async () => {
  const s = scriptedPort(); const w = createWorkerClient(() => s.port, cap.log);
  const results = Promise.allSettled([w.chart(REGB, {}, 'REGB D'), w.rescan(ENGINE_VERSION, {}), w.chart(REGB, {}, 'REGB W')]);
  s.exit(137);
  expect((await results).map(r => r.status === 'rejected' && r.reason.message))
    .toEqual(Array(3).fill('pattern worker exited with code 137'));
});
it('dispose kills the worker and rejects later requests', async () => {
  let killed = 0; const port = inProcessPort(db);
  const w = createWorkerClient(() => ({ ...port, kill: () => { killed++; } }), cap.log);
  await w.chart(REGB, {}, 'REGB D'); w.dispose();
  expect(killed).toBe(1);
  await expect(w.chart(REGB, {}, 'REGB D')).rejects.toThrow('pattern worker stopped');
});
it('dispose rejects pending requests', async () => {
  const s = scriptedPort(); const w = createWorkerClient(() => s.port, cap.log);
  const pending = w.rescan(ENGINE_VERSION, {});
  w.dispose();
  await expect(pending).rejects.toThrow('pattern worker stopped');
  expect(s.kills()).toBe(1);
});
it('dispose before any request spawns nothing and still rejects requests', async () => {
  let spawns = 0; const w = createWorkerClient(() => { spawns++; return scriptedPort().port; }, cap.log);
  w.dispose();
  await expect(w.chart(REGB, {}, 'REGB D')).rejects.toThrow('pattern worker stopped');
  expect(spawns).toBe(0);
});
it('the worker is spawned on the first request only, and ids count up from 1', async () => {
  const s = scriptedPort(); let spawns = 0;
  const w = createWorkerClient(() => { spawns++; return s.port; }, cap.log);
  expect(spawns).toBe(0);
  void w.chart(REGB, {}, 'REGB D'); void w.rescan('v', {}); void w.chart(REGB, {}, 'REGB W');
  expect(spawns).toBe(1);
  expect(s.sent.map(m => m.id)).toEqual([1, 2, 3]);
  expect(s.sent[1]).toEqual({ type: 'rescan', id: 2, cacheVersion: 'v', cfg: {} });
});
it('replies settle the request with their own id, and replies for unknown ids are ignored', async () => {
  const s = scriptedPort(); const w = createWorkerClient(() => s.port, cap.log);
  const progress: string[] = [];
  const first = w.rescan('v', {}, (d, t) => progress.push(`first ${d}/${t}`));
  const second = w.rescan('v', {}, (d, t) => progress.push(`second ${d}/${t}`));
  s.emit({ type: 'rescan:progress', id: 2, done: 1, total: 5 });
  s.emit({ type: 'rescan:done', id: 2, scanned: 5, failed: 0 });
  s.emit({ type: 'rescan:done', id: 99, scanned: 0, failed: 0 });
  expect(await second).toEqual({ scanned: 5, failed: 0 });
  expect(progress).toEqual(['second 1/5']);
  s.emit({ type: 'failed', id: 1, message: 'nope' });
  await expect(first).rejects.toThrow('nope');
});
it('worker log messages go to the main log at their own level', () => {
  const s = scriptedPort(); const w = createWorkerClient(() => s.port, cap.log);
  void w.chart(REGB, {}, 'REGB D').catch(() => {});
  s.emit({ type: 'log', level: 'info', msg: 'a' }); s.emit({ type: 'log', level: 'warn', msg: 'b' }); s.emit({ type: 'log', level: 'error', msg: 'c' });
  expect(cap.lines).toEqual(['info a', 'warn b', 'error c']);
});

// The engine caches candle work per bars-array identity, so a test port that shared arrays with the worker would hide
// bugs that utilityProcess (a structured clone each way) shows.
it('the in-process port structure-clones every message, in both directions', async () => {
  let received: unknown;
  const hits = scanSeries(REGB);
  const scan: ScanFn = bars => { received = bars; return hits; };
  const r = await inProcessWorker(db, cap.log, scan).chart(REGB, {}, 'REGB D');
  expect(received).toEqual(REGB);
  expect(received).not.toBe(REGB);
  expect(r.hits).toEqual(hits);
  expect(r.hits).not.toBe(hits);
});

it('screener posts the market (IDX by default) and resolves with the rows, or rejects on failure', async () => {
  const s = scriptedPort(); const client = createWorkerClient(() => s.port, cap.log);
  const idx = client.screener();
  expect(s.sent.at(-1)).toMatchObject({ type: 'screener', market: 'IDX' });
  s.emit({ type: 'screener:done', id: s.sent.at(-1)!.id, rows: [] });
  expect(await idx).toEqual([]);
  const us = client.screener('US');
  expect(s.sent.at(-1)).toMatchObject({ type: 'screener', market: 'US' });
  s.emit({ type: 'failed', id: s.sent.at(-1)!.id, message: 'boom' });
  await expect(us).rejects.toThrow('boom');
});

it('screener runs in the worker for the market asked, on the stored bars', async () => {
  const at = '2026-10-12T11:00:00.000Z';
  seedTickers(db, { REGB });
  ensureTicker(db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, at);
  ensureTicker(db, { code: 'AAPL.US', name: 'Apple', type: 'Common Stock', market: 'US' }, at);
  setUniverse(db, 'US', ['AAPL.US'], at);
  upsertBars(db, ['GSPC.INDX', 'AAPL.US'].flatMap(code => REGB.map(b => ({ code, date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false }))));
  const w = inProcessWorker(db, cap.log);
  expect((await w.screener()).map(r => r.code)).toEqual(['REGB']);
  expect((await w.screener('IDX')).map(r => r.code)).toEqual(['REGB']);
  expect((await w.screener('US')).map(r => r.code)).toEqual(['AAPL.US']);
  expect(await w.screener('CC')).toEqual([]);
});

/** A worker handler over `db` whose Arthara opener is `ax`; `screener` asks it for the IDX rows and gives REGB's foreignNet1d. */
function axHandler(ax: () => Db | null) {
  const posted: FromWorker[] = [];
  const handle = createWorkerHandler({ db, openStore: () => openBacktestDb(':memory:'), ax }, m => { posted.push(m); });
  let id = 0;
  const screener = (): number | null => {
    handle({ type: 'screener', id: ++id, market: 'IDX' });
    const done = posted.find(m => m.type === 'screener:done' && m.id === id);
    if (done?.type !== 'screener:done') throw new Error(`no rows: ${JSON.stringify(posted.at(-1))}`);
    return done.rows.find(r => r.code === 'REGB')!.metrics.foreignNet1d;
  };
  return { posted, screener, warnings: () => posted.filter(m => m.type === 'log' && m.level === 'warn') };
}
const coveredAx = (net: number): Db => {
  const ax = openArtharaDb(':memory:');
  const [newest] = newestIndexDates(db, 1);
  storeFlowPage(ax, [{ code: 'REGB', date: newest, buyVal: net, sellVal: 0 }], [{ code: 'REGB', first: newest, through: newest }]);
  return ax;
};

it('the worker opens the Arthara database on the first screener message, keeps it, and tries again while it is null', () => {
  seedTickers(db, { REGB });
  const ax = coveredAx(5);
  let opens = 0;
  const h = axHandler(() => (++opens === 1 ? null : ax));
  expect(h.screener()).toBeNull();                                      // could not open: idx.co.id alone, which is off
  expect(h.warnings()).toHaveLength(1);
  expect(h.screener()).toBe(5);
  expect(h.screener()).toBe(5);
  expect(opens).toBe(2);
  expect(h.warnings()).toHaveLength(1);
  ax.close();
});

it('a failing Arthara read falls back to idx.co.id data for that computation and is logged once', () => {
  seedTickers(db, { REGB });
  enableFlow(db);
  const [newest] = newestIndexDates(db, 1);
  storeFlowDay(db, newest, [{ code: 'REGB', buy: 1, sell: 0, avgPrice: 100 }], '2026-10-12T11:00:00.000Z');
  const ax = coveredAx(5);
  ax.close();                                                           // every read on it now throws
  const h = axHandler(() => ax);
  expect(h.screener()).toBe(100);
  expect(h.screener()).toBe(100);
  expect(h.warnings()).toHaveLength(1);
  expect(h.posted.some(m => m.type === 'failed')).toBe(false);
});

it('the in-process worker computes the flow metrics with the Arthara database it is given', async () => {
  seedTickers(db, { REGB });
  const ax = coveredAx(7);
  expect((await inProcessWorker(db, cap.log, undefined, undefined, ax).screener()).find(r => r.code === 'REGB')!.metrics.foreignNet1d).toBe(7);
  expect((await inProcessWorker(db, cap.log).screener()).find(r => r.code === 'REGB')!.metrics.foreignNet1d).toBeNull();
  ax.close();
});

it('sectors posts the threshold and resolves with the computation, or rejects on failure', async () => {
  const s = scriptedPort();
  const client = createWorkerClient(() => s.port, cap.log);
  const result = { index: { d1: 1, w1: null, m1: null, m3: null, m6: null, y1: null }, sectors: [], source: 'idx-ic' as const };
  const ok = client.sectors(1e9, 'industry');
  expect(s.sent.at(-1)).toMatchObject({ type: 'sectors', minValue: 1e9, level: 'industry' });
  s.emit({ type: 'sectors:done', id: s.sent.at(-1)!.id, result });
  expect(await ok).toEqual(result);
  const bad = client.sectors(5e8, 'sector');
  s.emit({ type: 'failed', id: s.sent.at(-1)!.id, message: 'boom' });
  await expect(bad).rejects.toThrow('boom');
});

it('sectors runs in the worker on the stored bars', async () => {
  seedTickers(db, { REGB });
  expect(await inProcessWorker(db, cap.log).sectors(1e9, 'sector')).toMatchObject({ sectors: [], source: 'provider' });
});

it('sectors fall back to provider sectors when arthara.sqlite cannot be opened', () => {
  seedTickers(db, { REGB });
  const h = axHandler(() => null);
  h.posted.length = 0;
  createWorkerHandler({ db, openStore: () => openBacktestDb(':memory:'), ax: () => null }, m => { h.posted.push(m); })(
    { type: 'sectors', id: 1, minValue: 1e9, level: 'sector' },
  );
  expect(h.posted.find(m => m.type === 'sectors:done')).toMatchObject({ result: { source: 'provider' } });
  expect(h.warnings()).toHaveLength(1);
});

it('the sectors job logs how long it took', async () => {
  seedTickers(db, { REGB });
  await inProcessWorker(db, cap.log).sectors(1e9, 'sector');
  expect(cap.lines.some(l => /^info sectors: 0 sectors at Rp1000000000 in \d+ ms$/.test(l))).toBe(true);
});

it('rotation posts the request and resolves with the computation, or rejects on failure', async () => {
  const s = scriptedPort();
  const client = createWorkerClient(() => s.port, cap.log);
  const result = { asOf: 20261116, windows: { recent: [20261116], base: [], timing: [20261116] }, stocks: [], reports: [], skipped: 2 };
  const ok = client.rotation();
  expect(s.sent.at(-1)).toMatchObject({ type: 'rotation' });
  s.emit({ type: 'rotation:done', id: s.sent.at(-1)!.id, result });
  expect(await ok).toEqual(result);
  const bad = client.rotation();
  s.emit({ type: 'failed', id: s.sent.at(-1)!.id, message: 'boom' });
  await expect(bad).rejects.toThrow('boom');
});

it('rotation runs in the worker on the stored broker rows, and logs how long it took', async () => {
  seedTickers(db, { REGB });
  const ax = openArtharaDb(':memory:');
  const dates = newestIndexDates(db, 5);
  const rows = dates.flatMap(date => [
    { code: 'REGB', date, broker: 'YP', desk: 0 as const, buyVol: 0, buyVal: 1e9, sellVol: 0, sellVal: 0 },
    { code: 'REGB', date, broker: 'ZP', desk: 0 as const, buyVol: 0, buyVal: 0, sellVol: 0, sellVal: 1e9 },
  ]);
  storeBrokerPage(ax, rows, [{ code: 'REGB', first: dates[0], through: dates[4] }]);
  const r = await inProcessWorker(db, cap.log, undefined, undefined, ax).rotation();
  expect(r).toMatchObject({ asOf: dates[4], windows: { recent: dates, base: [] }, skipped: 0 });
  expect(r.stocks.map(s => [s.code, s.turnover5])).toEqual([['REGB', 5e9]]);
  expect(r.reports.map(x => [x.broker, x.net5])).toEqual([['YP', 5e9], ['ZP', -5e9]]);
  expect(cap.lines.some(l => new RegExp(`^info broker rotation: 1 stocks, 2 brokers through ${dates[4]} in \\d+ ms$`).test(l))).toBe(true);
  ax.close();
});

it('rotation rejects when the worker has no Arthara database', async () => {
  seedTickers(db, { REGB });
  await expect(inProcessWorker(db, cap.log).rotation()).rejects.toThrow('arthara.sqlite could not be opened read-only');
});
