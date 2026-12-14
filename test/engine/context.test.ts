import { expect, it } from 'vitest';
import { buildContext } from '../../src/engine/context';
import { uniquePivots, zigzag } from '../../src/engine/pivots/zigzag';
import { synth } from '../helpers/synth';

const bars = synth([80, 100, 90, 104, 95]);
const ctx = buildContext(bars);
it('precomputes indicator arrays of length n', () => {
  for (const k of ['atr', 'rsi', 'smaFast', 'smaSlow', 'volAvg'] as const) expect(ctx[k]).toHaveLength(54);
  expect(ctx.atr[30]).toBe(2);
  expect(ctx.smaFast[9]).toBe(84.5);
  expect(ctx.volAvg[19]).toBe(1000);
});
it('one pivot set per configured scale, in order', () => {
  expect(ctx.pivots.map(s => s.k)).toEqual([2, 3.5, 6]);
  expect(ctx.pivots[0].pivots).toEqual(zigzag(bars, ctx.atr, 2));
  expect(buildContext(bars, { pivotScales: [3.5] }).pivots).toHaveLength(1);
});
it('uniquePivots dedupes across scales and prefers confirmed copies', () => {
  expect(uniquePivots(ctx.pivots, false).map(p => [p.idx, p.confirmedAt])).toEqual([[20, 24], [30, 34], [44, 48], [53, -1]]);
  expect(uniquePivots(ctx.pivots, true).map(p => p.idx)).toEqual([20, 30, 44]);
});
it('buildContext rejects out-of-order bars', () => {
  expect(() => buildContext([bars[1], bars[0]])).toThrow(/ascending/);
});
it('tiny series: every scale has one candidate pivot', () => {
  const tiny = buildContext(synth([80, 85]));                  // 6 bars, ATR all NaN
  expect(tiny.atr.every(Number.isNaN)).toBe(true);
  for (const s of tiny.pivots) expect(s.pivots).toEqual([{ idx: 5, price: 85.5, type: 'H', confirmedAt: -1 }]);
  const empty = buildContext([]);
  for (const k of ['atr', 'rsi', 'smaFast', 'smaSlow', 'volAvg'] as const) expect(empty[k], k).toHaveLength(0);
  expect(empty.pivots.every(s => s.pivots.length === 0)).toBe(true);
});
