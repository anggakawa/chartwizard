import { expect, it } from 'vitest';
import { cupDetector } from '../../../src/engine/classic/cup';
import { DEFAULTS } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import { quadFit } from '../../../src/engine/util/geometry';
import type { Bar, PatternHit } from '../../../src/shared/types';
import { run } from '../../helpers/detect';
import { appendBars, osc, synth } from '../../helpers/synth';

const U = [70, 120, 104, ...osc(104, 20), 120, 116, ...osc(116, 4), 125];   // 120 bars
it('cup with handle breaks out above the rim', () => {
  const hits = run(cupDetector, synth(U));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ kind: 'classic', name: 'cup_and_handle', bias: 'bullish', status: 'breakout',
    startIdx: 50, endIdx: 115, target: 137.5 });
  expect(hits[0].invalidation).toBeCloseTo(120.5 - 17 / 3, 9);   // rim − depth / 3
  expect(hits[0].points).toEqual([{ idx: 50, price: 120.5, role: 'left_rim' }, { idx: 66, price: 103.5, role: 'bottom' }, { idx: 102, price: 120.5, role: 'right_rim' }]);
  expect(hits[0].score).toBeCloseTo(0.48, 1);        // R² ≈ 0.979, handle retrace 5 of the 17 / 3 allowed
});
it('handle in progress', () => {
  expect(run(cupDetector, synth(U).slice(0, 111))).toMatchObject([{ status: 'confirmed', endIdx: 110 }]);
  expect(run(cupDetector, synth(U).slice(0, 106))).toMatchObject([{ status: 'forming', endIdx: 105 }]);
});
it('a W-shaped base fails the R² ≥ 0.8 test', () => {
  expect(run(cupDetector, synth([70, 120, 100, 112, 100, 120, 116, ...osc(116, 4), 125]))).toEqual([]);
});
it('a handle deeper than a third of the cup is rejected', () => {
  expect(run(cupDetector, synth([70, 120, 104, ...osc(104, 20), 120, 113, 116, 125]))).toEqual([]);   // breached after 4 handle bars
});
it('a confirmed cup whose handle breaks down is failed, not dropped', () => {
  // handle confirmed at idx 110 (8 bars); the low 114.5 at idx 111 is below 120.5 − 17/3 ≈ 114.83
  expect(run(cupDetector, synth([70, 120, 104, ...osc(104, 20), 120, 116, ...osc(116, 4), 110])))
    .toMatchObject([{ name: 'cup_and_handle', status: 'failed', startIdx: 50, endIdx: 111 }]);
});

/** The detector with some `cup` thresholds replaced, so a boundary is crossed by one number instead of one price. */
const runWith = (bars: Bar[], cup: Partial<typeof DEFAULTS.cup>): PatternHit[] =>
  cupDetector.detect(bars, buildContext(bars, { cup: { ...DEFAULTS.cup, ...cup } }));
/** The same bars as `base`, followed by one bar per row `[o, h, l, c]`. */
const withBar = (base: Bar[], row: [number, number, number, number]): Bar[] => appendBars(base, [row]);

