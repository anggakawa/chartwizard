// Automatic recent trend analysis shared by chart indicators, the Scanner, and the Screener. Pure.
import { atr, zigzag } from '../engine/index';
import type { Bar } from './types';

/** Linear regression trend channel direction over the recent lookback window. */
export type TrendDir = 'up' | 'down' | 'flat';
export const TREND_DIRS: readonly TrendDir[] = ['up', 'flat', 'down'];

/** Structural classification of the recent swing-high / swing-low auto trendlines. */
export type TrendStructure = 'Uptrend channel' | 'Downtrend channel' | 'Converging' | 'Broadening' | 'Range';
export const TREND_STRUCTURES: readonly TrendStructure[] = [
  'Uptrend channel', 'Downtrend channel', 'Converging', 'Broadening', 'Range',
];

/** Position of the latest close inside the 60-day Auto Trend Channel (`lower` ≤ 30%, `mid`, `upper` ≥ 70%). */
export type ChannelZone = 'lower' | 'mid' | 'upper';
export const CHANNEL_ZONES: readonly ChannelZone[] = ['lower', 'mid', 'upper'];

/** Classifies a normalized 0..1 channel position into lower, mid, or upper band. */
export function channelZoneOf(pos: number): ChannelZone {
  return pos <= 0.3 ? 'lower' : pos >= 0.7 ? 'upper' : 'mid';
}

/** Per-stock trend summary attached to Scanner rows (computed from the stock's recent adjusted daily bars). */
export type ScannerTrend = {
  dir: TrendDir;
  /** Linear-regression channel slope over the lookback window, as a percentage change from start to end. */
  pct: number;
  /** Coefficient of determination (0..1) measuring how cleanly closes follow the regression trendline. */
  r2: number;
  /** Structural classification of the recent upper/lower swing-pivot trendlines. */
  structure: TrendStructure;
  /** Normalized 0..1 position of the latest close between the channel's lower rail (0) and upper rail (1). */
  pos?: number;
  /** Coarse zone of the latest close inside the 60-day channel. */
  zone?: ChannelZone;
};

export type TrendSwing = { idx: number; price: number };

/** Default parameters shared by the chart's Auto Trend Channel / Auto Trendlines and the Scanner / Screener. */
export const AUTO_CHANNEL_LOOKBACK = 60;
export const AUTO_CHANNEL_MULT = 2;
export const AUTO_TRENDLINE_LOOKBACK = 100;
export const AUTO_TRENDLINE_DEV = 2;
/** Minimum bars required before reporting a stock-level trend summary in the Scanner or Screener. */
export const MIN_TREND_BARS = 15;

/** The ATR length the zigzag swing finder measures its deviation in. */
const ZIGZAG_ATR = 10;

