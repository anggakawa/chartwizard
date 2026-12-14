// Oscillator divergence (spec §5.5): two consecutive price pivots of one type and the oscillator extremes beside
// them move in opposite directions (regular: price makes a lower low / higher high that the oscillator does not
// follow; hidden: a higher low / lower high that the oscillator does not follow), with the oscillator staying
// clear of the line that joins the two extremes.
import type { Bar, PatternHit } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import type { Pivot } from '../pivots/zigzag';
import { lineAt, lineThrough } from '../util/geometry';
import { resolveStatus } from '../util/lifecycle';
import { mergeDuplicates } from '../util/merge';
import { clamp01 } from '../util/score';

export type Oscillator = { id: string; values: number[]; minDiff: number; bullZoneMax: number; bearZoneMin: number; midline: number };

/**
 * Index of the oscillator's maximum (`max`) or minimum within `[idx − w, idx + w]` clamped to the array, ignoring NaN.
 * On ties the index nearest `idx` wins, then the earlier one; −1 when the window holds no number.
 */
function extremeIdx(values: number[], idx: number, w: number, max: boolean): number {
  const lo = Math.max(0, idx - w), hi = Math.min(values.length - 1, idx + w);
  let best = -1, bestV = 0;
  for (let x = lo; x <= hi; x++) {
    const v = values[x];
    if (Number.isNaN(v)) continue;
    if (best < 0 || (max ? v > bestV : v < bestV) || (v === bestV && Math.abs(x - idx) < Math.abs(best - idx))) {
      best = x; bestV = v;
    }
  }
  return best;
}

/** The divergence between price pivots `p1`, `p2` of one type, whose oscillator extremes sit at `i1 < i2`; null when it fails a rule. */
function buildDivergence(
  bars: Bar[], ctx: SeriesContext, osc: Oscillator, p1: Pivot, p2: Pivot, i1: number, i2: number,
): PatternHit | null {
  const { values } = osc, o1 = values[i1], o2 = values[i2], dOsc = o2 - o1, dPrice = p2.price - p1.price;
  if (!(Math.abs(dOsc) >= osc.minDiff)) return null;
  // Price and oscillator must move in opposite directions; the divergence is regular when the price is the one extending the trend.
  if (dPrice === 0 || dOsc === 0 || (dPrice > 0) === (dOsc > 0)) return null;
  const top = p1.type === 'H', regular = top ? dPrice > 0 : dPrice < 0;

  const line = lineThrough({ idx: i1, price: o1 }, { idx: i2, price: o2 });
  for (let x = i1 + 1; x < i2; x++) {
    const l = lineAt(line, x);
    if (top ? values[x] > l : values[x] < l) return null;
  }

  const { fullScoreDiff } = ctx.cfg.divergence;
  let score = 0.5 + 0.5 * clamp01(Math.abs(dOsc) / fullScoreDiff);
  if (regular && (top ? o1 < osc.bearZoneMin : o1 > osc.bullZoneMax)) score /= 2;

  // The opposite extreme strictly between the pivots (the swing the reversal has to clear): a close beyond it is the breakout.
  let opp = top ? Infinity : -Infinity;
  for (let x = p1.idx + 1; x < p2.idx; x++) opp = top ? Math.min(opp, bars[x].l) : Math.max(opp, bars[x].h);
  const mid = osc.midline;
  const { status, endIdx } = resolveStatus(bars, {
    forming: p2.confirmedAt < 0, from: p2.idx + 1, baseEnd: p2.idx,
    fails: j => (top ? bars[j].c > p2.price : bars[j].c < p2.price),
    breaks: j => (top
      ? bars[j].c < opp || (values[j - 1] >= mid && mid > values[j])
      : bars[j].c > opp || (values[j - 1] <= mid && mid < values[j])),
  });
  return {
    kind: 'divergence', name: `${regular ? 'regular' : 'hidden'}_${top ? 'bearish' : 'bullish'}_${osc.id}`,
    bias: top ? 'bearish' : 'bullish', status, startIdx: p1.idx, endIdx,
    points: [{ idx: p1.idx, price: p1.price, role: 'p1' }, { idx: p2.idx, price: p2.price, role: 'p2' }],
    lines: [
      { from: { idx: p1.idx, price: p1.price }, to: { idx: p2.idx, price: p2.price }, role: 'price' },
      { from: { idx: i1, price: o1 }, to: { idx: i2, price: o2 }, role: osc.id },
    ],
    invalidation: p2.price, score,
  };
}

/** Divergences between consecutive same-type pivots of every scale (the trailing candidate may be `p2`), merged across scales. */
export function detectDivergence(bars: Bar[], ctx: SeriesContext, osc: Oscillator): PatternHit[] {
  const { minBars, maxBars, extremeWindow } = ctx.cfg.divergence, { values } = osc;
  const hits: PatternHit[] = [];
  for (const { pivots } of ctx.pivots) {
    // Pivots alternate H/L, so the previous pivot of the same type is two back.
    for (let k = 2; k < pivots.length; k++) {
      const p1 = pivots[k - 2], p2 = pivots[k], gap = p2.idx - p1.idx;
      if (gap < minBars || gap > maxBars) continue;
      const max = p1.type === 'H';
      const i1 = extremeIdx(values, p1.idx, extremeWindow, max), i2 = extremeIdx(values, p2.idx, extremeWindow, max);
      if (i1 < 0 || i2 < 0 || i1 >= i2) continue;
      const hit = buildDivergence(bars, ctx, osc, p1, p2, i1, i2);
      if (hit) hits.push(hit);
    }
  }
  return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
}

export const divergenceDetector: Detector = {
  name: 'divergence_rsi',
  kind: 'divergence',
  detect(bars, ctx) {
    const { minDiff, bullZoneMax, bearZoneMin, midline } = ctx.cfg.divergence;
    return detectDivergence(bars, ctx, { id: 'rsi', values: ctx.rsi, minDiff, bullZoneMax, bearZoneMin, midline });
  },
};
