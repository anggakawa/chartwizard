// Turns the frames of Arthara's live stream (relayed unchanged by the add-on relay) into the live store's shared types.
// The partner doc's rules: book is the whole book on every change; trades send changes, and `replace: true` means replace
// what you hold; lots are 100 shares; a bar's time is its open in UTC, its volume in shares, and a forming bar repeats with
// `closed: false`. `done` frames are not mapped here: they go to a hook for the order-flow work.
import { minuteKey } from '../../shared/bar-time';
import { wibDayKey, type LiveMinuteBar, type LiveOrderbook, type LiveTick, type LiveTickerQuote, type OrderbookLevel } from '../../shared/live-feed';
import { MAX_MINUTE_BARS, type LiveStoreIngest } from '../live-bridge/store';

export type ArtharaFrame = {
  type: 'ready' | 'bar' | 'book' | 'done' | 'trades' | 'quote' | 'error' | 'plan_ended' | 'relay_error';
  ticker?: string;
} & Record<string, unknown>;

const WIB_OFFSET_S = 7 * 3600;
const WIB_OFFSET_MS = WIB_OFFSET_S * 1000;
const SHARES_PER_LOT = 100;
const BAR_TIMEFRAMES = new Set(['1m', '5m', '15m', '1h', '1d']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const price = (v: unknown): number | null => { const n = num(v); return n !== null && n > 0 ? n : null; };
const code = (f: ArtharaFrame): string | null => (typeof f.ticker === 'string' && f.ticker !== '' ? f.ticker.toUpperCase() : null);
const isoMs = (v: unknown): number | null => { if (typeof v !== 'string') return null; const ms = Date.parse(v); return Number.isNaN(ms) ? null : ms; };
const rows = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object') : []);

/** Parses `YYYY-MM-DD` as `{ y, m, d }` (1-based month), or null. */
function ymdParts(v: unknown): { y: number; m: number; d: number } | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m === null ? null : { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** A trade's time: epoch `t` when given, else `HH:MM:SS` in WIB on `sessionDate` (or `nowMs`'s day), else an ISO time. */
function tradeMs(v: unknown, nowMs: number, epochT?: unknown, sessionDate?: unknown): number | null {
  const sec = num(epochT);
  if (sec !== null && sec > 0) return sec > 1e11 ? Math.floor(sec) : Math.floor(sec * 1000);
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(v);
  if (m === null) return isoMs(v);
  const sd = ymdParts(sessionDate);
  if (sd !== null) return Date.UTC(sd.y, sd.m - 1, sd.d, Number(m[1]), Number(m[2]), Number(m[3])) - WIB_OFFSET_MS;
  const wib = new Date(nowMs + WIB_OFFSET_MS);
  return Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate(), Number(m[1]), Number(m[2]), Number(m[3])) - WIB_OFFSET_MS;
}

/** Arthara's OpenAPI stream sends `B` / `S` (or null); keep `buy` / `sell` from the partner doc examples too. */
function tradeSide(v: unknown): LiveTick['side'] {
  if (typeof v !== 'string') return 'UNKNOWN';
  const s = v.toUpperCase();
  if (s === 'B' || s === 'BUY') return 'BUY';
  if (s === 'S' || s === 'SELL') return 'SELL';
  return 'UNKNOWN';
}

function levels(v: unknown): OrderbookLevel[] {
  const out: OrderbookLevel[] = [];
  for (const r of rows(v)) {
    const p = price(r.price);
    if (p !== null) out.push({ price: p, lot: num(r.lots) ?? 0, freq: num(r.orders) ?? 0, pct: null });
  }
  return out;
}

