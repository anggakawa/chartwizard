// Today's order flow for the tickers an open chart is focused on, built from the add-on stream's `done` (volume per price) and
// `trades` frames (spec §6.6). It feeds the order-flow chart live (`today`) and is stored as a `partial` session (`flush`),
// which Invezgo later upgrades. Lots are 100 shares; a trade's time is `HH:MM:SS` WIB on the day of `now()`.
import { wibDayKey } from '../../shared/live-feed';
import { OF_INTERVAL_MINUTES, OF_MAX_TRADES, type LargeTrade, type OfPrice, type OfTime } from '../../shared/orderflow';
import { avgTradedValue20For } from '../db/bars';
import type { Db } from '../db/open';
import { getOfStamp, priceRows, setOfStamp, storeStreamSession, timeRows, tradeRows } from '../db/orderflow';
import { largeTradeSize } from '../../shared/orderflow-math';
import type { ArtharaFrame } from './map';

const SHARES_PER_LOT = 100;
const WIB_OFFSET_MS = 7 * 3600 * 1000;
const INTERVAL_SECONDS = OF_INTERVAL_MINUTES * 60;
/** Counted trade kinds remembered before the old ones are let go; the newest, and those within RECENT_SECONDS of the latest, stay. */
const MAX_COUNTED = 1000;
const KEEP_COUNTED = 500;
const RECENT_SECONDS = 300;
const LARGE_SIZE_TTL_MS = 60_000;
/**
 * Large trades held per ticker before the smaller ones are let go: the view shows only the OF_MAX_TRADES largest, so a busy day
 * never holds more than twice that.
 */
const MAX_BIG = OF_MAX_TRADES * 2;

export type LiveOrderflowDay = { price: OfPrice[]; time: OfTime[]; trades: LargeTrade[] };

export type LiveOrderflow = {
  onDone(f: ArtharaFrame): void;
  onTrades(f: ArtharaFrame): void;
  /** Today's session of the ticker as built so far; null when the stream has told nothing of it today. */
  today(code: string): LiveOrderflowDay | null;
  /**
   * Today's done table of the ticker, in shares by price, when a `full: true` frame built it (plus the change frames since); null
   * otherwise. The closing snapshot takes it for a ticker the open chart already subscribes.
   */
  heldDone(code: string): OfPrice[] | null;
  /** Stores every ticker changed since its last flush, or only `code`'s, as a `partial` session. Never throws. */
  flush(code?: string): void;
  /**
   * The stream subscribed these tickers' trades anew (every ticker's, when `codes` is left out: it reconnected), so the next trades
   * frame of each repeats the latest trades and is counted as a replay even if it does not say `replace: true`.
   */
  expectReplay(codes?: readonly string[]): void;
  /** The tickers held in memory now, in the order they started: today's, and any earlier day's not yet stored. */
  held(): string[];
  /** How many large trades are held for the ticker; 0 when none is held. */
  bigHeld(code: string): number;
};

