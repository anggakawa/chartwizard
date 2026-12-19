// Double top / double bottom (spec §5.3): two pivots of one type at about the same price, a deep pivot of the
// other type between them, and a horizontal neckline through that middle pivot. Spec §3.3 adds a prior trend, pivots
// backed by closes, and a real rebound between the two.
import type { Bar, PatternHit, PatternStatus } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import type { Pivot } from '../pivots/zigzag';
import { resolveStatus } from '../util/lifecycle';
import { backedByCloses, priorMove } from '../util/quality';
import { mergeDuplicates } from '../util/merge';
import { classicScore, classicVolume, positiveTarget } from '../util/score';

export type DoubleShape = { top: boolean; a: number; gap: number; neck: number; invalidation: number; d1: number; d2: number };

/** Spec §3.3: a prior move into the first pivot, no lone-wick pivots, and at least `minReboundBars` closes past the halfway line. */
function passesQuality(bars: Bar[], ctx: SeriesContext, p1: Pivot, m: Pivot, p2: Pivot, top: boolean): boolean {
  const { priorBars, priorMoveAtr, wickTolAtr, minReboundBars } = ctx.cfg.double;
  const move = priorMove(bars, ctx.atr, p1.idx, top ? 'up' : 'down', priorBars);
  if (move === null || !(move >= priorMoveAtr)) return false;                 // too few prior bars, a NaN ATR or a small move
  for (const p of [p1, m, p2]) {
    if (!backedByCloses(bars, ctx.atr, p, wickTolAtr)) return false;
  }
  const half = top ? (m.price + Math.min(p1.price, p2.price)) / 2 : (m.price + Math.max(p1.price, p2.price)) / 2;
  let rebound = 0;
  for (let x = p1.idx + 1; x < p2.idx; x++) {
    if (top ? bars[x].c <= half : bars[x].c >= half) rebound++;
  }
  return rebound >= minReboundBars;
}

/** Validates shape & quality for `p1, m, p2`, returning the immutable shape fields or null. */
export function checkDoubleShape(bars: Bar[], ctx: SeriesContext, p1: Pivot, m: Pivot, p2: Pivot): DoubleShape | null {
  const { peakTolAtr, minBarsApart, minDepthAtr } = ctx.cfg.double;
  const a = ctx.atr[p2.idx];
  if (!(a > 0) || p2.idx - p1.idx < minBarsApart) return null;
  const gap = Math.abs(p1.price - p2.price);
  if (gap > peakTolAtr * a) return null;
  const top = p1.type === 'H';
  const depth = top ? Math.min(p1.price, p2.price) - m.price : m.price - Math.max(p1.price, p2.price);
  if (depth < minDepthAtr * a) return null;
  if (!passesQuality(bars, ctx, p1, m, p2, top)) return null;
  const neck = m.price;
  const invalidation = top ? Math.max(p1.price, p2.price) : Math.min(p1.price, p2.price);
  return { top, a, gap, neck, invalidation, d1: m.idx - p1.idx, d2: p2.idx - m.idx };
}

export function finalizeDouble(
  bars: Bar[], ctx: SeriesContext, p1: Pivot, m: Pivot, p2: Pivot, s: DoubleShape, status: PatternStatus, endIdx: number,
): PatternHit {
  const { peakTolAtr } = ctx.cfg.double;
  const [r1, r2] = s.top ? ['peak1', 'peak2'] : ['trough1', 'trough2'];
  return {
    kind: 'classic', name: s.top ? 'double_top' : 'double_bottom', bias: s.top ? 'bearish' : 'bullish', status,
    startIdx: p1.idx, endIdx,
    points: [{ idx: p1.idx, price: p1.price, role: r1 }, { idx: m.idx, price: s.neck, role: 'neck' }, { idx: p2.idx, price: p2.price, role: r2 }],
    lines: [{ from: { idx: p1.idx, price: s.neck }, to: { idx: endIdx, price: s.neck }, role: 'neckline' }],
    ...positiveTarget(s.neck - (s.invalidation - s.neck)), invalidation: s.invalidation,
    score: classicScore(ctx.cfg, 1 - s.gap / (peakTolAtr * s.a), Math.min(s.d1, s.d2) / Math.max(s.d1, s.d2), classicVolume(bars, ctx, status, endIdx)),
  };
}

/** The pattern formed by the consecutive pivots `p1, m, p2`, or null when they fail the shape rules. */
export function buildDouble(bars: Bar[], ctx: SeriesContext, p1: Pivot, m: Pivot, p2: Pivot): PatternHit | null {
  const s = checkDoubleShape(bars, ctx, p1, m, p2);
  if (!s) return null;
  const { status, endIdx } = resolveStatus(bars, {
    forming: p2.confirmedAt < 0, from: p2.idx + 1, baseEnd: p2.idx,
    fails: j => (s.top ? bars[j].c > s.invalidation : bars[j].c < s.invalidation),
    breaks: j => (s.top ? bars[j].c < s.neck : bars[j].c > s.neck),
  });
  return finalizeDouble(bars, ctx, p1, m, p2, s, status, endIdx);
}

export const doubleDetector: Detector = {
  name: 'double',
  kind: 'classic',
  detect(bars, ctx) {
    const hits: PatternHit[] = [];
    for (const { pivots } of ctx.pivots) {
      for (let i = 0; i + 2 < pivots.length; i++) {
        const hit = buildDouble(bars, ctx, pivots[i], pivots[i + 1], pivots[i + 2]);
        if (hit) hits.push(hit);
      }
    }
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
