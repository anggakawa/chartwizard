import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtharaFrame } from '../../../src/main/arthara-addon/map';
import { createLiveOrderflow } from '../../../src/main/arthara-addon/orderflow-live';
import {
  createSnapshotScheduler, recordMissed, runClosingSnapshot, snapshotSchedule, snapshotStatus, snapshotWanted, SNAPSHOT_LAST_KEY, SNAPSHOT_MISSED_KEY,
  type SnapshotPass, type SnapshotResult,
} from '../../../src/main/arthara-addon/snapshot';
import { setSetting } from '../../../src/main/db/settings';
import { writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import { KEYS } from '../../../src/main/settings-keys';
import { createAddonStream, type Sub } from '../../../src/main/arthara-addon/stream';
import { createAddonStreamController } from '../../../src/main/arthara-addon/stream-controller';
import { createArtharaFeed } from '../../../src/main/arthara-addon/map';
import { getOfStamp, openOrderflowDb, priceRows, setOfStamp, storedDays, storeStockSession, storeStreamSession, timeRows, tradeRows } from '../../../src/main/db/orderflow';
import type { OfPrice } from '../../../src/shared/orderflow';
import { openDb, type Db } from '../../../src/main/db/open';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';

// Friday 4 December 2026, a weekday. 08:45 UTC is 15:45 WIB, 09:20 UTC is 16:20 WIB.
const DATE = 20261204;
const at = (hh: number, mm: number, day = 4): number => Date.UTC(2026, 11, day, hh - 7, mm);
const codes = (n: number): string[] => Array.from({ length: n }, (_, i) => `S${String(i).padStart(3, '0')}`);
const full = (ticker: string, rows: Record<string, unknown>[], extra: Record<string, unknown> = {}): ArtharaFrame =>
  ({ type: 'done', ticker, full: true, rows, ...extra });
const ROWS_SHARES = [{ price: 6050, buyVol: 600, sellVol: 400, buyFreq: 0, sellFreq: 0 }, { price: 6075, buyVol: 500, sellVol: 0, buyFreq: 0, sellFreq: 0 }];
const ROWS = [{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }, { price: 6075, lots: 5, b_lots: 5, s_lots: 0 }];

/**
 * The stream as the snapshot sees it: `want` sets the extra subscriptions, and a newly wanted ticker gets `answer(ticker)` 100 ms
 * later, if it is still wanted. Nothing touches a network.
 */
function fakeStream(answer: (ticker: string) => ArtharaFrame | null) {
  const listeners = new Set<(f: ArtharaFrame) => void>();
  const wants: Sub[][] = [];
  let held = new Set<string>();
  return {
    wants,
    listeners,
    want(extra: Sub[]) {
      wants.push(extra);
      const next = extra.filter(s => s.channel === 'done').map(s => s.ticker);
      const added = next.filter(t => !held.has(t));
      held = new Set(next);
      for (const t of added) {
        const f = answer(t);
        if (f !== null) setTimeout(() => { if (held.has(t)) for (const l of [...listeners]) l(f); }, 100);
      }
    },
    onFrames(l: (f: ArtharaFrame) => void) {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
  };
}

let of: Db;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at(15, 45));
  of = openOrderflowDb(':memory:');
});
afterEach(() => {
  vi.useRealTimers();
});

async function run(s: ReturnType<typeof fakeStream>, list: string[], o: { pass?: SnapshotPass; date?: number; flush?: (code: string) => void; held?: (code: string) => OfPrice[] | null } = {}): Promise<SnapshotResult> {
  const p = runClosingSnapshot({
    want: x => s.want(x), onFrames: l => s.onFrames(l), of, codes: list, date: o.date ?? DATE, pass: o.pass ?? 'provisional', setTimer: setTimeout,
    ...(o.flush ? { flush: o.flush } : {}), ...(o.held ? { held: o.held } : {}),
  });
  await vi.runAllTimersAsync();
  return p;
}

