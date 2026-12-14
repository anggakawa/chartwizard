import type { Bar, Timeframe } from '../shared/types';
import { assertAscending } from './util/bars';

// yyyymmdd of the Monday that starts the ISO week containing `t` (zero-allocation civil calendar arithmetic).
export function weekKey(t: number): number {
  const y0 = Math.floor(t / 10000);
  const m0 = Math.floor(t / 100) % 100;
  const d0 = t % 100;
  // Howard Hinnant's days_from_civil (days since 1970-01-01, Thursday).
  const y = y0 - (m0 <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m0 + (m0 > 2 ? -3 : 9)) + 2) / 5) + d0 - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  // 1970-01-01 was Thursday (dow = 3 when Monday = 0).
  const dow = (((days + 3) % 7) + 7) % 7;
  // civil_from_days(days - dow).
  const z = days - dow + 719468;
  const e2 = Math.floor(z / 146097);
  const doe2 = z - e2 * 146097;
  const yoe2 = Math.floor((doe2 - Math.floor(doe2 / 1460) + Math.floor(doe2 / 36524) - Math.floor(doe2 / 146096)) / 365);
  const doy2 = doe2 - (365 * yoe2 + Math.floor(yoe2 / 4) - Math.floor(yoe2 / 100));
  const mp = Math.floor((5 * doy2 + 2) / 153);
  const d = doy2 - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const yr = yoe2 + e2 * 400 + (m <= 2 ? 1 : 0);
  return yr * 10000 + m * 100 + d;
}

const monthKey = (t: number): number => Math.floor(t / 100);

/**
 * Folds daily bars into weekly (ISO week, Monday to Sunday) or monthly (calendar month) bars.
 * Each output bar keeps the `t` and `o` of its first day and the `c` of its last, so a partial
 * current period and a holiday-shortened week each become a bar of their own.
 */
export function aggregate(bars: Bar[], tf: Timeframe): Bar[] {
  assertAscending(bars);
  if (tf === 'D') return bars.slice();
  const keyOf = tf === 'W' ? weekKey : monthKey;
  const out: Bar[] = [];
  let key = NaN;
  for (const b of bars) {
    const k = keyOf(b.t);
    const cur = out[out.length - 1];
    if (cur !== undefined && k === key) {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
      cur.v += b.v;
    } else {
      out.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
      key = k;
    }
  }
  return out;
}
