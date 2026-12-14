// Shared quality rules for the classic detectors (spec §3.1, §3.2): whether a pivot is a lone wick, how far price
// came into a pattern, and whether a classic hit sits on a stretch with real trading.
import type { Bar, PatternHit } from '../../shared/types';
import type { EngineConfig } from '../config';

/** A pivot's closes are those within this many bars of it. */
export const WICK_RADIUS = 2;
/** A prior move is measured over at least this many bars; fewer fail the rule. */
export const MIN_PRIOR_BARS = 10;

/**
 * Whether a pivot is backed by a close: the lowest close within WICK_RADIUS bars (clipped to the series) is at most
 * `tolAtr` ATR above an `L` pivot's price, or the highest is at most `tolAtr` ATR below an `H` pivot's. A NaN or
 * non-positive ATR at the pivot, or a non-finite close, fails.
 */
export function backedByCloses(
  bars: Bar[], atr: number[], p: { idx: number; price: number; type: 'H' | 'L' }, tolAtr: number,
): boolean {
  const a = atr[p.idx];
  if (!(a > 0) || !Number.isFinite(a)) return false;
  const from = Math.max(0, p.idx - WICK_RADIUS), to = Math.min(bars.length - 1, p.idx + WICK_RADIUS);
  const tol = tolAtr * a;
  if (p.type === 'L') {
    let lowest = Infinity;
    for (let x = from; x <= to; x++) lowest = Math.min(lowest, bars[x].c);
    return lowest <= p.price + tol;                    // false for NaN and for an empty window (Infinity)
  }
  let highest = -Infinity;
  for (let x = from; x <= to; x++) highest = Math.max(highest, bars[x].c);
  return highest >= p.price - tol;
}

/**
 * How far price came into bar `idx` from before it, in ATR at `idx`: for 'down' the highest high of the bars
 * `[max(0, idx − priorBars), idx)` minus `bars[idx].l`; for 'up' `bars[idx].h` minus their lowest low.
 * Null when that window has fewer than MIN_PRIOR_BARS bars. NaN when the ATR at `idx` is NaN or 0, so a
 * caller's `≥` check fails and never passes through a division by zero.
 */
export function priorMove(bars: Bar[], atr: number[], idx: number, dir: 'up' | 'down', priorBars: number): number | null {
  const from = Math.max(0, idx - priorBars);
  if (idx - from < MIN_PRIOR_BARS) return null;
  let high = -Infinity, low = Infinity;
  for (let x = from; x < idx; x++) {
    if (bars[x].h > high) high = bars[x].h;
    if (bars[x].l < low) low = bars[x].l;
  }
  const a = atr[idx];
  if (!(a > 0) || !Number.isFinite(a)) return NaN;
  return (dir === 'down' ? high - bars[idx].l : bars[idx].h - low) / a;
}

/**
 * The activity gate (spec §3.1). A classic hit fails when, over `[startIdx, endIdx]`, more than
 * `activity.maxInactiveShare` of the bars are inactive (`v === 0` or `h === l`), or it has fewer than
 * `activity.minDistinctCloses` distinct closes. Every other kind passes.
 */
export function activityOk(bars: Bar[], hit: PatternHit, cfg: EngineConfig): boolean {
  if (hit.kind !== 'classic') return true;
  const { maxInactiveShare, minDistinctCloses } = cfg.activity;
  const closes = new Set<number>();
  let inactive = 0, n = 0;
  for (let x = hit.startIdx; x <= hit.endIdx; x++) {
    const b = bars[x];
    if (!b) continue;
    n++;
    if (b.v === 0 || b.h === b.l) inactive++;
    closes.add(b.c);
  }
  return n > 0 && inactive / n <= maxInactiveShare && closes.size >= minDistinctCloses;
}
