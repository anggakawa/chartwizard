// The mouse wheel over the price axis: how far it stretches a pane's price range, and which pane the pointer is on.
// Pure: the chart view reads the panes and the scale from lightweight-charts and applies the result.

export type PriceRange = { from: number; to: number };

/** Each wheel step of 100 (one notch) scales the range by this much: down widens, up narrows. */
const STEP = 1.1;

/**
 * `range` scaled by the wheel's `deltaY` around `anchor`, the price under the pointer, which keeps its place on screen.
 * The span never falls below 0.5 % of the anchor, nor below 1e-4 for an oscillator whose anchor is near 0.
 */
export function scaledRange(range: PriceRange, anchor: number, deltaY: number): PriceRange {
  const span = range.to - range.from;
  if (!(span > 0)) return range;
  const at = (anchor - range.from) / span;
  const next = Math.max(span * STEP ** (deltaY / 100), 0.005 * Math.abs(anchor), 1e-4);
  return { from: anchor - at * next, to: anchor + (1 - at) * next };
}

/** The index of the pane at `y` (from the chart's top), counting each `separator` with the pane above it; null below them all. */
export function paneAtY(heights: readonly number[], y: number, separator = 1): number | null {
  let top = 0;
  for (let i = 0; i < heights.length; i++) {
    top += heights[i] + separator;
    if (y < top) return y < 0 ? null : i;
  }
  return null;
}
