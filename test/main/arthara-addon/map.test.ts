import { describe, expect, it } from 'vitest';
import { createArtharaFeed, mapBar, mapBook, mapQuote, mapTrades, type ArtharaFrame } from '../../../src/main/arthara-addon/map';
import { createLiveStore, type LiveStoreIngest } from '../../../src/main/live-bridge/store';

// 10:40 WIB on 3 December 2026, the session of the partner doc's sample frames (§07).
const NOW = Date.UTC(2026, 11, 3, 3, 40, 0);

// The partner doc's sample frames, with the "..." fields given values.
const BAR: ArtharaFrame = {
  type: 'bar', ticker: 'BBCA', timeframe: '1m', time: '2026-12-03T03:38:00Z',
  open: 6050, high: 6075, low: 6050, close: 6075, volume: 141100, closed: false,
};
const BOOK: ArtharaFrame = {
  type: 'book', ticker: 'BBCA', time: '2026-12-03T03:39:10Z',
  bids: [{ price: 6050, lots: 1200, orders: 31 }, { price: 6025, lots: 800, orders: 12 }],
  offers: [{ price: 6075, lots: 900, orders: 20 }],
  bid_lots: 2000, offer_lots: 900,
};
const TRADES: ArtharaFrame = {
  type: 'trades', ticker: 'BBCA', replace: true,
  rows: [{ time: '10:39:09', price: 6050, lots: 10, side: 'buy' }, { time: '10:39:11', price: 6075, lots: 4, side: 'sell' }],
};
const QUOTE: ArtharaFrame = { type: 'quote', ticker: 'BBCA', last: 6050, change: 25, change_pct: 0.41, volume: 5_000_000, vwap: 6040 };

describe('mapping Arthara frames', () => {
  it('a bar becomes a minute bar keyed by its WIB open, volume in shares', () => {
    expect(mapBar(BAR)).toEqual({ t: 202612031038, o: 6050, h: 6075, l: 6050, c: 6075, v: 141100 });
  });

  it('a bar without a time or prices maps to nothing', () => {
    expect(mapBar({ ...BAR, time: 'soon' })).toBeNull();
    expect(mapBar({ ...BAR, close: undefined })).toBeNull();
  });

  it('a book keeps every level, lots as lot and orders as freq, with no percentage', () => {
    const b = mapBook(BOOK, NOW);
    expect(b.code).toBe('BBCA');
    expect(b.ts).toBe(Date.UTC(2026, 11, 3, 3, 39, 10));
    expect(b.bids).toEqual([{ price: 6050, lot: 1200, freq: 31, pct: null }, { price: 6025, lot: 800, freq: 12, pct: null }]);
    expect(b.offers).toEqual([{ price: 6075, lot: 900, freq: 20, pct: null }]);
    expect(b.totals.bidLot).toBe(2000);
    expect(b.totals.offerLot).toBe(900);
    expect(b.totals.bidFreq).toBe(43);
    expect(b.totals.offerFreq).toBe(20);
    expect(b.events).toEqual([]);
  });

  it('a book without a readable time is stamped now', () => {
    expect(mapBook({ ...BOOK, time: '...' }, NOW).ts).toBe(NOW);
  });

  it('trades become ticks at their WIB time of today, with value in rupiah and the replace flag', () => {
    const { ticks, replace } = mapTrades(TRADES, NOW);
    expect(replace).toBe(true);
    expect(ticks).toEqual([
      { code: 'BBCA', price: 6050, lot: 10, value: 6050 * 10 * 100, side: 'BUY', ts: Date.UTC(2026, 11, 3, 3, 39, 9) },
      { code: 'BBCA', price: 6075, lot: 4, value: 6075 * 4 * 100, side: 'SELL', ts: Date.UTC(2026, 11, 3, 3, 39, 11) },
    ]);
    expect(mapTrades({ ...TRADES, replace: undefined }, NOW).replace).toBe(false);
  });

  it('trades parse OpenAPI side codes (B/S/null) and epoch t timestamps', () => {
    const t1 = Math.floor(Date.UTC(2026, 11, 3, 3, 39, 9) / 1000);
    const t2 = Math.floor(Date.UTC(2026, 11, 3, 3, 39, 11) / 1000);
    const { ticks } = mapTrades({
      type: 'trades', ticker: 'BBRI', replace: true, session_date: '2026-12-03',
      rows: [
        { seq: 2, t: t2, time: '10:39:11', price: 3060, lots: 5, side: 'S' },
        { seq: 1, t: t1, time: '10:39:09', price: 3050, lots: 20, side: 'B' },
        { seq: 3, t: t2, time: '10:39:11', price: 3060, lots: 1, side: null },
      ],
    }, NOW);
    expect(ticks.map(x => [x.side, x.price, x.ts])).toEqual([
      ['BUY', 3050, t1 * 1000],
      ['SELL', 3060, t2 * 1000],
      ['UNKNOWN', 3060, t2 * 1000],
    ]);
  });

  it('a quote gives the last price, the change and the previous close', () => {
    const q = mapQuote(QUOTE, NOW);
    expect(q).toMatchObject({
      code: 'BBCA', date: 20261203, asOf: NOW / 1000, lastPrice: 6050, prevClose: 6025, changePct: 0.41,
      volumeShares: 5_000_000, hasSessionVolume: true, minutes: [],
    });
  });
});

