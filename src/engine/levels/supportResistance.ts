// Support and resistance (spec §5.4): the confirmed pivots of every scale, clustered by recency-weighted price
// density, after neurotrader888 `mp_support_resist` and GregoryMorse/trendln. See THIRD_PARTY_NOTICES.md.
import type { Bar, Bias, PatternHit } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import { uniquePivots, type Pivot } from '../pivots/zigzag';
import { clamp01, recencyWeight } from '../util/score';

type Level = { price: number; strength: number; touches: Pivot[] };

/**
 * Up to `keep` levels above `close` and `keep` at or below it, each side strongest first. `pivots` is sorted by price.
 * Each round, the density of a pivot is the summed weight of the remaining pivots within `tol` of its price;
 * the densest pivot (the later idx on ties, then the lower price) takes those pivots as one level, at their
 * weighted mean price, with their summed weight as its strength, and they leave the pool. Densities only fall as
 * pivots leave, so the levels come out strongest first and the walk stops once both sides are full.
 */
function cluster(pivots: Pivot[], w: number[], tol: number, close: number, keep: number): { above: Level[]; below: Level[] } {
  const pool = pivots.slice(), wt = w.slice(), above: Level[] = [], below: Level[] = [];
  const pre = new Float64Array(pool.length + 1);
  let prunedAbove = false, prunedBelow = false;
  while (pool.length > 0 && (above.length < keep || below.length < keep)) {
    // Once one side is full, prune pivots safely outside `close ± 2*tol` on that side so trending stocks stay O(P).
    if (!prunedBelow && below.length >= keep) {
      prunedBelow = true;
      const minKeep = close - 2 * tol;
      let write = 0;
      for (let i = 0; i < pool.length; i++) {
        if (pool[i].price >= minKeep) { pool[write] = pool[i]; wt[write] = wt[i]; write++; }
      }
      pool.length = write;
      wt.length = write;
      if (write === 0) break;
    } else if (!prunedAbove && above.length >= keep) {
      prunedAbove = true;
      const maxKeep = close + 2 * tol;
      let write = 0;
      for (let i = 0; i < pool.length; i++) {
        if (pool[i].price <= maxKeep) { pool[write] = pool[i]; wt[write] = wt[i]; write++; }
      }
      pool.length = write;
      wt.length = write;
      if (write === 0) break;
    }
    const m = pool.length;
    for (let i = 0; i < m; i++) pre[i + 1] = pre[i] + wt[i];
    // One two-pointer pass: [lo, hi] is the run of pivots within tol of pool[i].
    let lo = 0, hi = 0, best = -1, bestLo = 0, bestHi = 0, bestD = -Infinity;
    for (let i = 0; i < m; i++) {
      const p = pool[i].price;
      while (p - pool[lo].price > tol) lo++;
      if (hi < i) hi = i;
      while (hi + 1 < m && pool[hi + 1].price - p <= tol) hi++;
      const d = pre[hi + 1] - pre[lo];
      if (d > bestD || (d === bestD && pool[i].idx > pool[best].idx)) { best = i; bestLo = lo; bestHi = hi; bestD = d; }
    }
    // Members' offsets from the centre keep the mean exact when they share one price.
    const centre = pool[best].price;
    let sw = 0, swx = 0;
    for (let k = bestLo; k <= bestHi; k++) { sw += wt[k]; swx += wt[k] * (pool[k].price - centre); }
    const level = { price: centre + swx / sw, strength: sw, touches: pool.slice(bestLo, bestHi + 1).sort((a, b) => a.idx - b.idx) };
    const side = level.price > close ? above : below;
    if (side.length < keep) side.push(level);
    pool.splice(bestLo, bestHi - bestLo + 1);
    wt.splice(bestLo, bestHi - bestLo + 1);
  }
  return { above, below };
}

function toHit(bars: Bar[], ctx: SeriesContext, lv: Level, name: 'support' | 'resistance'): PatternHit {
  const n = bars.length, L = lv.price, first = lv.touches[0].idx, last = lv.touches[lv.touches.length - 1].idx;
  // The last close through the level after the last touch, in either direction.
  let j = -1;
  for (let x = n - 1; x > last; x--) {
    const p = bars[x - 1].c, c = bars[x].c;
    if ((p <= L && L < c) || (p >= L && L > c)) { j = x; break; }
  }
  const bias: Bias = j >= 0 ? (bars[j].c > L ? 'bullish' : 'bearish') : name === 'support' ? 'bullish' : 'bearish';
  return {
    kind: 'level', name, bias, status: j >= 0 ? 'breakout' : 'confirmed',
    startIdx: first, endIdx: j >= 0 ? j : last,
    points: lv.touches.map(p => ({ idx: p.idx, price: p.price, role: 'touch' })),
    lines: [{ from: { idx: first, price: L }, to: { idx: n - 1, price: L }, role: 'level' }],
    score: clamp01(lv.strength / ctx.cfg.sr.fullScoreStrength),
  };
}

/** Resistances (levels above the last close), then supports, each strongest first. */
export const srDetector: Detector = {
  name: 'support_resistance',
  kind: 'level',
  detect(bars, ctx) {
    const n = bars.length, a = ctx.atr[n - 1];
    if (!(a > 0)) return [];
    const { clusterTolAtr, halfLifeBars, keepEach } = ctx.cfg.sr;
    const P = uniquePivots(ctx.pivots, true).sort((p, q) => p.price - q.price || p.idx - q.idx);
    const w = P.map(p => recencyWeight(p.idx, n - 1, halfLifeBars));
    const { above, below } = cluster(P, w, clusterTolAtr * a, bars[n - 1].c, keepEach);
    return [...above.map(lv => toHit(bars, ctx, lv, 'resistance')), ...below.map(lv => toHit(bars, ctx, lv, 'support'))];
  },
};
