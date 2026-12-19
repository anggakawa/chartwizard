// Follows the order books the live store gets: asks the add-on's stream for the watchlist's, averages each book's pressure over the
// last minute for the watchlist rows, and stores one average per stock and minute for the charts.
import { minuteKey } from '../../shared/bar-time';
import { bookOfi, bookPressure, continuousTrading, micropriceBps, type BookMinute, type BookReading, type BookSides } from '../../shared/book-pressure';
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
  /** The standing book's passive OFI against the book before it (lots); null without a book before it. */
  ofi: number | null;
  /** The sides of the book before the standing one, which its OFI is measured against; null when nothing stands. */
  prev: BookSides | null;
  addon: boolean;
  /** When the standing book came. */
  since: number;
  /** Up to when the standing book is counted. */
  at: number;
  /** The last minute's stretches of one pressure, oldest first. */
  spans: { from: number; to: number; p: number }[];
  /** The minute in progress: pressure's sum and ms, and the same for `micro` and `ofi` over the samples that had them. */
  minute: { t: number; sum: number; ms: number; microSum: number; microMs: number; ofiSum: number; ofiMs: number; addon: boolean } | null;
  /** Minutes finished since the last push. */
  done: BookMinute[];
  /** The pressure last pushed. */
  sent: number | null;
};

const round1 = (x: number): number => Math.round(x * 10) / 10;
const round2 = (x: number): number => Math.round(x * 100) / 100;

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
    ...(m.ofiMs > 0 ? { ofi: round1(m.ofiSum / m.ofiMs) } : {}),
  });

  /** Drops the standing book: the minute keeps what it saw, and the next book has nothing to measure its OFI against. */
  function drop(st: State): void {
    st.p = null;
    st.micro = null;
    st.ofi = null;
    st.prev = null;
  }

  function finishMinute(code: string, st: State): void {
    if (st.minute === null) return;
    const m = minuteOf(st.minute);
    if (m.s > 0) {
      rows.push({ code, ...m, addon: st.minute.addon });
      st.done.push(m);
    }
    st.minute = null;
  }

  /** Counts the standing book up to now, minute by minute, and drops it when it no longer stands. */
  function settle(code: string, st: State, now: number): void {
    const from = st.at;
    st.at = now;
    if (st.p !== null && st.addon && !d.connected()) drop(st);
    if (st.p !== null && now - from <= GAP_MS) {
      const to = st.addon ? now : Math.min(now, st.since + LIVE_ORDERBOOK_STALE_MS);
      for (let a = from; a < to;) {
        const b = Math.min(to, (Math.floor(a / 60_000) + 1) * 60_000);
        if (continuousTrading(a)) {
          const t = minuteKey(Math.floor(a / 1000), WIB_OFFSET_S);
          if (st.minute !== null && st.minute.t !== t) finishMinute(code, st);
          st.minute ??= { t, sum: 0, ms: 0, microSum: 0, microMs: 0, ofiSum: 0, ofiMs: 0, addon: false };
          st.minute.sum += st.p * (b - a);
          st.minute.ms += b - a;
          if (st.micro !== null) {
            st.minute.microSum += st.micro * (b - a);
            st.minute.microMs += b - a;
          }
          if (st.ofi !== null) {
            st.minute.ofiSum += st.ofi * (b - a);
            st.minute.ofiMs += b - a;
          }
          st.minute.addon ||= st.addon;
          const last = st.spans.at(-1);
          if (last !== undefined && last.to === a && last.p === st.p) last.to = b;
          else st.spans.push({ from: a, to: b, p: st.p });
        }
        a = b;
      }
    }
    if (st.p !== null && !st.addon && now >= st.since + LIVE_ORDERBOOK_STALE_MS) drop(st);
    if (st.minute !== null && st.minute.t !== minuteKey(Math.floor(now / 1000), WIB_OFFSET_S)) finishMinute(code, st);
    while (st.spans.length > 0 && st.spans[0].to <= now - WINDOW_MS) st.spans.shift();
  }

  function average(st: State, now: number): number | null {
    let sum = 0, ms = 0;
    for (const s of st.spans) {
      const len = s.to - Math.max(s.from, now - WINDOW_MS);
      sum += s.p * len;
      ms += len;
    }
    return ms > 0 ? Math.round(sum / ms) + 0 : null;
  }

  const minutesOf = (st: State): BookMinute[] => [...st.done, ...(st.minute === null ? [] : [minuteOf(st.minute)])];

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
          st = { p: null, micro: null, ofi: null, prev: null, addon: false, since: now, at: now, spans: [], minute: null, done: [], sent: null };
          states.set(b.code, st);
        }
        settle(b.code, st, now);
        st.p = p;
        st.addon = b.source === 'arthara';
        st.since = now;
        if (p === null) drop(st);
        else {
          // The book as the shared math reads it: the add-on's levels carry fields (freq, pct) it has no use for.
          const cur: BookSides = { bids: b.bids.map(({ price, lot }) => ({ price, lot })), offers: b.offers.map(({ price, lot }) => ({ price, lot })) };
          st.micro = micropriceBps(cur);
          st.ofi = st.prev === null ? null : bookOfi(st.prev, cur);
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