describe('the closing snapshot run', () => {
  it('batches of 50 and unsubscribes each batch', async () => {
    const list = codes(120);
    // One ticker of each batch never answers, so each batch waits its 20 s once, for all its tickers together.
    const silent = new Set(['S007', 'S077', 'S100']);
    const s = fakeStream(t => (silent.has(t) ? null : full(t, ROWS)));
    const start = Date.now();
    const r = await run(s, list);
    expect(s.wants.map(w => w.map(x => x.ticker))).toEqual([list.slice(0, 50), list.slice(50, 100), list.slice(100), []]);
    expect(s.wants.flat().every(x => x.channel === 'done' && x.ticker !== '*')).toBe(true);
    expect(Date.now() - start).toBe(3 * 20_000);
    expect(r).toEqual({ stored: 117, none: 0, timedOut: ['S007', 'S077', 'S100'] });
    expect(s.listeners.size).toBe(0);
  });

  it('a batch whose tickers all answer ends at once', async () => {
    const s = fakeStream(t => full(t, ROWS));
    const start = Date.now();
    let ended = 0;
    const p = runClosingSnapshot({ want: x => s.want(x), onFrames: l => s.onFrames(l), of, codes: codes(60), date: DATE, pass: 'provisional', setTimer: setTimeout })
      .then(r => { ended = Date.now(); return r; });
    await vi.runAllTimersAsync();
    expect((await p).stored).toBe(60);
    expect(ended - start).toBeLessThan(1000);
  });

  it('drops unknown_ticker errors immediately instead of waiting out the batch timer', async () => {
    const s = fakeStream(t => (t === 'GONE'
      ? { type: 'error', code: 'unknown_ticker', channel: 'done', tickers: ['GONE'] }
      : full(t, ROWS)));
    const start = Date.now();
    let ended = 0;
    const p = runClosingSnapshot({ want: x => s.want(x), onFrames: l => s.onFrames(l), of, codes: ['BBCA', 'GONE'], date: DATE, pass: 'provisional', setTimer: setTimeout })
      .then(r => { ended = Date.now(); return r; });
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ stored: 1, none: 0, timedOut: ['GONE'] });
    expect(ended - start).toBeLessThan(1000);
  });

  it('stores snapshot rows and totals', async () => {
    const s = fakeStream(t => full(t, ROWS));
    const r = await run(s, ['BBCA']);
    expect(r).toEqual({ stored: 1, none: 0, timedOut: [] });
    expect(priceRows(of, 'BBCA', DATE, DATE)).toEqual([
      { date: DATE, price: 6050, buyVol: 600, sellVol: 400 },
      { date: DATE, price: 6075, buyVol: 500, sellVol: 0 },
    ]);
    expect(storedDays(of, 'BBCA')).toEqual([{ date: DATE, state: 'snapshot', minimum: null, buyVol: 1100, sellVol: 400, cut: false }]);
    expect(of.prepare('SELECT source FROM of_days WHERE code = ?').pluck().get('BBCA')).toBe('arthara');
    expect(getOfStamp(of, SNAPSHOT_LAST_KEY)).toBe(DATE);
  });

  it('waits for full:true; a change frame alone is not the table', async () => {
    const s = fakeStream(t => ({ type: 'done', ticker: t, rows: ROWS }));
    const r = await run(s, ['BBCA']);
    expect(r).toEqual({ stored: 0, none: 0, timedOut: ['BBCA'] });
    expect(storedDays(of, 'BBCA')).toEqual([]);
  });

  it('zero-row done is stored as none', async () => {
    // An illiquid stock that did not trade, in a pass where a liquid one stored its table.
    const s = fakeStream(t => full(t, t === 'BBCA' ? ROWS : []));
    const r = await run(s, ['BBCA', 'ZZZZ']);
    expect(r).toEqual({ stored: 1, none: 1, timedOut: [] });
    expect(storedDays(of, 'ZZZZ')).toEqual([{ date: DATE, state: 'none', minimum: null, buyVol: 0, sellVol: 0, cut: false }]);
  });

  it('counts none only where it was written', async () => {
    storeStreamSession(of, { code: 'ZZZZ', date: DATE, state: 'partial', price: ROWS_SHARES });
    const r = await run(fakeStream(t => full(t, t === 'BBCA' ? ROWS : [])), ['BBCA', 'ZZZZ']);
    expect(r).toEqual({ stored: 1, none: 0, timedOut: [] });
    expect(storedDays(of, 'ZZZZ').map(d => d.state)).toEqual(['partial']);
  });

  it('an all-empty pass stores no none rows and records the day missed', async () => {
    vi.setSystemTime(at(16, 20));
    const r = await run(fakeStream(t => full(t, [])), ['BBCA', 'TLKM'], { pass: 'final' });
    expect(r).toEqual({ stored: 0, none: 0, timedOut: ['BBCA', 'TLKM'] });
    expect(storedDays(of, 'BBCA')).toEqual([]);
    expect(storedDays(of, 'TLKM')).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
  });

  it('a holiday pass whose tables equal the previous session stores nothing', async () => {
    // Thursday 3 December's tables, stored; on Friday Arthara still serves them (no date on the frames).
    for (const code of ['BBCA', 'TLKM']) storeStreamSession(of, { code, date: 20261203, state: 'snapshot', price: ROWS_SHARES });
    vi.setSystemTime(at(16, 20));
    // NEWS has no earlier session to compare with, and QUIET's table is empty: neither is stored when the pass is stale.
    const r = await run(fakeStream(t => full(t, t === 'QUIET' ? [] : ROWS)), ['BBCA', 'TLKM', 'NEWS', 'QUIET'], { pass: 'final' });
    expect(r.stored).toBe(0);
    expect(r.none).toBe(0);
    expect(r.timedOut.sort()).toEqual(['BBCA', 'NEWS', 'QUIET', 'TLKM']);
    for (const code of ['BBCA', 'TLKM', 'NEWS', 'QUIET']) expect(storedDays(of, code).filter(d => d.date === DATE)).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_LAST_KEY)).toBeNull();
  });

  it('a single table equal to its previous session is not stored when the others are fresh', async () => {
    storeStreamSession(of, { code: 'BBCA', date: 20261203, state: 'snapshot', price: ROWS_SHARES });
    storeStreamSession(of, { code: 'TLKM', date: 20261203, state: 'snapshot', price: ROWS_SHARES });
    const r = await run(fakeStream(t => full(t, t === 'BBCA' ? ROWS : [{ price: 3000, lots: 1, b_lots: 1, s_lots: 0 }])), ['BBCA', 'TLKM']);
    expect(r).toEqual({ stored: 1, none: 0, timedOut: ['BBCA'] });
    expect(storedDays(of, 'TLKM').map(d => d.date)).toEqual([20261203, DATE]);
    expect(storedDays(of, 'BBCA').map(d => d.date)).toEqual([20261203]);
  });

  it('a pass in which no done frame arrived is aborted, not missed', async () => {
    vi.setSystemTime(at(16, 20));
    const r = await run(fakeStream(() => null), ['BBCA'], { pass: 'final' });
    // Silent: the scheduler retries such a pass at most twice.
    expect(r).toEqual({ stored: 0, none: 0, timedOut: ['BBCA'], aborted: true, silent: true });
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
  });

  it('takes a held table without subscribing for it', async () => {
    const s = fakeStream(t => full(t, ROWS));
    const r = await run(s, ['BBCA', 'TLKM'], { held: c => (c === 'BBCA' ? ROWS_SHARES : null) });
    expect(r).toEqual({ stored: 2, none: 0, timedOut: [] });
    expect(s.wants.map(w => w.map(x => x.ticker))).toEqual([['TLKM'], []]);
  });

  it('a done frame for another day stores nothing and the day is recorded missed', async () => {
    // Arthara has rolled `done` over: the frame says it is Monday's table (7 December, 09:01 WIB).
    vi.setSystemTime(at(16, 20));
    const s = fakeStream(t => full(t, ROWS, { time: '2026-12-07T02:01:00Z' }));
    const r = await run(s, ['BBCA', 'TLKM'], { pass: 'final' });
    expect(r).toEqual({ stored: 0, none: 0, timedOut: ['BBCA', 'TLKM'] });
    expect(storedDays(of, 'BBCA')).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
    expect(getOfStamp(of, SNAPSHOT_LAST_KEY)).toBeNull();
  });

  it('a first row dated another day is not the session either; a wall time alone names no day', async () => {
    vi.setSystemTime(at(16, 20));
    const s = fakeStream(t => (t === 'BBCA'
      ? full(t, [{ ...ROWS[0], date: '2026-12-03' }])
      : full(t, [{ ...ROWS[0], time: '16:14:59' }], { date: DATE })));
    const r = await run(s, ['BBCA', 'TLKM'], { pass: 'final' });
    expect(r).toEqual({ stored: 1, none: 0, timedOut: ['BBCA'] });
    expect(storedDays(of, 'TLKM').map(d => d.state)).toEqual(['snapshot']);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
  });

  it('a run started after the WIB date changed stores nothing, subscribes nothing, and records the day missed', async () => {
    vi.setSystemTime(at(0, 5, 5));
    const s = fakeStream(t => full(t, ROWS));
    const r = await run(s, ['BBCA'], { pass: 'provisional' });
    expect(r).toEqual({ stored: 0, none: 0, timedOut: ['BBCA'] });
    expect(s.wants.flat()).toEqual([]);
    expect(storedDays(of, 'BBCA')).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
  });

  it('a provisional pass that stores nothing on its own day is not missed yet', async () => {
    const s = fakeStream(() => null);
    await run(s, ['BBCA']);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
  });

  it('final replaces provisional', async () => {
    await run(fakeStream(t => full(t, ROWS)), ['BBCA'], { pass: 'provisional' });
    vi.setSystemTime(at(16, 20));
    await run(fakeStream(t => full(t, [{ price: 6100, lots: 3, b_lots: 1, s_lots: 2 }])), ['BBCA'], { pass: 'final' });
    expect(priceRows(of, 'BBCA', DATE, DATE)).toEqual([{ date: DATE, price: 6100, buyVol: 100, sellVol: 200 }]);
    expect(storedDays(of, 'BBCA')).toEqual([{ date: DATE, state: 'snapshot', minimum: null, buyVol: 100, sellVol: 200, cut: false }]);
  });

  it('never overwrites an Invezgo session', async () => {
    storeStockSession(of, { code: 'BBCA', date: DATE, minimum: 1, time: [], price: [{ price: 1, buyVol: 1, sellVol: 1, buyFreq: 1, sellFreq: 1 }], trades: [], cut: false });
    await run(fakeStream(t => full(t, ROWS)), ['BBCA']);
    expect(storedDays(of, 'BBCA').map(d => d.state)).toEqual(['ok']);
  });

  it('flushes the live accumulator for the ticker first, so its partial time rows are current and kept', async () => {
    const live = createLiveOrderflow({ of, minimum: () => Infinity, now: () => new Date() });
    live.onTrades({ type: 'trades', ticker: 'BBCA', rows: [{ time: '15:40:00', price: 6050, lots: 3, side: 'buy' }] });
    const flushed: string[] = [];
    await run(fakeStream(t => full(t, ROWS)), ['BBCA', 'TLKM'], { flush: c => { flushed.push(c); live.flush(c); } });
    expect(flushed).toEqual(['BBCA', 'TLKM']);
    expect(storedDays(of, 'BBCA').map(d => d.state)).toEqual(['snapshot']);
    expect(timeRows(of, 'BBCA', DATE, DATE)).toEqual([{ date: DATE, minute: 15 * 60 + 40, buyVol: 300, sellVol: 0 }]);
    expect(priceRows(of, 'BBCA', DATE, DATE).map(r => r.price)).toEqual([6050, 6075]);
  });

  it('stops between batches once aborted, without recording the day missed', async () => {
    const s = fakeStream(() => null);
    let stop = false;
    vi.setSystemTime(at(16, 20));
    const p = runClosingSnapshot({
      want: x => s.want(x), onFrames: l => s.onFrames(l), of, codes: codes(120), date: DATE, pass: 'final', setTimer: setTimeout, aborted: () => stop,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    stop = true;
    await vi.runAllTimersAsync();
    const r = await p;
    expect(s.wants.map(w => w.length)).toEqual([50, 0]);
    expect(r.timedOut).toHaveLength(120);
    // The stream went: not silent, so it is retried without a cap.
    expect(r.aborted).toBe(true);
    expect(r.silent).toBeUndefined();
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
  });
});

