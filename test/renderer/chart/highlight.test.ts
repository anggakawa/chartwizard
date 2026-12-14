import { expect, it } from 'vitest';
import { HIGHLIGHT_MS, highlightStrength } from '../../../src/renderer/chart/HighlightPrimitive';

it('the highlight holds for a second, then fades out by three', () => {
  expect(HIGHLIGHT_MS).toBe(3000);
  expect(highlightStrength(0)).toBe(1);
  expect(highlightStrength(1000)).toBe(1);
  expect(highlightStrength(2000)).toBeCloseTo(0.5, 6);
  expect(highlightStrength(3000)).toBe(0);
  expect(highlightStrength(10_000)).toBe(0);
});
