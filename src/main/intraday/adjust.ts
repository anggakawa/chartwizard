import { dayOf } from '../../shared/bar-time';
import type { Bar } from '../../shared/types';
import type { DayFactor } from '../db/bars';

/**
 * Intraday prices come unadjusted; this scales them onto the adjusted basis of the stored daily bars. A bar takes the factor
 * of its own day, or of the next stored day when its day has none, and 1 after the last stored day. Returns new bars; volume
 * is unchanged.
 */
export function adjustIntraday(bars: readonly Bar[], factors: readonly DayFactor[]): Bar[] {
  if (factors.length === 0) return bars.map((b) => ({ ...b }));
  let i = 0;
  return bars.map((b) => {
    const day = dayOf(b.t);
    // Bars are ascending, so the cursor only moves forward; a rewind covers an unsorted input.
    while (i > 0 && factors[i - 1].date >= day) i--;
    while (i < factors.length && factors[i].date < day) i++;
    const f = i < factors.length ? factors[i].factor : 1;
    return { t: b.t, o: b.o * f, h: b.h * f, l: b.l * f, c: b.c * f, v: b.v };
  });
}
