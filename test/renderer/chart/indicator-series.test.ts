import { expect, it } from 'vitest';
import { planIndicatorUpdate, seriesSignature } from '../../../src/renderer/chart/indicator-series';
import type { IndicatorLine } from '../../../src/renderer/chart/indicators';

const sig = (uid: string, signature = 'pane|line') => ({ uid, signature });

it('a new uid is added, a gone one removed, an unchanged one updated in place', () => {
  const plan = planIndicatorUpdate(new Map([['a', 'pane|line'], ['b', 'price|line']]), [sig('b', 'price|line'), sig('c')]);
  expect(plan).toEqual({ remove: ['a'], add: ['c'], update: ['b'], rebuild: [] });
});

it('removing the middle of three pane indicators touches only that one', () => {
  const prev = new Map([['macd', 'pane|histogram,line,line'], ['rsi', 'pane|line'], ['stoch', 'pane|line,line']]);
  const plan = planIndicatorUpdate(prev, [sig('macd', 'pane|histogram,line,line'), sig('stoch', 'pane|line,line')]);
  expect(plan).toEqual({ remove: ['rsi'], add: [], update: ['macd', 'stoch'], rebuild: [] });
});

it('a changed signature (an MMA with fewer lines) is rebuilt, not added', () => {
  expect(planIndicatorUpdate(new Map([['m', 'price|line,line,line,line']]), [sig('m', 'price|line,line')]).rebuild).toEqual(['m']);
});

it('the signature counts series lines only, not Fibonacci levels', () => {
  const l = (kind: IndicatorLine['kind']): IndicatorLine => ({ label: kind, values: [], color: '#000000', kind });
  expect(seriesSignature('pane', [l('histogram'), l('line')])).toBe('pane|histogram,line');
  expect(seriesSignature('price', [l('level'), l('level')])).toBe('price|');
});