type Row = { buy: number; sell: number; buyFreq: number; sellFreq: number };
/** How many trades of one kind (time, price, lots, side) are counted, and the kind's second of day. */
type Counted = { second: number; n: number };
type Ticker = {
  date: number;
  /** The price table the `done` frames built, or the stored partial's; null until either, when the trades' own table stands in. */
  done: Map<number, Row> | null;
  /** Whether `done` was built from a `full: true` frame (and changes since), not seeded from storage or from changes alone. */
  fromFull: boolean;
  byTrades: Map<number, Row>;
  /** Shares per 5-minute interval, by the interval's start in minutes after WIB midnight. */
  time: Map<number, { buy: number; sell: number }>;
  /** Trades counted so far, by kind; see `onTrades`. */
  counted: Map<string, Counted>;
  /** The latest second of day a counted trade had. */
  latest: number;
  /** After a restart, trades strictly earlier than this second were counted by the run before and are ignored; null otherwise. */
  floor: number | null;
  /** The next trades frame is the replay of the latest trades (nothing was counted from this subscription yet). */
  replayNext: boolean;
  big: LargeTrade[];
  dirty: boolean;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rows = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object') : []);
const codeOf = (f: ArtharaFrame): string | null => (typeof f.ticker === 'string' && f.ticker !== '' ? f.ticker.toUpperCase() : null);
const stampKey = (code: string, date: number): string => `addon.live.${code}.${date}`;

/**
 * A `done` frame's rows as price rows in shares, by price; the last row of a price wins. Each row carries the price's whole tally
 * (`b_lots`, `s_lots`). Rows without a positive price or either side are left out. The live accumulator and the closing snapshot
 * both read `done` through this.
 */
export function doneRows(f: ArtharaFrame): OfPrice[] {
  const byPrice = new Map<number, OfPrice>();
  for (const r of rows(f.rows)) {
    const p = num(r.price), b = num(r.b_lots), s = num(r.s_lots);
    if (p === null || p <= 0 || b === null || s === null) continue;
    byPrice.set(p, {
      price: p,
      buyVol: b * SHARES_PER_LOT,
      sellVol: s * SHARES_PER_LOT,
      buyFreq: num(r.b_freq) ?? 0,
      sellFreq: num(r.s_freq) ?? 0,
    });
  }
  return [...byPrice.values()].sort((a, b) => a.price - b.price);
}

/** The WIB day a date or time names; 'none' for a wall time alone (`HH:MM:SS`), which names no day; null for what is not readable. */
function dayOf(v: unknown): number | 'none' | null {
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 19000101 && v <= 29991231) return v;
    if (v > 1e11) return wibDayKey(v);
    return v > 1e9 ? wibDayKey(v * 1000) : null;
  }
  if (typeof v !== 'string') return null;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(v)) return 'none';
  if (/^\d{8}$/.test(v)) return Number(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Number(v.replaceAll('-', ''));
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : wibDayKey(ms);
}

/**
 * Whether a `done` frame is the session `date`'s: every date or time it carries, or its first row carries, names that day. A frame
 * with none is taken as the session's. The live accumulator and the closing snapshot both check a full frame with this.
 */
export function doneOfSession(f: ArtharaFrame, date: number): boolean {
  const first = rows(f.rows)[0];
  // Arthara's live frames carry `session_date` (YYYY-MM-DD, Jakarta time); check it first so an earlier session is never taken as today's.
  for (const v of [f.session_date, f.date, f.time, first?.date, first?.time]) {
    if (v === undefined || v === null) continue;
    const day = dayOf(v);
    if (day !== 'none' && day !== date) return false;
  }
  return true;
}

/** A trade's WIB date and second of day: epoch `t` when given, else `HH:MM:SS` on `sessionDay`, else an ISO time. */
function tradeWhen(v: unknown, sessionDay: number, epochT?: unknown): { date: number; second: number } | null {
  const sec = num(epochT);
  if (sec !== null && sec > 0) {
    const ms = sec > 1e11 ? sec : sec * 1000;
    const wib = new Date(ms + WIB_OFFSET_MS);
    return { date: wibDayKey(ms), second: wib.getUTCHours() * 3600 + wib.getUTCMinutes() * 60 + wib.getUTCSeconds() };
  }
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(v);
  if (m !== null) return { date: sessionDay, second: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) };
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return null;
  const wib = new Date(ms + WIB_OFFSET_MS);
  return { date: wibDayKey(ms), second: wib.getUTCHours() * 3600 + wib.getUTCMinutes() * 60 + wib.getUTCSeconds() };
}

/** Arthara's OpenAPI stream sends `B` / `S` (or null); keep `buy` / `sell` from the partner doc examples too. */
function tradeSide(v: unknown): 'buy' | 'sell' | '' {
  if (typeof v !== 'string') return '';
  const s = v.toUpperCase();
  if (s === 'B' || s === 'BUY') return 'buy';
  if (s === 'S' || s === 'SELL') return 'sell';
  return '';
}

