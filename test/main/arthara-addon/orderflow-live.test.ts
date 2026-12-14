import { beforeEach, describe, expect, it } from 'vitest';
import { createLiveOrderflow } from '../../../src/main/arthara-addon/orderflow-live';
import type { ArtharaFrame } from '../../../src/main/arthara-addon/map';
import { openOrderflowDb, priceRows, storedDays, storeStockSession, storeStreamSession, timeRows, tradeRows } from '../../../src/main/db/orderflow';
import type { Db } from '../../../src/main/db/open';

// 10:40 WIB on 3 December 2026.
const NOW = Date.UTC(2026, 11, 3, 3, 40, 0);
const DAY = 20261203;
let of: Db;
let now: number;
let changes: number;
beforeEach(() => {
  of = openOrderflowDb(':memory:');
  now = NOW;
  changes = 0;
});
const make = (minimum = 1_000_000) => createLiveOrderflow({ of, minimum: () => minimum, now: () => new Date(now), onChange: () => { changes++; } });
const done = (rows: Record<string, number>[], full = false): ArtharaFrame => ({ type: 'done', ticker: 'BBCA', full, rows });
const trades = (rows: Record<string, unknown>[], replace = false): ArtharaFrame => ({ type: 'trades', ticker: 'BBCA', replace, rows });