describe('the feed into the live store', () => {
  function setup() {
    const ingests: LiveStoreIngest[] = [];
    const dones: ArtharaFrame[] = [];
    const feed = createArtharaFeed({ ingest: i => { ingests.push(i); }, now: () => NOW, onDone: f => dones.push(f) });
    return { feed, ingests, dones };
  }

  it('bars go into the ticker quote as minutes, a repeat of the forming bar replacing it', () => {
    const { feed, ingests } = setup();
    feed.frame(QUOTE);
    feed.frame(BAR);
    feed.frame({ ...BAR, high: 6100, close: 6100, volume: 150000, closed: true });
    const q = ingests.at(-1)?.quotes?.[0];
    expect(q?.minutes).toEqual([{ t: 202612031038, o: 6050, h: 6100, l: 6050, c: 6100, v: 150000 }]);
    expect(q?.lastPrice).toBe(6100);
    expect(q?.prevClose).toBe(6025);
  });

  it('a daily bar sets the session open, high, low and volume', () => {
    const { feed, ingests } = setup();
    feed.frame(QUOTE);
    feed.frame({ ...BAR, timeframe: '1d', time: '2026-12-03T00:00:00Z', open: 6000, high: 6100, low: 5975, close: 6050, volume: 9_000_000 });
    const q = ingests.at(-1)?.quotes?.[0];
    expect(q).toMatchObject({ open: 6000, high: 6100, low: 5975, lastPrice: 6050, volumeShares: 9_000_000, hasSessionVolume: true, minutes: [] });
  });

  it('a replayed prior-day daily bar or quote keeps its own date and timestamp instead of stamping today', () => {
    const dec9Morning = Date.UTC(2026, 11, 9, 1, 23, 0); // 08:23 WIB on Dec 9
    const ingests: LiveStoreIngest[] = [];
    const feed = createArtharaFeed({ ingest: i => { ingests.push(i); }, now: () => dec9Morning });
    feed.frame({
      type: 'bar', ticker: 'IRSX', timeframe: '1d', time: '2026-12-08T02:00:00Z',
      open: 244, high: 260, low: 240, close: 258, volume: 39_280_000, closed: true,
    });
    const q1 = ingests.at(-1)?.quotes?.[0];
    expect(q1?.date).toBe(20261208);
    expect(q1?.asOf).toBe(Math.floor(Date.parse('2026-12-08T02:00:00Z') / 1000));

    feed.frame({
      type: 'quote', ticker: 'IRSX', session_date: '2026-12-08', trade_time: '2026-12-08T09:00:00Z',
      last: 258, volume: 39_280_000,
    });
    const q2 = ingests.at(-1)?.quotes?.[0];
    expect(q2?.date).toBe(20261208);
    expect(q2?.asOf).toBe(Math.floor(Date.parse('2026-12-08T09:00:00Z') / 1000));
  });

  it('a book takes its price and change from the latest quote, even when the quote arrives after the book', () => {
    const { feed, ingests } = setup();
    feed.frame(BOOK);
    feed.frame(QUOTE);
    const b = ingests.at(-1)?.orderbooks?.[0];
    expect(b).toMatchObject({ code: 'BBCA', lastPrice: 6050, change: 25, changePct: 0.41, prevClose: 6025, vwap: 6040 });
    expect(ingests.at(-1)?.quotes?.[0].lastPrice).toBe(6050);
  });

  it('trades with replace ask the store to replace the tape', () => {
    const { feed, ingests } = setup();
    feed.frame(TRADES);
    expect(ingests.at(-1)?.replaceTicks).toEqual(['BBCA']);
    expect(ingests.at(-1)?.ticks?.map(t => t.price)).toEqual([6050, 6075]);
    feed.frame({ ...TRADES, replace: false });
    expect(ingests.at(-1)?.replaceTicks).toBeUndefined();
  });

  it('trades frames reach the onTrades hook and still go into the store', () => {
    const seen: ArtharaFrame[] = [];
    const ingests: LiveStoreIngest[] = [];
    const feed = createArtharaFeed({ ingest: i => { ingests.push(i); }, now: () => NOW, onTrades: f => seen.push(f) });
    feed.frame(TRADES);
    expect(seen).toEqual([TRADES]);
    expect(ingests.flatMap(i => i.ticks ?? [])).toHaveLength(2);
  });

  it('done frames go to the hook and nowhere else', () => {
    const { feed, ingests, dones } = setup();
    const done: ArtharaFrame = { type: 'done', ticker: 'BBCA', full: true, rows: [{ price: 6050, lots: 100, b_lots: 60, s_lots: 40 }] };
    feed.frame(done);
    expect(dones).toEqual([done]);
    expect(ingests).toEqual([]);
  });

  it('drops a book no longer streamed while the ticker\'s price still is, so the last one never stands as live', () => {
    const { feed, ingests } = setup();
    feed.keep(['BBCA'], ['BBCA']);
    feed.frame(QUOTE);
    feed.frame(BOOK);
    ingests.length = 0;
    expect(feed.keep(['BBCA'], [])).toEqual([]);
    expect(ingests).toEqual([{ removedBooks: ['BBCA'] }]);
    feed.frame(BOOK);   // still in flight when the unsubscribe went out
    feed.frame(QUOTE);
    expect(ingests).toHaveLength(2);
    expect(ingests[1].orderbooks).toBeUndefined();
    feed.keep(['BBCA'], ['BBCA']);
    feed.frame(BOOK);
    expect(ingests.at(-1)?.orderbooks).toHaveLength(1);
  });

  it('keep limits the feed to the wanted tickers and names the ones dropped', () => {
    const { feed, ingests } = setup();
    expect(feed.keep(['BBCA', 'BBRI'])).toEqual([]);
    feed.frame(QUOTE);
    expect(ingests).toHaveLength(1);
    expect(feed.keep(['BBRI'])).toEqual(['BBCA']);
    // A frame still in flight for the dropped ticker is ignored, so no stale add-on data comes back for it.
    feed.frame(QUOTE);
    expect(ingests).toHaveLength(1);
    feed.frame({ ...QUOTE, ticker: 'BBRI' });
    expect(ingests).toHaveLength(2);
  });

  it('ready, error and relay frames ingest nothing', () => {
    const { feed, ingests } = setup();
    feed.frame({ type: 'ready', channels: ['quote'] });
    feed.frame({ type: 'error', code: 'unknown_ticker', tickers: ['ZZZZ'] });
    feed.frame({ type: 'relay_error', code: 'subscription_refused' });
    expect(ingests).toEqual([]);
  });
});

