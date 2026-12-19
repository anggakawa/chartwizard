// Cup and handle (spec §5.3, clean-room), a bullish base: a rounded bowl at least cup.minBars wide between two rims
// of about the same price (a parabola through the closes with R² ≥ cup.minR2), then a handle on the right rim that
// gives back at most a third of the cup's depth over 5–25 bars. The left rim is a confirmed zigzag high; the right
// rim is found from the bars (Deviation 3), because it is still moving when the pattern is forming and leaves the
// pivot list at a breakout.
import type { Bar, PatternHit, PatternStatus } from '../../shared/types';
import type { EngineConfig } from '../config';
import type { Detector, SeriesContext } from '../context';
import { uniquePivots, type Pivot } from '../pivots/zigzag';
import { quadFit } from '../util/geometry';
import { mergeDuplicates } from '../util/merge';
import { classicScore, classicVolume, positiveTarget } from '../util/score';

/**
 * The first bar after the left rim `left` that is back at the rim, or -1. Back at the rim means the bowl is at
 * least `minDepthAtr` deep (so far) and the high reaches within `rimTolAtr` of the left rim. Price topping the left
 * rim by more than `rimTolAtr` first means `left` is no rim of this cup.
 */
function findReturn(bars: Bar[], left: Pivot, a: number, cfg: EngineConfig['cup']): number {
  const ceiling = left.price + cfg.rimTolAtr * a, floor = left.price - cfg.rimTolAtr * a, minDepth = cfg.minDepthAtr * a;
  let lowest = Infinity;
  for (let x = left.idx + 1; x < bars.length; x++) {
    const { h, l } = bars[x];
    if (h > ceiling) return -1;
    if (l < lowest) lowest = l;
    if (left.price - lowest >= minDepth && h >= floor) return x;
  }
  return -1;
}

/** How the handle after the right rim `rimIdx` ends, and the lowest low of its bars (Infinity when it has none). */
type Handle = { status: PatternStatus; endIdx: number; lowest: number };

/**
 * Walks the bars after the right rim. A bar is a handle bar until it ends the handle: a low under `invalidation`
 * fails a handle that had already lasted `handleMinBars`, a close over the rim breaks out of one that lasted
 * `handleMinBars`…`handleMaxBars`, and either event on a younger handle drops the cup. The event bar is not a handle
 * bar, so `lowest` covers only the bars before it. Returns null when the cup is dropped.
 */
function walkHandle(bars: Bar[], rimIdx: number, rim: number, invalidation: number, cfg: EngineConfig['cup']): Handle | null {
  const n = bars.length;
  if (rimIdx === n - 1) return { status: 'forming', endIdx: rimIdx, lowest: Infinity };
  const { handleMinBars, handleMaxBars } = cfg;
  let lowest = Infinity;
  for (let x = rimIdx + 1; x < n; x++) {
    const { l, c } = bars[x], handleBars = x - 1 - rimIdx;
    if (l < invalidation) return handleBars >= handleMinBars ? { status: 'failed', endIdx: x, lowest } : null;
    if (c > rim) return handleBars >= handleMinBars ? { status: 'breakout', endIdx: x, lowest } : null;
    if (x - rimIdx > handleMaxBars) return null;
    if (l < lowest) lowest = l;
    if (x === n - 1) return { status: x - rimIdx >= handleMinBars ? 'confirmed' : 'forming', endIdx: x, lowest };
  }
  return null;
}

export type CupBowl = {
  left: Pivot; rimIdx: number; rim: number; bottomIdx: number; depth: number; invalidation: number; fit: number;
};

/** Validates bowl geometry for a fixed `(left, rimIdx)`, returning the immutable bowl or null. */
export function checkCupBowl(bars: Bar[], ctx: SeriesContext, left: Pivot, rimIdx: number): CupBowl | null {
  const cfg = ctx.cfg.cup, a = ctx.atr[left.idx];
  if (!(a > 0)) return null;
  if (rimIdx - left.idx < cfg.minBars) return null;
  const rim = bars[rimIdx].h;
  if (Math.abs(rim - left.price) > cfg.rimTolAtr * a) return null;

  let bottomIdx = left.idx;
  for (let x = left.idx + 1; x <= rimIdx; x++) if (bars[x].l < bars[bottomIdx].l) bottomIdx = x;
  const depth = Math.min(left.price, rim) - bars[bottomIdx].l;
  if (!(depth >= cfg.minDepthAtr * a)) return null;

  const xs = new Array<number>(rimIdx - left.idx + 1), ys = new Array<number>(xs.length);
  for (let k = 0; k < xs.length; k++) { xs[k] = k; ys[k] = bars[left.idx + k].c; }
  const q = quadFit(xs, ys);
  if (!(q.a > 0 && q.r2 >= cfg.minR2)) return null;

  const invalidation = rim - cfg.handleMaxRetrace * depth;
  const fit = (q.r2 - cfg.minR2) / (1 - cfg.minR2);
  return { left, rimIdx, rim, bottomIdx, depth, invalidation, fit };
}

export function finalizeCup(
  bars: Bar[], ctx: SeriesContext, bowl: CupBowl, status: PatternStatus, endIdx: number, lowest: number,
): PatternHit {
  const cfg = ctx.cfg.cup;
  const shape = lowest === Infinity ? 1 : 1 - (bowl.rim - lowest) / (cfg.handleMaxRetrace * bowl.depth);
  return {
    kind: 'classic', name: 'cup_and_handle', bias: 'bullish', status,
    startIdx: bowl.left.idx, endIdx,
    points: [
      { idx: bowl.left.idx, price: bowl.left.price, role: 'left_rim' },
      { idx: bowl.bottomIdx, price: bars[bowl.bottomIdx].l, role: 'bottom' },
      { idx: bowl.rimIdx, price: bowl.rim, role: 'right_rim' },
    ],
    lines: [{ from: { idx: bowl.left.idx, price: bowl.rim }, to: { idx: endIdx, price: bowl.rim }, role: 'rim' }],
    ...positiveTarget(bowl.rim + bowl.depth), invalidation: bowl.invalidation,
    score: classicScore(ctx.cfg, bowl.fit, shape, classicVolume(bars, ctx, status, endIdx)),
  };
}

/** The cup whose left rim is `left`, or null when the bars after it fail the shape or handle rules. */
function buildCup(bars: Bar[], ctx: SeriesContext, left: Pivot): PatternHit | null {
  const cfg = ctx.cfg.cup, a = ctx.atr[left.idx], n = bars.length;
  if (!(a > 0)) return null;

  const returned = findReturn(bars, left, a, cfg);
  if (returned < 0) return null;
  let rimIdx = returned;
  while (rimIdx + 1 < n && bars[rimIdx + 1].h > bars[rimIdx].h) rimIdx++;
  const bowl = checkCupBowl(bars, ctx, left, rimIdx);
  if (!bowl) return null;

  const handle = walkHandle(bars, rimIdx, bowl.rim, bowl.invalidation, cfg);
  if (!handle) return null;
  return finalizeCup(bars, ctx, bowl, handle.status, handle.endIdx, handle.lowest);
}

export const cupDetector: Detector = {
  name: 'cup',
  kind: 'classic',
  detect(bars, ctx) {
    const hits: PatternHit[] = [];
    // The cup depends on its left rim alone, so one pass over the rims of all scales is the same as one per scale.
    for (const left of uniquePivots(ctx.pivots, true)) {
      if (left.type !== 'H') continue;
      const hit = buildCup(bars, ctx, left);
      if (hit) hits.push(hit);
    }
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
