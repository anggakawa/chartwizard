// Follows the order books the live store gets: asks the add-on's stream for the watchlist's, averages each book's pressure over the
// last minute for the watchlist rows, and stores one row per stock and minute for the charts: averages of the book's state, and the
// sum of its order flow.
import { minuteKey } from '../../shared/bar-time';
import { bookOfi, bookPressure, continuousTrading, micropriceBps, type BookMinute, type BookReading, type BookSides } from '../../shared/book-pressure';
import { isCryptoVenue } from '../../shared/crypto-live';
import { LIVE_ORDERBOOK_STALE_MS, WIB_OFFSET_S, wibDayKey, type LiveOrderbook } from '../../shared/live-feed';
import { marketOf } from '../../shared/markets';

/** A finished minute to store; `addon`: from the Arthara add-on's stream. */
export type BookRow = BookMinute & { code: string; addon: boolean };

export type BookWatch = {
  /** Reads the watchlist again: after every change of it, and once at start. */
  changed(): void;
  /** Takes the books the live store just pushed. */
  books(list: readonly LiveOrderbook[]): void;
  /** These books are gone from the live store. */
  removed(codes: readonly string[]): void;
  /** Every stock with a pressure now, for a window that just opened. */
  readings(): BookReading[];
  /** Stores the minutes in progress and stops. */
  stop(): void;
};

const WINDOW_MS = 60_000;
const TICK_MS = 1000;
/** A longer wait between two looks means the computer slept: what the book did meanwhile is unknown. */
const GAP_MS = 10_000;

type State = {
  /** The standing book's pressure; null when none stands. */
  p: number | null;
  /** The standing book's microprice premium (bps); null when its best levels cannot give one. */
  micro: number | null;
  /**
   * The standing book's sides, which the next book's OFI is measured against. Null when nothing stands, and after a break in
   * trading or a sleep: what changed meanwhile is not one minute's flow.
   */
  prev: BookSides | null;
  addon: boolean;
  /** A crypto exchange's book: it trades around the clock, and stands until `removed` says its stream is gone. */
  crypto: boolean;
  /** When the standing book came. */
  since: number;
  /** Up to when the standing book is counted. */
  at: number;
  /** The last minute's stretches of one pressure, oldest first. */
  spans: { from: number; to: number; p: number }[];
  /** The minute in progress: pressure's sum and ms, the same for `micro` over the books that had one, and the OFI so far (null: none yet). */
  minute: { t: number; sum: number; ms: number; microSum: number; microMs: number; ofi: number | null; addon: boolean } | null;
  /** Minutes finished since the last push. */
  done: BookMinute[];
  /** The pressure last pushed. */
  sent: number | null;
};

const round1 = (x: number): number => Math.round(x * 10) / 10;
const round2 = (x: number): number => Math.round(x * 100) / 100;
const keyOf = (ms: number): number => minuteKey(Math.floor(ms / 1000), WIB_OFFSET_S);

