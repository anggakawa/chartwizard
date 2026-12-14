// Which stocks order flow is collected for, which stock-sessions are still to read, and what the daily sessions cost (spec §4.1, §4.5).
import { INDEX_CODE } from '../../shared/data-types';
import { INVEZGO_PUBLISH_MINUTES } from '../../shared/invezgo';
import { OF_CALLS, OF_FLOOR_STAMP } from '../../shared/orderflow';
import { readArtharaSettings } from '../arthara/settings';
import { artharaUniverse, newestSessions } from '../arthara/universe';
import { getOfStamp, storedCodes } from '../db/orderflow';
import type { Db } from '../db/open';
import { getSetting } from '../db/settings';
import { readExtraSource, readInvezgoSettings } from '../invezgo/settings';
import { KEYS } from '../settings-keys';
import { addDaysYmd, toYmd, weekdaysBetween } from '../sync/dates';
import { wibClock } from '../sync-trigger';
import { readOrderflowSettings, readOrderflowSource } from './settings';

/** Sessions a run looks back over: more than Invezgo serves. */
export const OF_SESSIONS_READ = 130;

/** The stored watchlist; empty when it is missing or not a list of codes. */
function watchlist(db: Db): string[] {
  try {
    const stored: unknown = JSON.parse(getSetting(db, KEYS.watchlist) ?? '[]');
    return Array.isArray(stored) ? stored.filter((c): c is string => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

function buildCollection(db: Db, limit: number): { codes: string[]; watchlist: number } {
  const universe = artharaUniverse(db, readArtharaSettings(db).liquidMin).codes;
  const known = new Set(universe);
  const codes: string[] = [];
  const seen = new Set<string>();
  for (const code of watchlist(db)) {
    if (code === INDEX_CODE || !known.has(code) || seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  const watched = codes.length;
  let liquid = 0;
  for (const code of universe) {
    if (liquid >= limit) break;
    liquid++;
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  return { codes, watchlist: watched };
}

/**
 * The collection: the watchlist's IDX stocks, then the most traded stocks up to the liquid count, each stock once. `codes` is in
 * the order a run reads them: the watchlist first, then by traded value. Only stocks with a bar in the newest 20 sessions are in
 * it, so the index, a foreign code and a stock that stopped trading are not.
 */
export function collection(db: Db): { codes: string[]; watchlist: number } {
  return buildCollection(db, readOrderflowSettings(db).liquidCount);
}

/**
 * Every active IDX stock for the Arthara add-on's closing snapshot: the watchlist's IDX stocks first, then every remaining stock
 * in the active IDX universe by traded value, each stock once.
 */
export function snapshotCollection(db: Db): { codes: string[]; watchlist: number } {
  return buildCollection(db, Number.POSITIVE_INFINITY);
}

/** The sessions order flow may be asked for, oldest first: the market's, without today's before Invezgo publishes it (18:30 WIB). */
export function readySessions(db: Db, now: Date): number[] {
  const wib = wibClock(now);
  return newestSessions(db, OF_SESSIONS_READ).filter((s) => s < wib.date || (s === wib.date && wib.minutes >= INVEZGO_PUBLISH_MINUTES));
}

/** The newest session Invezgo no longer serves; null while none was found. */
export const floorOf = (of: Db): number | null => getOfStamp<number>(of, OF_FLOOR_STAMP);

/**
 * What a run would still read now: the stocks of the collection without the newest session stored, and the stock-sessions of
 * history (older than the newest, newer than the floor) not stored. A stock that did not trade a session is counted until a run
 * stores it as such, which costs no request.
 */
export function orderflowMissing(db: Db, of: Db, now: Date): { newest: number; history: number; session: number | null } {
  const { codes } = collection(db);
  const sessions = readySessions(db, now);
  const newest = sessions.at(-1);
  if (newest === undefined || codes.length === 0) return { newest: 0, history: 0, session: null };
  const floor = floorOf(of) ?? 0;
  const lacking = (date: number): number => {
    const have = storedCodes(of, date, { upgradable: true });
    return codes.reduce((n, code) => (have.has(code) ? n : n + 1), 0);
  };
  let history = 0;
  for (const date of sessions) if (date < newest && date > floor) history += lacking(date);
  return { newest: lacking(newest), history, session: newest };
}

/** The WIB date of Invezgo's `expire`, which is WIB wall-clock with a literal `Z`: read as written. Null when it is not a date. */
export function resetDate(resetsAt: string): number | null {
  const d = toYmd(resetsAt.slice(0, 10));
  return Number.isNaN(d) ? null : d;
}

/**
 * Requests the daily sessions still cost before the quota resets: what a fill of history must leave unspent beside the reserve.
 * A day costs the collection's three reads a stock while order flow is on, plus two reads a broker while Invezgo is the
 * extra-data source and collects. The days are the weekdays after today up to the reset, plus today while its session is still
 * to come (a weekday before 18:30 WIB).
 */
export function dailyNeed(db: Db, brokers: number, now: Date, resetsAt: string): number {
  const perDay = (readOrderflowSettings(db).mode === 'off' || readOrderflowSource(db) !== 'invezgo' ? 0 : collection(db).codes.length * OF_CALLS)
    + (readExtraSource(db) === 'invezgo' && readInvezgoSettings(db).mode !== 'off' ? 2 * brokers : 0);
  const wib = wibClock(now);
  const reset = resetDate(resetsAt);
  const after = reset === null || reset <= wib.date ? 0 : weekdaysBetween(wib.date, addDaysYmd(reset, 1)).length;
  const today = wib.weekday >= 1 && wib.weekday <= 5 && wib.minutes < INVEZGO_PUBLISH_MINUTES ? 1 : 0;
  return perDay * (after + today);
}
