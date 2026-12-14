import { expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import { beyond, fitLine, lineAt, lineThrough, quadFit } from '../../../src/engine/util/geometry';
import { resolveStatus } from '../../../src/engine/util/lifecycle';
import { mergeDuplicates, overlapRatio } from '../../../src/engine/util/merge';
import { classicScore, classicVolume, clamp01, positiveTarget, recencyWeight, volumeSpike } from '../../../src/engine/util/score';
import type { PatternHit, PatternStatus } from '../../../src/shared/types';
import { synth } from '../../helpers/synth';

it('fitLine and lineThrough', () => {
  const l = fitLine([{ idx: 0, price: 1 }, { idx: 2, price: 5 }, { idx: 4, price: 9 }]);
  expect(l.slope).toBeCloseTo(2, 12); expect(lineAt(l, 3)).toBeCloseTo(7, 12);
  expect(lineAt(lineThrough({ idx: 10, price: 100 }, { idx: 20, price: 110 }), 30)).toBe(120);
});
it('quadFit recovers a parabola and gives r2 = 0 for constants', () => {
  const xs = Array.from({ length: 11 }, (_, i) => i), q = quadFit(xs, xs.map(x => 2 * x * x - 3 * x + 1));
  expect(q.a).toBeCloseTo(2, 9); expect(q.b).toBeCloseTo(-3, 9); expect(q.c).toBeCloseTo(1, 9); expect(q.r2).toBeCloseTo(1, 9);
  expect(quadFit(xs, xs.map(() => 5)).r2).toBe(0);
});
it('overlapRatio uses the shorter span', () => {
  expect(overlapRatio({ startIdx: 0, endIdx: 9 }, { startIdx: 5, endIdx: 24 })).toBe(0.5);
  expect(overlapRatio({ startIdx: 0, endIdx: 9 }, { startIdx: 0, endIdx: 9 })).toBe(1);
  expect(overlapRatio({ startIdx: 0, endIdx: 9 }, { startIdx: 10, endIdx: 20 })).toBe(0);
});
it('mergeDuplicates keeps the best of each same-name overlap', () => {
  const h = (name: string, s: number, e: number, score: number): PatternHit =>
    ({ kind: 'classic', name, bias: 'bullish', status: 'confirmed', startIdx: s, endIdx: e, points: [], score });
  const out = mergeDuplicates([h('double_top', 0, 20, 0.5), h('double_top', 2, 20, 0.9), h('double_bottom', 0, 20, 0.4), h('double_top', 30, 50, 0.3)], 0.6);
  expect(out.map(x => [x.name, x.startIdx, x.score])).toEqual([['double_bottom', 0, 0.4], ['double_top', 2, 0.9], ['double_top', 30, 0.3]]);
});
it('mergeDuplicates breaks score ties by status, then by the later end', () => {
  const h = (status: PatternStatus, e: number): PatternHit =>
    ({ kind: 'divergence', name: 'regular_bullish_rsi', bias: 'bullish', status, startIdx: 60, endIdx: e, points: [], score: 0.8 });
  expect(mergeDuplicates([h('forming', 85), h('breakout', 91), h('forming', 85)], 0.6)).toEqual([h('breakout', 91)]);
  expect(mergeDuplicates([h('confirmed', 85), h('confirmed', 88)], 0.6).map(x => x.endIdx)).toEqual([88]);
});
it('mergeDuplicates prefers the more advanced status over a later end, and the earlier start on a full tie', () => {
  const h = (status: PatternStatus, s: number, e: number): PatternHit =>
    ({ kind: 'divergence', name: 'regular_bullish_rsi', bias: 'bullish', status, startIdx: s, endIdx: e, points: [], score: 0.8 });
  expect(mergeDuplicates([h('forming', 60, 88), h('confirmed', 60, 85)], 0.6)).toEqual([h('confirmed', 60, 85)]);
  expect(mergeDuplicates([h('forming', 62, 85), h('forming', 60, 85)], 0.6)).toEqual([h('forming', 60, 85)]);
});
it('resolveStatus walks forward; the first event wins; failure is checked first', () => {
  const bars = [5, 7, 4, 12, 3].map((c, i) => ({ t: 20260105 + i, o: c, h: c, l: c, c, v: 1 }));
  const base = { forming: false, from: 1, baseEnd: 0 };
  expect(resolveStatus(bars, { ...base, forming: true, fails: () => true, breaks: () => true })).toEqual({ status: 'forming', endIdx: 0 });
  expect(resolveStatus(bars, { ...base, fails: j => bars[j].c < 4, breaks: j => bars[j].c > 10 })).toEqual({ status: 'breakout', endIdx: 3 });
  expect(resolveStatus(bars, { ...base, fails: j => bars[j].c === 7, breaks: j => bars[j].c === 7 })).toEqual({ status: 'failed', endIdx: 1 });
  expect(resolveStatus(bars, { ...base, fails: () => false, breaks: () => false })).toEqual({ status: 'confirmed', endIdx: 0 });
});
it('volumeSpike needs 1.5 × a positive average and ignores a zero average', () => {
  const bars = synth([80, 110], { volAt: { 25: 3000 } }), ctx = buildContext(bars);
  expect(volumeSpike(bars, ctx, 25)).toBe(1); expect(volumeSpike(bars, ctx, 24)).toBe(0);
  const dead = synth([80, 110], { vol: 0 });
  expect(volumeSpike(dead, buildContext(dead), 25)).toBe(0);
});
it('classicVolume is the volume spike on a breakout bar and 0 for every other status', () => {
  const bars = synth([80, 110], { volAt: { 25: 3000 } }), ctx = buildContext(bars);
  expect(classicVolume(bars, ctx, 'breakout', 25)).toBe(1);
  expect(classicVolume(bars, ctx, 'breakout', 24)).toBe(0);
  for (const status of ['forming', 'confirmed', 'failed'] as const) expect(classicVolume(bars, ctx, status, 25)).toBe(0);
});
it('scores clamp and weight 0.5 / 0.3 / 0.2', () => {
  expect(clamp01(NaN)).toBe(0); expect(clamp01(-1)).toBe(0); expect(clamp01(2)).toBe(1);
  expect(classicScore(DEFAULTS, 1, 1, 1)).toBe(1);
  expect(classicScore(DEFAULTS, 0.5, 0.5, 0)).toBeCloseTo(0.4, 12);
  expect(classicScore(DEFAULTS, NaN, 2, 0)).toBeCloseTo(0.3, 12);
  expect(recencyWeight(80, 200, 120)).toBe(0.5);
});
it('quadFit converts back from the centred x, so a window far from index 0 still recovers the parabola', () => {
  const xs = Array.from({ length: 11 }, (_, i) => 2000 + i), q = quadFit(xs, xs.map(x => 0.5 * x * x - 2 * x + 3));
  expect(q.a).toBeCloseTo(0.5, 9); expect(q.b).toBeCloseTo(-2, 5); expect(q.c).toBeCloseTo(3, 3); expect(q.r2).toBeCloseTo(1, 9);
});
it('quadFit scores a noisy parabola below 1, and degenerate inputs stay finite with r2 = 0', () => {
  const xs = Array.from({ length: 11 }, (_, i) => i), noisy = quadFit(xs, xs.map(x => x * x + (x % 2 === 0 ? 3 : -3)));
  expect(noisy.r2).toBeGreaterThan(0.9); expect(noisy.r2).toBeLessThan(1);
  expect(quadFit([4, 4, 5], [1, 2, 3])).toEqual({ a: 0, b: 0, c: 2, r2: 0 });
  expect(quadFit([], [])).toEqual({ a: 0, b: 0, c: 0, r2: 0 });
});
it('quadFit gives r2 = 0 for a constant non-integer window, where float noise would otherwise leave r2 far below 0', () => {
  for (const [price, count] of [[4321.0987654321, 25], [1234.5678, 40], [3333.3333333, 40]]) {
    const xs = Array.from({ length: count }, (_, i) => i), q = quadFit(xs, xs.map(() => price));
    expect(q.r2).toBe(0); expect(q.a).toBeCloseTo(0, 9); expect(q.b).toBeCloseTo(0, 6); expect(q.c).toBeCloseTo(price, 6);
  }
});
it('fitLine and lineThrough stay finite for empty and vertical input', () => {
  expect(fitLine([])).toEqual({ slope: 0, intercept: 0 });
  expect(fitLine([{ idx: 5, price: 10 }, { idx: 5, price: 20 }])).toEqual({ slope: 0, intercept: 15 });
  expect(lineThrough({ idx: 5, price: 10 }, { idx: 5, price: 20 })).toEqual({ slope: 0, intercept: 10 });
});
it('mergeDuplicates drops at exactly minOverlap and does not reorder or mutate its input', () => {
  const h = (s: number, e: number, score: number): PatternHit =>
    ({ kind: 'classic', name: 'triangle', bias: 'neutral', status: 'forming', startIdx: s, endIdx: e, points: [], score });
  const input = [h(4, 13, 0.4), h(0, 9, 0.5)], copy = [...input];
  expect(mergeDuplicates(input, 0.6)).toEqual([h(0, 9, 0.5)]);
  expect(mergeDuplicates(input, 0.61).map(x => x.startIdx)).toEqual([0, 4]);
  expect(input).toEqual(copy);
});
it('recencyWeight is 1 at the last bar and halves every half-life', () => {
  expect(recencyWeight(200, 200, 120)).toBe(1); expect(recencyWeight(-40, 200, 120)).toBe(0.25);
});
it('positiveTarget keeps a positive finite projection and drops any other', () => {
  expect(positiveTarget(121.5)).toEqual({ target: 121.5 });
  expect(positiveTarget(1e-6)).toEqual({ target: 1e-6 });
  for (const x of [0, -0, -21.2, NaN, Infinity, -Infinity]) expect('target' in positiveTarget(x), String(x)).toBe(false);
});
it('beyond is strict past float noise: 1e-9 of the line value, on the given side only', () => {
  // at 100 the noise allowance is 1e-7
  expect(beyond(100, 100, 1)).toBe(false); expect(beyond(100, 100, -1)).toBe(false);
  expect(beyond(100 + 5e-8, 100, 1)).toBe(false); expect(beyond(100 - 5e-8, 100, -1)).toBe(false);
  expect(beyond(100 + 2e-7, 100, 1)).toBe(true); expect(beyond(100 - 2e-7, 100, -1)).toBe(true);
  expect(beyond(100 + 2e-7, 100, -1)).toBe(false); expect(beyond(100 - 2e-7, 100, 1)).toBe(false);
  // the allowance scales with the line value's magnitude, also below zero (the negated prices of a bear flag)
  expect(beyond(-100 + 2e-7, -100, 1)).toBe(true); expect(beyond(-100 + 5e-8, -100, 1)).toBe(false);
  expect(beyond(1e-300, 0, 1)).toBe(true);
  expect(beyond(NaN, 100, 1)).toBe(false); expect(beyond(100, NaN, -1)).toBe(false);
});
