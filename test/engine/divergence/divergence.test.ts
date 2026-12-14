import { expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import { detectDivergence, divergenceDetector, type Oscillator } from '../../../src/engine/divergence/divergence';
import { run } from '../../helpers/detect';
import { synth } from '../../helpers/synth';

const named = (bars: ReturnType<typeof synth>, name: string) => run(divergenceDetector, bars).filter(h => h.name === name);

const REG_BULL = [100, 130, 100, 112, 99, 115];    // lows 99.5 @60, 98.5 @85; RSI 10.83 → 24.18
it('regular bullish: lower low, higher RSI low', () => {
  const hits = named(synth(REG_BULL), 'regular_bullish_rsi');
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ kind: 'divergence', bias: 'bullish', status: 'breakout', startIdx: 60, endIdx: 91, invalidation: 98.5, score: 1 });
  expect(hits[0].points).toEqual([{ idx: 60, price: 99.5, role: 'p1' }, { idx: 85, price: 98.5, role: 'p2' }]);
  const r = hits[0].lines!.find(l => l.role === 'rsi')!;
  expect([r.from.idx, r.to.idx]).toEqual([60, 85]);
  expect(r.from.price).toBeCloseTo(10.83, 1); expect(r.to.price).toBeCloseTo(24.18, 1);
});
it('regular bearish: higher high, lower RSI high', () => {
  expect(named(synth([100, 70, 100, 88, 101, 85]), 'regular_bearish_rsi')).toMatchObject([{ bias: 'bearish', status: 'breakout', startIdx: 60, endIdx: 91, score: 1 }]);
});
it('hidden bullish and hidden bearish', () => {
  expect(named(synth([100, 120, 104, 130, 106, 125, 108, 135]), 'hidden_bullish_rsi')).toMatchObject([{ startIdx: 36, status: 'breakout', endIdx: 94 }]);
  expect(named(synth([100, 80, 96, 70, 94, 75, 92, 65]), 'hidden_bearish_rsi')).toMatchObject([{ startIdx: 36, status: 'breakout', endIdx: 94 }]);
});
it('a lower low with a lower RSI low is not a bullish divergence', () => {
  expect(run(divergenceDetector, synth([100, 110, 96, 104, 80, 95])).filter(h => h.bias === 'bullish')).toEqual([]);
});
it('second low still a candidate is forming', () => {
  expect(named(synth(REG_BULL).slice(0, 88), 'regular_bullish_rsi')).toMatchObject([{ status: 'forming', endIdx: 85 }]);
  // p2 on the last bar: the ±2 RSI window clamps to [83, 85]; RSI is causal, so o2 is unchanged
  expect(named(synth(REG_BULL).slice(0, 86), 'regular_bullish_rsi')).toMatchObject([{ status: 'forming', endIdx: 85 }]);
});
it('a breakout at one scale wins over a candidate at another', () => {
  // n = 92: k = 2 confirmed L85 at 89 and RSI crosses 50 at 91; at k = 3.5 and 6 L85 is still a candidate; scores tie
  expect(named(synth(REG_BULL).slice(0, 92), 'regular_bullish_rsi')).toMatchObject([{ status: 'breakout', endIdx: 91 }]);
});
it('a run of tied RSI extremes uses the bar nearest the price pivot', () => {
  // RSI is 100 on idx 26–30; taking idx 28 would let RSI 100 at 29–30 cross the line to H60 (RSI ≈ 88.1)
  expect(named(synth([60, 90, 80, 100, 80, 90, 65]), 'regular_bearish_rsi'))
    .toMatchObject([{ startIdx: 30, points: [{ idx: 30, role: 'p1' }, { idx: 60, role: 'p2' }] }]);
});
it('outside the bullish zone the score is halved', () => {
  const bars = synth(REG_BULL), ctx = buildContext(bars), d = DEFAULTS.divergence;
  const hits = detectDivergence(bars, ctx, { id: 'rsi', values: ctx.rsi, minDiff: d.minDiff, bullZoneMax: 5, bearZoneMin: d.bearZoneMin, midline: d.midline });
  expect(hits.find(h => h.name === 'regular_bullish_rsi')!.score).toBe(0.5);
});