/** Lightweight linear-regression summary over the last `lookback` closes; null when fewer than `MIN_TREND_BARS` exist. */
export function channelSummaryFromCloses(
  closes: readonly number[],
  lookback: number = AUTO_CHANNEL_LOOKBACK,
): { dir: TrendDir; pct: number; r2: number } | null {
  const n = closes.length;
  if (n < MIN_TREND_BARS) return null;
  const len = Math.min(n, Math.max(2, Math.round(lookback)));
  const start = n - len;
  const meanX = (len - 1) / 2;
  let sumY = 0;
  for (let k = 0; k < len; k++) sumY += closes[start + k];
  const meanY = sumY / len;
  let sxx = 0, sxy = 0, syy = 0;
  for (let k = 0; k < len; k++) {
    const dx = k - meanX;
    const dy = closes[start + k] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  const r2 = syy > 0 && sxx > 0 ? Math.min(1, Math.max(0, (sxy * sxy) / (sxx * syy))) : 0;
  const firstY = intercept, lastY = intercept + slope * (len - 1);
  const pct = firstY > 0 ? ((lastY - firstY) / firstY) * 100 : 0;
  const dir: TrendDir = pct >= 3 ? 'up' : pct <= -3 ? 'down' : 'flat';
  return { dir, pct, r2 };
}

/** Linear regression trend channel over the most recent `lookback` bars with ±`mult`σ rails and directional classification. */
export function autoTrendChannel(bars: readonly Bar[], lookback: number = AUTO_CHANNEL_LOOKBACK, mult: number = AUTO_CHANNEL_MULT): {
  upper: number[]; mid: number[]; lower: number[]; dir: TrendDir; pct: number; r2: number;
} {
  const n = bars.length;
  const upper = new Array<number>(n).fill(NaN);
  const mid = new Array<number>(n).fill(NaN);
  const lower = new Array<number>(n).fill(NaN);
  if (n < 2) return { upper, mid, lower, dir: 'flat', pct: 0, r2: 0 };
  const len = Math.min(n, Math.max(2, Math.round(lookback)));
  const start = n - len;
  const meanX = (len - 1) / 2;
  let sumY = 0;
  for (let k = 0; k < len; k++) sumY += bars[start + k].c;
  const meanY = sumY / len;
  let sxx = 0, sxy = 0, syy = 0;
  for (let k = 0; k < len; k++) {
    const dx = k - meanX;
    const dy = bars[start + k].c - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  let residSq = 0;
  for (let k = 0; k < len; k++) {
    const err = bars[start + k].c - (intercept + slope * k);
    residSq += err * err;
  }
  const sd = Math.sqrt(residSq / len);
  const r2 = syy > 0 && sxx > 0 ? Math.min(1, Math.max(0, (sxy * sxy) / (sxx * syy))) : 0;
  for (let k = 0; k < len; k++) {
    const y = intercept + slope * k;
    mid[start + k] = y;
    upper[start + k] = y + mult * sd;
    lower[start + k] = y - mult * sd;
  }
  const firstY = intercept, lastY = intercept + slope * (len - 1);
  const pct = firstY > 0 ? ((lastY - firstY) / firstY) * 100 : 0;
  const dir: TrendDir = pct >= 3 ? 'up' : pct <= -3 ? 'down' : 'flat';
  return { upper, mid, lower, dir, pct, r2 };
}

/**
 * Automatic recent trendlines: finds the cleanest recent swing-high (resistance) and swing-low (support) trendlines
 * inside the last `lookback` bars and projects them to the latest bar, classifying the active structure.
 */
export function autoTrendlines(bars: readonly Bar[], lookback: number = AUTO_TRENDLINE_LOOKBACK, dev: number = AUTO_TRENDLINE_DEV): {
  upper: number[]; lower: number[]; upperPct: number; lowerPct: number;
  structure: TrendStructure;
  anchors: TrendSwing[];
} {
  const n = bars.length;
  const upper = new Array<number>(n).fill(NaN);
  const lower = new Array<number>(n).fill(NaN);
  if (n < 3) return { upper, lower, upperPct: 0, lowerPct: 0, structure: 'Range', anchors: [] };
  const len = Math.min(n, Math.max(6, Math.round(lookback)));
  const start = n - len;
  const rawPivots = zigzag([...bars], atr([...bars], ZIGZAG_ATR), dev);
  const recentHighs: TrendSwing[] = rawPivots.filter(p => p.type === 'H' && p.idx >= start).map(p => ({ idx: p.idx, price: p.price }));
  const recentLows: TrendSwing[] = rawPivots.filter(p => p.type === 'L' && p.idx >= start).map(p => ({ idx: p.idx, price: p.price }));

  // Fallback when fewer than 2 confirmed swings fall inside the lookback window: take extremes of first & second halves.
  const fallbackPair = (isHigh: boolean): [TrendSwing, TrendSwing] => {
    const mid = start + Math.max(1, Math.floor(len / 2));
    const bestIn = (from: number, to: number): TrendSwing => {
      let bestIdx = from, bestPrice = isHigh ? bars[from].h : bars[from].l;
      for (let i = from + 1; i < to; i++) {
        const px = isHigh ? bars[i].h : bars[i].l;
        if (isHigh ? px >= bestPrice : px <= bestPrice) { bestPrice = px; bestIdx = i; }
      }
      return { idx: bestIdx, price: bestPrice };
    };
    return [bestIn(start, mid), bestIn(mid, n)];
  };

  const pickPair = (pts: TrendSwing[], isHigh: boolean): [TrendSwing, TrendSwing] => {
    const list = pts.slice(-6);
    if (list.length < 2) return fallbackPair(isHigh);
    const minSpan = Math.max(3, Math.floor(len * 0.1));
    let best: [TrendSwing, TrendSwing] = [list[list.length - 2], list[list.length - 1]];
    let bestScore = -Infinity;
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const span = b.idx - a.idx;
        if (span < minSpan && list.length > 2) continue;
        const slope = (b.price - a.price) / span;
        let breaksBetween = 0;
        let breaksAfter = 0;
        for (let k = a.idx + 1; k < n; k++) {
          const lineY = a.price + slope * (k - a.idx);
          const broken = isHigh ? bars[k].c > lineY * 1.003 : bars[k].c < lineY * 0.997;
          if (broken) {
            if (k < b.idx) breaksBetween++;
            else breaksAfter++;
          }
        }
        const recency = (b.idx - start) / len;
        const width = span / len;
        // Strongly reward clean, unbroken recent lines spanning a meaningful chunk of the lookback window.
        const score = (breaksBetween === 0 ? 4 : -breaksBetween * 2) + (breaksAfter === 0 ? 3 : -breaksAfter * 0.6) + recency * 2 + width;
        if (score > bestScore) {
          bestScore = score;
          best = [a, b];
        }
      }
    }
    return best;
  };

  const [hiA, hiB] = pickPair(recentHighs, true);
  const [loA, loB] = pickPair(recentLows, false);
  const project = (target: number[], a: TrendSwing, b: TrendSwing): number => {
    const span = Math.max(1, b.idx - a.idx);
    const slope = (b.price - a.price) / span;
    for (let i = a.idx; i < n; i++) {
      const val = a.price + slope * (i - a.idx);
      target[i] = val > 0 ? val : Math.max(0.01, a.price * 0.01);
    }
    const endVal = target[n - 1];
    return a.price > 0 ? ((endVal - a.price) / a.price) * 100 : 0;
  };

  const upperPct = project(upper, hiA, hiB);
  const lowerPct = project(lower, loA, loB);
  const upHi = upperPct >= 2, dnHi = upperPct <= -2;
  const upLo = lowerPct >= 2, dnLo = lowerPct <= -2;
  const structure: TrendStructure = upHi && upLo ? 'Uptrend channel'
    : dnHi && dnLo ? 'Downtrend channel'
    : dnHi && upLo ? 'Converging'
    : upHi && dnLo ? 'Broadening'
    : 'Range';
  return { upper, lower, upperPct, lowerPct, structure, anchors: [hiA, hiB, loA, loB] };
}

/** Combined recent Trend Channel + Auto Trendlines summary for one stock's daily bars; null with too little history. */
export function summarizeTrend(bars: readonly Bar[]): ScannerTrend | null {
  if (bars.length < MIN_TREND_BARS) return null;
  const ch = autoTrendChannel(bars, AUTO_CHANNEL_LOOKBACK, AUTO_CHANNEL_MULT);
  const tl = autoTrendlines(bars, AUTO_TRENDLINE_LOOKBACK, AUTO_TRENDLINE_DEV);
  const lastIdx = bars.length - 1;
  const lo = ch.lower[lastIdx], hi = ch.upper[lastIdx], close = bars[lastIdx].c;
  const span = hi - lo;
  const pos = Number.isFinite(span) && span > 0 ? Math.min(1, Math.max(0, (close - lo) / span)) : 0.5;
  return { dir: ch.dir, pct: ch.pct, r2: ch.r2, structure: tl.structure, pos, zone: channelZoneOf(pos) };
}
