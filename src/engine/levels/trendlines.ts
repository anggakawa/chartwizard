// Trendlines (spec §5.4): lines through pairs of recent confirmed pivots that no close between the anchors
// crosses, ranked by recency-weighted touch count, after GregoryMorse/trendln. See THIRD_PARTY_NOTICES.md.
import type { Bar, PatternHit } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import { uniquePivots, type Pivot } from '../pivots/zigzag';
import { beyond, lineAt, lineThrough, type Line } from '../util/geometry';
import { clamp01, recencyWeight } from '../util/score';

/** The line through anchors `a` and `b`, its breakout bar `j` (n when none) and its touches in idx order. */
type Candidate = { a: Pivot; line: Line; j: number; touches: Pivot[]; strength: number };

/** The last `max` pivots of `type`, in idx order. */
function lastOfType(pivots: Pivot[], type: 'H' | 'L', max: number): Pivot[] {
  const of = pivots.filter(p => p.type === type);
  return of.slice(Math.max(0, of.length - max));
}

/** Whether every idx of `a` is an idx of `b`; both are in idx order. */
function subsetOf(a: Pivot[], b: Pivot[]): boolean {
  let k = 0;
  for (const p of a) {
    while (k < b.length && b[k].idx < p.idx) k++;
    if (k === b.length || b[k].idx !== p.idx) return false;
  }
  return true;
}

/**
 * The best `keepEach` lines through the lows `pts` (up) or the highs (down), all in idx order, strongest first.
 * A close strictly on the wrong side of the line (below an up line, above a down line; see `beyond`) between the anchors
 * rejects the pair; the first one after the second anchor is the breakout. Touches are the pivots from the first
 * anchor up to the breakout within `tol` of the line; every same-type pivot from the first anchor on is in `pts`.
 */
function search(bars: Bar[], ctx: SeriesContext, pts: Pivot[], up: boolean): PatternHit[] {
  const n = bars.length, { touchTolAtr, keepEach, fullScoreStrength } = ctx.cfg.trendline, halfLife = ctx.cfg.sr.halfLifeBars;
  const wrong = up ? -1 : 1;                       // the side of the line a close must not reach: below an up line
  const cands: Candidate[] = [];
  const SLOPE_GUARD = 1e-6;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    // Sweep x once forward from a.idx + 1 tracking the tightest valid slope (min for up, max for down),
    // reducing the a..b violation check from O(P^2 * N) to O(P * N) while falling back to exact `beyond()` near the boundary.
    let xCur = a.idx + 1;
    let tightSlope = up ? Infinity : -Infinity;
    for (let k = i + 1; k < pts.length; k++) {
      const b = pts[k], tol = touchTolAtr * ctx.atr[b.idx];
      while (xCur < b.idx) {
        const s = (bars[xCur].c - a.price) / (xCur - a.idx);
        if (up ? s < tightSlope : s > tightSlope) tightSlope = s;
        xCur++;
      }
      if ((up ? !(b.price > a.price) : !(b.price < a.price)) || !(tol > 0)) continue;
      const line = lineThrough(a, b), { slope, intercept } = line;
      if (up) {
        if (slope > tightSlope + SLOPE_GUARD) continue;
        if (slope >= tightSlope - SLOPE_GUARD) {
          let x = a.idx + 1;
          while (x < b.idx && !beyond(bars[x].c, slope * x + intercept, wrong)) x++;
          if (x < b.idx) continue;
        }
      } else {
        if (slope < tightSlope - SLOPE_GUARD) continue;
        if (slope <= tightSlope + SLOPE_GUARD) {
          let x = a.idx + 1;
          while (x < b.idx && !beyond(bars[x].c, slope * x + intercept, wrong)) x++;
          if (x < b.idx) continue;
        }
      }
      let j = b.idx + 1;
      while (j < n && !beyond(bars[j].c, slope * j + intercept, wrong)) j++;
      // The anchors lie on the line by construction, so lineAt's rounding must not drop them when tol is tiny.
      const touches: Pivot[] = [];
      for (let q = i; q < pts.length && pts[q].idx < j; q++) {
        if (q === i || q === k || Math.abs(pts[q].price - (slope * pts[q].idx + intercept)) <= tol) touches.push(pts[q]);
      }
      cands.push({ a, line, j, touches, strength: touches.length * recencyWeight(touches[touches.length - 1].idx, n - 1, halfLife) });
    }
  }
  // Strongest first, then the later last touch, then the earlier anchor; remaining ties keep search order.
  const lastOf = (c: Candidate) => c.touches[c.touches.length - 1].idx;
  cands.sort((p, q) => q.strength - p.strength || lastOf(q) - lastOf(p) || p.a.idx - q.a.idx);

  const kept: Candidate[] = [];
  for (const c of cands) {
    if (kept.length >= keepEach) break;
    if (!kept.some(k => subsetOf(c.touches, k.touches))) kept.push(c);
  }
  return kept.map(c => {
    const broke = c.j < n;
    return {
      kind: 'level', name: up ? 'trendline_up' : 'trendline_down',
      bias: (up ? !broke : broke) ? 'bullish' : 'bearish', status: broke ? 'breakout' : 'confirmed',
      startIdx: c.a.idx, endIdx: broke ? c.j : lastOf(c),
      points: c.touches.map(p => ({ idx: p.idx, price: p.price, role: 'touch' })),
      lines: [{ from: { idx: c.a.idx, price: c.a.price }, to: { idx: n - 1, price: lineAt(c.line, n - 1) }, role: 'trendline' }],
      score: clamp01(c.strength / fullScoreStrength),
    };
  });
}

/** Up lines, then down lines, each strongest first, searched over the last `maxPivots` confirmed lows and highs. */
export const trendlineDetector: Detector = {
  name: 'trendlines',
  kind: 'level',
  detect(bars, ctx) {
    const P = uniquePivots(ctx.pivots, true), max = ctx.cfg.trendline.maxPivots;
    return [...search(bars, ctx, lastOfType(P, 'L', max), true), ...search(bars, ctx, lastOfType(P, 'H', max), false)];
  },
};