// --- Rule and boundary tests. The oscillator is injected where a rule cannot be isolated with real RSI. ---
//
// REG_BULL: RSI (idx 56–63)  14.56 13.52 12.56 11.66 10.83 17.20 23.11 28.60   (min 10.83 @60)
//           RSI (idx 84–91)  26.0 24.18 29.6 34.6 39.3 43.6 47.7 51.4          (min 24.18 @85, crosses 50 at 91)
// REG_BEAR: RSI (idx 84–91)  73.96 75.82 70.41 65.38 60.71 56.37 52.35 48.61   (max 75.82 @85, crosses 50 at 91)
const REG_BEAR = [100, 70, 100, 88, 101, 85];      // highs 100.5 @60, 101.5 @85; RSI 89.17 → 75.82
const D = DEFAULTS.divergence;
const BULL = synth(REG_BULL), BEAR = synth(REG_BEAR);
const BULL_CTX = buildContext(BULL), BEAR_CTX = buildContext(BEAR);

const osc = (values: number[], o: Partial<Oscillator> = {}): Oscillator =>
  ({ id: 'rsi', values, minDiff: D.minDiff, bullZoneMax: D.bullZoneMax, bearZoneMin: D.bearZoneMin, midline: D.midline, ...o });
const patched = (values: number[], changes: Record<number, number>) => values.map((v, i) => changes[i] ?? v);
const bull = (values: number[] = BULL_CTX.rsi, o?: Partial<Oscillator>, bars = BULL, ctx = BULL_CTX) =>
  detectDivergence(bars, ctx, osc(values, o)).filter(h => h.name === 'regular_bullish_rsi');
const bear = (values: number[] = BEAR_CTX.rsi, o?: Partial<Oscillator>, bars = BEAR, ctx = BEAR_CTX) =>
  detectDivergence(bars, ctx, osc(values, o)).filter(h => h.name === 'regular_bearish_rsi');
const oscLine = (h: { lines?: { from: { idx: number; price: number }; to: { idx: number; price: number }; role: string }[] }) =>
  h.lines!.find(l => l.role === 'rsi')!;
const [O1, O2] = [BULL_CTX.rsi[60], BULL_CTX.rsi[85]];

/** The detector run with `divergence` as the whole cfg.divergence group. */
function viaDetector(bars: typeof BULL, divergence: typeof D, name: string) {
  return divergenceDetector.detect(bars, buildContext(bars, { divergence })).filter(h => h.name === name);
}

it('pivots must be minBars to maxBars apart, both ends inclusive (here 25 bars)', () => {
  const at = (minBars: number, maxBars: number) => viaDetector(BULL, { ...D, minBars, maxBars }, 'regular_bullish_rsi');
  expect(at(25, 25)).toHaveLength(1);
  expect(at(26, 60)).toEqual([]);
  expect(at(5, 24)).toEqual([]);
});

it('the detector is the RSI detector and takes every threshold from cfg.divergence', () => {
  expect(divergenceDetector).toMatchObject({ name: 'divergence_rsi', kind: 'divergence' });
  expect(viaDetector(BULL, { ...D, minDiff: 20 }, 'regular_bullish_rsi')).toEqual([]);
  expect(viaDetector(BULL, { ...D, bullZoneMax: 5 }, 'regular_bullish_rsi')).toMatchObject([{ score: 0.5 }]);
  expect(viaDetector(BEAR, { ...D, bearZoneMin: 95 }, 'regular_bearish_rsi')).toMatchObject([{ score: 0.5 }]);
  expect(viaDetector(BULL, { ...D, midline: 40 }, 'regular_bullish_rsi')).toMatchObject([{ endIdx: 89 }]);
  expect(viaDetector(BULL, { ...D, fullScoreDiff: 2 * (O2 - O1) }, 'regular_bullish_rsi')[0].score).toBeCloseTo(0.75, 12);
});

it('the oscillator names the hit and its line; there is no target', () => {
  const [h] = detectDivergence(BULL, BULL_CTX, osc(BULL_CTX.rsi, { id: 'macd' }));
  expect(h).toMatchObject({ name: 'regular_bullish_macd', kind: 'divergence' });
  expect(h.lines!.map(l => l.role)).toEqual(['price', 'macd']);
  expect(h.lines![0]).toEqual({ from: { idx: 60, price: 99.5 }, to: { idx: 85, price: 98.5 }, role: 'price' });
  expect('target' in h).toBe(false);
  expect(named(BULL, 'regular_bullish_rsi')[0].invalidation).toBe(98.5);
});

it('the oscillator moves by at least minDiff (inclusive)', () => {
  expect(bull(BULL_CTX.rsi, { minDiff: O2 - O1 })).toHaveLength(1);
  expect(bull(BULL_CTX.rsi, { minDiff: O2 - O1 + 1e-9 })).toEqual([]);
});

it('equal pivot prices are neither regular nor hidden', () => {
  // lows 99.5 and 99.5 with RSI rising, highs 100.5 and 100.5 with RSI rising: only the equal-price test rejects them
  expect(run(divergenceDetector, synth([100, 130, 100, 112, 100, 115]))).toEqual([]);
  expect(run(divergenceDetector, synth([100, 85, 100, 70, 100, 85])).filter(h => h.bias === 'bearish')).toEqual([]);
});