export function createBookWatch(d: {
  watchlist: () => string[];
  /** Asks the add-on's stream for these stocks' books; called only when the list changes. */
  want: (codes: string[]) => void;
  save: (rows: BookRow[]) => void;
  push: (r: BookReading[]) => void;
  /** Whether the add-on's stream is connected: only then does a book it has not replaced still stand. */
  connected: () => boolean;
  now: () => number;
  warn: (m: string) => void;
  /** Runs `run` every `ms` until the returned function is called. */
  every?: (run: () => void, ms: number) => () => void;
}): BookWatch {
  const every = d.every ?? ((run, ms) => { const id = setInterval(run, ms); return () => clearInterval(id); });
  const states = new Map<string, State>();
  let wanted = '';
  let rows: BookRow[] = [];
  let stopTimer: (() => void) | null = null;
  let saveFailing = false;

  const minuteOf = (m: NonNullable<State['minute']>): BookMinute => ({
    t: m.t, p: round1(m.sum / m.ms), s: round1(m.ms / 1000),
    ...(m.microMs > 0 ? { micro: round2(m.microSum / m.microMs) } : {}),
    ...(m.ofi !== null ? { ofi: m.ofi } : {}),
  });

  /** Drops the standing book: the minute keeps what it saw, and the next book has nothing to measure its OFI against. */
  function drop(st: State): void {
    st.p = null;
    st.micro = null;
    st.prev = null;
  }

  function finishMinute(code: string, st: State): void {
    if (st.minute === null) return;
    const m = minuteOf(st.minute);
    if (m.s > 0) {
      // Stored under the code the chart asks for, which for crypto names its market.
      rows.push({ code: st.crypto ? `${code}.CC` : code, ...m, addon: st.minute.addon });
      st.done.push(m);
    }
    st.minute = null;
  }

  /** The minute `t` in progress; one still open from before is finished first. */
  function minuteAt(code: string, st: State, t: number): NonNullable<State['minute']> {
    if (st.minute !== null && st.minute.t !== t) finishMinute(code, st);
    return (st.minute ??= { t, sum: 0, ms: 0, microSum: 0, microMs: 0, ofi: null, addon: false });
  }

  /** Counts the standing book up to now, minute by minute, and drops it when it no longer stands. */
  function settle(code: string, st: State, now: number): void {
    const from = st.at;
    st.at = now;
    if (st.p !== null && st.addon && !d.connected()) drop(st);
    if (now - from > GAP_MS) st.prev = null;
    else if (st.p !== null) {
      const to = st.addon || st.crypto ? now : Math.min(now, st.since + LIVE_ORDERBOOK_STALE_MS);
      for (let a = from; a < to;) {
        const b = Math.min(to, (Math.floor(a / 60_000) + 1) * 60_000);
        if (st.crypto || continuousTrading(a)) {
          const minute = minuteAt(code, st, keyOf(a));
          minute.sum += st.p * (b - a);
          minute.ms += b - a;
          if (st.micro !== null) {
            minute.microSum += st.micro * (b - a);
            minute.microMs += b - a;
          }
          minute.addon ||= st.addon;
          const last = st.spans.at(-1);
          if (last !== undefined && last.to === a && last.p === st.p) last.to = b;
          else st.spans.push({ from: a, to: b, p: st.p });
        } else st.prev = null;
        a = b;
      }
    }
    if (st.p !== null && !st.addon && !st.crypto && now >= st.since + LIVE_ORDERBOOK_STALE_MS) drop(st);
    if (st.minute !== null && st.minute.t !== keyOf(now)) finishMinute(code, st);
    while (st.spans.length > 0 && st.spans[0].to <= now - WINDOW_MS) st.spans.shift();
  }

  function average(st: State, now: number): number | null {
    // An IDX reading fades over its window; a coin's exchange never pauses, so one without a book has dropped.
    if (st.crypto && st.p === null) return null;
    let sum = 0, ms = 0;
    for (const s of st.spans) {
      const len = s.to - Math.max(s.from, now - WINDOW_MS);
      sum += s.p * len;
      ms += len;
    }
    return ms > 0 ? Math.round(sum / ms) + 0 : null;
  }

  const minutesOf = (st: State): BookMinute[] => [...st.done, ...(st.minute === null || st.minute.ms === 0 ? [] : [minuteOf(st.minute)])];

  function store(): void {
    if (rows.length === 0) return;
    const out = rows;
    rows = [];
    try {
      d.save(out);
      saveFailing = false;
    } catch (e) {
      if (!saveFailing) d.warn(`storing the order book pressure failed: ${e instanceof Error ? e.message : String(e)}`);
      saveFailing = true;
    }
  }

  function tick(): void {
    const now = d.now();
    const out: BookReading[] = [];
    for (const [code, st] of states) {
      settle(code, st, now);
      const pressure = average(st, now);
      if (pressure !== st.sent || st.done.length > 0) out.push({ code, pressure, minutes: minutesOf(st) });
      st.sent = pressure;
      st.done = [];
      if (st.p === null && st.minute === null && st.spans.length === 0) states.delete(code);
    }
    store();
    if (out.length > 0) d.push(out);
    if (states.size === 0) {
      stopTimer?.();
      stopTimer = null;
    }
  }

  return {
    changed() {
      let codes: string[];
      try {
        codes = d.watchlist().filter(c => marketOf(c) === 'IDX');
      } catch (e) {
        d.warn(`reading the watchlist for its order books failed: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (codes.join() === wanted) return;
      wanted = codes.join();
      d.want(codes);
    },
    books(list) {
      const now = d.now();
      for (const b of list) {
        // A book left from an earlier day says nothing about this one.
        if (wibDayKey(b.ts) !== wibDayKey(now)) continue;
        let st = states.get(b.code);
        const p = bookPressure(b);
        if (st === undefined) {
          if (p === null) continue;
          st = { p: null, micro: null, prev: null, addon: false, crypto: isCryptoVenue(b.source), since: now, at: now, spans: [], minute: null, done: [], sent: null };
          states.set(b.code, st);
        }
        settle(b.code, st, now);
        st.p = p;
        st.addon = b.source === 'arthara';
        st.crypto = isCryptoVenue(b.source);
        st.since = now;
        if (p === null) drop(st);
        else {
          // The book as the shared math reads it: the add-on's levels carry fields (freq, pct) it has no use for.
          const cur: BookSides = { bids: b.bids.map(({ price, lot }) => ({ price, lot })), offers: b.offers.map(({ price, lot }) => ({ price, lot })) };
          st.micro = micropriceBps(cur);
          const flow = st.prev === null || !(st.crypto || continuousTrading(now)) ? null : bookOfi(st.prev, cur, undefined, st.crypto);
          if (flow !== null) {
            const minute = minuteAt(b.code, st, keyOf(now));
            minute.ofi = (minute.ofi ?? 0) + flow;
          }
          st.prev = cur;
        }
      }
      if (states.size > 0) stopTimer ??= every(tick, TICK_MS);
    },
    removed(codes) {
      const now = d.now();
      for (const code of codes) {
        const st = states.get(code);
        if (st === undefined) continue;
        settle(code, st, now);
        drop(st);
      }
    },
    readings() {
      const now = d.now();
      return [...states].flatMap(([code, st]) => {
        const pressure = average(st, now);
        return pressure === null ? [] : [{ code, pressure, minutes: minutesOf(st) }];
      });
    },
    stop() {
      const now = d.now();
      for (const [code, st] of states) {
        settle(code, st, now);
        finishMinute(code, st);
      }
      states.clear();
      store();
      stopTimer?.();
      stopTimer = null;
    },
  };
}
