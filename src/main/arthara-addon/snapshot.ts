// The closing order-flow snapshot (spec §6.6): every trading day, the `done` table (volume at each price) of every active IDX
// stock, read from the add-on stream at 15:45 WIB (provisional) and again at 16:20 WIB (final, which replaces it), and stored as
// `snapshot` sessions that a later Invezgo run can upgrade. A `full: true` done frame is the whole table. A day whose passes
// stored nothing is recorded missed; a missed day can never be filled later.
import { wibDayKey } from '../../shared/live-feed';
import type { OfPrice } from '../../shared/orderflow';
import type { Db } from '../db/open';
import { getOfStamp, priceRows, setOfStamp, storeStreamSession } from '../db/orderflow';
import { readySessions } from '../orderflow/plan';
import { readOrderflowSettings, readOrderflowSource } from '../orderflow/settings';
import { addDaysYmd } from '../sync/dates';
import { wibClock } from '../sync-trigger';
import type { ArtharaFrame } from './map';
import { doneOfSession, doneRows } from './orderflow-live';
import { streamTicker, type Sub } from './stream';

export type SnapshotPass = 'provisional' | 'final';
/**
 * `stored`: tickers stored as a snapshot. `none`: tickers written as `none` (they did not trade). `timedOut`: tickers with nothing
 * written. `aborted`: the pass did not finish (the stream went, or no `done` frame came at all); it is tried again, not missed.
 * `silent`: aborted because no `done` frame came while the stream stayed; such a pass is tried again at most twice a day.
 */
export type SnapshotResult = { stored: number; none: number; timedOut: string[]; aborted?: true; silent?: true };

/** The date (yyyymmdd) of the last pass that stored at least one ticker. */
export const SNAPSHOT_LAST_KEY = 'addon.lastSnapshot';
/** The missed dates (yyyymmdd) of the last 30 days, oldest first. */
export const SNAPSHOT_MISSED_KEY = 'addon.missed';

/** Tickers subscribed at once: with the open chart's own, well under the relay's 200 a channel. */
const BATCH = 50;
/** How long a ticker waits for its `full: true` frame. The batch's tickers wait together. */
const WAIT_MS = 20_000;
const MISSED_DAYS = 30;
const PASSES: { pass: SnapshotPass; minutes: number }[] = [{ pass: 'provisional', minutes: 15 * 60 + 45 }, { pass: 'final', minutes: 16 * 60 + 20 }];
const FINAL_MINUTES = 16 * 60 + 20;
const WIB_OFFSET_MS = 7 * 3600_000;
/** While a pass is due but cannot run (no stream yet), it is looked at again this often. */
const RECHECK_MS = 60_000;
/** After a pass that did not finish, the next try waits this long. */
const RETRY_MS = 5 * 60_000;
/** A pass in which no `done` frame came at all is tried again at most this many times a day, per pass kind. */
const MAX_SILENT_RETRIES = 2;
/** The longest a planned wait lasts before the plan is made again, so a clock that jumped is caught. */
const MAX_WAIT_MS = 3600_000;

const readMissed = (of: Db): number[] => {
  const v = getOfStamp<unknown>(of, SNAPSHOT_MISSED_KEY);
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
};

/** Adds `date` to the missed days, keeping only those of the 30 days up to `today`. */
export function recordMissed(of: Db, date: number, today: number): void {
  const since = addDaysYmd(today, -(MISSED_DAYS - 1));
  const list = [...new Set([...readMissed(of), date])].filter(d => d >= since).sort((a, b) => a - b);
  setOfStamp(of, SNAPSHOT_MISSED_KEY, list);
}

/**
 * What Settings shows: the last snapshot's date as Unix seconds (WIB midnight of it), and the missed days of the last 30. A missed
 * weekday the market's sessions (`readySessions`) show was no session, a holiday, is not counted.
 */
