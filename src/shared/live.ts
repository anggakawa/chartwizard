// Live bars: today's provisional bars from EODHD's delayed quotes, stored until the end-of-day sync replaces them.

/** The live bars showing: their date, the newest quote time (Unix seconds) and how many stocks (the index not counted). */
export type LiveInfo = { date: number; asOf: number; count: number };

const WIB_OFFSET_S = 7 * 3600;

/** The Jakarta wall-clock time (UTC+7, no DST) of a Unix timestamp in seconds, as `HH:MM`, whatever the machine's time zone. */
export function wibHhMm(asOfSec: number): string {
  const minutes = Math.floor((((asOfSec + WIB_OFFSET_S) % 86400) + 86400) % 86400 / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** The Jakarta date and time of a Unix timestamp in seconds, as `2026-11-10 17:04 WIB`. */
export function wibDateTime(at: number): string {
  const iso = new Date((at + WIB_OFFSET_S) * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} WIB`;
}
