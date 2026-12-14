// Fixture-free indicator checks. The parity suite against the research engine lives in test-private/engine/.
import { expect, it } from 'vitest';
import { sma } from '../../src/engine/indicators/ma';
import { rsi } from '../../src/engine/indicators/rsi';

it('warm-up is NaN and rsi is 100 without losses', () => {
  const up = Array.from({ length: 16 }, (_, i) => 100 + i);
  expect(sma(up, 5).slice(0, 4).every(Number.isNaN)).toBe(true);
  expect(sma(up, 5)[4]).toBe(102);
  expect(Number.isNaN(rsi(up, 14)[13])).toBe(true);
  expect(rsi(up, 14)[14]).toBe(100);
});
it('rsi of an empty series is empty', () => expect(rsi([], 14)).toEqual([]));