it('the rim line runs from the left rim to the end bar, and the score is 0.5 · fit + 0.3 · shape', () => {
  const [hit] = run(cupDetector, synth(U));
  expect(hit.lines).toEqual([{ from: { idx: 50, price: 120.5 }, to: { idx: 115, price: 120.5 }, role: 'rim' }]);
  // fit (0.97851 − 0.8) / 0.2, shape 1 − 5 / (17 / 3)
  expect(hit.score).toBeCloseTo(0.5 * 0.892565 + 0.3 * (2 / 17), 5);
});
it('the cup follows the bars: forming while the right rim climbs and the handle is short, confirmed from 5 handle bars', () => {
  const u = synth(U);
  const at = (n: number) => run(cupDetector, u.slice(0, n)).map(h => `${h.status}@${h.endIdx}`);
  expect(at(100)).toEqual([]);                       // no bar of the right side has come back to the rim yet
  expect(at(101)).toEqual(['forming@100']);          // the rim is the last bar: still climbing, no handle
  expect(at(103)).toEqual(['forming@102']);
  expect(at(107)).toEqual(['forming@106']);          // 4 handle bars
  expect(at(108)).toEqual(['confirmed@107']);        // 5 handle bars
  expect(at(116)).toEqual(['breakout@115']);
  expect(run(cupDetector, u.slice(0, 103))[0].score).toBeCloseTo(0.5 * 0.89256 + 0.3, 3);   // no handle bars: shape 1
});
it('R² is compared with cup.minR2, and a threshold equal to it passes', () => {
  const bars = synth(U);                                                    // R² = 0.97851 over the closes of bars 50…102
  expect(runWith(bars, { minR2: 0.97 })).toHaveLength(1);
  expect(runWith(bars, { minR2: 0.98 })).toEqual([]);
  const closes = bars.slice(50, 103).map(b => b.c);
  const { r2 } = quadFit(closes.map((_, k) => k), closes);
  expect(runWith(bars, { minR2: r2 })).toHaveLength(1);
  expect(runWith(bars, { minR2: r2 + 1e-9 })).toEqual([]);
});