/** The book as the order book panel takes it. Price, change and session stats are not in a book frame; the feed adds them from the latest quote. */
export function mapBook(f: ArtharaFrame, nowMs: number): LiveOrderbook {
  const bids = levels(f.bids);
  const offers = levels(f.offers);
  const sum = (ls: OrderbookLevel[], k: 'lot' | 'freq') => ls.reduce((a, l) => a + l[k], 0);
  const bidLot = num(f.bid_lots) ?? sum(bids, 'lot');
  const offerLot = num(f.offer_lots) ?? sum(offers, 'lot');
  const total = bidLot + offerLot;
  return {
    code: code(f) ?? '',
    ts: isoMs(f.time) ?? nowMs,
    lastPrice: 0,
    change: 0,
    changePct: null,
    prevClose: 0,
    ara: 0,
    arb: 0,
    vwap: 0,
    stats: { open: 0, high: 0, low: 0, prev: 0, ara: 0, arb: 0, lot: 0, val: 0, avg: 0, fBuy: null, fSell: null, freq: 0 },
    bids,
    offers,
    totals: {
      bidFreq: sum(bids, 'freq'),
      bidLot,
      offerLot,
      offerFreq: sum(offers, 'freq'),
      bidSharePct: total > 0 ? (bidLot / total) * 100 : null,
      offerSharePct: total > 0 ? (offerLot / total) * 100 : null,
    },
    events: [],
  };
}

/** A trades frame's rows as ticks, oldest first, and whether they replace the tape held for the ticker. */
export function mapTrades(f: ArtharaFrame, nowMs: number): { ticks: LiveTick[]; replace: boolean } {
  const c = code(f);
  const ticks: LiveTick[] = [];
  if (c !== null) {
    for (const r of rows(f.rows)) {
      const p = price(r.price);
      const lot = num(r.lots);
      const ts = tradeMs(r.time, nowMs, r.t, f.session_date);
      if (p === null || lot === null || ts === null) continue;
      const side = tradeSide(r.side);
      ticks.push({ code: c, price: p, lot, value: p * lot * SHARES_PER_LOT, side, ts });
    }
  }
  ticks.sort((a, b) => a.ts - b.ts);
  return { ticks, replace: f.replace === true };
}

/** A bar keyed by the WIB minute of its open; null when its time or prices are missing. */
export function mapBar(f: ArtharaFrame): LiveMinuteBar | null {
  const ms = isoMs(f.time ?? f.opened_at ?? f.ts);
  const o = price(f.open);
  const h = price(f.high);
  const l = price(f.low);
  const c = price(f.close);
  if (ms === null || o === null || h === null || l === null || c === null) return null;
  return { t: minuteKey(Math.floor(ms / 1000), WIB_OFFSET_S), o, h, l, c, v: num(f.volume) ?? 0 };
}

/** A quote as the session's state for the ticker; null without a last price. Quote volume is taken in shares, like bar volume. */
export function mapQuote(f: ArtharaFrame, nowMs: number): LiveTickerQuote | null {
  const c = code(f);
  const last = price(f.last);
  if (c === null || last === null) return null;
  const ms = isoMs(f.trade_time ?? f.time) ?? nowMs;
  const sd = ymdParts(f.session_date ?? f.date);
  const date = sd !== null ? sd.y * 10000 + sd.m * 100 + sd.d : wibDayKey(ms);
  const change = num(f.change);
  const volume = num(f.volume);
  const prevClose = price(f.prev_close) ?? (change !== null && last - change > 0 ? last - change : null);
  return {
    code: c,
    date,
    asOf: Math.floor(ms / 1000),
    lastPrice: last,
    open: price(f.open) ?? last,
    high: price(f.high) ?? last,
    low: price(f.low) ?? last,
    volumeShares: volume ?? 0,
    hasSessionVolume: volume !== null,
    prevClose,
    changePct: num(f.change_pct),
    lastSide: null,
    minutes: [],
  };
}

type TickerState = {
  /** The ticker's session as the frames built it; sent with every ingest for the ticker, so the store's own guess never stands. */
  quote: LiveTickerQuote | null;
  /** The newest raw order book for the ticker, so a quote arriving after it still enriches its header and stats. */
  book: LiveOrderbook | null;
  change: number | null;
  vwap: number | null;
  value: number | null;
  /** Intraday bars by timeframe; the quote's minutes are those of the timeframe that last sent one. */
  bars: Map<string, LiveMinuteBar[]>;
};

export type ArtharaFeed = {
  frame(f: ArtharaFrame): void;
  /**
   * Takes frames only for these tickers from now on (all until first called), so one still in flight after an unsubscribe
   * brings no stale add-on data back. Returns the tickers no longer kept; the caller clears them from the store.
   * `books`: the tickers whose order book streams too (all of them by default). The others' books leave the store here: their price
   * goes on, and the last book would stand as if it were live.
   */
  keep(tickers: readonly string[], books?: readonly string[]): string[];
  /** Forgets every ticker; the caller clears the store's add-on data. */
  reset(): void;
};