it('the oscillator extreme is searched within ±extremeWindow of each pivot, ends inclusive', () => {
  const to = (changes: Record<number, number>) => {
    const r = oscLine(bull(patched(BULL_CTX.rsi, changes))[0]);
    return [r.from.idx, r.to.idx];
  };
  expect(to({})).toEqual([60, 85]);
  expect(to({ 58: 9 })).toEqual([58, 85]);     // p1 − 2
  expect(to({ 62: 9 })).toEqual([62, 85]);     // p1 + 2
  expect(to({ 83: 20 })).toEqual([60, 83]);    // p2 − 2
  expect(to({ 87: 20 })).toEqual([60, 87]);    // p2 + 2
  expect(to({ 57: 9, 88: 20 })).toEqual([60, 85]);   // p1 − 3 and p2 + 3 are outside the windows
  // p1 + 3 and p2 − 3 are outside too, so they stay in the line's interior, where a dip below the line rejects the pair
  expect(bull(patched(BULL_CTX.rsi, { 63: 9 }))).toEqual([]);
  expect(bull(patched(BULL_CTX.rsi, { 82: 20 }))).toEqual([]);
});

it('NaN is ignored when searching for the oscillator extreme, and a window of only NaN gives no divergence', () => {
  const r = oscLine(bull(patched(BULL_CTX.rsi, { 83: NaN, 84: NaN }))[0]);
  expect([r.from.idx, r.to.idx]).toEqual([60, 85]);
  expect(bull(patched(BULL_CTX.rsi, { 83: NaN, 84: NaN, 85: NaN, 86: NaN, 87: NaN }))).toEqual([]);
  expect(bull(patched(BULL_CTX.rsi, { 58: NaN, 59: NaN, 60: NaN, 61: NaN, 62: NaN }))).toEqual([]);
});

it('equally good oscillator extremes at the same distance resolve to the earlier bar', () => {
  const r = oscLine(bull(patched(BULL_CTX.rsi, { 84: 20, 86: 20 }))[0]);
  expect([r.from.idx, r.to.idx, r.to.price]).toEqual([60, 84, 20]);
  const s = oscLine(bear(patched(BEAR_CTX.rsi, { 84: 80, 86: 80 }))[0]);
  expect([s.to.idx, s.to.price]).toEqual([84, 80]);
});

it('the oscillator must stay clear of the line joining the two extremes', () => {
  const line = (x: number) => O1 + ((O2 - O1) * (x - 60)) / 25;
  // 61 is the bar after the first extreme (still ≥ it, so it stays the extreme); 63 and 82 lie beyond the ±2 windows
  for (const x of [61, 63, 70, 82]) {
    expect(bull(patched(BULL_CTX.rsi, { [x]: line(x) - 0.01 }))).toEqual([]);
    expect(bull(patched(BULL_CTX.rsi, { [x]: line(x) + 0.01 }))).toHaveLength(1);
  }
  const [P1, P2] = [BEAR_CTX.rsi[60], BEAR_CTX.rsi[85]];
  const top = (x: number) => P1 + ((P2 - P1) * (x - 60)) / 25;
  for (const x of [63, 70, 82]) {
    expect(bear(patched(BEAR_CTX.rsi, { [x]: top(x) + 0.01 }))).toEqual([]);
    expect(bear(patched(BEAR_CTX.rsi, { [x]: top(x) - 0.01 }))).toHaveLength(1);
  }
  // hidden bullish has a falling line, so the bar before the second extreme (still ≥ it) can dip under it: RSI 30.55 @36 → 15.18 @86
  const bars = synth([100, 120, 104, 130, 106, 125, 108, 135]), ctx = buildContext(bars);
  const [H1, H2] = [ctx.rsi[36], ctx.rsi[86]], hidden = (v: number) =>
    detectDivergence(bars, ctx, osc(patched(ctx.rsi, { 85: v }))).filter(h => h.name === 'hidden_bullish_rsi');
  const under = H2 + (H1 - H2) / 50;                    // the line at 85
  expect(hidden(under - 0.1)).toEqual([]);
  expect(hidden(under + 0.1)).toHaveLength(1);
});

