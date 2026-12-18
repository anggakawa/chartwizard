import { expect, it } from 'vitest';
import { planIndicatorUpdate, seriesSignature, tailFrom } from '../../../src/renderer/chart/indicator-series';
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

const ln = (values: number[], extra: Partial<IndicatorLine> = {}): IndicatorLine => ({ label: 'x', values, color: '#111', kind: 'line', ...extra });
const ts = (n: number) => Array.from({ length: n }, (_, i) => ({ t: 202612180900 + i * 5 }));

it('tailFrom sends only the last point when a live quote changed the last bar', () => {
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(4), [ln([1, 2, 3, 9])])).toBe(3);
});

it('tailFrom sends the previous last and the new point when a bar was added', () => {
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(5), [ln([1, 2, 3, 5, 6])])).toBe(3);
});

it('tailFrom asks for every point when an earlier value changed', () => {
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(4), [ln([1, 7, 3, 4])])).toBeNull();
});

it('tailFrom treats NaN warm-up values as equal', () => {
  expect(tailFrom(ts(3), [ln([NaN, 2, 3])], ts(3), [ln([NaN, 2, 4])])).toBe(2);
});

it('tailFrom asks for every point for other bars, another line count, colour or per-bar colours', () => {
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(6), [ln([1, 2, 3, 4, 5, 6])])).toBeNull();
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(4).map(b => ({ t: b.t + 1 })), [ln([1, 2, 3, 4])])).toBeNull();
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(4), [ln([1, 2, 3, 4]), ln([1, 2, 3, 4])])).toBeNull();
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4])], ts(4), [ln([1, 2, 3, 4], { color: '#222' })])).toBeNull();
  expect(tailFrom(ts(4), [ln([1, 2, 3, 4], { colors: ['a', 'a', 'a', 'a'] })], ts(4), [ln([1, 2, 3, 4], { colors: ['a', 'b', 'a', 'a'] })])).toBeNull();
});