/** Routes frames into the live store as the 'arthara' source. `done` frames go only to `onDone`; `trades` frames go to the store and to `onTrades`. */
export function createArtharaFeed(d: {
  ingest: (i: LiveStoreIngest) => void; now: () => number; onDone?: (f: ArtharaFrame) => void;
  /** Also given every `trades` frame, which still goes into the store as well. */
  onTrades?: (f: ArtharaFrame) => void;
}): ArtharaFeed {
  const tickers = new Map<string, TickerState>();
  let kept: Set<string> | null = null;
  let keptBooks: Set<string> | null = null;

  function stateOf(c: string): TickerState {
    let st = tickers.get(c);
    if (st === undefined) {
      st = { quote: null, book: null, change: null, vwap: null, value: null, bars: new Map() };
      tickers.set(c, st);
    }
    return st;
  }

  /** The quote for `date`, started afresh on a new day; null for a frame from a day already gone. */
  function session(st: TickerState, c: string, date: number, firstPrice: number, asOfSec: number): LiveTickerQuote | null {
    if (st.quote === null || st.quote.date < date) {
      st.quote = {
        code: c, date, asOf: asOfSec, lastPrice: firstPrice, open: firstPrice, high: firstPrice, low: firstPrice,
        volumeShares: 0, hasSessionVolume: false, prevClose: null, changePct: null, lastSide: null, minutes: [],
      };
      st.change = null;
      st.vwap = null;
      st.value = null;
      st.bars.clear();
    }
    return st.quote.date === date ? st.quote : null;
  }

  function emit(st: TickerState, part: LiveStoreIngest): void {
    d.ingest(st.quote === null ? part : { ...part, quotes: [st.quote] });
  }

  function enrichBook(st: TickerState, base: LiveOrderbook): LiveOrderbook {
    const q = st.quote;
    if (q === null) return base;
    return {
      ...base,
      lastPrice: q.lastPrice,
      changePct: q.changePct,
      prevClose: q.prevClose ?? 0,
      change: st.change ?? (q.prevClose !== null ? q.lastPrice - q.prevClose : 0),
      vwap: st.vwap ?? 0,
      stats: {
        ...base.stats,
        open: q.open, high: q.high, low: q.low, prev: q.prevClose ?? 0,
        val: st.value ?? base.stats.val,
        avg: st.vwap ?? base.stats.avg,
        lot: q.hasSessionVolume ? q.volumeShares / SHARES_PER_LOT : 0,
      },
    };
  }

  function onQuote(f: ArtharaFrame, c: string): void {
    const m = mapQuote(f, d.now());
    if (m === null) return;
    const st = stateOf(c);
    const q = session(st, c, m.date, m.lastPrice, m.asOf);
    if (q === null) return;
    q.asOf = Math.max(q.asOf, m.asOf);
    q.lastPrice = m.lastPrice;
    if (price(f.open) !== null) q.open = m.open;
    q.high = Math.max(q.high, m.high, m.lastPrice);
    q.low = Math.min(q.low, m.low, m.lastPrice);
    if (m.prevClose !== null) q.prevClose = m.prevClose;
    if (m.changePct !== null) q.changePct = m.changePct;
    if (m.hasSessionVolume) {
      q.volumeShares = m.volumeShares;
      q.hasSessionVolume = true;
    }
    st.change = num(f.change) ?? st.change;
    st.vwap = price(f.vwap) ?? st.vwap;
    st.value = price(f.value) ?? st.value;
    emit(st, st.book === null ? {} : { orderbooks: [enrichBook(st, st.book)] });
  }

  function onBar(f: ArtharaFrame, c: string): void {
    const tf = f.timeframe;
    const b = mapBar(f);
    if (b === null || typeof tf !== 'string' || !BAR_TIMEFRAMES.has(tf)) return;
    const st = stateOf(c);
    const nowMs = d.now();
    const nowSec = Math.floor(nowMs / 1000);
    const todayWib = wibDayKey(nowMs);
    const barMs = isoMs(f.time ?? f.opened_at ?? f.ts);
    const barSec = Math.floor((barMs ?? nowMs) / 1000);
    if (tf === '1d') {
      const sd = ymdParts(f.session_date ?? f.date);
      const barDate = sd !== null ? sd.y * 10000 + sd.m * 100 + sd.d : wibDayKey(barMs ?? nowMs);
      // Only a bar of today's WIB session is stamped with the live clock; a replayed prior-day bar keeps its own time.
      const barAsOf = barDate === todayWib ? nowSec : barSec;
      // The day's bar is the session: its open, high, low and volume stand as they are.
      const q = session(st, c, barDate, b.c, barAsOf);
      if (q === null) return;
      q.open = b.o;
      q.high = b.h;
      q.low = b.l;
      q.lastPrice = b.c;
      q.volumeShares = b.v;
      q.hasSessionVolume = true;
      q.asOf = Math.max(q.asOf, barAsOf);
    } else {
      const barDate = Math.floor(b.t / 10000);
      const barAsOf = barDate === todayWib ? nowSec : barSec;
      const q = session(st, c, barDate, b.c, barAsOf);
      if (q === null) return;
      const list = st.bars.get(tf) ?? [];
      st.bars.set(tf, list);
      upsertBar(list, b);
      q.minutes = list;
      if (list[list.length - 1].t === b.t) q.lastPrice = b.c;
      q.high = Math.max(q.high, b.h);
      q.low = Math.min(q.low, b.l);
      q.asOf = Math.max(q.asOf, barAsOf);
    }
    emit(st, {});
  }

  function onBook(f: ArtharaFrame, c: string): void {
    const st = stateOf(c);
    const base = { ...mapBook(f, d.now()), code: c };
    st.book = base;
    emit(st, { orderbooks: [enrichBook(st, base)] });
  }

  function onTrades(f: ArtharaFrame, c: string): void {
    const { ticks, replace } = mapTrades(f, d.now());
    const st = stateOf(c);
    const newest = ticks[ticks.length - 1];
    if (st.quote !== null && newest !== undefined && wibDayKey(newest.ts) === st.quote.date) {
      st.quote.lastPrice = newest.price;
      st.quote.high = Math.max(st.quote.high, newest.price);
      st.quote.low = Math.min(st.quote.low, newest.price);
      if (newest.side !== 'UNKNOWN') st.quote.lastSide = newest.side;
    }
    emit(st, { ticks, ...(replace ? { replaceTicks: [c] } : {}) });
  }

  return {
    frame(f) {
      const c = code(f);
      if (c === null || (kept !== null && !kept.has(c))) return;
      switch (f.type) {
        case 'quote': return onQuote(f, c);
        case 'bar': return onBar(f, c);
        case 'book': return keptBooks === null || keptBooks.has(c) ? onBook(f, c) : undefined;
        case 'trades':
          d.onTrades?.(f);
          return onTrades(f, c);
        case 'done': return d.onDone?.(f);
        default: return;
      }
    },
    keep(list, books = list) {
      const next = new Set(list.map(t => t.toUpperCase()));
      const dropped = kept === null ? [] : [...kept].filter(t => !next.has(t));
      for (const t of dropped) tickers.delete(t);
      kept = next;
      keptBooks = new Set(books.map(t => t.toUpperCase()));
      const removedBooks: string[] = [];
      for (const [t, st] of tickers) {
        if (st.book === null || keptBooks.has(t)) continue;
        st.book = null;
        removedBooks.push(t);
      }
      if (removedBooks.length > 0) d.ingest({ removedBooks });
      return dropped;
    },
    reset() {
      tickers.clear();
    },
  };
}

/** Puts a bar in time order, replacing the one with the same open: a forming bar repeats until it closes. */
function upsertBar(list: LiveMinuteBar[], b: LiveMinuteBar): void {
  let i = list.length - 1;
  while (i >= 0 && list[i].t > b.t) i--;
  if (i >= 0 && list[i].t === b.t) list[i] = b;
  else list.splice(i + 1, 0, b);
  if (list.length > MAX_MINUTE_BARS) list.splice(0, list.length - MAX_MINUTE_BARS);
}
