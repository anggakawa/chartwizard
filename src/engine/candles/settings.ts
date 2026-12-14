// Candle measures and TA-Lib's CandleSetting average, ported from TA-Lib 0.4.0 (src/ta_func/ta_utility.h,
// TA_REALBODY … TA_CANDLEAVERAGE). Unlike TA-Lib's running add/subtract totals, each average is an exact
// sum over its window (Deviation 2), so it is 0 on flat stretches and never depends on bars before the window.
import type { Bar } from '../../shared/types';
import type { CandleSetting } from '../config';

export const realBody = (b: Bar): number => Math.abs(b.c - b.o);
export const upperShadow = (b: Bar): number => b.h - (b.c >= b.o ? b.c : b.o);
export const lowerShadow = (b: Bar): number => (b.c >= b.o ? b.o : b.c) - b.l;
export const hlRange = (b: Bar): number => b.h - b.l;
export const color = (b: Bar): 1 | -1 => (b.c >= b.o ? 1 : -1);

const MEASURE: Record<CandleSetting['range'], (b: Bar) => number> = {
  realBody,
  highLow: hlRange,
  shadows: b => upperShadow(b) + lowerShadow(b),
};

type BarsCache = {
  len: number;
  measures: Partial<Record<CandleSetting['range'], Float64Array>>;
  sums: Record<CandleSetting['range'], Map<number, Float64Array>>;
  scaled: Map<CandleSetting, Float64Array>;
};
const CACHE = new WeakMap<Bar[], BarsCache>();

function getBarsCache(bars: Bar[]): BarsCache {
  let c = CACHE.get(bars);
  if (!c || c.len !== bars.length) {
    c = {
      len: bars.length,
      measures: {},
      sums: { realBody: new Map(), highLow: new Map(), shadows: new Map() },
      scaled: new Map(),
    };
    CACHE.set(bars, c);
  }
  return c;
}

function getMeasure(bars: Bar[], cache: BarsCache, range: CandleSetting['range']): Float64Array {
  let m = cache.measures[range];
  if (!m) {
    const n = bars.length;
    m = new Float64Array(n);
    const fn = MEASURE[range];
    for (let i = 0; i < n; i++) m[i] = fn(bars[i]);
    cache.measures[range] = m;
  }
  return m;
}

/** sums[idx] = Σ measure(bars[k]) for k in [idx − period, idx − 1], added in ascending k; NaN for idx < period. */
function windowSums(bars: Bar[], cache: BarsCache, range: CandleSetting['range'], period: number): Float64Array {
  let sums = cache.sums[range].get(period);
  if (!sums) {
    const m = getMeasure(bars, cache, range);
    const n = bars.length;
    sums = new Float64Array(n).fill(NaN);
    for (let idx = period; idx < n; idx++) {
      let s = 0;
      for (let k = idx - period; k < idx; k++) s += m[k];
      sums[idx] = s;
    }
    cache.sums[range].set(period, sums);
  }
  return sums;
}

/**
 * TA_CANDLEAVERAGE: factor × (period > 0 ? mean measure over bars [idx − period, idx − 1] : measure of bar idx),
 * halved for 'shadows'. NaN when idx − period < 0 or idx is past the last bar.
 */
export function candleAvg(bars: Bar[], s: CandleSetting, idx: number): number {
  if (idx - s.period < 0 || idx >= bars.length) return NaN;
  const cache = getBarsCache(bars);
  let table = cache.scaled.get(s);
  if (!table) {
    const n = bars.length;
    const mult = s.factor / (s.range === 'shadows' ? 2 : 1);
    if (s.period > 0) {
      const sums = windowSums(bars, cache, s.range, s.period);
      table = new Float64Array(n).fill(NaN);
      const invP = 1 / s.period;
      for (let i = s.period; i < n; i++) table[i] = mult * (sums[i] * invP);
    } else {
      const m = getMeasure(bars, cache, s.range);
      table = new Float64Array(n);
      for (let i = 0; i < n; i++) table[i] = mult * m[i];
    }
    cache.scaled.set(s, table);
  }
  return table[idx];
}