/**
 * A stand-in for the global WebSocket that records what the stream sends and plays a relay that answers a done subscription, 50 ms
 * later, with `FakeSocket.table(ticker)` as a full frame: only for tickers this socket actually subscribed and still holds.
 */
class FakeSocket {
  static all: FakeSocket[] = [];
  static table: (ticker: string) => Record<string, unknown>[] = () => ROWS;
  /** Fields the full frame carries besides its rows, such as a `time`. */
  static extra: (ticker: string) => Record<string, unknown> = () => ({});
  sent: Record<string, unknown>[] = [];
  done = new Set<string>();
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(raw: string) {
    const m = JSON.parse(raw) as { op: string; channel?: string; tickers?: string[] };
    this.sent.push(m);
    if (m.channel !== 'done') return;
    for (const t of m.tickers ?? []) {
      if (m.op === 'unsubscribe') { this.done.delete(t); continue; }
      this.done.add(t);
      setTimeout(() => { if (this.done.has(t)) this.push(full(t, FakeSocket.table(t), FakeSocket.extra(t))); }, 50);
    }
  }
  push(f: ArtharaFrame) { this.onmessage?.({ data: JSON.stringify(f) }); }
  close() {}
}

describe('the snapshot beside the open chart', () => {
  /** The real controller, feed, live order flow and stream, over the fake relay, with the chart on BBCA. */
  /** `first`: what the relay's full frame for the chart's own subscription carries besides its rows. */
  async function chartOnBbca(first: Record<string, unknown> = {}) {
    FakeSocket.all = [];
    FakeSocket.table = () => ROWS;
    FakeSocket.extra = () => first;
    const live = createLiveOrderflow({ of, minimum: () => Infinity, now: () => new Date() });
    const feed = createArtharaFeed({ ingest: () => {}, now: Date.now, onDone: f => live.onDone(f), onTrades: f => live.onTrades(f) });
    const ctl = createAddonStreamController({
      serves: () => true,
      open: h => createAddonStream({
        url: 'ws://relay.test/stream', token: () => 't', WebSocketImpl: FakeSocket as unknown as typeof WebSocket, setTimer: setTimeout,
        onFrame: h.onFrame, onEnd: h.onEnd,
      }),
      feed, clearStore: () => {}, beforeStop: () => {}, onEnded: () => {},
    });
    ctl.setFocus({ code: 'BBCA', tf: 'D', bookCode: null });
    ctl.sync();
    const socket = FakeSocket.all[0];
    socket.onopen?.({});
    await vi.advanceTimersByTimeAsync(100);   // the chart's own full frame for BBCA
    FakeSocket.extra = () => ({});
    const pass = async (): Promise<SnapshotResult> => {
      const p = runClosingSnapshot({
        want: x => ctl.setExtra(x), onFrames: l => ctl.onFrames(l), of, codes: ['BBCA', 'TLKM', 'ASII'], date: DATE, pass: 'provisional',
        setTimer: setTimeout, held: c => (ctl.focusDone(c) ? live.heldDone(c) : null), flush: c => live.flush(c),
      });
      await vi.runAllTimersAsync();
      return p;
    };
    return { ctl, socket, pass };
  }

  it("open chart's done subscription survives the batch unsubscribe", async () => {
    const { ctl, socket, pass } = await chartOnBbca();
    expect(await pass()).toEqual({ stored: 3, none: 0, timedOut: [] });
    expect(socket.sent.filter(m => m.channel === 'done')).toEqual([
      { op: 'subscribe', channel: 'done', tickers: ['BBCA'] },
      { op: 'subscribe', channel: 'done', tickers: ['TLKM', 'ASII'] },
      { op: 'unsubscribe', channel: 'done', tickers: ['TLKM', 'ASII'] },
    ]);
    ctl.stop();
  });

  it('the focused ticker is snapshotted from the held table', async () => {
    const { ctl, socket, pass } = await chartOnBbca();
    // A change after the chart's full frame: the held table carries it.
    socket.push({ type: 'done', ticker: 'BBCA', rows: [{ price: 6100, lots: 2, b_lots: 2, s_lots: 0 }] });
    FakeSocket.table = () => [{ price: 3000, lots: 1, b_lots: 1, s_lots: 0 }];
    await pass();
    expect(priceRows(of, 'BBCA', DATE, DATE).map(r => [r.price, r.buyVol, r.sellVol])).toEqual([[6050, 600, 400], [6075, 500, 0], [6100, 200, 0]]);
    expect(storedDays(of, 'BBCA').map(d => d.state)).toEqual(['snapshot']);
    ctl.stop();
  });

  it("a held table built from another day's dated full frame is not snapshotted", async () => {
    // Before the open the chart's subscription was answered with Thursday's table (3 December, 16:00 WIB); today's change frames
    // then overwrite only the prices that traded today, so the live table mixes two days.
    const { ctl, socket, pass } = await chartOnBbca({ time: '2026-12-03T09:00:00Z' });
    socket.push({ type: 'done', ticker: 'BBCA', rows: [{ price: 6100, lots: 2, b_lots: 2, s_lots: 0 }] });
    const r = await pass();
    expect(r.timedOut).toEqual(['BBCA']);
    expect(r.stored).toBe(2);
    expect(storedDays(of, 'BBCA')).toEqual([]);
    // The chart's done subscription stays as it was.
    expect(socket.sent.filter(m => m.channel === 'done' && (m.tickers as string[]).includes('BBCA'))).toEqual([
      { op: 'subscribe', channel: 'done', tickers: ['BBCA'] },
    ]);
    ctl.stop();
  });
});

