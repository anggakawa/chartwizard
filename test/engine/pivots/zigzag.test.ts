import { expect, it } from 'vitest';
import { atr } from '../../../src/engine/indicators/volatility';
import { uniquePivots, zigzag, type Pivot } from '../../../src/engine/pivots/zigzag';
import type { Bar } from '../../../src/shared/types';
import { barsFromCloses, flatBars, pathCloses, synth } from '../../helpers/synth';

const bars = synth([80, 100, 90, 104, 95]);      // 54 bars; anchors at idx 0, 20, 30, 44, 53
const a = atr(bars, 14);
it('unit-step bars have ATR exactly 2 after warm-up', () => {
  expect(Number.isNaN(a[13])).toBe(true);
  expect(a.slice(14).every(x => x === 2)).toBe(true);
});
it('k = 2 confirms after a 4-point reversal and ends with a candidate', () => {
  expect(zigzag(bars, a, 2)).toEqual([
    { idx: 20, price: 100.5, type: 'H', confirmedAt: 24 },
    { idx: 30, price: 89.5, type: 'L', confirmedAt: 34 },
    { idx: 44, price: 104.5, type: 'H', confirmedAt: 48 },
    { idx: 53, price: 94.5, type: 'L', confirmedAt: -1 },
  ]);
});
it('k = 3.5 confirms later', () => {
  expect(zigzag(bars, a, 3.5).map(p => p.confirmedAt)).toEqual([27, 37, 51, -1]);
});
it('k = 6 sees only the running high as a candidate', () => {
  expect(zigzag(bars, a, 6)).toEqual([{ idx: 44, price: 104.5, type: 'H', confirmedAt: -1 }]);
});
it('empty input has no pivots', () => expect(zigzag([], [], 2)).toEqual([]));
it('zero ATR confirms no pivot', () => {
  const flat = flatBars(50, 30), fa = atr(flat, 14);
  expect(fa[29]).toBe(0);
  expect(zigzag(flat, fa, 2)).toEqual([{ idx: 0, price: 50, type: 'H', confirmedAt: -1 }]);
});

// Long-wick fixtures: bars from `closes` with some bars' h/l overridden, under a constant ATR of 2 (threshold 4 at k = 2).
const wicked = (closes: number[], patch: Record<number, Partial<Bar>>) =>
  barsFromCloses(closes).map((b, i) => ({ ...b, ...patch[i] }));
const atr2 = (bars: Bar[]) => bars.map(() => 2);
it('a long-wick low before the confirming bar becomes the L pivot', () => {
  // H 100.5 at 20; bar 21 closes 97 (> 96.5, no confirmation) with low 95; bar 22 closes 96 (low 95.6) and confirms.
  const bars = wicked([...pathCloses([80, 100]), 97, ...pathCloses([96, 104])], { 21: { l: 95 }, 22: { l: 95.6 } });
  expect(zigzag(bars, atr2(bars), 2)).toEqual([
    { idx: 20, price: 100.5, type: 'H', confirmedAt: 22 },
    { idx: 21, price: 95, type: 'L', confirmedAt: 25 },
    { idx: 30, price: 104.5, type: 'H', confirmedAt: -1 },
  ]);
});
it('a long-wick high before the confirming bar becomes the H pivot', () => {
  // L 99.5 at 20; bar 21 closes 103 (< 103.5, no confirmation) with high 105; bar 22 closes 104 (high 104.4) and confirms.
  const bars = wicked([...pathCloses([120, 100]), 103, ...pathCloses([104, 96])], { 21: { h: 105 }, 22: { h: 104.4 } });
  expect(zigzag(bars, atr2(bars), 2)).toEqual([
    { idx: 0, price: 121.5, type: 'H', confirmedAt: 3 },
    { idx: 20, price: 99.5, type: 'L', confirmedAt: 22 },
    { idx: 21, price: 105, type: 'H', confirmedAt: 25 },
    { idx: 30, price: 95.5, type: 'L', confirmedAt: -1 },
  ]);
});
it('an extreme between a new pivot and its confirming bar seeds the pivot after it', () => {
  // H(20) is confirmed at 23 with L = the bar-21 wick; bar 22's high 99.8 then lies between that L and the
  // L's own confirmation at 24, so it, not bar 24's 99.5, is the next H.
  const bars = wicked([...pathCloses([80, 100]), 97, 98, 96, ...pathCloses([99, 94])], { 21: { l: 95 }, 22: { h: 99.8 } });
  expect(zigzag(bars, atr2(bars), 2)).toEqual([
    { idx: 20, price: 100.5, type: 'H', confirmedAt: 23 },
    { idx: 21, price: 95, type: 'L', confirmedAt: 24 },
    { idx: 22, price: 99.8, type: 'H', confirmedAt: 28 },
    { idx: 29, price: 93.5, type: 'L', confirmedAt: -1 },
  ]);
});
it('uniquePivots lets a later confirmed copy replace an earlier candidate', () => {
  const candidate: Pivot = { idx: 44, price: 104.5, type: 'H', confirmedAt: -1 };
  const confirmed: Pivot = { ...candidate, confirmedAt: 48 };
  expect(uniquePivots([{ k: 6, pivots: [candidate] }, { k: 2, pivots: [confirmed] }], false)).toEqual([confirmed]);
});
