// When the controller's 10-minute check asks Arthara whether the evening's session is out (spec §4.5, "In the evening").
import { wibClock } from '../sync-trigger';

/** Arthara publishes a session about two hours after the close; asking starts at this WIB hour. */
export const EVENING_HOUR_WIB = 17;

/**
 * Whether the 10-minute check should ask Arthara for the as-of now: a weekday at or after 17:00 WIB, a sweep mode on for either
 * dataset (`sweeping`), no run in flight, and the last finished run saw an as-of older than today's WIB date. `doneFor`: the WIB
 * date for which asking is over (the session was collected, or today is not a trading day).
 */
export function shouldAskEvening(i: { now: Date; sweeping: boolean; running: boolean; lastAsOf: number | null; doneFor: number | null }): boolean {
  if (i.running || !i.sweeping) return false;
  const wib = wibClock(i.now);
  if (wib.weekday < 1 || wib.weekday > 5 || wib.minutes < EVENING_HOUR_WIB * 60) return false;
  if (i.doneFor === wib.date) return false;
  return i.lastAsOf === null || i.lastAsOf < wib.date;
}