export function snapshotStatus(of: Db, db: Db, now: Date): { last: number | null; missed30: number } {
  const today = wibDayKey(now.getTime());
  const since = addDaysYmd(today, -(MISSED_DAYS - 1));
  const sessions = readySessions(db, now);
  const known = new Set(sessions);
  const newest = sessions.at(-1) ?? 0;
  const missed30 = readMissed(of).filter(d => d >= since && d <= today && (known.has(d) || d > newest)).length;
  const last = getOfStamp<unknown>(of, SNAPSHOT_LAST_KEY);
  if (typeof last !== 'number') return { last: null, missed30 };
  const y = Math.floor(last / 10000), m = Math.floor(last / 100) % 100, day = last % 100;
  return { last: (Date.UTC(y, m - 1, day) - WIB_OFFSET_MS) / 1000, missed30 };
}

/** The ticker's newest stored session before `date` with a price table, as price rows; null when there is none. */
function previousTable(of: Db, code: string, date: number): { price: number; buyVol: number; sellVol: number }[] | null {
  const prev = of.prepare("SELECT MAX(date) FROM of_days WHERE code = ? AND date < ? AND state IN ('ok', 'snapshot', 'partial')").pluck().get(code, date) as number | null;
  if (prev === null) return null;
  const rows = priceRows(of, code, prev, prev);
  return rows.length === 0 ? null : rows.map(({ price, buyVol, sellVol }) => ({ price, buyVol, sellVol }));
}

/** Whether a table is the same as an earlier one: rows of all zeros are not stored, so they are not compared. */
function sameTable(table: readonly OfPrice[], earlier: readonly { price: number; buyVol: number; sellVol: number }[]): boolean {
  const rows = table.filter(r => r.buyVol > 0 || r.sellVol > 0);
  return rows.length === earlier.length && rows.every((r, i) => r.price === earlier[i].price && r.buyVol === earlier[i].buyVol && r.sellVol === earlier[i].sellVol);
}

/**
 * One pass over `codes` for the session `date`. A ticker the open chart already subscribes takes its table from `held` (the live
 * order flow's, built from a `full: true` frame), so the chart's own `done` is never dropped or subscribed again. The others go in
 * batches of 50 `done` subscriptions set through `want` (which the stream merges after the open chart's own); each batch's tickers
 * wait together, up to 20 s, for their `full: true` frame; the next batch's `want` unsubscribes the last, and the pass ends with
 * `want([])`.
 *
 * Nothing is written until every batch is in, so the pass can tell whether its tables are today's:
 * - A pass stores only while its own WIB date is `date`, and only a frame whose dates name `date`; anything else counts as timed out.
 * - A table equal to the ticker's newest stored session before `date` is stale (a holiday, or `done` not yet reset) and counts as
 *   timed out. When every ticker that has an earlier session is stale, the pass stores nothing.
 * - A table with no rows is written as `none` only when the pass stored at least one table: an all-empty pass is a `done` already
 *   emptied or rolled over, and stores nothing.
 * Before a ticker is written, `flush` stores the live order flow held for it, so the snapshot keeps its current intervals and big
 * trades. `aborted` (the stream went) ends the pass between batches. A pass that received no `done` frame at all is aborted too.
 *
 * Afterwards `addon.lastSnapshot` is set when a ticker was stored. Unless aborted, the day is recorded missed when no pass of it stored
 * anything and this was the final pass, or the WIB date has moved on.
 */
