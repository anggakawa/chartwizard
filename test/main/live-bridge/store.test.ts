import { describe, expect, it } from 'vitest';
import type { LiveBridgeUpdate, LiveOrderbook, LiveTick, LiveTickerQuote } from '../../../src/shared/live-feed';
import {
  createLiveStore,
  MAX_LEVELS,
  MAX_TICK_CODES,
  MAX_TICKS_PER_CODE,
} from '../../../src/main/live-bridge/store';

const TS = Date.UTC(2026, 11, 3, 3, 15, 0);

function book(code: string, lastPrice: number, extra: Partial<LiveOrderbook> = {}): LiveOrderbook {
  return {
    code,
    ts: TS,
    lastPrice,
    change: 0,
    changePct: null,
    prevClose: 0,
    ara: 0,
    arb: 0,
    vwap: 0,
    stats: { open: 0, high: 0, low: 0, prev: 0, ara: 0, arb: 0, lot: 0, val: 0, avg: 0, fBuy: null, fSell: null, freq: 0 },
    bids: [{ price: lastPrice, lot: 10, freq: 1, pct: null }],
    offers: [{ price: lastPrice + 25, lot: 10, freq: 1, pct: null }],
    totals: { bidFreq: 0, bidLot: 0, offerLot: 0, offerFreq: 0, bidSharePct: null, offerSharePct: null },
    events: [],
    ...extra,
  };
}

const tick = (code: string, price: number, i = 0): LiveTick => ({ code, price, lot: 1, value: price * 100, side: 'BUY', ts: TS + i * 1000 });

function quote(code: string, lastPrice: number, minutes: LiveTickerQuote['minutes'] = []): LiveTickerQuote {
  return {
    code, date: 20261203, asOf: TS / 1000, lastPrice, open: lastPrice, high: lastPrice, low: lastPrice, volumeShares: 100,
    hasSessionVolume: true, prevClose: null, changePct: null, lastSide: null, minutes,
  };
}

function setup() {
  const updates: LiveBridgeUpdate[] = [];
  const store = createLiveStore({ emit: u => updates.push(u), now: () => TS });
  return { store, updates };
}

describe('live store precedence', () => {
  it('arthara book wins over bridge book for the same ticker', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100)] });
    expect(store.snapshot().orderbooks.map(b => b.lastPrice)).toEqual([10100]);
    expect(store.snapshot().quotes[0].lastPrice).toBe(10100);

    // A later bridge push for the same ticker does not surface in the emitted update either.
    store.ingest('bridge', { orderbooks: [book('BBCA', 9900)] });
    updates.length = 0;
    store.flush();
    expect(updates[0].orderbooks?.map(b => b.lastPrice)).toEqual([10100]);
    expect(updates[0].quotes?.[0].lastPrice).toBe(10100);
  });

  it('bridge-only tickers unaffected', () => {
    const { store } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000), book('BBRI', 4500)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100)] });
    const byCode = Object.fromEntries(store.snapshot().orderbooks.map(b => [b.code, b.lastPrice]));
    expect(byCode).toEqual({ BBCA: 10100, BBRI: 4500 });
    expect(store.snapshot().view.activeOrderbooks).toEqual(['BBCA', 'BBRI']);
  });

  it("clear('arthara') falls back to bridge data and tells the renderer", () => {
    const { store, updates } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100), book('GOTO', 60)] });
    store.flush();
    updates.length = 0;

    store.clear('arthara');
    const snap = store.snapshot();
    expect(snap.orderbooks.map(b => `${b.code}:${b.lastPrice}`)).toEqual(['BBCA:10000']);
    expect(snap.quotes.map(q => `${q.code}:${q.lastPrice}`)).toEqual(['BBCA:10000']);
    expect(updates).toHaveLength(1);
    expect(updates[0].orderbooks?.map(b => `${b.code}:${b.lastPrice}`)).toEqual(['BBCA:10000']);
    expect(updates[0].removedBooks).toEqual(['GOTO']);
    expect(updates[0].quotes?.map(q => `${q.code}:${q.lastPrice}`)).toEqual(['BBCA:10000']);
    expect(updates[0].view?.activeOrderbooks).toEqual(['BBCA']);
  });

  it('a bridge removal keeps the add-on book on screen', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100)] });
    store.flush();
    updates.length = 0;
    store.ingest('bridge', { removedBooks: ['BBCA'] });
    store.flush();
    expect(updates[0].removedBooks).toBeUndefined();
    expect(updates[0].orderbooks?.map(b => b.lastPrice)).toEqual([10100]);
  });

  it('arthara tape and minute bars win per ticker and bridge ones stay underneath', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { ticks: [tick('BBCA', 10000), tick('BBRI', 4500)] });
    store.ingest('arthara', { ticks: [tick('BBCA', 10100, 1)] });
    store.flush();
    updates.length = 0;
    store.ingest('bridge', { ticks: [tick('BBCA', 9900, 2)] });
    store.flush();
    expect(updates[0].ticks).toBeUndefined();

    const snap = store.snapshot();
    expect(snap.recentTicks.BBCA.map(t => t.price)).toEqual([10100]);
    expect(snap.recentTicks.BBRI.map(t => t.price)).toEqual([4500]);
    expect(snap.quotes.find(q => q.code === 'BBCA')?.minutes[0].c).toBe(10100);

    store.clear('arthara');
    const after = store.snapshot();
    expect(after.recentTicks.BBCA.map(t => t.price)).toEqual([10000, 9900]);
    expect(after.quotes.find(q => q.code === 'BBCA')?.minutes[0].c).toBe(9900);
  });

  it('accepts arthara quotes and uses the bridge minutes only when the add-on has none', () => {
    const { store } = setup();
    const minute = { t: 202612031015, o: 1, h: 2, l: 1, c: 2, v: 100 };
    store.ingest('bridge', { ticks: [tick('BBCA', 10000)] });
    store.ingest('arthara', { quotes: [quote('BBCA', 10100)] });
    const q1 = store.snapshot().quotes.find(q => q.code === 'BBCA');
    expect(q1?.lastPrice).toBe(10100);
    expect(q1?.minutes[0].c).toBe(10000);

    store.ingest('arthara', { quotes: [quote('BBCA', 10100, [minute])] });
    expect(store.snapshot().quotes.find(q => q.code === 'BBCA')?.minutes).toEqual([minute]);
  });
});