describe('live rows beside the snapshot', () => {
  it('provisional snapshot, then live flush, then final pass keeps the rows after 15:45', async () => {
    const live = createLiveOrderflow({ of, minimum: () => 100, now: () => new Date() });
    live.onTrades({ type: 'trades', ticker: 'BBCA', rows: [{ time: '15:40:00', price: 6050, lots: 3, side: 'buy' }] });
    await run(fakeStream(t => full(t, ROWS)), ['BBCA'], { pass: 'provisional', flush: c => live.flush(c) });
    vi.setSystemTime(at(15, 55));
    live.onTrades({ type: 'trades', ticker: 'BBCA', rows: [{ time: '15:50:00', price: 6075, lots: 2, side: 'sell' }] });
    live.flush();
    vi.setSystemTime(at(16, 20));
    await run(fakeStream(t => full(t, [{ price: 6100, lots: 9, b_lots: 4, s_lots: 5 }])), ['BBCA'], { pass: 'final', flush: c => live.flush(c) });
    expect(storedDays(of, 'BBCA').map(d => [d.state, d.buyVol, d.sellVol])).toEqual([['snapshot', 400, 500]]);
    expect(timeRows(of, 'BBCA', DATE, DATE)).toEqual([
      { date: DATE, minute: 15 * 60 + 40, buyVol: 300, sellVol: 0 },
      { date: DATE, minute: 15 * 60 + 50, buyVol: 0, sellVol: 200 },
    ]);
    expect(tradeRows(of, 'BBCA', DATE, DATE)).toHaveLength(2);
  });
});