it('the score grows with the oscillator move up to fullScoreDiff', () => {
  const half = buildContext(BULL, { divergence: { ...D, fullScoreDiff: 2 * (O2 - O1) } });
  expect(detectDivergence(BULL, half, osc(half.rsi)).find(h => h.name === 'regular_bullish_rsi')!.score).toBeCloseTo(0.75, 12);
  const exact = buildContext(BULL, { divergence: { ...D, fullScoreDiff: O2 - O1 } });
  expect(detectDivergence(BULL, exact, osc(exact.rsi)).find(h => h.name === 'regular_bullish_rsi')!.score).toBe(1);
});

it('only regular divergences are halved outside their zone, and the zone edge itself is inside', () => {
  const Q1 = BEAR_CTX.rsi[60];
  expect(bull(BULL_CTX.rsi, { bullZoneMax: O1 })[0].score).toBe(1);
  expect(bull(BULL_CTX.rsi, { bullZoneMax: O1 - 1e-9 })[0].score).toBe(0.5);
  expect(bear(BEAR_CTX.rsi, { bearZoneMin: Q1 })[0].score).toBe(1);
  expect(bear(BEAR_CTX.rsi, { bearZoneMin: Q1 + 1e-9 })[0].score).toBe(0.5);
  const hidden = (anchors: number[], name: string) => {
    const bars = synth(anchors), ctx = buildContext(bars);
    return detectDivergence(bars, ctx, osc(ctx.rsi, { bullZoneMax: -1, bearZoneMin: 101 })).find(h => h.name === name)!;
  };
  expect(hidden([100, 120, 104, 130, 106, 125, 108, 135], 'hidden_bullish_rsi')).toMatchObject({ bias: 'bullish', score: 1 });
  expect(hidden([100, 80, 96, 70, 94, 75, 92, 65], 'hidden_bearish_rsi')).toMatchObject({ bias: 'bearish', score: 1 });
});

it('the price breaks out past the opposite extreme between the pivots, which excludes the pivot bars', () => {
  const never = { midline: 1000 };                          // RSI never crosses it, so only the price can end the pattern
  expect(bull(BULL_CTX.rsi, never)).toMatchObject([{ status: 'breakout', endIdx: 99 }]);   // close 113 > high 112.5 @72
  expect(bear(BEAR_CTX.rsi, { midline: -1000 })).toMatchObject([{ status: 'breakout', endIdx: 99 }]);   // close 87 < low 87.5 @72
  for (const i of [60, 85]) {
    const hi = BULL.map((b, k) => (k === i ? { ...b, h: 500 } : b)), lo = BEAR.map((b, k) => (k === i ? { ...b, l: -500 } : b));
    expect(bull(BULL_CTX.rsi, never, hi)).toMatchObject([{ status: 'breakout', endIdx: 99 }]);
    expect(bear(BEAR_CTX.rsi, { midline: -1000 }, lo)).toMatchObject([{ status: 'breakout', endIdx: 99 }]);
  }
});

it('the oscillator crossing its midline in the divergence direction ends it, from at-or-below to strictly beyond', () => {
  const r = BULL_CTX.rsi, s = BEAR_CTX.rsi;
  expect(bull(r, { midline: r[88] })).toMatchObject([{ status: 'breakout', endIdx: 89 }]);   // r[88] ≤ mid < r[89]
  expect(bull(r, { midline: r[89] })).toMatchObject([{ status: 'breakout', endIdx: 90 }]);   // r[89] = mid is not yet beyond it
  expect(bear(s, { midline: s[88] })).toMatchObject([{ status: 'breakout', endIdx: 89 }]);   // s[88] ≥ mid > s[89]
  expect(bear(s, { midline: s[89] })).toMatchObject([{ status: 'breakout', endIdx: 90 }]);
  // the walk starts after the second pivot: with r[84] = 20 the step 20 → 24.18 into the pivot bar crosses 22, but does not count
  expect(bull(patched(r, { 84: 20 }), { midline: 22 })).toMatchObject([{ status: 'breakout', endIdx: 99 }]);
});

it('a close beyond the second pivot fails the divergence; with no event it stays confirmed at the second pivot', () => {
  expect(named(synth([100, 130, 100, 112, 99, 103, 97]), 'regular_bullish_rsi')).toMatchObject([{ status: 'failed', endIdx: 94, invalidation: 98.5 }]);
  expect(named(synth([100, 70, 100, 88, 101, 97, 103]), 'regular_bearish_rsi')).toMatchObject([{ status: 'failed', endIdx: 94, invalidation: 101.5 }]);
  expect(named(synth([100, 130, 100, 112, 99, 103]), 'regular_bullish_rsi')).toMatchObject([{ status: 'confirmed', endIdx: 85 }]);
  expect(named(synth([100, 70, 100, 88, 101, 97]), 'regular_bearish_rsi')).toMatchObject([{ status: 'confirmed', endIdx: 85 }]);
});
