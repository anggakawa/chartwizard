// Crypto's live data in the main process: which coins are followed (the charts on screen and the watchlist), the exchange each is
// taken from, what each has now, and the updates the window gets. Frames come far faster than a screen needs, so they are gathered
// and sent a few times a second.
import { VENUE_NAME, type CryptoBarTf, type CryptoLiveState, type CryptoVenue, type LiveCryptoBar, type LiveCryptoBars } from '../../shared/crypto-live';
import { isIntradayTf } from '../../shared/intraday';
import type { ChartTf } from '../../shared/ipc';
import type { LiveBridgeUpdate, LiveOrderbook, LiveTick, LiveTickerQuote } from '../../shared/live-feed';
import { bareCode, marketOf } from '../../shared/markets';
import { binanceSymbol, okxInstId } from '../providers/crypto';
import {
  barTfOf, BINANCE_PROTOCOL, BINANCE_URLS, binanceEvent, binanceTopics, OKX_BUSINESS_URLS, OKX_PROTOCOL, OKX_PUBLIC_URLS, okxCandleTopics, okxEvents, okxPublicTopics,
  type LiveEvent,
} from './map';
import { createTopicSocket, type TopicSocket, type TopicSocketDeps } from './socket';

export type CryptoPane = { code: string; tf: ChartTf };
/** What a window that just opened is given. */
export type CryptoLiveSnapshot = { orderbooks: LiveOrderbook[]; quotes: LiveTickerQuote[]; recentTicks: Record<string, LiveTick[]>; crypto: CryptoLiveState };

export type CryptoLive = {
  /** The charts on screen. */
  setPanes(panes: readonly CryptoPane[]): void;
  /** Reads the source, its data notice and the watchlist again: after a change of any, and once at start. */
  changed(): void;
  snapshot(): CryptoLiveSnapshot;
  stop(): void;
};

const FLUSH_MS = 250;
const VENUE_RETRY_MS = 60_000;
const MAX_COINS = 60;
const MAX_TICKS = 40;
/** The newest bars kept of a timeframe: a chart loaded up to a minute ago still lacks the last of the ones that closed since. */
const KEEP_BARS = 4;

type Coin = {
  /** With its market, `BTC-USD.CC`; the maps and the window use the bare code. */
  full: string;
  tfs: ReadonlySet<CryptoBarTf>;
  onChart: boolean;
  venue: CryptoVenue | null;
  /** Why there is no exchange for it, and when to ask again. */
  refused: string | null;
  retryAt: number;
  asking: boolean;
  book: LiveOrderbook | null;
  bars: LiveCryptoBars;
  /** When its newest bar came, Unix seconds. */
  asOf: number;
  ticks: LiveTick[];
};
type Feed = 'binance' | 'okx' | 'okxBars';
const FEED_VENUE: Readonly<Record<Feed, CryptoVenue>> = { binance: 'binance', okx: 'okx', okxBars: 'okx' };

const pairOf = (c: Coin): string => (c.venue === 'okx' ? okxInstId(c.full) : binanceSymbol(c.full));

/** An exchange's levels as the app's order book; what only IDX has (the day's limits, lots, foreign flow) stays zero. */
function bookOf(code: string, venue: CryptoVenue, e: Extract<LiveEvent, { kind: 'book' }>, last: number, ts: number): LiveOrderbook {
  const sum = (xs: LiveOrderbook['bids'], k: 'lot' | 'freq'): number => xs.reduce((a, x) => a + x[k], 0);
  const bidLot = sum(e.bids, 'lot'), offerLot = sum(e.offers, 'lot'), all = bidLot + offerLot;
  return {
    code, ts, lastPrice: last, change: 0, changePct: null, prevClose: 0, ara: 0, arb: 0, vwap: 0,
    stats: { open: 0, high: 0, low: 0, prev: 0, ara: 0, arb: 0, lot: 0, val: 0, avg: 0, fBuy: null, fSell: null, freq: 0 },
    bids: e.bids, offers: e.offers, events: [], source: venue,
    totals: {
      bidLot, offerLot, bidFreq: sum(e.bids, 'freq'), offerFreq: sum(e.offers, 'freq'),
      bidSharePct: all > 0 ? (100 * bidLot) / all : null, offerSharePct: all > 0 ? (100 * offerLot) / all : null,
    },
  };
}

/** The day so far as the window's quote; null before the first day bar. */
function quoteOf(code: string, c: Coin): LiveTickerQuote | null {
  const day = c.bars.D?.at(-1);
  if (day === undefined || c.venue === null) return null;
  const before = c.bars.D?.at(-2);
  return {
    code, date: day.t, asOf: c.asOf, lastPrice: day.c, open: day.o, high: day.h, low: day.l, volumeShares: day.v, hasSessionVolume: true,
    prevClose: before?.c ?? null, changePct: null, lastSide: null, minutes: [], source: c.venue, bars: c.bars,
  };
}

/** `bar` over the newest one of its time, or after it; an older one is ignored. */
export function withBar(bars: readonly LiveCryptoBar[], bar: LiveCryptoBar): readonly LiveCryptoBar[] {
  const last = bars.at(-1);
  if (last !== undefined && bar.t < last.t) return bars;
  return [...(last?.t === bar.t ? bars.slice(0, -1) : bars), bar].slice(-KEEP_BARS);
}

