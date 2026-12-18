import { expect, it } from 'vitest';
import { indicatorInputs, sameInputs } from '../../../src/renderer/chart/indicator-inputs';
import type { ChartPayload } from '../../../src/shared/ipc';

const base = {
  code: 'BULL', tf: '5m', adjusted: true, bars: [{ t: 202612180900, o: 1, h: 1, l: 1, c: 1, v: 1 }], flow: { state: 'off' },
  orderflow: { state: 'off', fetching: false }, book: { state: 'off' },
} as unknown as ChartPayload;

it('a new book keeps the inputs of an indicator that does not read it', () => {
  const next = { ...base, book: { state: 'off' } } as unknown as ChartPayload;
  expect(sameInputs(indicatorInputs('rsi', base), indicatorInputs('rsi', next))).toBe(true);
  expect(sameInputs(indicatorInputs('bookPressure', base), indicatorInputs('bookPressure', next))).toBe(false);
});

it('new bars, flow or order flow change every indicator\'s inputs', () => {
  expect(sameInputs(indicatorInputs('rsi', base), indicatorInputs('rsi', { ...base, bars: [...base.bars] }))).toBe(false);
  expect(sameInputs(indicatorInputs('rsi', base), indicatorInputs('rsi', { ...base, flow: { state: 'off' } } as unknown as ChartPayload))).toBe(false);
  expect(sameInputs(indicatorInputs('delta', base), indicatorInputs('delta', { ...base, orderflow: { state: 'off', fetching: false } }))).toBe(false);
});