describe('live store clear tells the renderer to switch back', () => {
  it("clear('arthara') resets the tape to the bridge's and drops arthara-only quotes", () => {
    const { store, updates } = setup();
    store.ingest('bridge', { ticks: [tick('BBCA', 10000), tick('BBCA', 10010, 1), tick('BBRI', 4500)] });
    store.ingest('arthara', { ticks: [tick('BBCA', 10100, 2), tick('GOTO', 60, 3)] });
    store.flush();
    updates.length = 0;

    store.clear('arthara');
    expect(updates).toHaveLength(1);
    const u = updates[0];
    expect([...(u.resetTicks ?? [])].sort()).toEqual(['BBCA', 'GOTO']);
    expect(u.ticks?.map(t => `${t.code}:${t.price}`)).toEqual(['BBCA:10000', 'BBCA:10010']);
    expect(u.removedQuotes).toEqual(['GOTO']);
    expect(u.quotes?.map(q => q.code)).toEqual(['BBCA']);
  });

  it('a bridge-only clear sets neither field', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { ticks: [tick('BBCA', 10000)] });
    store.flush();
    updates.length = 0;
    store.clear('arthara');
    expect(updates[0].resetTicks).toBeUndefined();
    expect(updates[0].removedQuotes).toBeUndefined();
  });
});

describe('live store caps are per source', () => {
  it('limits book levels for each source', () => {
    const { store } = setup();
    const levels = (base: number) => Array.from({ length: 45 }, (_, i) => ({ price: base + i, lot: 1, freq: 1, pct: null }));
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100, { bids: levels(10000), offers: levels(11000) })] });
    store.ingest('bridge', { orderbooks: [book('BBRI', 4500, { bids: levels(4000), offers: levels(5000) })] });
    for (const b of store.snapshot().orderbooks) {
      expect(b.bids).toHaveLength(MAX_LEVELS);
      expect(b.offers).toHaveLength(MAX_LEVELS);
    }
  });

  it('limits the tape per ticker for each source separately', () => {
    const { store } = setup();
    const many = (price: number) => Array.from({ length: MAX_TICKS_PER_CODE + 10 }, (_, i) => tick('BBCA', price, i));
    store.ingest('bridge', { ticks: many(10000) });
    store.ingest('arthara', { ticks: many(10100) });
    expect(store.snapshot().recentTicks.BBCA).toHaveLength(MAX_TICKS_PER_CODE);
    expect(store.snapshot().recentTicks.BBCA[0].price).toBe(10100);
    store.clear('arthara');
    expect(store.snapshot().recentTicks.BBCA).toHaveLength(MAX_TICKS_PER_CODE);
    expect(store.snapshot().recentTicks.BBCA[0].price).toBe(10000);
  });

  it('limits how many tickers keep a tape in each source separately', () => {
    const { store } = setup();
    const code = (i: number) => `A${String(i).padStart(3, '0')}`.replace(/\d/g, d => 'ABCDEFGHIJ'[Number(d)]);
    const codes = Array.from({ length: MAX_TICK_CODES + 5 }, (_, i) => code(i));
    const otherCodes = Array.from({ length: MAX_TICK_CODES + 5 }, (_, i) => code(i + 1000));
    store.ingest('bridge', { ticks: codes.map(c => tick(c, 100)) });
    store.ingest('arthara', { ticks: otherCodes.map(c => tick(c, 200)) });
    // Disjoint code sets: each source holds exactly its own cap, so the add-on side hit the cap too.
    expect(Object.keys(store.snapshot().recentTicks)).toHaveLength(2 * MAX_TICK_CODES);
    store.clear('arthara');
    expect(Object.keys(store.snapshot().recentTicks)).toHaveLength(MAX_TICK_CODES);
  });
});

