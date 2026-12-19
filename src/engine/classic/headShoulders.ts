// Head and shoulders / inverse head and shoulders (spec §5.3): three pivots of one type with the middle one
// (the head) clearly beyond the other two (the shoulders), and a neckline through the two pivots between them
// that each shoulder clears at its own bar. Spec §3.4 adds a prior trend, a level neckline and pivots backed by closes.
import type { Bar, PatternHit, PatternStatus } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import type { Pivot } from '../pivots/zigzag';
import { beyond, lineAt, lineThrough, type Line } from '../util/geometry';
import { resolveStatus } from '../util/lifecycle';
import { mergeDuplicates } from '../util/merge';
import { backedByCloses, priorMove } from '../util/quality';
import { classicScore, classicVolume, positiveTarget } from '../util/score';

export type HsShape = { top: boolean; a: number; gap: number; dL: number; dR: number; neck: Line; headHeight: number };

/**
 * Spec §3.4: a prior move into the first shoulder, a neckline level to within `maxNeckTiltAtr` ATR, and no lone-wick
 * pivots. A null or NaN prior move, or a NaN ATR, fails.
 */
function passesQuality(bars: Bar[], ctx: SeriesContext, s1: Pivot, t1: Pivot, h: Pivot, t2: Pivot, s2: Pivot, top: boolean): boolean {
  const { priorBars, priorMoveAtr, maxNeckTiltAtr, wickTolAtr } = ctx.cfg.hs;
  const move = priorMove(bars, ctx.atr, s1.idx, top ? 'up' : 'down', priorBars);
  if (move === null || !(move >= priorMoveAtr)) return false;                 // too few prior bars, a NaN ATR or a small move
  if (!(Math.abs(t2.price - t1.price) <= maxNeckTiltAtr * ctx.atr[s2.idx])) return false;
  for (const p of [s1, t1, h, t2, s2]) {
    if (!backedByCloses(bars, ctx.atr, p, wickTolAtr)) return false;
  }
  return true;
}

export function checkHeadShouldersShape(bars: Bar[], ctx: SeriesContext, s1: Pivot, t1: Pivot, h: Pivot, t2: Pivot, s2: Pivot): HsShape | null {
  const { headMinAtr, shoulderTolAtr, minSpanRatio, maxSpanRatio } = ctx.cfg.hs;
  const a = ctx.atr[s2.idx];
  if (!(a > 0)) return null;
  const top = s1.type === 'H';
  const lift = top ? h.price - Math.max(s1.price, s2.price) : Math.min(s1.price, s2.price) - h.price;
  const gap = Math.abs(s1.price - s2.price);
  const dL = h.idx - s1.idx, dR = s2.idx - h.idx;
  if (lift < headMinAtr * a || gap > shoulderTolAtr * a || dL / dR < minSpanRatio || dL / dR > maxSpanRatio) return null;

  // The shoulders lie on the head's side of the neckline: above it for a top, below it for a bottom.
  const neck = lineThrough(t1, t2), side = top ? 1 : -1;
  if (!beyond(s1.price, lineAt(neck, s1.idx), side) || !beyond(s2.price, lineAt(neck, s2.idx), side)) return null;
  if (!passesQuality(bars, ctx, s1, t1, h, t2, s2, top)) return null;
  return { top, a, gap, dL, dR, neck, headHeight: Math.abs(h.price - lineAt(neck, h.idx)) };
}

export function finalizeHeadShoulders(
  bars: Bar[], ctx: SeriesContext, s1: Pivot, t1: Pivot, h: Pivot, t2: Pivot, s2: Pivot, s: HsShape, status: PatternStatus, endIdx: number,
): PatternHit {
  const { shoulderTolAtr } = ctx.cfg.hs;
  const neckEnd = lineAt(s.neck, endIdx);
  return {
    kind: 'classic', name: s.top ? 'head_and_shoulders' : 'inverse_head_and_shoulders', bias: s.top ? 'bearish' : 'bullish', status,
    startIdx: s1.idx, endIdx,
    points: [
      { idx: s1.idx, price: s1.price, role: 'left_shoulder' }, { idx: t1.idx, price: t1.price, role: 'neck1' },
      { idx: h.idx, price: h.price, role: 'head' }, { idx: t2.idx, price: t2.price, role: 'neck2' },
      { idx: s2.idx, price: s2.price, role: 'right_shoulder' },
    ],
    lines: [{ from: { idx: t1.idx, price: t1.price }, to: { idx: endIdx, price: neckEnd }, role: 'neckline' }],
    ...positiveTarget(s.top ? neckEnd - s.headHeight : neckEnd + s.headHeight), invalidation: h.price,
    score: classicScore(ctx.cfg, 1 - s.gap / (shoulderTolAtr * s.a), Math.min(s.dL, s.dR) / Math.max(s.dL, s.dR), classicVolume(bars, ctx, status, endIdx)),
  };
}

/** The pattern formed by the consecutive pivots `s1, t1, h, t2, s2`, or null when they fail the shape rules. */
export function buildHeadShoulders(bars: Bar[], ctx: SeriesContext, s1: Pivot, t1: Pivot, h: Pivot, t2: Pivot, s2: Pivot): PatternHit | null {
  const s = checkHeadShouldersShape(bars, ctx, s1, t1, h, t2, s2);
  if (!s) return null;
  const { status, endIdx } = resolveStatus(bars, {
    forming: s2.confirmedAt < 0, from: s2.idx + 1, baseEnd: s2.idx,
    fails: j => (s.top ? bars[j].c > h.price : bars[j].c < h.price),
    breaks: j => beyond(bars[j].c, lineAt(s.neck, j), s.top ? -1 : 1),
  });
  return finalizeHeadShoulders(bars, ctx, s1, t1, h, t2, s2, s, status, endIdx);
}

export const headShouldersDetector: Detector = {
  name: 'head_and_shoulders',
  kind: 'classic',
  detect(bars, ctx) {
    const hits: PatternHit[] = [];
    for (const { pivots } of ctx.pivots) {
      for (let i = 0; i + 4 < pivots.length; i++) {
        const hit = buildHeadShoulders(bars, ctx, pivots[i], pivots[i + 1], pivots[i + 2], pivots[i + 3], pivots[i + 4]);
        if (hit) hits.push(hit);
      }
    }
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
