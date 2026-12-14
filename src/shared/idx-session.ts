// Whether the Indonesia Stock Exchange is in its continuous session: Monday to Friday, 09:00 to 16:30 WIB (UTC+7).
// Holidays and the midday break are not modelled.

const WIB_OFFSET_MS = 25_200_000;
const OPEN_MIN = 9 * 60;
const CLOSE_MIN = 16 * 60 + 30;

export function idxSessionOpen(now: Date): boolean {
  const wib = new Date(now.getTime() + WIB_OFFSET_MS);
  const day = wib.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  return minutes >= OPEN_MIN && minutes < CLOSE_MIN;
}
