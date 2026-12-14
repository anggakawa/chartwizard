import type { ForeignMarket } from '../../shared/markets';
import { addDaysYmd, toYmd } from '../sync/dates';

/** Minutes after New York midnight at which a US trading day's bar counts as final (regular close at 16:00 plus a 30-minute margin). */
export const US_CLOSE_MINUTES = 16 * 60 + 30;

const NEW_YORK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface NewYorkClock {
  /** The New York calendar date, `yyyymmdd`. */
  ymd: number;
  /** 0 for Sunday through 6 for Saturday. */
  weekday: number;
  /** Minutes since New York midnight. */
  minutes: number;
}

/** The New York wall-clock date, weekday and time of an instant; daylight saving comes from the zone database. */
function newYorkClock(at: Date): NewYorkClock {
  const parts = Object.fromEntries(NEW_YORK.formatToParts(at).map((part) => [part.type, part.value]));
  return {
    ymd: Number(parts.year) * 10000 + Number(parts.month) * 100 + Number(parts.day),
    weekday: WEEKDAYS.indexOf(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** The UTC calendar date of an instant. */
function utcDate(at: Date): number {
  return toYmd(at.toISOString().slice(0, 10));
}

/** Days back from a New York date to the previous weekday (US holidays are not modelled). */
function daysToPreviousWeekday(weekday: number): number {
  return weekday === 1 ? 3 : weekday === 0 ? 2 : 1;
}

/** The date of the last completed session: crypto trades daily, so yesterday (UTC); a US stock's is today once `US_CLOSE_MINUTES` has passed on a weekday, else the previous weekday (New York). */
export function lastSessionDate(market: ForeignMarket, now: Date): number {
  if (market === 'CC') return addDaysYmd(utcDate(now), -1);
  const ny = newYorkClock(now);
  const weekday = ny.weekday >= 1 && ny.weekday <= 5;
  return weekday && ny.minutes >= US_CLOSE_MINUTES ? ny.ymd : addDaysYmd(ny.ymd, -daysToPreviousWeekday(ny.weekday));
}

/** The date whose bar may still be forming: crypto's is always today (UTC); a US stock's is today's New York date on a weekday before `US_CLOSE_MINUTES`, else `null`. Rows with this date are provisional. */
export function marketProvisionalDate(market: ForeignMarket, now: Date): number | null {
  if (market === 'CC') return utcDate(now);
  const ny = newYorkClock(now);
  const weekday = ny.weekday >= 1 && ny.weekday <= 5;
  return weekday && ny.minutes < US_CLOSE_MINUTES ? ny.ymd : null;
}
