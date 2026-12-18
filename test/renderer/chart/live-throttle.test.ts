import { expect, it } from 'vitest';
import { LIVE_CHART_MS, throttleWait } from '../../../src/renderer/chart/live-throttle';

it('throttleWait shows the first value at once and later ones after the gap', () => {
  expect(throttleWait(-Infinity, 1_000, LIVE_CHART_MS)).toBe(0);
  expect(throttleWait(1_000, 1_100, 500)).toBe(400);
  expect(throttleWait(1_000, 1_600, 500)).toBe(0);
});