export function createCryptoLive(d: {
  /** Whether crypto comes from the exchanges now. */
  enabled: () => boolean;
  watchlist: () => string[];
  venueOf: (code: string) => Promise<CryptoVenue>;
  push: (u: LiveBridgeUpdate) => void;
  now?: () => number;
  log?: (s: string) => void;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  open?: (deps: TopicSocketDeps) => TopicSocket;
}): CryptoLive {
  const now = d.now ?? Date.now, setTimer = d.setTimer ?? setTimeout, clearTimer = d.clearTimer ?? clearTimeout;
  const open = d.open ?? createTopicSocket;
  const coins = new Map<string, Coin>();
  let panes: readonly CryptoPane[] = [];
  const down = new Set<Feed>();
  let pending: { quotes: Set<string>; books: Set<string>; ticks: Map<string, LiveTick[]> } = { quotes: new Set(), books: new Set(), ticks: new Map() };
  let flushTimer: ReturnType<typeof setTimeout> | undefined, retryTimer: ReturnType<typeof setTimeout> | undefined;
  let sentState = '';

  const deps = (feed: Feed, name: string, urls: readonly string[], protocol: TopicSocketDeps['protocol'], events: (m: unknown) => LiveEvent[]): TopicSocketDeps => ({
    name, urls, protocol, now, setTimer, clearTimer, ...(d.log === undefined ? {} : { log: d.log }),
    onMessage: (m) => {
      const found = events(m);
      for (const e of found) take(FEED_VENUE[feed], e);
      const error = found.length === 0 ? errorOf(m) : null;
      if (error !== null) d.log?.(`${name} stream: ${error}`);
    },
    onUp: () => { if (down.delete(feed)) pushState(); },
    onDown: () => lost(feed),
  });
  const feeds: Readonly<Record<Feed, TopicSocket>> = {
    binance: open(deps('binance', 'Binance', BINANCE_URLS, BINANCE_PROTOCOL, (m) => { const e = binanceEvent(m); return e === null ? [] : [e]; })),
    okx: open(deps('okx', 'OKX', OKX_PUBLIC_URLS, OKX_PROTOCOL, okxEvents)),
    okxBars: open(deps('okxBars', 'OKX candles', OKX_BUSINESS_URLS, OKX_PROTOCOL, okxEvents)),
  };

  function errorOf(m: unknown): string | null {
    const x = m as { error?: { msg?: unknown }; event?: unknown; msg?: unknown } | null;
    return x?.error ? String(x.error.msg).slice(0, 200) : x?.event === 'error' ? String(x.msg).slice(0, 200) : null;
  }

  function state(): CryptoLiveState {
    const venues: Record<string, CryptoVenue> = {}, problems: Record<string, string> = {};
    for (const [code, c] of coins) {
      if (c.venue !== null) {
        venues[code] = c.venue;
        if ([...down].some((f) => FEED_VENUE[f] === c.venue)) problems[code] = `The live stream from ${VENUE_NAME[c.venue]} is down. Trying again.`;
      } else if (c.refused !== null) problems[code] = c.refused;
    }
    return { venues, problems };
  }

  function pushState(): void {
    const s = state(), text = JSON.stringify(s);
    if (text === sentState) return;
    sentState = text;
    d.push({ crypto: s });
  }

  function flush(): void {
    flushTimer = undefined;
    const p = pending;
    pending = { quotes: new Set(), books: new Set(), ticks: new Map() };
    const quotes = [...p.quotes].flatMap((code) => { const c = coins.get(code); return c === undefined ? [] : quoteOf(code, c) ?? []; });
    const orderbooks = [...p.books].flatMap((code) => coins.get(code)?.book ?? []);
    const ticks = [...p.ticks.values()].flat();
    if (quotes.length + orderbooks.length + ticks.length === 0) return;
    d.push({ ...(quotes.length > 0 ? { quotes } : {}), ...(orderbooks.length > 0 ? { orderbooks } : {}), ...(ticks.length > 0 ? { ticks } : {}) });
  }

  function take(venue: CryptoVenue, e: LiveEvent): void {
    for (const [code, c] of coins) {
      if (c.venue !== venue || pairOf(c) !== e.pair) continue;
      if (e.kind === 'book') {
        c.book = bookOf(code, venue, e, c.bars.D?.at(-1)?.c ?? 0, now());
        pending.books.add(code);
      } else if (e.kind === 'bar') {
        if (!c.tfs.has(e.tf)) return;
        c.bars = { ...c.bars, [e.tf]: withBar(c.bars[e.tf] ?? [], e.bar) };
        c.asOf = Math.floor(now() / 1000);
        pending.quotes.add(code);
      } else {
        const ticks = e.trades.map((t) => ({ ...t, code }));
        c.ticks = [...c.ticks, ...ticks].slice(-MAX_TICKS);
        pending.ticks.set(code, [...(pending.ticks.get(code) ?? []), ...ticks].slice(-MAX_TICKS));
      }
      flushTimer ??= setTimer(flush, FLUSH_MS);
      return;
    }
  }

  /** Forgets what these coins had, here and in the window: a price nothing renews must not look current. */
  function clear(codes: readonly string[], what: { book: boolean; quote: boolean; ticks: boolean }): void {
    if (codes.length === 0) return;
    for (const code of codes) {
      const c = coins.get(code);
      if (what.book) { pending.books.delete(code); if (c) c.book = null; }
      if (what.quote) { pending.quotes.delete(code); if (c) c.bars = {}; }
      if (what.ticks) { pending.ticks.delete(code); if (c) c.ticks = []; }
    }
    d.push({
      ...(what.book ? { removedBooks: [...codes] } : {}), ...(what.quote ? { removedQuotes: [...codes] } : {}), ...(what.ticks ? { resetTicks: [...codes] } : {}),
    });
  }

  function lost(feed: Feed): void {
    const first = !down.has(feed);
    down.add(feed);
    if (first) clear([...coins].filter(([, c]) => c.venue === FEED_VENUE[feed]).map(([code]) => code), { book: feed !== 'okxBars', quote: feed !== 'okx', ticks: false });
    pushState();
  }

  function askVenue(code: string, c: Coin): void {
    if (c.venue !== null || c.asking || now() < c.retryAt) return;
    c.asking = true;
    d.venueOf(c.full).then(
      (venue) => { c.venue = venue; c.refused = null; },
      (e: unknown) => {
        c.refused = e instanceof Error ? e.message : String(e);
        c.retryAt = now() + VENUE_RETRY_MS;
        retryTimer ??= setTimer(() => { retryTimer = undefined; apply(); }, VENUE_RETRY_MS);
      },
    ).then(() => {
      c.asking = false;
      if (coins.get(code) === c) apply();
    });
  }

  function apply(): void {
    const want = new Map<string, { full: string; tfs: Set<CryptoBarTf>; onChart: boolean }>();
    if (d.enabled()) {
      const add = (full: string, tf: CryptoBarTf, onChart: boolean): void => {
        if (marketOf(full) !== 'CC') return;
        const code = bareCode(full).toUpperCase();
        const w = want.get(code) ?? { full, tfs: new Set<CryptoBarTf>(['D']), onChart: false };
        w.tfs.add(tf);
        w.onChart ||= onChart;
        if (want.has(code) || want.size < MAX_COINS) want.set(code, w);
      };
      for (const p of panes) if (isIntradayTf(p.tf) || p.tf === 'D' || p.tf === 'W') add(p.code, barTfOf(p.tf), true);
      let watch: string[] = [];
      try { watch = d.watchlist(); } catch (e) { d.log?.(`reading the watchlist for crypto's live prices failed: ${e instanceof Error ? e.message : String(e)}`); }
      for (const code of watch) add(code, 'D', false);
    }
    const gone = [...coins.keys()].filter((code) => !want.has(code));
    for (const code of gone) coins.delete(code);
    clear(gone, { book: true, quote: true, ticks: true });
    const offChart: string[] = [];
    for (const [code, w] of want) {
      let c = coins.get(code);
      if (c === undefined) {
        c = { ...w, venue: null, refused: null, retryAt: 0, asking: false, book: null, bars: {}, asOf: 0, ticks: [] };
        coins.set(code, c);
      } else {
        if (c.onChart && !w.onChart) offChart.push(code);
        c.tfs = w.tfs;
        c.onChart = w.onChart;
        // A timeframe no chart shows any more stops streaming: its last bar would be stale when a chart comes back to it.
        c.bars = Object.fromEntries(Object.entries(c.bars).filter(([tf]) => w.tfs.has(tf as CryptoBarTf)));
      }
      askVenue(code, c);
    }
    clear(offChart, { book: false, quote: false, ticks: true });
    const on = (venue: CryptoVenue): Coin[] => [...coins.values()].filter((c) => c.venue === venue);
    feeds.binance.want(on('binance').flatMap((c) => binanceTopics(pairOf(c), c.tfs, c.onChart)));
    feeds.okx.want(on('okx').flatMap((c) => okxPublicTopics(pairOf(c), c.onChart)));
    feeds.okxBars.want(on('okx').flatMap((c) => okxCandleTopics(pairOf(c), c.tfs)));
    for (const f of [...down]) if (on(FEED_VENUE[f]).length === 0) down.delete(f);
    pushState();
  }

  return {
    setPanes(next) {
      panes = next;
      apply();
    },
    changed: apply,
    snapshot: () => ({
      orderbooks: [...coins.values()].flatMap((c) => c.book ?? []),
      quotes: [...coins].flatMap(([code, c]) => quoteOf(code, c) ?? []),
      recentTicks: Object.fromEntries([...coins].filter(([, c]) => c.ticks.length > 0).map(([code, c]) => [code, c.ticks])),
      crypto: state(),
    }),
    stop() {
      clearTimer(flushTimer);
      clearTimer(retryTimer);
      flushTimer = retryTimer = undefined;
      for (const f of Object.values(feeds)) f.close();
    },
  };
}
