import type { Bar, PatternStatus } from '../../shared/types';

/**
 * Walks `j = from … n−1` and returns the first event: `fails(j)` is checked before `breaks(j)` on each bar
 * and gives `failed` or `breakout` ending at `j`. With no event the pattern is `confirmed` and ends at `baseEnd`.
 * A `forming` pattern is not walked and ends at `baseEnd`.
 */
export function resolveStatus(
  bars: Bar[],
  o: { forming: boolean; from: number; baseEnd: number; fails(j: number): boolean; breaks(j: number): boolean },
): { status: PatternStatus; endIdx: number } {
  if (o.forming) return { status: 'forming', endIdx: o.baseEnd };
  for (let j = o.from; j < bars.length; j++) {
    if (o.fails(j)) return { status: 'failed', endIdx: j };
    if (o.breaks(j)) return { status: 'breakout', endIdx: j };
  }
  return { status: 'confirmed', endIdx: o.baseEnd };
}