describe('the schedule', () => {
  it('schedule is 15:45 and 16:20 WIB on trading days only', () => {
    expect(snapshotSchedule(new Date(at(9, 0)))).toEqual([
      { at: new Date(at(15, 45)), pass: 'provisional' },
      { at: new Date(at(16, 20)), pass: 'final' },
    ]);
    // Late at night it is still the same WIB day's passes; 23:30 UTC on the 3rd is already Friday 06:30 WIB.
    expect(snapshotSchedule(new Date(Date.UTC(2026, 11, 3, 23, 30))).map(p => p.at.getTime())).toEqual([at(15, 45), at(16, 20)]);
    // Saturday and Sunday have none.
    expect(snapshotSchedule(new Date(at(15, 45, 5)))).toEqual([]);
    expect(snapshotSchedule(new Date(at(15, 45, 6)))).toEqual([]);
  });
});

describe('the scheduler', () => {
  type Ran = { pass: SnapshotPass; date: number; at: number };
  let ran: Ran[];
  let ready: boolean;
  let wanted: boolean;
  let result: (pass: SnapshotPass) => SnapshotResult;
  let settled: number;
  beforeEach(() => {
    ran = [];
    ready = true;
    wanted = true;
    result = () => ({ stored: 1, none: 0, timedOut: [] });
    settled = 0;
  });
  const make = () => createSnapshotScheduler({
    of, now: () => new Date(), setTimer: setTimeout, clearTimer: clearTimeout, wanted: () => wanted, ready: () => ready, onSettled: () => { settled++; },
    run: async (pass, date) => {
      ran.push({ pass, date, at: Date.now() });
      const r = result(pass);
      if (r.stored > 0) setOfStamp(of, SNAPSHOT_LAST_KEY, date);
      return r;
    },
  });

  it('runs the provisional pass at 15:45 and the final at 16:20, once each', async () => {
    vi.setSystemTime(at(9, 0));
    const s = make();
    s.plan();
    s.plan();   // never double-scheduled
    await vi.advanceTimersByTimeAsync(12 * 3600_000);
    expect(ran).toEqual([{ pass: 'provisional', date: DATE, at: at(15, 45) }, { pass: 'final', date: DATE, at: at(16, 20) }]);
    s.stop();
  });

  it('late start runs one final pass', async () => {
    vi.setSystemTime(at(17, 0));
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(6 * 3600_000);
    expect(ran).toEqual([{ pass: 'final', date: DATE, at: at(17, 0) }]);
    s.stop();
  });

  it('late start whose final stores nothing records the day missed, and a restart does not try again', async () => {
    vi.setSystemTime(at(19, 0));
    const s = fakeStream(t => full(t, ROWS, { time: '2026-12-07T02:01:00Z' }));
    const runs: SnapshotPass[] = [];
    const make2 = () => createSnapshotScheduler({
      of, now: () => new Date(), setTimer: setTimeout, clearTimer: clearTimeout, wanted: () => true, ready: () => true,
      run: (pass, date, aborted) => {
        runs.push(pass);
        return runClosingSnapshot({ want: x => s.want(x), onFrames: l => s.onFrames(l), of, codes: ['BBCA'], date, pass, setTimer: setTimeout, aborted });
      },
    });
    const first = make2();
    first.plan();
    await vi.advanceTimersByTimeAsync(60_000);
    first.stop();
    expect(runs).toEqual(['final']);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
    const second = make2();
    second.plan();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(runs).toEqual(['final']);
    second.stop();
  });

  it('a late start after a stored provisional pass runs nothing more', async () => {
    setOfStamp(of, SNAPSHOT_LAST_KEY, DATE);
    vi.setSystemTime(at(16, 40));
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(ran).toEqual([]);
    s.stop();
  });

  it('waits for the stream: a pass skipped without one runs when it comes', async () => {
    vi.setSystemTime(at(16, 25));
    ready = false;
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ran).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
    ready = true;
    s.plan();
    await vi.advanceTimersByTimeAsync(0);
    expect(ran.map(r => r.pass)).toEqual(['final']);
    s.stop();
  });

  it('runs nothing while order flow does not come from the add-on', async () => {
    vi.setSystemTime(at(9, 0));
    wanted = false;
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(ran).toEqual([]);
    s.stop();
  });

  it('is wanted only with the switch on, order flow from the add-on, and order flow not off', () => {
    const app = openDb(':memory:');
    setSetting(app, KEYS.orderflowSource, 'artharaAddon');
    expect(snapshotWanted(app, true)).toBe(false);    // the default mode is off
    writeOrderflowSettings(app, { mode: 'daily' });
    expect(snapshotWanted(app, true)).toBe(true);
    expect(snapshotWanted(app, false)).toBe(false);
    setSetting(app, KEYS.orderflowSource, 'invezgo');
    expect(snapshotWanted(app, true)).toBe(false);
    setSetting(app, KEYS.orderflowSource, 'artharaAddon');
    writeOrderflowSettings(app, { mode: 'off' });
    expect(snapshotWanted(app, true)).toBe(false);
  });

  it('plans the next trading day after the rollover, skipping the weekend', async () => {
    vi.setSystemTime(at(16, 30));
    setOfStamp(of, SNAPSHOT_LAST_KEY, DATE);
    const s = make();
    s.plan();
    // To Monday 23:00 WIB.
    await vi.advanceTimersByTimeAsync(3 * 24 * 3600_000 + 6.5 * 3600_000);
    expect(ran.map(r => [r.pass, r.date, r.at])).toEqual([['provisional', 20261207, at(15, 45, 7)], ['final', 20261207, at(16, 20, 7)]]);
    s.stop();
  });

  it('tells its owner after each pass, so Settings and the chart read again', async () => {
    vi.setSystemTime(at(15, 0));
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(2 * 3600_000);
    expect(settled).toBe(2);
    s.stop();
  });

  it('a pass in which no done frame arrived is tried again later, not missed', async () => {
    vi.setSystemTime(at(16, 20));
    let n = 0;
    result = () => (++n === 1 ? { stored: 0, none: 0, timedOut: ['BBCA'], aborted: true } : { stored: 1, none: 0, timedOut: [] });
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(ran.map(r => [r.pass, (r.at - at(16, 20)) / 60_000])).toEqual([['final', 0], ['final', 5]]);
    s.stop();
  });

  it('a silent relay is retried at most twice, then the day is missed', async () => {
    vi.setSystemTime(at(16, 20));
    result = () => ({ stored: 0, none: 0, timedOut: ['BBCA'], aborted: true, silent: true });
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(3 * 3600_000);
    expect(ran.map(r => [r.pass, (r.at - at(16, 20)) / 60_000])).toEqual([['final', 0], ['final', 5], ['final', 10]]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
    s.stop();
  });

  it('a silent provisional pass gives up after two retries and leaves the day to the final pass', async () => {
    vi.setSystemTime(at(15, 45));
    result = pass => (pass === 'provisional' ? { stored: 0, none: 0, timedOut: ['BBCA'], aborted: true, silent: true } : { stored: 1, none: 0, timedOut: [] });
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(ran.map(r => [r.pass, (r.at - at(15, 45)) / 60_000])).toEqual([['provisional', 0], ['provisional', 5], ['provisional', 10], ['final', 35]]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
    s.stop();
  });

  it('a weekday with no stream all evening is recorded missed at the rollover', async () => {
    vi.setSystemTime(at(15, 0));
    ready = false;
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(10 * 3600_000);   // to 01:00 WIB on Saturday
    expect(ran).toEqual([]);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([DATE]);
    s.stop();
  });

  it('a day order flow did not come from the add-on is not missed at the rollover', async () => {
    vi.setSystemTime(at(15, 0));
    wanted = false;
    const s = make();
    s.plan();
    await vi.advanceTimersByTimeAsync(10 * 3600_000);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toBeNull();
    s.stop();
  });

  it('stop clears its timer', () => {
    vi.setSystemTime(at(9, 0));
    const s = make();
    s.plan();
    expect(vi.getTimerCount()).toBe(1);
    s.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the snapshot status', () => {
  it('keeps 30 days of missed dates and counts those in the last 30', () => {
    for (const d of [20261020, 20261102, 20261105, 20261203]) recordMissed(of, d, d);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([20261105, 20261203]);
    recordMissed(of, 20261203, 20261203);
    expect(getOfStamp(of, SNAPSHOT_MISSED_KEY)).toEqual([20261105, 20261203]);
    const market = openDb(':memory:');
    expect(snapshotStatus(of, market, new Date(at(12, 0)))).toEqual({ last: null, missed30: 2 });
    // 4 December is 30 days after 4 November: 5 November is the oldest day counted.
    expect(snapshotStatus(of, market, new Date(at(12, 0, 5)))).toEqual({ last: null, missed30: 1 });
  });

  it('the last snapshot is WIB midnight of its date in Unix seconds', () => {
    setOfStamp(of, SNAPSHOT_LAST_KEY, DATE);
    expect(snapshotStatus(of, openDb(':memory:'), new Date(at(17, 0))).last).toBe(at(0, 0) / 1000);
  });

  it('a missed weekday the market shows was not a session (a holiday) is not counted', () => {
    const market = openDb(':memory:');
    // Sessions on 1, 2 and 4 December: 3 December was a holiday.
    const bars = [20261201, 20261202, 20261204].map((t): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1000 }));
    seedTickers(market, { BBCA: bars });
    recordMissed(of, 20261202, 20261202);
    recordMissed(of, 20261203, 20261203);
    expect(snapshotStatus(of, market, new Date(at(20, 0))).missed30).toBe(1);
  });
});
