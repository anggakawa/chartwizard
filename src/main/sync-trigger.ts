import { CLOSE_HOUR_WIB } from './sync/config';
import { wibDate } from './sync/dates';

export const DEFAULT_AUTO_SYNC_TIME = '17:00';
/** How often the controller asks `shouldAutoSync` while the app is open. */
export const AUTO_SYNC_CHECK_MS = 600_000;
/** Minimum gap between two counted auto-syncs while the day's date is still missing. */
export const AUTO_SYNC_RETRY_MS = 3_600_000;

const WIB_OFFSET_MS = 7 * 3_600_000;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight of a 24-hour `HH:MM`, or `null` for anything else. */
export function parseHhMm(s: string): number | null {
  const m = HH_MM.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** The Jakarta wall clock (UTC+7, no DST) of an instant, computed from UTC so the machine time zone is irrelevant. */
export function wibClock(now: Date): { date: number; weekday: number /* 0 = Sunday */; minutes: number } {
  const wib = new Date(now.getTime() + WIB_OFFSET_MS);
  return { date: wibDate(now), weekday: wib.getUTCDay(), minutes: wib.getUTCHours() * 60 + wib.getUTCMinutes() };
}

export type AutoSyncInput = {
  now: Date;
  autoTime: string | null;
  latestDate: number | null;
  /** When the last counted auto-sync started; a network error does not count. */
  lastAutoAt: Date | null;
  lastRunStatus: string | null;
  hasToken: boolean;
  syncing: boolean;
};

/**
 * Whether the controller should start an automatic sync now: a weekday, at or after the auto-sync time (never before the
 * close, because Plan 2 drops today's bar until then), while today's WIB date is not stored yet, at most once an hour,
 * and never after a 401/403 until a manual sync.
 */
export function shouldAutoSync(i: AutoSyncInput): boolean {
  if (!i.hasToken || i.syncing || i.lastRunStatus === 'auth_error') return false;
  const wib = wibClock(i.now);
  if (wib.weekday < 1 || wib.weekday > 5) return false;
  if (wib.minutes < Math.max(parseHhMm(i.autoTime ?? '') ?? 0, CLOSE_HOUR_WIB * 60)) return false;
  if (i.latestDate !== null && i.latestDate >= wib.date) return false;
  return i.lastAutoAt === null || i.now.getTime() - i.lastAutoAt.getTime() >= AUTO_SYNC_RETRY_MS;
}