const brokerCode = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const isForeignType = (v: unknown): boolean => typeof v === 'string' && v.trim().toUpperCase().startsWith('F');

/**
 * The large-trade size, in shares, for a stock: the same rule Invezgo's collection uses (`largeTradeSize`), from the stock's stored
 * 20-day average traded value and its newest stored close, read at most once a minute per stock. Infinity (no trade is large)
 * when the stock has no close stored.
 */
export function createLargeSize(db: Db, now: () => number = Date.now): (code: string) => number {
  const cache = new Map<string, { at: number; size: number }>();
  return (code) => {
    const hit = cache.get(code);
    if (hit !== undefined && now() - hit.at < LARGE_SIZE_TTL_MS) return hit.size;
    const close = db.prepare('SELECT close FROM bars_daily WHERE code = ? ORDER BY date DESC LIMIT 1').pluck().get(code) as number | undefined;
    const size = (close === undefined ? null : largeTradeSize(avgTradedValue20For(db, code) ?? 0, close)) ?? Number.POSITIVE_INFINITY;
    cache.set(code, { at: now(), size });
    return size;
  };
}

/**
 * `minimum`: the large-trade size in shares for a stock, read for each trades frame so a changed setting applies without a
 * restart. `onChange`: called after a frame changed a ticker's session (the caller throttles it). `warn`: told once when a flush
 * could not store. `collect`: false while order flow is off (R17), when a flush stores nothing.
 */