describe('live store marks the add-on source', () => {
  it('books and quotes held for the add-on carry source arthara, in the snapshot and in updates', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { orderbooks: [book('BBRI', 4500)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100)], quotes: [quote('GOTO', 60)] });
    const snap = store.snapshot();
    expect(snap.orderbooks.find(b => b.code === 'BBCA')?.source).toBe('arthara');
    expect(snap.orderbooks.find(b => b.code === 'BBRI')?.source).toBeUndefined();
    expect(snap.quotes.find(q => q.code === 'BBCA')?.source).toBe('arthara');
    expect(snap.quotes.find(q => q.code === 'GOTO')?.source).toBe('arthara');
    expect(snap.quotes.find(q => q.code === 'BBRI')?.source).toBeUndefined();
    store.flush();
    expect(updates[0].orderbooks?.find(b => b.code === 'BBCA')?.source).toBe('arthara');
    expect(updates[0].quotes?.find(q => q.code === 'GOTO')?.source).toBe('arthara');
  });

  it('a bridge ingest cannot claim the add-on source', () => {
    const { store } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000, { source: 'arthara' })], quotes: [{ ...quote('BBRI', 4500), source: 'arthara' }] });
    expect(store.snapshot().orderbooks[0].source).toBeUndefined();
    expect(store.snapshot().quotes.every(q => q.source === undefined)).toBe(true);
  });
});

describe('live store clear for some codes', () => {
  it("clear('arthara', codes) drops only those codes and leaves the rest of the add-on's data", () => {
    const { store, updates } = setup();
    store.ingest('bridge', { orderbooks: [book('BBCA', 10000)] });
    store.ingest('arthara', { orderbooks: [book('BBCA', 10100), book('BBRI', 4600)], ticks: [tick('BBCA', 10100), tick('BBRI', 4600)] });
    store.flush();
    updates.length = 0;
    store.clear('arthara', ['BBCA']);
    const snap = store.snapshot();
    expect(snap.orderbooks.map(b => `${b.code}:${b.lastPrice}:${b.source ?? 'bridge'}`).sort()).toEqual(['BBCA:10000:bridge', 'BBRI:4600:arthara']);
    expect(snap.recentTicks.BBCA).toBeUndefined();
    expect(snap.recentTicks.BBRI.map(t => t.price)).toEqual([4600]);
    expect(updates[0].resetTicks).toEqual(['BBCA']);
    expect(updates[0].orderbooks?.map(b => b.lastPrice)).toEqual([10000]);
    expect(updates[0].removedQuotes).toBeUndefined();
  });
});

describe('live store tape replacement', () => {
  it('replaceTicks swaps the add-on tape for the new rows and tells the renderer to reset it', () => {
    const { store, updates } = setup();
    store.ingest('arthara', { ticks: [tick('BBCA', 10000), tick('BBCA', 10025, 1)] });
    store.flush();
    updates.length = 0;
    store.ingest('arthara', { replaceTicks: ['BBCA'], ticks: [tick('BBCA', 10050, 2)] });
    store.flush();
    expect(store.snapshot().recentTicks.BBCA.map(t => t.price)).toEqual([10050]);
    expect(updates[0].resetTicks).toEqual(['BBCA']);
    expect(updates[0].ticks?.map(t => t.price)).toEqual([10050]);
  });

  it('an empty replacement falls back to the bridge tape underneath', () => {
    const { store, updates } = setup();
    store.ingest('bridge', { ticks: [tick('BBCA', 9900)] });
    store.ingest('arthara', { ticks: [tick('BBCA', 10000, 1)] });
    store.flush();
    updates.length = 0;
    store.ingest('arthara', { replaceTicks: ['BBCA'], ticks: [] });
    store.flush();
    expect(store.snapshot().recentTicks.BBCA.map(t => t.price)).toEqual([9900]);
    expect(updates[0].resetTicks).toEqual(['BBCA']);
    expect(updates[0].ticks?.map(t => t.price)).toEqual([9900]);
  });
});