/** One bar per close, opening at the previous close (`from` for the first) with a 0.5 wick each side. */
const barsAlong = (from: number, closes: number[]): [number, number, number, number][] => closes.map((c, i) => {
  const o = i ? closes[i - 1] : from;
  return [o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c];
});
// A bar that spikes from 100 to 112 and closes at 101 is the left rim; the closes then climb back to the rim zone
// (109.2 or more, 1 ATR = 2.79 under 112) and hold there as a handle. The spike bar's own low, 99, is the lowest low.
const handle110 = [110, 109.5, 110, 109.5, 110, 109.5, 110];
const spikeThen = (closes: number[]): Bar[] => appendBars(synth([70, 100]), [[100, 112, 99, 101], ...barsAlong(101, closes)]);
// The two cups below are 9 bars from rim to rim, under cup.minBars, so these tests lower it to 9.
it('a bowl opens upward: closes that climb back along a concave curve are no cup', () => {
  // the rim, the depth and the handle are all fine and the fit is near perfect, but the parabola opens downward
  expect(runWith(spikeThen([103, 105, 106.6, 107.9, 108.9, 109.6, 110.1, 110.4, ...handle110]), { minBars: 9 })).toEqual([]);
  // the same bars with the closes climbing along a convex curve are a cup
  expect(runWith(spikeThen([101.3, 101.8, 102.5, 103.5, 104.8, 106.3, 108, 109.8, 110.3, ...handle110]), { minBars: 9 }))
    .toMatchObject([{ status: 'confirmed', startIdx: 31, endIdx: 47 }]);
});
it('the left rim bar is part of the cup: its own low can be the bottom', () => {
  const [hit] = runWith(spikeThen([101.3, 101.8, 102.5, 103.5, 104.8, 106.3, 108, 109.8, 110.3, ...handle110]), { minBars: 9 });
  expect(hit.points).toEqual([{ idx: 31, price: 112, role: 'left_rim' }, { idx: 31, price: 99, role: 'bottom' }, { idx: 40, price: 110.8, role: 'right_rim' }]);
});
/** `w` closes climbing from the spike's close 101 to 110.3 along an exact parabola: the right rim is `w` bars after the left. */
const bowl = (w: number) => Array.from({ length: w }, (_, k) => 101 + 9.3 * ((k + 1) / w) ** 2);
it('a cup is at least cup.minBars wide from rim to rim: 15 bars count, 14 do not', () => {
  expect(run(cupDetector, spikeThen([...bowl(15), ...handle110])))
    .toMatchObject([{ status: 'confirmed', startIdx: 31, endIdx: 53, points: [{ idx: 31 }, {}, { idx: 46 }] }]);
  const narrow = spikeThen([...bowl(14), ...handle110]);
  expect(run(cupDetector, narrow)).toEqual([]);
  expect(runWith(narrow, { minBars: 14 })).toMatchObject([{ status: 'confirmed', startIdx: 31, points: [{}, {}, { idx: 45 }] }]);
});
it('a spike of a few bars is no cup, though its three closes fit a parabola exactly', () => {
  // The left rim (idx 30, high 100.5), one bar down to 92 and one back up to 100 (high 100.4): R² = 1, a 9.4 deep bowl,
  // then a 6-bar handle and a breakout, but the right rim at idx 32 is 2 bars from the left one.
  const bars = appendBars(synth([70, 100]), [[100, 100.2, 91, 92], [92, 100.4, 91.5, 100],
    [100, 100.3, 99.2, 99.6], [99.6, 100.2, 99.3, 100], [100, 100.3, 99.4, 99.7], [99.7, 100.2, 99.3, 100],
    [100, 100.3, 99.4, 99.8], [99.8, 100.2, 99.3, 100], [100, 101.5, 99.8, 101.2]]);
  expect(run(cupDetector, bars)).toEqual([]);
  expect(runWith(bars, { minBars: 2 })).toMatchObject([{ status: 'breakout', startIdx: 30, endIdx: 39, points: [{}, { idx: 31 }, { idx: 32 }] }]);
});
it('the right rim may lie exactly one ATR above or below the left rim, and no further', () => {
  const tail = (rim: number) => synth([70, 120, 104, ...osc(104, 20), rim, rim - 4, ...osc(rim - 4, 4), 130]);
  expect(run(cupDetector, tail(122))).toMatchObject([{ status: 'breakout', points: [{}, {}, { idx: 104, price: 122.5 }] }]);   // 120.5 + 2
  expect(run(cupDetector, tail(123))).toEqual([]);
  const low = (rim: number) => synth([70, 120, 104, ...osc(104, 20), rim, rim - 3, ...osc(rim - 3, 4), 125]);
  expect(run(cupDetector, low(118))).toMatchObject([{ status: 'breakout', points: [{}, {}, { idx: 100, price: 118.5 }] }]);    // 120.5 − 2
  expect(run(cupDetector, low(117))).toEqual([]);
});
it('the cup must be 3 ATR deep: exactly 6 counts, 5 does not', () => {
  const cup = (bottom: number) => synth([70, 120, bottom, ...osc(bottom, 8), 120, 119, ...osc(119, 4), 126]);
  expect(run(cupDetector, cup(115))).toMatchObject([{ status: 'breakout', points: [{}, { price: 114.5 }, {}] }]);   // 120.5 − 114.5
  expect(run(cupDetector, cup(116))).toEqual([]);
});
it('the depth is measured from the lower rim', () => {
  // the left rim is 120.5 and the right rim 119.5: a bottom low of 114.5 is 6 under the left rim but only 5 under the right
  // one. The handle limit is widened to a whole cup depth, so that the handle is not what rejects the shallow cup.
  const cup = (bottom: number) => runWith(synth([70, 120, bottom, ...osc(bottom, 8), 119, 118, ...osc(118, 4), 126]), { handleMaxRetrace: 1 });
  expect(cup(114)).toMatchObject([{ status: 'breakout', points: [{}, { price: 113.5 }, { price: 119.5 }] }]);
  expect(cup(115)).toEqual([]);
});
it('a high more than one ATR over the left rim before the cup is back ends the walk, one exactly at the limit does not', () => {
  // after the left rim 120.5 the price dips 5, climbs to a hump, and only then falls into the bowl
  const cup = (hump: number) => synth([70, 120, 116, hump, 104, ...osc(104, 40), 118, 115, ...osc(115, 4), 119]);
  expect(run(cupDetector, cup(122))).toMatchObject([{ status: 'breakout', startIdx: 50 }]);   // hump high 122.5 = 120.5 + 2
  expect(run(cupDetector, cup(123))).toEqual([]);
});
it('the left rim must be a confirmed high pivot', () => {
  // A bowl of closes that never fall 2 ATR under the left rim's high of 120.5, but whose long lower wicks reach 8 under it
  // (the wick is short while a bar's open or close is 118.4 or more, so the return to the rim is not found on the way down).
  const rows: [number, number, number, number][] = [];
  let prev = 120;
  for (let i = 1; i <= 24; i++) {
    const c = 117 + 3 * (2 * (i / 24) - 1) ** 2;
    rows.push([prev, Math.max(prev, c) + 0.05, Math.min(prev, c) - (Math.max(prev, c) >= 118.4 ? 0.5 : 4.5), c]);
    prev = c;
  }
  rows.push(...barsAlong(prev, [119.5, 119, 119.5, 119, 119.5, 119, 119.5]));
  const bars = appendBars(synth([70, 120]), rows), ctx = buildContext(bars);
  expect(ctx.pivots.map(s => s.pivots.at(-1))).toEqual(Array(3).fill({ idx: 50, price: 120.5, type: 'H', confirmedAt: -1 }));   // a candidate at every scale
  expect(cupDetector.detect(bars, ctx)).toEqual([]);
  // the same pivot, confirmed, starts a cup
  const confirmed = { ...ctx, pivots: ctx.pivots.map(s => ({ ...s, pivots: s.pivots.map(p => ({ ...p, confirmedAt: 80 })) })) };
  expect(cupDetector.detect(bars, confirmed)).toMatchObject([{ status: 'confirmed', startIdx: 50, endIdx: 81 }]);
  // and a low pivot at the same place starts nothing
  const lows = { ...confirmed, pivots: confirmed.pivots.map(s => ({ ...s, pivots: s.pivots.map(p => ({ ...p, type: 'L' as const })) })) };
  expect(cupDetector.detect(bars, lows)).toEqual([]);
});
it('a zero ATR at the left rim is no tolerance of zero: nothing is reported', () => {
  // bar 51 loses its equal-high wick, so with every tolerance at 0 the walk would run on to the right rim at idx 102
  const bars = synth(U).map((b, i) => (i === 51 ? { ...b, h: 120.4 } : b)), ctx = buildContext(bars);
  expect(cupDetector.detect(bars, ctx)).toMatchObject([{ startIdx: 50, endIdx: 115 }]);
  expect(cupDetector.detect(bars, { ...ctx, atr: ctx.atr.map((a, i) => (i === 50 ? 0 : a)) })).toEqual([]);
});
it('two left rims of one cup give one hit, the better fitted', () => {
  // idx 50 and idx 58 are both pivots at 120.5, with a 5 deep dip between them: both walks end at the same right rim
  const hits = run(cupDetector, synth([70, 120, 116, 120, 104, ...osc(104, 20), 120, 116, ...osc(116, 4), 125]));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ startIdx: 58, status: 'breakout', endIdx: 123 });
});

