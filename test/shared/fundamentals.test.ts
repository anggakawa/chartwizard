import { expect, it } from 'vitest';
import { FUNDAMENTALS_DAYS, fundamentalsCalls, fundamentalsMonthly, isFundamentalsSource } from '../../src/shared/fundamentals';

it('prices a refresh and a month of refreshes every 14 days', () => {
  expect(FUNDAMENTALS_DAYS).toBe(14);
  expect(fundamentalsCalls(843, 3)).toBe(281);
  expect(fundamentalsMonthly(843, 3)).toBe(602); // 281 × 30 / 14
  expect(fundamentalsMonthly(7, 3)).toBe(6); // 3 × 30 / 14
  expect(fundamentalsCalls(0, 3)).toBe(0);
  expect(fundamentalsCalls(5, 0)).toBe(5);
});

it('knows its sources', () => {
  expect(isFundamentalsSource('arthara')).toBe(true);
  expect(isFundamentalsSource('eodhd')).toBe(false);
});