export async function runClosingSnapshot(d: {
  want: (extra: Sub[]) => void;
  onFrames: (f: (fr: ArtharaFrame) => void) => () => void;
  of: Db;
  codes: string[];
  date: number;
  pass: SnapshotPass;
  setTimer: typeof setTimeout;
  now?: () => Date;
  flush?: (code: string) => void;
  /** The live order flow's table for a ticker the open chart already subscribes; null for any other. */
  held?: (code: string) => OfPrice[] | null;
  aborted?: () => boolean;
  log?: (s: string) => void;
}): Promise<SnapshotResult> {
  const now = d.now ?? (() => new Date());
  const sameDay = (): boolean => wibDayKey(now().getTime()) === d.date;
  const codes = [...new Set(d.codes.map(streamTicker).filter((c): c is string => c !== null))];
  const result: SnapshotResult = { stored: 0, none: 0, timedOut: [] };
  /** The tables taken, by ticker, in the order they came. */
  const tables = new Map<string, OfPrice[]>();
  /** Tickers whose table or `none` the pass wrote, or found settled (an Invezgo day, a stream day it may not replace). */
  const settled = new Set<string>();
  let aborted = false;
  let heard = false;

  if (sameDay()) {
    for (let i = 0; i < codes.length; i += BATCH) {
      if (d.aborted?.() === true) {
        aborted = true;
        break;
      }
      const left = new Set<string>();
      for (const code of codes.slice(i, i + BATCH)) {
        const held = d.held?.(code) ?? null;
        if (held === null) left.add(code);
        else {
          heard = true;
          tables.set(code, held);
        }
      }
      if (left.size === 0) continue;
      await new Promise<void>(resolve => {
        let over = false;
        let off = (): void => {};
        const finish = (): void => {
          if (over) return;
          over = true;
          off();
          resolve();
        };
        off = d.onFrames(f => {
          if (f.type === 'error' && f.code === 'unknown_ticker' && (f.channel === undefined || f.channel === 'done') && Array.isArray(f.tickers)) {
            for (const t of f.tickers) if (typeof t === 'string') left.delete(t.toUpperCase());
            if (left.size === 0) finish();
            return;
          }
          if (f.type !== 'done' || typeof f.ticker !== 'string') return;
          const code = f.ticker.toUpperCase();
          if (!left.has(code)) return;
          heard = true;
          if (f.full !== true) return;
          left.delete(code);
          if (doneOfSession(f, d.date)) tables.set(code, doneRows(f));
          if (left.size === 0) finish();
        });
        d.want([...left].map((ticker): Sub => ({ channel: 'done', ticker })));
        d.setTimer(finish, WAIT_MS);
      });
    }
    d.want([]);
    if (!heard) {
      // Nothing came while the stream stayed: the relay is silent, which the scheduler retries only so often.
      if (!aborted) result.silent = true;
      aborted = true;
    }
    if (sameDay() && d.of.open) write();
  }
  result.timedOut = codes.filter(c => !settled.has(c));
  if (aborted) result.aborted = true;

  try {
    if (!d.of.open) return result;
    if (result.stored > 0) {
      setOfStamp(d.of, SNAPSHOT_LAST_KEY, d.date);
      const missed = readMissed(d.of);
      if (missed.includes(d.date)) setOfStamp(d.of, SNAPSHOT_MISSED_KEY, missed.filter(x => x !== d.date));
    } else if (!aborted && (d.pass === 'final' || !sameDay()) && getOfStamp<unknown>(d.of, SNAPSHOT_LAST_KEY) !== d.date) {
      recordMissed(d.of, d.date, wibDayKey(now().getTime()));
    }
  } catch (e) {
    d.log?.(`the closing snapshot's outcome could not be stored: ${e instanceof Error ? e.message : String(e)}`);
  }
  return result;

  /** Writes what the pass may keep. */
  function write(): void {
    const fresh: [string, OfPrice[]][] = [];
    const empty: string[] = [];
    let compared = 0, stale = 0;
    for (const [code, price] of tables) {
      if (price.length === 0) {
        empty.push(code);
        continue;
      }
      const earlier = previousTable(d.of, code, d.date);
      if (earlier !== null) {
        compared++;
        if (sameTable(price, earlier)) {
          stale++;
          continue;
        }
      }
      fresh.push([code, price]);
    }
    if (compared > 0 && stale === compared) {
      d.log?.(`the closing snapshot of ${d.date} found every table the same as the session before; nothing stored`);
      return;
    }
    /** True when written, false when what is stored stands, null when it failed. */
    const store = (code: string, state: 'snapshot' | 'none', price: OfPrice[]): boolean | null => {
      try {
        d.flush?.(code);
        const wrote = storeStreamSession(d.of, { code, date: d.date, state, price });
        settled.add(code);
        return wrote;
      } catch (e) {
        d.log?.(`the closing snapshot of ${code} could not be stored: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    };
    for (const [code, price] of fresh) {
      if (store(code, 'snapshot', price) === true) result.stored++;
    }
    if (result.stored === 0) return;
    for (const code of empty) {
      if (store(code, 'none', []) === true) result.none++;
    }
  }
}

/**
 * Whether the closing snapshot is wanted: the developer switch is on (`enabled`), order flow comes from the add-on, and order flow
 * is not off (R17: an explicit `off` collects nothing).
 */
export function snapshotWanted(db: Db, enabled: boolean): boolean {
  return enabled && readOrderflowSource(db) === 'artharaAddon' && readOrderflowSettings(db).mode !== 'off';
}

/** WIB midnight of the WIB day of `now`, in epoch milliseconds. */
function wibMidnight(now: Date): number {
  const date = wibDayKey(now.getTime());
  return Date.UTC(Math.floor(date / 10000), Math.floor(date / 100) % 100 - 1, date % 100) - WIB_OFFSET_MS;
}

/**
 * The passes of the WIB day of `now`: 15:45 and 16:20 WIB, Monday to Friday. Holidays are not modelled, as in `idxSessionOpen`:
 * the market's sessions (`readySessions`, the Invezgo plan's check) learn of a day only from the evening sync, after the passes.
 */
export function snapshotSchedule(now: Date): { at: Date; pass: SnapshotPass }[] {
  const weekday = wibClock(now).weekday;
  if (weekday < 1 || weekday > 5) return [];
  const midnight = wibMidnight(now);
  return PASSES.map(p => ({ at: new Date(midnight + p.minutes * 60_000), pass: p.pass }));
}

export type SnapshotScheduler = {
  /** Plans the next pass, or runs it when due. Safe to call at any time: it never schedules twice. */
  plan(): void;
  /** Clears the timer; a pass in flight ends at its next batch. */
  stop(): void;
};

/**
 * Runs the day's passes. A pass runs only while `wanted` (order flow comes from the add-on) and `ready` (it serves and its stream
 * runs); a pass that is due but cannot run is looked at again every minute, and is not missed for that. The provisional pass runs
 * from 15:45 to 16:20 WIB unless a pass of the day already stored. The final pass runs from 16:20 WIB until WIB midnight, once.
 * Started after 16:20 (a late start, or an app that was closed), it runs only when no pass of the day stored and the day is not
 * already missed: the one evening retry. After midnight the old day is not run: a pass on a later date could store nothing.
 * A pass that did not finish (`aborted`) is tried again 5 minutes later; one in which nothing came (`silent`) at most twice a day
 * per pass kind, after which it counts as run (a final one with nothing stored records the day missed). At the WIB day rollover a weekday whose passes were wanted
 * (order flow came from the add-on when one was due) but stored nothing is recorded missed, as when the stream never came that
 * evening. `onSettled` is called after each pass, so Settings and an open chart read again.
 */
export function createSnapshotScheduler(d: {
  of: Db;
  now: () => Date;
  setTimer: typeof setTimeout;
  clearTimer: typeof clearTimeout;
  wanted: () => boolean;
  ready: () => boolean;
  run: (pass: SnapshotPass, date: number, aborted: () => boolean) => Promise<SnapshotResult>;
  onSettled?: () => void;
  log?: (s: string) => void;
}): SnapshotScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  /**
   * The day planned: which passes have run, whether this process planned the final pass before its time, whether it is a weekday
   * with passes, whether a pass was due while order flow came from the add-on, and the earliest time a pass may be tried again.
   */
  type Day = {
    date: number; provisional: boolean; final: boolean; armed: boolean; weekday: boolean; wanted: boolean; notBefore: number;
    /** Silent tries (no `done` frame at all) of each pass kind today. */
    silent: Record<SnapshotPass, number>;
  };
  const fresh = (date: number): Day => ({
    date, provisional: false, final: false, armed: false, weekday: false, wanted: false, notBefore: 0, silent: { provisional: 0, final: 0 },
  });
  let day = fresh(0);

  /** At the rollover: a weekday whose passes were wanted and stored nothing is missed. */
  function settleDay(old: Day, today: number): void {
    if (old.date === 0 || !old.weekday || !old.wanted || !d.of.open) return;
    if (getOfStamp<unknown>(d.of, SNAPSHOT_LAST_KEY) === old.date) return;
    recordMissed(d.of, old.date, today);
  }

  function later(ms: number): void {
    timer = d.setTimer(plan, Math.max(1000, Math.min(ms, MAX_WAIT_MS)));
  }

  /** Whether a pass whose time has come still has something to do. */
  function due(pass: SnapshotPass, now: Date): boolean {
    if (!d.of.open) return false;
    const stored = getOfStamp<unknown>(d.of, SNAPSHOT_LAST_KEY) === day.date;
    if (pass === 'provisional') return wibClock(now).minutes < FINAL_MINUTES && !stored;
    if (readMissed(d.of).includes(day.date)) return false;
    return day.armed || !stored;
  }

  function start(pass: SnapshotPass, date: number): void {
    running = true;
    day[pass] = true;
    let gone = false;
    let silent = false;
    const aborted = (): boolean => {
      if (stopped || !d.ready()) gone = true;
      return gone;
    };
    d.run(pass, date, aborted).then(
      r => {
        if (r.aborted === true) gone = true;
        silent = r.silent === true;
        d.log?.(`closing snapshot (${pass}) ${date}: ${r.stored} stored, ${r.none} empty, ${r.timedOut.length} without a table${r.aborted === true ? ', not finished' : ''}${silent ? ' (nothing came)' : ''}`);
      },
      (e: unknown) => d.log?.(`closing snapshot (${pass}) ${date} failed: ${e instanceof Error ? e.message : String(e)}`),
    ).finally(() => {
      running = false;
      if (gone && day.date === date) {
        if (silent && ++day.silent[pass] > MAX_SILENT_RETRIES) {
          // A relay that stays silent is not waited on all evening: the pass counts as run, and a final one with nothing stored
          // that day misses it.
          d.log?.(`closing snapshot (${pass}) ${date}: nothing came ${day.silent[pass]} times; not tried again`);
          try {
            if (pass === 'final' && d.of.open && getOfStamp<unknown>(d.of, SNAPSHOT_LAST_KEY) !== date) recordMissed(d.of, date, wibDayKey(d.now().getTime()));
          } catch (e) {
            d.log?.(`the closing snapshot's outcome could not be stored: ${e instanceof Error ? e.message : String(e)}`);
          }
        } else {
          // A pass that did not finish (the stream went, or nothing came) runs again a little later.
          day[pass] = false;
          day.notBefore = d.now().getTime() + RETRY_MS;
        }
      }
      try {
        d.onSettled?.();
      } catch (e) {
        d.log?.(`after the closing snapshot: ${e instanceof Error ? e.message : String(e)}`);
      }
      plan();
    });
  }

  function plan(): void {
    d.clearTimer(timer);
    timer = undefined;
    if (stopped || running) return;
    try {
      const now = d.now();
      const today = wibDayKey(now.getTime());
      if (day.date !== today) {
        settleDay(day, today);
        day = fresh(today);
      }
      const passes = snapshotSchedule(now);
      day.weekday = passes.length > 0;
      for (const p of passes) {
        if (day[p.pass]) continue;
        const wait = p.at.getTime() - now.getTime();
        if (wait > 0) {
          if (p.pass === 'final') day.armed = true;
          return later(wait);
        }
        if (!due(p.pass, now)) {
          day[p.pass] = true;
          continue;
        }
        if (!d.wanted()) return later(RECHECK_MS);
        day.wanted = true;
        if (now.getTime() < day.notBefore) return later(day.notBefore - now.getTime());
        if (!d.ready()) return later(RECHECK_MS);
        return start(p.pass, today);
      }
      // The next WIB day.
      later(wibMidnight(now) + 24 * 3600_000 - now.getTime() + 1000);
    } catch (e) {
      d.log?.(`the closing snapshot could not be planned: ${e instanceof Error ? e.message : String(e)}`);
      later(RECHECK_MS);
    }
  }

  return {
    plan,
    stop() {
      stopped = true;
      d.clearTimer(timer);
      timer = undefined;
    },
  };
}
