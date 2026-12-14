import type { PatternHit, PatternStatus } from '../../shared/types';

type Span = { startIdx: number; endIdx: number };

/** Intersection length over the shorter span, both as inclusive bar counts; 0 when disjoint. */
export function overlapRatio(a: Span, b: Span): number {
  const shorter = Math.min(a.endIdx - a.startIdx, b.endIdx - b.startIdx) + 1;
  const inter = Math.min(a.endIdx, b.endIdx) - Math.max(a.startIdx, b.startIdx) + 1;
  return shorter > 0 && inter > 0 ? inter / shorter : 0;
}

const STATUS_RANK: Record<PatternStatus, number> = { breakout: 2, failed: 2, confirmed: 1, forming: 0 };

/**
 * Collapses same-name hits whose spans overlap by at least `minOverlap`, keeping the best of each group:
 * higher score, then more advanced status, then later `endIdx`, then earlier `startIdx`. So when scales tie,
 * the copy that has already confirmed the last pivot wins. Returns the kept hits by startIdx, endIdx, name.
 */
export function mergeDuplicates(hits: PatternHit[], minOverlap: number): PatternHit[] {
  const ranked = [...hits].sort((a, b) =>
    b.score - a.score || STATUS_RANK[b.status] - STATUS_RANK[a.status] || b.endIdx - a.endIdx || a.startIdx - b.startIdx);
  const keptByName = new Map<string, PatternHit[]>();
  for (const h of ranked) {
    const same = keptByName.get(h.name);
    if (!same) keptByName.set(h.name, [h]);
    else if (!same.some(k => overlapRatio(k, h) >= minOverlap)) same.push(h);
  }
  return [...keptByName.values()].flat().sort((a, b) =>
    a.startIdx - b.startIdx || a.endIdx - b.endIdx || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
