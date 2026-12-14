import { describe, expect, it } from 'vitest';
import { doubleDetector } from '../../../src/engine/classic/double';
import { run } from '../../helpers/detect';
import { REG_BULL_ANCHORS } from '../../helpers/app-db';
import { barsFromCloses, osc, pathCloses, synth } from '../../helpers/synth';

it('double bottom breaks out above the neckline', () => {
  const hits = run(doubleDetector, synth([130, 100, 110, 100, 125], { volAt: { 61: 3000 } }));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'breakout',
    startIdx: 30, endIdx: 61, target: 121.5, invalidation: 99.5, score: 1 });
  expect(hits[0].points).toEqual([{ idx: 30, price: 99.5, role: 'trough1' }, { idx: 40, price: 110.5, role: 'neck' }, { idx: 50, price: 99.5, role: 'trough2' }]);
  expect(hits[0].lines).toEqual([{ from: { idx: 30, price: 110.5 }, to: { idx: 61, price: 110.5 }, role: 'neckline' }]);
});
it('double top mirrors it', () => {
  expect(run(doubleDetector, synth([70, 100, 90, 100, 75], { volAt: { 61: 3000 } }))).toMatchObject([
    { name: 'double_top', bias: 'bearish', status: 'breakout', startIdx: 30, endIdx: 61, target: 78.5, invalidation: 100.5 }]);
});
it('truncated double bottom is forming, then confirmed', () => {
  const bars = synth([130, 100, 110, 100, 125]);
  expect(run(doubleDetector, bars.slice(0, 53))).toMatchObject([{ name: 'double_bottom', status: 'forming', endIdx: 50 }]);
  expect(run(doubleDetector, bars.slice(0, 58))).toMatchObject([{ name: 'double_bottom', status: 'confirmed', endIdx: 50 }]);
});
it('a close below the lows fails it', () => {
  expect(run(doubleDetector, synth([130, 100, 110, 100, 108, 95]))).toMatchObject([{ name: 'double_bottom', status: 'failed', endIdx: 67 }]);
});
it('accepts troughs exactly 0.5 ATR apart (no fit credit), and a volume spike only counts on a breakout', () => {
  // fit 0, shape 9/10 → 0.3 · 0.9; the spike on the second trough's bar (idx 49) earns nothing while the pattern is confirmed
  const hits = run(doubleDetector, synth([130, 100, 110, 101, 125], { volAt: { 49: 3000 } }).slice(0, 56));
  expect(hits).toMatchObject([{ name: 'double_bottom', status: 'confirmed', startIdx: 30, endIdx: 49, invalidation: 99.5 }]);
  expect(hits[0].score).toBeCloseTo(0.27, 12);
});
it('a pattern taller than its neckline is high projects no target at all, not one at zero or below', () => {
  // neckline 9.5, peaks 30.5: the measured move would put the target at 9.5 − 21 = −11.5
  const [hit] = run(doubleDetector, synth([5, 30, 10, 30, 5]));
  expect(hit).toMatchObject({ name: 'double_top', status: 'breakout', startIdx: 25, endIdx: 86, invalidation: 30.5 });
  expect('target' in hit).toBe(false);
});
it('rejects troughs more than 0.5 ATR apart or fewer than 10 bars apart', () => {
  expect(run(doubleDetector, synth([130, 100, 110, 102, 125]))).toEqual([]);
  expect(run(doubleDetector, synth([130, 100, 104, 100, 125]))).toEqual([]);
});

// Spec §3.3: a prior trend, real pivots (no lone wicks) and a real rebound.
const mirror = (closes: number[]) => closes.map(c => 230 - c);          // a top is a bottom turned upside down
const bottomCloses = (): number[] => pathCloses([130, 100, 110, 100, 125]);
// 30 bars down to a first low at idx 30, then a rebound whose closes reaching the halfway line (neck about 107.5, so
// 103.75) number exactly n; the second low sits 14 bars later and the series runs on up.
const reboundCloses = (n: 1 | 2): number[] => [
  ...pathCloses([130, 100]),
  100.5, 101, 101.5, 102, 102.5, 103, ...(n === 1 ? [107] : [107, 107]), 103, 102.5, 102, 101.5, 101, 100.5, 100,
  ...pathCloses([100, 120]).slice(1),
];
const flatThenBottom = (): number[] => [...osc(100, 30), ...pathCloses([100, 110, 100, 125]).slice(1)];

describe.each([['bottom', 'double_bottom', (c: number[]) => c], ['top', 'double_top', mirror]] as const)('double %s rules', (_kind, name, tx) => {
  const hitsOf = (closes: number[]) => run(doubleDetector, barsFromCloses(tx(closes))).filter(h => h.name === name);

  it('the passing fixture is found', () => {
    expect(hitsOf(bottomCloses())).toHaveLength(1);
  });
  it('a pattern with no move before it is rejected, the same one after a move is found', () => {
    expect(hitsOf(pathCloses([100, 110, 100, 125]))).toEqual([]);
    expect(hitsOf(flatThenBottom())).toEqual([]);
    expect(hitsOf(pathCloses([90, 104, 100, 110, 100, 125]))).toEqual([]);           // only 2.5 ATR of decline before the first low
    expect(hitsOf(pathCloses([130, 100, 110, 100, 125]))).toHaveLength(1);
  });
  it('a first pivot within 9 bars of the series start is rejected without throwing', () => {
    expect(() => hitsOf(pathCloses([109, 100, 110, 100, 125]))).not.toThrow();
    expect(hitsOf(pathCloses([109, 100, 110, 100, 125]))).toEqual([]);
    expect(hitsOf(pathCloses([114, 100, 110, 100, 125]))).toHaveLength(1);           // 14 bars before it: ATR exists and the window is enough
  });
  it('lone-wick lows (or highs) are rejected', () => {
    const bars = barsFromCloses(tx(bottomCloses()));
    // pushes the wick of each bar 6 (3 ATR) further out, keeping its close: down for a low, up for a high
    const wicked = (idxs: number[], low: boolean) => bars.map((b, i) => (!idxs.includes(i) ? b : low ? { ...b, l: b.l - 6 } : { ...b, h: b.h + 6 }));
    const bottom = name === 'double_bottom';
    expect(run(doubleDetector, wicked([30, 50], bottom)).filter(h => h.name === name)).toEqual([]);   // both extremes lone wicks
    expect(run(doubleDetector, wicked([40], !bottom)).filter(h => h.name === name)).toEqual([]);      // the middle pivot a lone wick
  });
  it('a one-bar rebound is rejected, a two-bar rebound is found', () => {
    expect(hitsOf(reboundCloses(1))).toEqual([]);
    expect(hitsOf(reboundCloses(2))).toHaveLength(1);
  });
});

it('the smoke seed double bottom is still detected', () => {
  expect(run(doubleDetector, synth(REG_BULL_ANCHORS)).map(h => h.name)).toContain('double_bottom');
});
