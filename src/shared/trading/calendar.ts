// IDX trading calendar and session clock. Pure, deterministic, WIB (UTC+7).
// Dates are integer keys in yyyymmdd form (e.g. 20260817 = 17 Aug 2026).
import type { TradingSessionKind } from './types';
import {
  IDX_HOLIDAY_SET,
  IDX_HOLIDAYS_META,
  IDX_SESSION_RULES,
  type IdxSessionRule,
  type IdxSessionWindow,
} from './rules/idx';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // UTC+7, no daylight saving.
const DAY_MS = 24 * 60 * 60 * 1000;

/** Convert a yyyymmdd key to UTC midnight milliseconds, validating that the calendar date exists. */
function dateKeyToUtcMs(key: number): number {
  if (!Number.isInteger(key) || key < 19000101 || key > 99991231) {
    throw new RangeError(`Invalid yyyymmdd date key: ${String(key)}`);
  }
  const year = Math.floor(key / 10000);
  const month = Math.floor((key % 10000) / 100);
  const day = key % 100;
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    throw new RangeError(`Invalid yyyymmdd date key: ${key}`);
  }
  return ms;
}

function utcMsToDateKey(ms: number): number {
  const dt = new Date(ms);
  return dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate();
}

/** Add calendar days (not trading days) to a yyyymmdd key. */
function addCalendarDays(date: number, days: number): number {
  return utcMsToDateKey(dateKeyToUtcMs(date) + days * DAY_MS);
}

/** ISO weekday of a yyyymmdd key: 0 = Sunday ... 6 = Saturday. */
function weekdayOf(date: number): number {
  return new Date(dateKeyToUtcMs(date)).getUTCDay();
}

/**
 * True when the date is a weekday (Mon-Fri) that is not in the IDX holiday set.
 * Holiday data covers 2025 and 2026 only; weekdays in other years (including 2027) are
 * treated as trading days until verified holiday data is added.
 */
export function isIdxTradingDay(date: number): boolean {
  const day = weekdayOf(date);
  if (day === 0 || day === 6) return false;
  return !IDX_HOLIDAY_SET.has(date);
}

/**
 * Advance `n` trading days from `date` (n >= 0).
 * - n = 0 returns the first trading day on or after `date`.
 * - n > 0 strictly advances: each step moves to the next trading day, skipping weekends/holidays.
 * Negative `n` steps backwards symmetrically (not used by settlement, provided for symmetry).
 */
export function addIdxTradingDays(date: number, n: number): number {
  if (!Number.isFinite(n)) throw new RangeError(`Invalid trading-day count: ${String(n)}`);
  const steps = Math.trunc(n);

  let cursor = date;
  dateKeyToUtcMs(cursor); // validate early so bad input never loops forever

  if (steps === 0) {
    while (!isIdxTradingDay(cursor)) cursor = addCalendarDays(cursor, 1);
    return cursor;
  }

  const direction = steps > 0 ? 1 : -1;
  let remaining = Math.abs(steps);
  while (remaining > 0) {
    cursor = addCalendarDays(cursor, direction);
    if (isIdxTradingDay(cursor)) remaining -= 1;
  }
  return cursor;
}

/**
 * The n-th IDX trading day forward from `date` (default 1).
 * n = 0 returns the first trading day on or after `date`.
 */
export function nextIdxTradingDay(date: number, n = 1): number {
  return addIdxTradingDays(date, n);
}

/**
 * Settlement date for a trade on `tradeDate`: `days` trading days later (default T+2).
 * A trade on Friday 2026-08-14 settles Wednesday 2026-08-19 because Monday 2026-08-17
 * is Independence Day and Tuesday 2026-08-18 is T+1.
 */
export function idxSettlementDate(tradeDate: number, days = 2): number {
  return addIdxTradingDays(tradeDate, days);
}

/** Select the session rule in force on `date`; falls back to the earliest known rule. */
function sessionRuleFor(date: number): IdxSessionRule {
  let selected: IdxSessionRule | undefined;
  for (const rule of IDX_SESSION_RULES) {
    if (rule.effectiveFrom <= date) selected = rule;
    else break;
  }
  const first = IDX_SESSION_RULES[0];
  if (!first) throw new Error('No IDX session rules defined');
  return selected ?? first;
}

function sessionFromWindows(windows: readonly IdxSessionWindow[], minuteOfDay: number): TradingSessionKind {
  for (const window of windows) {
    if (minuteOfDay >= window.startMinute && minuteOfDay < window.endMinute) return window.session;
  }
  return 'closed';
}

/**
 * Session at a WIB minute of day (0..1439) on a yyyymmdd date.
 * Ranges are half-open [start, end): 09:00 is session-1, 12:00 is closed, 13:30 is session-2.
 * Weekends and IDX holidays are always 'closed'.
 */
export function sessionAt(date: number, minuteOfDay: number): TradingSessionKind {
  if (!isIdxTradingDay(date)) return 'closed';
  if (!Number.isFinite(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= 1440) return 'closed';
  const minute = Math.floor(minuteOfDay);
  const day = weekdayOf(date);
  const rule = sessionRuleFor(date);
  if (day === 5) return sessionFromWindows(rule.friday, minute);
  // Monday-Thursday (weekends were filtered out above).
  return sessionFromWindows(rule.monThu, minute);
}

/** True only during continuous trading: session-1 or session-2 (not pre-open/pre-closing/post-trading). */
export function isIdxContinuousSession(date: number, minuteOfDay: number): boolean {
  const session = sessionAt(date, minuteOfDay);
  return session === 'session-1' || session === 'session-2';
}

/** WIB calendar date (yyyymmdd) of an epoch timestamp in milliseconds. */
export function idxDateOfEpochMs(epochMs: number): number {
  if (!Number.isFinite(epochMs)) throw new RangeError(`Invalid epoch timestamp: ${String(epochMs)}`);
  const wib = new Date(epochMs + WIB_OFFSET_MS);
  return wib.getUTCFullYear() * 10000 + (wib.getUTCMonth() + 1) * 100 + wib.getUTCDate();
}

/** WIB date, WIB minute of day (0..1439) and session for an epoch timestamp in milliseconds. */
export function idxSessionAtEpochMs(epochMs: number): {
  date: number;
  minuteOfDay: number;
  session: TradingSessionKind;
} {
  if (!Number.isFinite(epochMs)) throw new RangeError(`Invalid epoch timestamp: ${String(epochMs)}`);
  const wib = new Date(epochMs + WIB_OFFSET_MS);
  const date = wib.getUTCFullYear() * 10000 + (wib.getUTCMonth() + 1) * 100 + wib.getUTCDate();
  const minuteOfDay = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  return { date, minuteOfDay, session: sessionAt(date, minuteOfDay) };
}

/** Source URL for the IDX holiday data used by this calendar. */
export function idxHolidaySource(): string {
  return IDX_HOLIDAYS_META.source;
}