describe('live order flow', () => {
  it('full done replaces, change rows update', () => {
    const live = make();
    live.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }, { price: 6075, lots: 5, b_lots: 5, s_lots: 0 }], true));
    live.onDone(done([{ price: 6050, lots: 12, b_lots: 7, s_lots: 5 }]));
    expect(live.today('BBCA')?.price).toEqual([
      { price: 6050, buyVol: 700, sellVol: 500, buyFreq: 0, sellFreq: 0 },
      { price: 6075, buyVol: 500, sellVol: 0, buyFreq: 0, sellFreq: 0 },
    ]);
    live.onDone(done([{ price: 6100, lots: 1, b_lots: 1, s_lots: 0 }], true));
    expect(live.today('BBCA')?.price.map((p) => p.price)).toEqual([6100]);
    expect(live.today('TLKM')).toBeNull();
  });

  it('trades bucket into WIB 5-minute delta, in shares, and unknown sides count for neither', () => {
    const live = make();
    live.onTrades(trades([
      { time: '10:39:09', price: 6050, lots: 10, side: 'buy' },
      { time: '10:34:59', price: 6050, lots: 2, side: 'buy' },
      { time: '10:39:11', price: 6075, lots: 4, side: 'sell' },
      { time: '10:39:12', price: 6075, lots: 9, side: 'cross' },
    ]));
    expect(live.today('BBCA')?.time).toEqual([
      { minute: 10 * 60 + 30, buyVol: 200, sellVol: 0 },
      { minute: 10 * 60 + 35, buyVol: 1000, sellVol: 400 },
    ]);
    // With no done frame yet, the price table is the trades' own.
    expect(live.today('BBCA')?.price).toEqual([
      { price: 6050, buyVol: 1200, sellVol: 0, buyFreq: 2, sellFreq: 0 },
      { price: 6075, buyVol: 0, sellVol: 400, buyFreq: 0, sellFreq: 1 },
    ]);
  });

  it('parses OpenAPI B/S trade sides, epoch t, brokers, done frequencies and session_date', () => {
    const live = make(500);
    const tBuy = Math.floor(Date.UTC(2026, 11, 3, 3, 39, 9) / 1000);
    const tSell = Math.floor(Date.UTC(2026, 11, 3, 3, 39, 11) / 1000);
    live.onDone({
      type: 'done', ticker: 'BBCA', full: true, session_date: '2026-12-02',
      rows: [{ price: 6050, lots: 10, b_lots: 6, s_lots: 4, b_freq: 3, s_freq: 2 }],
    });
    expect(live.heldDone('BBCA')).toBeNull();
    live.onDone({
      type: 'done', ticker: 'BBCA', full: true, session_date: '2026-12-03',
      rows: [{ price: 6050, lots: 10, b_lots: 6, s_lots: 4, b_freq: 3, s_freq: 2 }],
    });
    expect(live.heldDone('BBCA')).toEqual([{ price: 6050, buyVol: 600, sellVol: 400, buyFreq: 3, sellFreq: 2 }]);
    live.onTrades({
      type: 'trades', ticker: 'BBCA', replace: true, session_date: '2026-12-03',
      rows: [
        { seq: 1, t: tBuy, time: '10:39:09', price: 6050, lots: 10, side: 'B', buyer: 'BK', seller: 'YP', buyer_type: 'F', seller_type: 'D' },
        { seq: 2, t: tSell, time: '10:39:11', price: 6075, lots: 6, side: 'S' },
      ],
    });
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 1000, sellVol: 600 }]);
    expect(live.today('BBCA')?.trades[0]).toMatchObject({ side: 1, volume: 1000, buyer: 'BK', seller: 'YP', buyerForeign: true, sellerForeign: false });
  });

  it('the replay of the 100 latest is not double counted, in any order, while identical trades of one frame all count', () => {
    const live = make();
    const a = { time: '10:39:09', price: 6050, lots: 10, side: 'buy' };
    const b = { time: '10:39:11', price: 6075, lots: 4, side: 'sell' };
    live.onTrades(trades([a, a, b], true));
    live.onTrades(trades([b, a, a], true));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 2000, sellVol: 400 }]);
    live.onTrades(trades([{ time: '10:39:15', price: 6050, lots: 1, side: 'buy' }]));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 2100, sellVol: 400 }]);
  });

  it('the same trade in two consecutive live frames counts twice', () => {
    const live = make();
    const a = { time: '10:39:09', price: 6050, lots: 10, side: 'buy' };
    live.onTrades(trades([a]));
    live.onTrades(trades([a]));
    live.onTrades(trades([a, a]));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 4000, sellVol: 0 }]);
  });

  it('after a resubscribe the next frame is taken as a replay even without replace:true, for that ticker or all', () => {
    const live = make();
    const a = { time: '10:39:09', price: 6050, lots: 10, side: 'buy' };
    live.onTrades(trades([a]));
    live.onTrades(trades([a]));
    // The focus came back to BBCA: its first frame repeats the latest trades, whatever upstream says.
    live.expectReplay(['BBCA']);
    live.onTrades(trades([a, a]));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 2000, sellVol: 0 }]);
    // The stream reconnected: every ticker's next frame is a replay.
    live.expectReplay();
    live.onTrades(trades([a, a, a]));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 3000, sellVol: 0 }]);
    // And only the next one.
    live.onTrades(trades([a]));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 4000, sellVol: 0 }]);
    // A ticker never seen is not made up.
    live.expectReplay(['TLKM']);
    expect(live.today('TLKM')).toBeNull();
  });

  it('a replay frame adds only the trades beyond what it already counted of each kind', () => {
    const live = make();
    const a = { time: '10:39:09', price: 6050, lots: 10, side: 'buy' };
    live.onTrades(trades([a, a], true));
    live.onTrades(trades([a, a, a], true));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 3000, sellVol: 0 }]);
  });

  it('keeps its memory of counted trades bounded through a busy day', () => {
    const live = make();
    const at = (i: number): string => '10:' + String(Math.floor(i / 60)).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0');
    for (let i = 0; i < 3000; i++) live.onTrades(trades([{ time: at(i), price: 6000 + i, lots: 1, side: 'buy' }]));
    expect(live.today('BBCA')?.time.reduce((n, r) => n + r.buyVol, 0)).toBe(300000);
    // The latest trades are still remembered, so their replay adds nothing.
    live.onTrades(trades([{ time: at(2999), price: 8999, lots: 1, side: 'buy' }], true));
    expect(live.today('BBCA')?.time.reduce((n, r) => n + r.buyVol, 0)).toBe(300000);
  });

  it('a restart seeds today\'s partial and does not double count the replay', () => {
    const first = make(100_000);
    const a = { time: '10:30:00', price: 6050, lots: 1000, side: 'buy' };
    const b = { time: '10:39:11', price: 6075, lots: 4, side: 'sell' };
    first.onDone(done([{ price: 6050, lots: 1004, b_lots: 1000, s_lots: 4 }], true));
    first.onTrades(trades([a, b, b], true));
    first.flush();
    const again = make(100_000);
    // The first frame after a restart is the replay of the latest trades, with one new trade after them.
    again.onTrades(trades([a, b, b, { time: '10:39:20', price: 6075, lots: 1, side: 'buy' }, { time: '10:00:00', price: 1, lots: 9, side: 'buy' }], true));
    const day = again.today('BBCA');
    expect(day?.time).toEqual([{ minute: 10 * 60 + 30, buyVol: 100_000, sellVol: 0 }, { minute: 10 * 60 + 35, buyVol: 100, sellVol: 800 }]);
    expect(day?.price).toEqual([{ price: 6050, buyVol: 100_000, sellVol: 400, buyFreq: 0, sellFreq: 0 }]);
    expect(day?.trades).toHaveLength(1);
    again.flush();
    expect(timeRows(of, 'BBCA', DAY, DAY)).toHaveLength(2);
    expect(tradeRows(of, 'BBCA', DAY, DAY)).toHaveLength(1);
  });

  it('a restart without a stored partial starts empty', () => {
    const live = make();
    expect(live.today('BBCA')).toBeNull();
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }], true));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 1000, sellVol: 0 }]);
  });

  it('holds the done table for the snapshot only when a full frame built it', () => {
    const live = make();
    expect(live.heldDone('BBCA')).toBeNull();
    live.onDone(done([{ price: 6050, lots: 1, b_lots: 1, s_lots: 0 }]));
    expect(live.heldDone('BBCA')).toBeNull();   // a change frame alone is not the table
    live.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }], true));
    live.onDone(done([{ price: 6075, lots: 5, b_lots: 5, s_lots: 0 }]));
    expect(live.heldDone('bbca')).toEqual([
      { price: 6050, buyVol: 600, sellVol: 400, buyFreq: 0, sellFreq: 0 },
      { price: 6075, buyVol: 500, sellVol: 0, buyFreq: 0, sellFreq: 0 },
    ]);
    // Tomorrow it holds nothing of today.
    now += 24 * 3600_000;
    expect(live.heldDone('BBCA')).toBeNull();
  });

  it('a full frame dated another day replaces the view but is not held, nor are the change frames after it', () => {
    const live = make();
    // Before the open the chart's subscription is answered with the previous session's table (2 December, 16:00 WIB).
    live.onDone({ ...done([{ price: 6000, lots: 9, b_lots: 5, s_lots: 4 }], true), time: '2026-12-02T09:00:00Z' });
    expect(live.today('BBCA')?.price.map(p => p.price)).toEqual([6000]);
    expect(live.heldDone('BBCA')).toBeNull();
    live.onDone(done([{ price: 6050, lots: 1, b_lots: 1, s_lots: 0 }]));
    expect(live.heldDone('BBCA')).toBeNull();
    // A first row dated another day is the same; today's dated full frame, or one with no date, is held.
    live.onDone(done([{ price: 6050, lots: 1, b_lots: 1, s_lots: 0, date: 20261202 }], true));
    expect(live.heldDone('BBCA')).toBeNull();
    live.onDone({ ...done([{ price: 6050, lots: 1, b_lots: 1, s_lots: 0 }], true), date: '2026-12-03' });
    expect(live.heldDone('BBCA')?.map(p => p.price)).toEqual([6050]);
    live.onDone({ ...done([{ price: 6000, lots: 1, b_lots: 1, s_lots: 0 }], true), time: '2026-12-02T09:00:00Z' });
    expect(live.heldDone('BBCA')).toBeNull();
  });

  it('a table seeded from storage after a restart is not held for the snapshot', () => {
    const first = make();
    first.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }], true));
    first.flush();
    const again = make();
    again.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }], true));
    expect(again.today('BBCA')?.price).toHaveLength(1);
    expect(again.heldDone('BBCA')).toBeNull();
  });

  it('after a restart on a snapshot day it carries on from the stored intervals', () => {
    const first = make();
    first.onTrades(trades([{ time: '10:30:00', price: 6050, lots: 10, side: 'buy' }], true));
    first.flush();
    storeStreamSession(of, { code: 'BBCA', date: DAY, state: 'snapshot', price: [{ price: 6050, buyVol: 1000, sellVol: 0, buyFreq: 0, sellFreq: 0 }] });
    const again = make();
    again.onTrades(trades([{ time: '10:41:00', price: 6050, lots: 2, side: 'sell' }], true));
    again.flush();
    expect(timeRows(of, 'BBCA', DAY, DAY)).toEqual([
      { date: DAY, minute: 10 * 60 + 30, buyVol: 1000, sellVol: 0 },
      { date: DAY, minute: 10 * 60 + 40, buyVol: 0, sellVol: 200 },
    ]);
  });

  it('does not seed from an ok day', () => {
    storeStockSession(of, { code: 'BBCA', date: DAY, minimum: 1, cut: false, time: [{ minute: 600, buyVol: 5, sellVol: 5 }], price: [{ price: 1, buyVol: 5, sellVol: 5, buyFreq: 1, sellFreq: 1 }], trades: [] });
    const live = make();
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }], true));
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 1000, sellVol: 0 }]);
  });

  it('warns once, with the ticker and the reason, when a flush cannot store', () => {
    const warns: string[] = [];
    const live = createLiveOrderflow({ of, minimum: () => 1, now: () => new Date(now), warn: (m) => warns.push(m) });
    live.onDone(done([{ price: 6050, lots: 1, b_lots: 0.505, s_lots: 1 }], true));
    live.flush();
    live.flush();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('BBCA');
    expect(warns[0]).toContain('whole numbers');
  });

  it('big trade at minimum is kept, with no broker; one below is not', () => {
    const live = make(100_000);
    live.onTrades(trades([
      { time: '10:39:09', price: 6050, lots: 1000, side: 'buy' },
      { time: '10:39:10', price: 6050, lots: 999, side: 'sell' },
    ]));
    expect(live.today('BBCA')?.trades).toEqual([
      { second: 10 * 3600 + 39 * 60 + 9, price: 6050, volume: 100_000, side: 1, buyer: '', seller: '', buyerForeign: false, sellerForeign: false, buyOrder: 0, sellOrder: 0 },
    ]);
  });

  it('flush stores partial with source arthara, and a later flush overwrites it', () => {
    const live = make(100_000);
    live.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }], true));
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 1000, side: 'buy' }]));
    live.flush();
    expect(storedDays(of, 'BBCA')).toMatchObject([{ date: DAY, state: 'partial', buyVol: 600, sellVol: 400 }]);
    expect(of.prepare('SELECT source FROM of_days').pluck().get()).toBe('arthara');
    expect(timeRows(of, 'BBCA', DAY, DAY)).toHaveLength(1);
    expect(tradeRows(of, 'BBCA', DAY, DAY)).toHaveLength(1);
    live.onDone(done([{ price: 6050, lots: 20, b_lots: 12, s_lots: 8 }]));
    live.flush();
    expect(priceRows(of, 'BBCA', DAY, DAY)).toEqual([{ date: DAY, price: 6050, buyVol: 1200, sellVol: 800 }]);
  });

  it('stores nothing while order flow is off, and what it held once it is on again', () => {
    let on = false;
    const live = createLiveOrderflow({ of, minimum: () => 100_000, now: () => new Date(now), collect: () => on });
    live.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }], true));
    live.flush();
    live.flush('BBCA');
    expect(storedDays(of, 'BBCA')).toEqual([]);
    on = true;
    live.flush();
    expect(storedDays(of, 'BBCA')).toMatchObject([{ date: DAY, state: 'partial' }]);
  });

  it('flush leaves an ok day alone and writes nothing for an untouched ticker', () => {
    storeStockSession(of, { code: 'BBCA', date: DAY, minimum: 1, cut: false, time: [], price: [{ price: 1, buyVol: 5, sellVol: 5, buyFreq: 1, sellFreq: 1 }], trades: [] });
    const live = make();
    live.onDone(done([{ price: 6050, lots: 10, b_lots: 6, s_lots: 4 }], true));
    live.flush();
    expect(storedDays(of, 'BBCA')).toMatchObject([{ state: 'ok', buyVol: 5 }]);
    make().flush();
    expect(storedDays(of, 'TLKM')).toEqual([]);
  });

  it('a new WIB day stores the old one first and starts fresh', () => {
    const live = make();
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }]));
    now = Date.UTC(2026, 11, 4, 3, 0, 0);
    expect(live.today('BBCA')).toBeNull();
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }]));
    expect(storedDays(of, 'BBCA').map((x) => x.date)).toEqual([DAY]);
    expect(live.today('BBCA')?.time).toEqual([{ minute: 10 * 60 + 35, buyVol: 1000, sellVol: 0 }]);
  });

  it('a new WIB day stores and lets go of every ticker left from the day before, touched again or not', () => {
    const live = make();
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }]));
    live.onTrades({ type: 'trades', ticker: 'TLKM', rows: [{ time: '10:39:09', price: 3000, lots: 5, side: 'sell' }] });
    expect(live.held()).toEqual(['BBCA', 'TLKM']);
    now = Date.UTC(2026, 11, 4, 3, 0, 0);
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }]));
    expect(storedDays(of, 'TLKM').map((x) => x.date)).toEqual([DAY]);
    expect(live.held()).toEqual(['BBCA']);
  });

  it('keeps a finished day it could not store, and lets it go once a flush stores it', () => {
    let on = false;
    const live = createLiveOrderflow({ of, minimum: () => 100_000, now: () => new Date(now), collect: () => on });
    live.onTrades({ type: 'trades', ticker: 'TLKM', rows: [{ time: '10:39:09', price: 3000, lots: 5, side: 'sell' }] });
    now = Date.UTC(2026, 11, 4, 3, 0, 0);
    live.onTrades(trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }]));
    expect(live.held().sort()).toEqual(['BBCA', 'TLKM']);
    on = true;
    live.flush();
    expect(storedDays(of, 'TLKM').map((x) => x.date)).toEqual([DAY]);
    expect(live.held()).toEqual(['BBCA']);
  });

  it('keeps the largest trades it can show, however many large trades a busy day brings', () => {
    const live = make(100);
    const at = (i: number): string => '10:' + String(Math.floor(i / 60) % 60).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0');
    // The largest come first, so a trim that kept the newest would lose them.
    live.onTrades(trades([{ time: '09:00:00', price: 6000, lots: 100_000, side: 'buy' }]));
    for (let i = 0; i < 3000; i++) live.onTrades(trades([{ time: at(i), price: 6000 + (i % 50), lots: 1 + i, side: i % 2 === 0 ? 'buy' : 'sell' }]));
    const shown = live.today('BBCA')?.trades ?? [];
    expect(shown).toHaveLength(500);
    expect(shown[0].volume).toBe(10_000_000);
    expect(shown.slice(1).map((t) => t.volume)).toEqual(Array.from({ length: 499 }, (_, k) => (3000 - k) * 100));
    expect(live.bigHeld('BBCA')).toBeLessThanOrEqual(1000);
  });

  it('tells the caller when a frame changed something, not when a replay changed nothing', () => {
    const live = make();
    const f = trades([{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }], true);
    live.onTrades(f);
    live.onTrades(f);
    expect(changes).toBe(1);
  });
});
