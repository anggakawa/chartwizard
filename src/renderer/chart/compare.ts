// Symbol comparison overlay helpers: aligns comparison bars onto the base chart's exact timeline so logical bar indexes
// never shift, converts to Lightweight Charts points via the shared barTimes cache, and suggests quick benchmarks.
import type { Time } from 'lightweight-charts';
import type { Bar } from '../../engine/index';
import { INDEX_CODE } from '../../shared/data-types';
import type { TickerItem } from '../../shared/ipc';
import { marketOf } from '../../shared/markets';
import { barTimes } from './series-data';

export const COMPARE_COLORS: readonly string[] = ['#ff9800', '#e91e63', '#00bcd4', '#ab47bc'];
export const MAX_COMPARE = 4;

export type CompareBarSeries = {
  code: string;
  name: string;
  color: string;
  bars: readonly Bar[];
  loading?: boolean;
  error?: string | null;
};

export type AlignedCompare = {
  code: string;
  name: string;
  color: string;
  values: number[];
  loading?: boolean;
  error?: string | null;
};

export function compareColor(index: number): string {
  return COMPARE_COLORS[index % COMPARE_COLORS.length];
}

/**
 * Aligns `compBars` closes onto `baseBars` timestamps using an O(N + M) two-pointer merge.
 * Returns `NaN` before the comparison's first bar; carries forward the most recent close on or before each base bar
 * so cross-market holidays never leave gaps or inject extra timestamps into the base chart's time scale.
 */
export function alignCompareValues(baseBars: readonly Bar[], compBars: readonly Bar[]): number[] {
  const n = baseBars.length;
  const out = new Array<number>(n).fill(NaN);
  if (n === 0 || compBars.length === 0) return out;
  let j = 0;
  let lastClose = NaN;
  for (let i = 0; i < n; i++) {
    const t = baseBars[i].t;
    while (j < compBars.length && compBars[j].t <= t) {
      lastClose = compBars[j].c;
      j++;
    }
    out[i] = lastClose;
  }
  return out;
}

/** Converts aligned close values into Lightweight Charts line points (whitespace where NaN). */
export function toComparePoints(baseBars: readonly Bar[], values: readonly number[]): ({ time: Time; value: number } | { time: Time })[] {
  const times = barTimes(baseBars);
  const out = new Array<{ time: Time; value: number } | { time: Time }>(baseBars.length);
  for (let i = 0; i < baseBars.length; i++) {
    const time = times[i], value = values[i];
    out[i] = Number.isFinite(value) ? { time, value } : { time };
  }
  return out;
}

const BENCHMARKS_BY_MARKET: Record<string, readonly string[]> = {
  IDX: [INDEX_CODE, 'BBCA', 'BBRI', 'BMRI', 'TLKM', 'ASII'],
  US: ['SPY.US', 'QQQ.US', 'AAPL.US', 'MSFT.US', 'NVDA.US', INDEX_CODE],
  CC: ['BTC-USD.CC', 'ETH-USD.CC', 'SOL-USD.CC', INDEX_CODE],
};

/** Quick-add benchmark and peer suggestions for `activeCode`, excluding already-added symbols. */
export function compareBenchmarks(
  activeCode: string,
  tickers: readonly TickerItem[],
  activeCompare: readonly string[],
  limit = 5,
): TickerItem[] {
  const skip = new Set([activeCode.toUpperCase(), ...activeCompare.map(c => c.toUpperCase())]);
  const byCode = new Map(tickers.map(t => [t.code.toUpperCase(), t]));
  const preferred = BENCHMARKS_BY_MARKET[marketOf(activeCode)] ?? BENCHMARKS_BY_MARKET.IDX;
  const out: TickerItem[] = [];
  for (const code of preferred) {
    const up = code.toUpperCase();
    if (skip.has(up)) continue;
    const item = byCode.get(up);
    if (item) {
      out.push(item);
      skip.add(up);
      if (out.length >= limit) return out;
    }
  }
  for (const t of tickers) {
    const up = t.code.toUpperCase();
    if (skip.has(up)) continue;
    out.push(t);
    skip.add(up);
    if (out.length >= limit) break;
  }
  return out;
}
