// A bar's time key is either a day, yyyymmdd, or an intraday minute, yyyymmddHHMM, read on the exchange's wall clock
// (WIB for the app). All maths uses UTC getters, never the machine's zone.

const MINUTE_KEY_MIN = 1e11;   // a day key has 8 digits, a minute key 12

export const isMinuteKey = (t: number): boolean => t >= MINUTE_KEY_MIN;

export const dayOf = (t: number): number => (isMinuteKey(t) ? Math.floor(t / 10000) : t);

/**
 * The later of two keys, a day key and a minute key compared by their day. On the same day the minute key wins: it says when,
 * while the day key only says which day.
 */
export function laterKey(a: number, b: number): number {
  const byDay = dayOf(a) - dayOf(b);
  if (byDay !== 0) return byDay > 0 ? a : b;
  return Math.max(a, b);
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** The minute key of a Unix timestamp on a wall clock `offsetSec` ahead of UTC. */
export function minuteKey(unixSec: number, offsetSec: number): number {
  const d = new Date((unixSec + offsetSec) * 1000);
  return d.getUTCFullYear() * 1e8 + (d.getUTCMonth() + 1) * 1e6 + d.getUTCDate() * 1e4 + d.getUTCHours() * 100 + d.getUTCMinutes();
}

/** Unix seconds of the key's wall clock read as UTC; a day key is its midnight. */
export function wallSeconds(t: number): number {
  const day = dayOf(t);
  const hhmm = isMinuteKey(t) ? t % 10000 : 0;
  const ms = Date.UTC(Math.floor(day / 10000), Math.floor((day % 10000) / 100) - 1, day % 100, Math.floor(hhmm / 100), hhmm % 100);
  return ms / 1000;
}

/** What the chart library takes as a bar's time: a business day for a day key, wall-clock seconds for a minute key. */
export function chartTime(t: number): string | number {
  if (isMinuteKey(t)) return wallSeconds(t);
  return `${pad(Math.floor(t / 10000), 4)}-${pad(Math.floor((t % 10000) / 100))}-${pad(t % 100)}`;
}

export function barLabel(t: number): string {
  const day = chartTime(dayOf(t));
  if (!isMinuteKey(t)) return day as string;
  const hhmm = t % 10000;
  return `${day} ${pad(Math.floor(hhmm / 100))}:${pad(hhmm % 100)}`;
}
