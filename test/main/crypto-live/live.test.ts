// What crypto's live data follows, what it tells the window, and that nothing is asked of an exchange before the user agreed.
import { beforeEach, expect, it } from 'vitest';
import { createCryptoLive, withBar } from '../../../src/main/crypto-live/live';
import type { TopicSocketDeps } from '../../../src/main/crypto-live/socket';
import type { CryptoVenue } from '../../../src/shared/crypto-live';
import type { LiveBridgeUpdate } from '../../../src/shared/live-feed';

type Feed = { deps: TopicSocketDeps; topics: readonly string[]; closed: boolean };
let feeds: Record<string, Feed>;
let pushed: LiveBridgeUpdate[];
let timers: { fn: () => void; ms: number }[];
let clock: number;
let on: boolean;
let watchlist: string[];
let venues: Record<string, CryptoVenue>;
let asked: string[];
beforeEach(() => {
  feeds = {}; pushed = []; timers = []; asked = []; on = true; watchlist = [];
  clock = Date.UTC(2026, 11, 20, 3);
  venues = { 'BTC-USD.CC': 'binance', 'ETH-USD.CC': 'binance', 'OKB-USD.CC': 'okx' };
});
const make = () => createCryptoLive({
  enabled: () => on, watchlist: () => watchlist, push: u => pushed.push(u), now: () => clock,
  venueOf: async (code) => { asked.push(code); const v = venues[code]; if (v === undefined) throw new Error('Neither Binance nor OKX trades it'); return v; },
  setTimer: ((fn: () => void, ms: number) => timers.push({ fn, ms })) as unknown as typeof setTimeout, clearTimer: (() => {}) as typeof clearTimeout,
  open: (deps) => {
    const f: Feed = { deps, topics: [], closed: false };
    feeds[deps.name] = f;
    return { want: t => { f.topics = t; }, close: () => { f.closed = true; } };
  },
});
const settle = () => new Promise(r => setImmediate(r));
const flush = () => { const due = timers; timers = []; for (const t of due) t.fn(); };
const DAY = Date.UTC(2026, 11, 20);
const kline = (i: string, t: number, c: string, sym = 'btcusdt') => ({ stream: `${sym}@kline_${i}`, data: { k: { i, t, o: '1', h: '9', l: '1', c, q: '100', Q: '60' } } });
const depth = (sym = 'btcusdt') => ({ stream: `${sym}@depth20@1000ms`, data: { bids: [['5', '1']], asks: [['6', '3']] } });

it('asks the exchanges nothing while crypto does not come from them', async () => {
  on = false;
  watchlist = ['BTC-USD.CC'];
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: '5m' }]);
  await settle();
  expect([asked, feeds.Binance.topics, feeds.OKX.topics]).toEqual([[], [], []]);
});

it('follows the charts on screen and the watchlist, each coin from its own exchange', async () => {
  watchlist = ['BBCA', 'AAPL.US', 'ETH-USD.CC'];
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: '5m' }, { code: 'OKB-USD.CC', tf: 'W' }, { code: 'BBCA', tf: '5m' }]);
  await settle();
  expect(asked.sort()).toEqual(['BTC-USD.CC', 'ETH-USD.CC', 'OKB-USD.CC']);
  expect(feeds.Binance.topics).toEqual(['btcusdt@depth20@1000ms', 'btcusdt@kline_1d', 'btcusdt@kline_5m', 'btcusdt@aggTrade', 'ethusdt@depth20@1000ms', 'ethusdt@kline_1d']);
  expect(feeds.OKX.topics).toEqual(['books5:OKB-USDT', 'trades:OKB-USDT']);
  expect(feeds['OKX candles'].topics).toEqual(['candle1Dutc:OKB-USDT']);
  expect(pushed.at(-1)?.crypto).toEqual({ venues: { 'BTC-USD': 'binance', 'ETH-USD': 'binance', 'OKB-USD': 'okx' }, problems: {} });
});