export function createLiveOrderflow(
  d: { of: Db; minimum: (code: string) => number; now: () => Date; onChange?: () => void; warn?: (message: string) => void; collect?: () => boolean },
): LiveOrderflow {
  const tickers = new Map<string, Ticker>();
  let warned = false;

  function store(code: string, t: Ticker): void {
    // With order flow off nothing is collected; what is held stays for a flush once it is on.
    if (!t.dirty || d.collect?.() === false) return;
    const day = view(t);
    if (day.price.length === 0 && day.time.length === 0) return;
    try {
      if (!d.of.open) return;
      if (storeStreamSession(d.of, { code, date: t.date, state: 'partial', price: day.price, time: day.time, trades: day.trades })) {
        // Where a restart resumes: the latest second counted, and how many trades of each kind at it were.
        const keys: Record<string, number> = {};
        for (const [k, c] of t.counted) if (c.second === t.latest) keys[k] = c.n;
        setOfStamp(d.of, stampKey(code, t.date), { second: t.latest, keys });
      }
      t.dirty = false;
    } catch (e) {
      // The next flush tries again; the session is still held here.
      if (!warned) {
        warned = true;
        d.warn?.(`live order flow of ${code} could not be stored: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /**
   * What an earlier run of the app stored of today from the stream (a partial, or a snapshot with the live rows kept beside it), as a
   * ticker to carry on from; empty without one. A flush then replaces the intervals and big trades it carried on.
   */
  function seeded(code: string, date: number): Ticker {
    const t: Ticker = { date, done: null, fromFull: false, byTrades: new Map(), time: new Map(), counted: new Map(), latest: 0, floor: null, replayNext: true, big: [], dirty: false };
    if (!d.of.open) return t;
    try {
      const own = d.of.prepare("SELECT 1 FROM of_days WHERE code = ? AND date = ? AND state IN ('partial', 'snapshot') AND source = 'arthara'").get(code, date);
      if (own === undefined) return t;
      t.done = new Map(priceRows(d.of, code, date, date).map((r) => [r.price, { buy: r.buyVol, sell: r.sellVol, buyFreq: 0, sellFreq: 0 }]));
      for (const r of timeRows(d.of, code, date, date)) t.time.set(r.minute, { buy: r.buyVol, sell: r.sellVol });
      t.big = tradeRows(d.of, code, date, date).map(({ date: _date, ...trade }) => trade);
      const mark = getOfStamp<{ second: number; keys: Record<string, number> }>(d.of, stampKey(code, date));
      if (mark !== null) {
        t.floor = mark.second;
        t.latest = mark.second;
        for (const [k, n] of Object.entries(mark.keys)) t.counted.set(k, { second: mark.second, n });
      }
    } catch (e) {
      d.warn?.(`stored live order flow of ${code} could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    return t;
  }

  /** The ticker's state for today, started afresh on a new day after the old day was stored. */
  function tickerOf(code: string): Ticker {
    const date = wibDayKey(d.now().getTime());
    let t = tickers.get(code);
    if (t !== undefined && t.date !== date) {
      store(code, t);
      tickers.delete(code);
      t = undefined;
    }
    if (t === undefined) {
      // Every ticker left from an earlier day is stored and let go too, not only this one, so a long run never piles them up.
      letGoOfPastDays();
      t = seeded(code, date);
      tickers.set(code, t);
    }
    return t;
  }

  function view(t: Ticker): LiveOrderflowDay {
    const table = t.done ?? t.byTrades;
    const price = [...table].sort((a, b) => a[0] - b[0]).map(([p, r]): OfPrice => ({ price: p, buyVol: r.buy, sellVol: r.sell, buyFreq: r.buyFreq, sellFreq: r.sellFreq }));
    const time = [...t.time].sort((a, b) => a[0] - b[0]).map(([minute, r]): OfTime => ({ minute, buyVol: r.buy, sellVol: r.sell }));
    return { price, time, trades: largest(t.big) };
  }

  /** The OF_MAX_TRADES largest by volume, earlier first among equals (the sort is stable). */
  function largest(big: readonly LargeTrade[]): LargeTrade[] {
    return [...big].sort((a, b) => b.volume - a.volume).slice(0, OF_MAX_TRADES);
  }

  /**
   * Stores every ticker of a day before today and lets go of it once stored. One that could not be stored (order flow is off, or
   * the write failed) stays for a later flush.
   */
  function letGoOfPastDays(): void {
    const date = wibDayKey(d.now().getTime());
    for (const [code, t] of tickers) {
      if (t.date === date) continue;
      store(code, t);
      if (!t.dirty) tickers.delete(code);
    }
  }

  /** Lets go of the oldest counted kinds once there are many: the newest ones, and any within a few minutes of the latest, stay. */
  function prune(t: Ticker): void {
    if (t.counted.size <= MAX_COUNTED) return;
    const newest = [...t.counted].sort((a, b) => b[1].second - a[1].second);
    for (const [k, c] of newest.slice(KEEP_COUNTED)) if (c.second < t.latest - RECENT_SECONDS) t.counted.delete(k);
  }

  return {
    onDone(f) {
      const code = codeOf(f);
      if (code === null) return;
      const t = tickerOf(code);
      if (f.full === true || t.done === null) t.done = new Map();
      // A full table dated another day (the previous session's, answered before the open) still stands in the live view, but is no
      // table of today's for the closing snapshot; the change frames after it do not make it one.
      if (f.full === true) t.fromFull = doneOfSession(f, t.date);
      // A changed row carries the price's whole tally, so it replaces the row held.
      for (const r of doneRows(f)) t.done.set(r.price, { buy: r.buyVol, sell: r.sellVol, buyFreq: r.buyFreq, sellFreq: r.sellFreq });
      t.dirty = true;
      d.onChange?.();
    },

    /**
     * A normal frame brings new trades, every one counted. A replay frame (`replace: true` or `full: true`, or the first frame
     * since the ticker started here) repeats the latest trades, so it adds only what it holds beyond what is counted of each
     * kind (time, price, lots, side), however it is ordered. After a restart, trades earlier than the stored watermark are skipped.
     */
    onTrades(f) {
      const code = codeOf(f);
      if (code === null) return;
      const t = tickerOf(code);
      const minimum = d.minimum(code);
      const replay = f.replace === true || f.full === true || t.replayNext;
      t.replayNext = false;
      const sessionDay = (() => {
        const d0 = dayOf(f.session_date);
        return typeof d0 === 'number' ? d0 : t.date;
      })();
      type Trade = {
        key: string; second: number; price: number; lots: number; side: 'buy' | 'sell' | '';
        buyer: string; seller: string; buyerForeign: boolean; sellerForeign: boolean;
      };
      const kinds = new Map<string, Trade[]>();
      for (const r of rows(f.rows)) {
        const price = num(r.price), lots = num(r.lots);
        const when = tradeWhen(r.time, sessionDay, r.t);
        if (price === null || price <= 0 || lots === null || lots <= 0 || when === null || when.date !== t.date) continue;
        if (t.floor !== null && when.second < t.floor) continue;
        const side = tradeSide(r.side);
        const key = `${when.second}|${price}|${lots}|${side}`;
        const list = kinds.get(key) ?? [];
        list.push({
          key, second: when.second, price, lots, side,
          buyer: brokerCode(r.buyer), seller: brokerCode(r.seller),
          buyerForeign: isForeignType(r.buyer_type), sellerForeign: isForeignType(r.seller_type),
        });
        kinds.set(key, list);
      }
      let changed = false;
      for (const [key, list] of kinds) {
        const have = t.counted.get(key)?.n ?? 0;
        const add = replay ? Math.max(0, list.length - have) : list.length;
        t.counted.set(key, { second: list[0].second, n: replay ? Math.max(have, list.length) : have + list.length });
        t.latest = Math.max(t.latest, list[0].second);
        for (const x of list.slice(0, add)) {
          changed = true;
          if (x.side === '') continue;
          const shares = x.lots * SHARES_PER_LOT;
          const minute = Math.floor(x.second / INTERVAL_SECONDS) * OF_INTERVAL_MINUTES;
          const iv = t.time.get(minute) ?? { buy: 0, sell: 0 };
          const row = t.byTrades.get(x.price) ?? { buy: 0, sell: 0, buyFreq: 0, sellFreq: 0 };
          if (x.side === 'buy') { iv.buy += shares; row.buy += shares; row.buyFreq++; } else { iv.sell += shares; row.sell += shares; row.sellFreq++; }
          t.time.set(minute, iv);
          t.byTrades.set(x.price, row);
          if (shares >= minimum) {
            t.big.push({
              second: x.second, price: x.price, volume: shares, side: x.side === 'buy' ? 1 : -1,
              buyer: x.buyer, seller: x.seller, buyerForeign: x.buyerForeign, sellerForeign: x.sellerForeign, buyOrder: 0, sellOrder: 0,
            });
          }
        }
      }
      prune(t);
      if (t.big.length > MAX_BIG) t.big = largest(t.big);
      if (!changed) return;
      t.dirty = true;
      d.onChange?.();
    },

    today(code) {
      const t = tickers.get(code.toUpperCase());
      if (t === undefined || t.date !== wibDayKey(d.now().getTime())) return null;
      const day = view(t);
      return day.price.length === 0 && day.time.length === 0 ? null : day;
    },

    heldDone(code) {
      const t = tickers.get(code.toUpperCase());
      if (t === undefined || t.done === null || !t.fromFull || t.date !== wibDayKey(d.now().getTime())) return null;
      return view(t).price;
    },

    flush(code) {
      if (code === undefined) {
        for (const [c, t] of tickers) store(c, t);
        letGoOfPastDays();
        return;
      }
      const c = code.toUpperCase();
      const t = tickers.get(c);
      if (t !== undefined) store(c, t);
    },

    held: () => [...tickers.keys()],

    bigHeld: (code) => tickers.get(code.toUpperCase())?.big.length ?? 0,

    expectReplay(codes) {
      // A guard against counting the repeated trades twice should upstream leave `replace: true` out.
      if (codes === undefined) for (const t of tickers.values()) t.replayNext = true;
      else for (const c of codes) { const t = tickers.get(c.toUpperCase()); if (t !== undefined) t.replayNext = true; }
    },
  };
}
