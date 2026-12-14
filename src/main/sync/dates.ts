import { CLOSE_HOUR_WIB } from './config';

const WIB_OFFSET_MS = 7 * 3_600_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `'2026-10-12'` becomes `20261012`; anything that is not `YYYY-MM-DD` becomes `NaN`. */
export function toYmd(iso: string): number {
  return ISO_DATE.test(iso) ? Number(iso.replaceAll('-', '')) : Number.NaN;
}

export function fromYmd(ymd: number): string {
  const year = Math.floor(ymd / 10000);
  const month = Math.floor(ymd / 100) % 100;
  const day = ymd % 100;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The `yyyymmdd` integer of a Date's UTC fields. */
function utcYmd(at: Date): number {
  return at.getUTCFullYear() * 10000 + (at.getUTCMonth() + 1) * 100 + at.getUTCDate();
}

/** UTC midnight of the date `days` after a `yyyymmdd` date (`days` may be negative). */
function utcMidnight(ymd: number, days = 0): Date {
  return new Date(Date.UTC(Math.floor(ymd / 10000), (Math.floor(ymd / 100) % 100) - 1, (ymd % 100) + days));
}

/** Calendar-day arithmetic on a `yyyymmdd` integer (`days` may be negative). */
export function addDaysYmd(ymd: number, days: number): number {
  return utcYmd(utcMidnight(ymd, days));
}

/** The Monday-to-Friday dates strictly between two `yyyymmdd` dates, ascending. */
export function weekdaysBetween(after: number, before: number): number[] {
  const days: number[] = [];
  for (let ymd = addDaysYmd(after, 1); ymd < before; ymd = addDaysYmd(ymd, 1)) {
    const weekday = utcMidnight(ymd).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.push(ymd);
  }
  return days;
}

/** The instant shifted so that its UTC fields read as WIB (UTC+7) wall-clock time. */
function wibClock(at: Date): Date {
  return new Date(at.getTime() + WIB_OFFSET_MS);
}

/** The WIB (UTC+7) calendar date of an instant. */
export function wibDate(at: Date): number {
  return utcYmd(wibClock(at));
}

/** Today's WIB date while the session may still be open (before `CLOSE_HOUR_WIB`), else `null`. Rows with this date are provisional. */
export function provisionalDate(at: Date): number | null {
  const wib = wibClock(at);
  return wib.getUTCHours() < CLOSE_HOUR_WIB ? utcYmd(wib) : null;
}