it('gathers frames and sends the price, the bars, the book and the trades together', async () => {
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: '1h' }]);
  await settle();
  pushed = [];
  const say = feeds.Binance.deps.onMessage;
  say(kline('1d', DAY, '7'));
  say(kline('1h', DAY + 3 * 3_600_000, '7'));
  say(kline('1h', DAY + 3 * 3_600_000, '8'));
  say(depth());
  say({ stream: 'btcusdt@aggTrade', data: { p: '7', q: '2', T: clock, m: false } });
  say(depth('dogeusdt'));   // a pair nobody follows
  expect(pushed).toEqual([]);
  expect(timers).toHaveLength(1);
  flush();
  expect(pushed).toHaveLength(1);
  expect(pushed[0].quotes).toMatchObject([{ code: 'BTC-USD', date: 20261220, lastPrice: 7, source: 'binance', bars: { D: [{ t: 20261220, c: 7 }], '1h': [{ t: 202612201000, c: 8, buy: 60, sell: 40 }] } }]);
  expect(pushed[0].orderbooks).toMatchObject([{ code: 'BTC-USD', source: 'binance', totals: { bidLot: 1, offerLot: 3, bidSharePct: 25 } }]);
  expect(pushed[0].ticks).toMatchObject([{ code: 'BTC-USD', lot: 2, value: 14, side: 'BUY' }]);
  expect(live.snapshot()).toMatchObject({ quotes: [{ code: 'BTC-USD' }], orderbooks: [{ code: 'BTC-USD' }], recentTicks: { 'BTC-USD': [{ price: 7 }] } });
});

it('clears a dropped exchange\'s prices at once, says so, and says when it is back', async () => {
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: 'D' }]);
  await settle();
  feeds.Binance.deps.onMessage(kline('1d', DAY, '7'));
  feeds.Binance.deps.onMessage(depth());
  flush();
  pushed = [];
  feeds.Binance.deps.onDown();
  feeds.Binance.deps.onDown();
  expect(pushed).toHaveLength(2);
  expect(pushed[0]).toMatchObject({ removedBooks: ['BTC-USD'], removedQuotes: ['BTC-USD'] });
  expect(pushed[1].crypto?.problems['BTC-USD']).toContain('Binance is down');
  expect(live.snapshot()).toMatchObject({ quotes: [], orderbooks: [] });
  feeds.Binance.deps.onUp();
  expect(pushed.at(-1)?.crypto?.problems).toEqual({});
});

it('says why a coin has no exchange, and asks again a minute later', async () => {
  const live = make();
  live.setPanes([{ code: 'NOPE-USD.CC', tf: 'D' }]);
  await settle();
  expect(pushed.at(-1)?.crypto?.problems).toEqual({ 'NOPE-USD': 'Neither Binance nor OKX trades it' });
  live.changed();
  await settle();
  expect(asked).toHaveLength(1);
  venues['NOPE-USD.CC'] = 'okx';
  clock += 60_000;
  flush();
  await settle();
  expect(asked).toHaveLength(2);
  expect(pushed.at(-1)?.crypto).toEqual({ venues: { 'NOPE-USD': 'okx' }, problems: {} });
});

it('lets go of a coin no longer shown, also one whose exchange is still being looked up', async () => {
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: 'D' }]);
  live.setPanes([]);
  await settle();
  expect(feeds.Binance.topics).toEqual([]);
  live.setPanes([{ code: 'BTC-USD.CC', tf: 'D' }]);
  await settle();
  pushed = [];
  on = false;
  live.changed();
  expect(feeds.Binance.topics).toEqual([]);
  expect(pushed[0]).toMatchObject({ removedBooks: ['BTC-USD'], removedQuotes: ['BTC-USD'], resetTicks: ['BTC-USD'] });
  expect(pushed.at(-1)?.crypto).toEqual({ venues: {}, problems: {} });
});

it('follows a limited number of coins and keeps a limited number of trades', async () => {
  watchlist = Array.from({ length: 200 }, (_, i) => `C${i}-USD.CC`);
  for (const c of watchlist) venues[c] = 'binance';
  const live = make();
  live.setPanes([{ code: 'BTC-USD.CC', tf: 'D' }]);
  await settle();
  expect(asked).toHaveLength(60);
  expect(asked[0]).toBe('BTC-USD.CC');   // the chart first
  for (let i = 0; i < 500; i++) feeds.Binance.deps.onMessage({ stream: 'btcusdt@aggTrade', data: { p: '7', q: '2', T: clock, m: false } });
  flush();
  expect(pushed.at(-1)?.ticks).toHaveLength(40);
  live.stop();
  expect(Object.values(feeds).every(f => f.closed)).toBe(true);
});

it('keeps the newest bars of a timeframe, and ignores one from before them', () => {
  const b = (t: number, c = 1) => ({ t, o: 1, h: 1, l: 1, c, v: 1 });
  let bars = withBar([], b(1));
  bars = withBar(bars, b(1, 5));
  expect(bars).toEqual([b(1, 5)]);
  for (const t of [2, 3, 4, 5]) bars = withBar(bars, b(t));
  expect(bars.map(x => x.t)).toEqual([2, 3, 4, 5]);
  expect(withBar(bars, b(3))).toBe(bars);
});