describe('the feed with the real live store', () => {
  it("trades in a bar's minute never add to the volume Arthara already counted in the bar", () => {
    const store = createLiveStore({ emit: () => {}, now: () => NOW });
    const ingests: LiveStoreIngest[] = [];
    const feed = createArtharaFeed({ ingest: i => { ingests.push(i); store.ingest('arthara', i); }, now: () => NOW });
    feed.frame(QUOTE);
    feed.frame(BAR);
    const held = ingests.at(-1)?.quotes?.[0].minutes[0];
    expect(held?.v).toBe(141100);
    // Two prints at 10:38 WIB, inside the bar's minute.
    feed.frame({ type: 'trades', ticker: 'BBCA', rows: [{ time: '10:38:20', price: 6075, lots: 10, side: 'buy' }, { time: '10:38:05', price: 6050, lots: 5, side: 'sell' }] });
    expect(held?.v).toBe(141100);
    // The next frame re-sends the feed's quote; the store must hold the bar's own volume, not the bar plus the prints.
    feed.frame(QUOTE);
    expect(ingests.at(-1)?.quotes?.[0].minutes).toEqual([{ t: 202612031038, o: 6050, h: 6075, l: 6050, c: 6075, v: 141100 }]);
    expect(store.snapshot().quotes.find(q => q.code === 'BBCA')?.minutes).toEqual([{ t: 202612031038, o: 6050, h: 6075, l: 6050, c: 6075, v: 141100 }]);
  });
});