it('a handle needs handleMinBars bars before it can fail or break out', () => {
  const deep = synth([70, 120, 104, ...osc(104, 20), 120, 113, 116, 125]);   // the low 114.5 at idx 107 follows 4 handle bars
  expect(runWith(deep, { handleMinBars: 4 })).toMatchObject([{ status: 'failed', endIdx: 107 }]);
  expect(runWith(deep, { handleMinBars: 5 })).toEqual([]);
  const quick = synth([70, 120, 104, ...osc(104, 20), 120, 118, 125]);       // the close 121 at idx 107 follows 4 handle bars
  expect(runWith(quick, { handleMinBars: 4 })).toMatchObject([{ status: 'breakout', endIdx: 107 }]);
  expect(runWith(quick, { handleMinBars: 5 })).toEqual([]);
});
it('a handle may last handleMaxBars bars, and the bar after it can still end it', () => {
  const bars = synth(U);                                                      // breakout at idx 115 after 12 handle bars
  expect(runWith(bars, { handleMaxBars: 12 })).toMatchObject([{ status: 'breakout', endIdx: 115 }]);
  expect(runWith(bars, { handleMaxBars: 11 })).toEqual([]);
  expect(runWith(bars.slice(0, 111), { handleMaxBars: 8 })).toMatchObject([{ status: 'confirmed', endIdx: 110 }]);   // 8 handle bars
  expect(runWith(bars.slice(0, 111), { handleMaxBars: 7 })).toEqual([]);
  const down = synth([70, 120, 104, ...osc(104, 20), 120, 116, ...osc(116, 4), 110]);   // breaks down at idx 111, after 8 handle bars
  expect(runWith(down, { handleMaxBars: 8 })).toMatchObject([{ status: 'failed', endIdx: 111 }]);
  expect(runWith(down, { handleMaxBars: 7 })).toEqual([]);
});
it('only a low under the invalidation fails the handle, and only a close over the rim breaks out', () => {
  const handle = synth(U).slice(0, 111);                                      // 8 handle bars, lowest low 115.5
  // with handleMaxRetrace 0.5 the invalidation is 120.5 − 8.5 = 112
  expect(runWith(withBar(handle, [116, 117, 112, 116.5]), { handleMaxRetrace: 0.5 })).toMatchObject([{ status: 'confirmed', endIdx: 111 }]);
  expect(runWith(withBar(handle, [116, 117, 111.9, 116.5]), { handleMaxRetrace: 0.5 })).toMatchObject([{ status: 'failed', endIdx: 111 }]);
  expect(run(cupDetector, withBar(handle, [117, 121, 116, 120.5]))).toMatchObject([{ status: 'confirmed', endIdx: 111 }]);
  expect(run(cupDetector, withBar(handle, [117, 121, 116, 120.6]))).toMatchObject([{ status: 'breakout', endIdx: 111 }]);
});
it('the bar that ends the handle is not part of it', () => {
  const handle = synth(U).slice(0, 111);                                      // lowest handle low 115.5: shape 1 − 5 / (17 / 3)
  const same = 0.5 * 0.892565 + 0.3 * (2 / 17);
  // a breakout bar and a failing bar that dip below that low leave the shape alone
  expect(run(cupDetector, withBar(handle, [117, 121, 115, 121]))[0]).toMatchObject({ status: 'breakout' });
  expect(run(cupDetector, withBar(handle, [117, 121, 115, 121]))[0].score).toBeCloseTo(same, 5);
  expect(run(cupDetector, withBar(handle, [116, 117, 114.5, 114.9]))[0]).toMatchObject({ status: 'failed' });
  expect(run(cupDetector, withBar(handle, [116, 117, 114.5, 114.9]))[0].score).toBeCloseTo(same, 5);
  // while a handle bar that dips there is: the same low on a bar that does not end the handle lowers the shape
  expect(run(cupDetector, withBar(handle, [116, 117, 115, 116]))[0].score).toBeCloseTo(0.5 * 0.892565 + 0.3 * (1 - 5.5 / (17 / 3)), 5);
});
it('a breakout earns the volume term only from its own volume spike', () => {
  const base = run(cupDetector, synth(U))[0].score;
  // bar 115 trades 2000 against a 20-bar average of 1050: at least 1.5 × the average
  expect(run(cupDetector, synth(U, { volAt: { 115: 2000 } }))[0].score).toBeCloseTo(base + 0.2, 9);
  expect(run(cupDetector, synth(U, { volAt: { 114: 2000 } }))[0].score).toBeCloseTo(base, 9);
  // a spike on the last bar of a handle that is still confirmed is no breakout
  expect(run(cupDetector, synth(U, { volAt: { 110: 5000 } }).slice(0, 111))[0].score).toBeCloseTo(base, 9);
});
const sane = (hit: PatternHit) =>
  [hit.startIdx, hit.endIdx, hit.target, hit.invalidation, ...hit.points.flatMap(p => [p.idx, p.price])].every(Number.isFinite)
  && hit.score >= 0 && hit.score <= 1;
it('every prefix of the series gives valid hits or none, with or without a suspect bar', () => {
  const bars = synth(U);
  const suspect = bars.map((b, i) => (i === 80 ? { ...b, h: b.l, l: b.h } : b));   // an inverted range inside the bowl
  for (const series of [bars, suspect]) {
    for (let n = 0; n <= series.length; n++) {
      for (const hit of run(cupDetector, series.slice(0, n))) expect(sane(hit), `n = ${n}`).toBe(true);
    }
  }
});
