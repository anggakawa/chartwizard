// Dragging the chart up and down while its prices are still fitted to the view. lightweight-charts ignores the vertical part
// of a drag until something turns the fit off, so the chart view pans the prices itself for that first drag.
// Pure: the chart view reads the scale from lightweight-charts and applies the result.
import type { PriceRange } from './price-wheel';

/** How far a drag goes up or down before it pans the prices, in pixels. */
const MIN_DY = 8;

/** Whether a drag of `dx`, `dy` pixels means to move the prices; one mostly sideways only scrolls time and keeps them fitted. */
export function pansPrice(dx: number, dy: number): boolean {
  return Math.abs(dy) >= MIN_DY && Math.abs(dy) * 2 >= Math.abs(dx);
}

/** `range` after dragging the chart down by `dy` pixels (up when negative), each pixel covering `perPx` of the scale. */
export function pannedRange(range: PriceRange, dy: number, perPx: number): PriceRange {
  const shift = dy * perPx;
  return { from: range.from + shift, to: range.to + shift };
}
