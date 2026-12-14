import { describe, expect, it } from 'vitest';
import { candleDetector, CANDLE_NAMES, REVERSAL_CANDLES } from '../../../src/engine/candles/detector';
import { DEFAULTS } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import type { Bar } from '../../../src/shared/types';
import { appendBars, barsFromCloses, osc, trendBars } from '../../helpers/synth';

type Row = [number, number, number, number, number?];
const detect = (bars: Bar[], fromIdx: number) => candleDetector.detect(bars, buildContext(bars)).filter(h => h.endIdx >= fromIdx);
// The 26 trend bars (indices 0..25) end at 100; the crafted rows start at index 26.
const after = (dir: 'down' | 'up', rows: Row[]) => detect(appendBars(trendBars(dir), rows), 26);

const HAMMER: [number, number, number, number] = [99.6, 100.1, 98.5, 100];
const HANGING_MAN: Row = [100.2, 100.7, 99, 100.6];        // after the 'up' trend bars (previous high 100.5)
const HANGING_MAN_HIGH: Row = [101.2, 101.7, 100, 101.6];  // the same shape one point higher, for a previous bar with high 101.5

it('is the candles detector of kind candle', () => {
  expect(candleDetector).toMatchObject({ name: 'candles', kind: 'candle' });
});

it('hammer after a downtrend is a confirmed bullish hit', () => {
  const hits = after('down', [HAMMER]);
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ kind: 'candle', name: 'hammer', bias: 'bullish', status: 'confirmed', startIdx: 26, endIdx: 26, invalidation: 98.5 });
  expect(hits[0].target).toBeUndefined();
  expect(hits[0].lines).toBeUndefined();
  expect(hits[0].points).toEqual([{ idx: 26, price: 98.5, role: 'bar' }]);
  expect(hits[0].score).toBeCloseTo(0.45, 9);        // 0.6 × (1 − 0.4 / 1.6) + 0.4 × 0
});
it('a next close above the pattern high is a breakout', () => {
  expect(after('down', [HAMMER, [100.2, 101, 99.9, 100.5]]).find(x => x.name === 'hammer')).toMatchObject({ status: 'breakout', startIdx: 26, endIdx: 27 });
});
it('a next close equal to the pattern high is not a breakout', () => {
  expect(after('down', [HAMMER, [100, 100.4, 99.9, 100.1]]).find(x => x.name === 'hammer')).toMatchObject({ status: 'confirmed', startIdx: 26, endIdx: 26 });
});
it('a bearish hit breaks out on a next close below the pattern low', () => {
  expect(after('up', [HANGING_MAN, [100, 100.1, 98.6, 98.8]]).find(x => x.name === 'hanging_man'))
    .toMatchObject({ bias: 'bearish', status: 'breakout', startIdx: 26, endIdx: 27, invalidation: 100.7, points: [{ idx: 26, price: 100.7, role: 'bar' }] });
  expect(after('up', [HANGING_MAN, [100, 100.1, 98.6, 99]]).find(x => x.name === 'hanging_man')).toMatchObject({ status: 'confirmed', endIdx: 26 });
});
it('volume ≥ 1.5 × its 20-bar average adds 0.4', () => expect(after('down', [[...HAMMER, 2000]])[0].score).toBeCloseTo(0.85, 9));
it('the score is clamped to 1 when overridden weights add up to more than 1', () => {
  const bars = appendBars(trendBars('down'), [[...HAMMER, 2000]]);
  const ctx = buildContext(bars, { score: { ...DEFAULTS.score, candleQuality: 1, candleVolume: 1 } });
  // 1 × 0.75 + 1 × 1 = 1.75 unclamped
  expect(candleDetector.detect(bars, ctx).filter(h => h.endIdx >= 26)).toMatchObject([{ name: 'hammer', score: 1 }]);
});
it('reversal candles need the prior trend; doji and marubozu do not', () => {
  expect(after('up', [[100, 100.1, 98, 100.05]]).map(h => h.name)).toEqual(['doji']);
  expect(after('up', [[100, 102.1, 99.9, 102]]).map(h => h.name)).toContain('bullish_marubozu');
});
it('a bullish reversal after an uptrend is dropped', () => {
  const row: Row = [98.8, 99.3, 97.2, 99.2];            // hammer-shaped, and low enough for both trend contexts
  expect(after('down', [row]).map(h => h.name)).toContain('hammer');
  expect(after('up', [row]).map(h => h.name)).not.toContain('hammer');
});
// Both trend conditions are required: HAMMER and HANGING_MAN_HIGH satisfy their shape rules in the contexts below, so only the trend differs.
it('a close beyond the slow SMA is not enough: the fast SMA must be moving with the trend too', () => {
  // A sideways 101/100 range keeps both SMAs at 100.5, so the fast SMA is no lower (or higher) than 5 bars earlier.
  const sideways = (n: number) => barsFromCloses(osc(100, n));
  expect(detect(appendBars(sideways(30), [HAMMER]), 30)).toEqual([]);            // last close 100 < smaSlow 100.5
  expect(detect(appendBars(sideways(31), [HANGING_MAN_HIGH]), 31)).toEqual([]);  // last close 101 > smaSlow 100.5
});
it('a moving fast SMA is not enough: the close must be beyond the slow SMA too', () => {
  // 5 bars at X, 5 at H, then 10 bars alternating 101/100: the last close (100) is above smaSlow when X is low
  // (98.25) and the fast SMA (100.5) is under its value 5 bars earlier (101.25); the mirror below swaps both.
  const staircase = (x: number, h: number) => barsFromCloses([...Array(5).fill(x), ...Array(5).fill(h), ...osc(100, 10)]);
  expect(detect(appendBars(staircase(90, 102), [HAMMER]), 20)).toEqual([]);
  expect(detect(appendBars(staircase(110, 98), [HANGING_MAN_HIGH]), 20)).toEqual([]);   // smaSlow 102.25, fast 100.5 over 99.25
});
it('a reversal without enough history for the trend filter is dropped', () => {
  const bars = appendBars(trendBars('down').slice(0, 16), [[109.6, 110.1, 108.5, 110]]);   // 16 bars: smaSlow is NaN at the bar before
  expect(detect(bars, 16)).toEqual([]);
});
it('a reversal pattern that starts at bar 0 has no prior bar and is dropped', () => {
  const bars = appendBars([], [[101, 101.1, 99.4, 99.6], [99.7, 101.2, 99.4, 101]]);          // a tweezer bottom on bars 0–1
  expect(detect(bars, 0)).toEqual([]);
});
it('the trend is read before the whole pattern, not before its last candle', () => {
  // After a sideways range, a black bar and an engulfing white bar: the black bar alone looks like a downtrend.
  const sideways = barsFromCloses(osc(100, 30));
  const engulfing: Row[] = [[101, 101.2, 99.3, 99.5], [99.4, 101.6, 99.3, 101.5]];
  expect(detect(appendBars(sideways, engulfing), 30).map(h => h.name)).not.toContain('bullish_engulfing');
});
it('neutral doji has a close point, no invalidation and never breaks out either way', () => {
  const DOJI: Row = [100, 100.1, 98, 100.05];
  for (const next of [[100, 102, 99.9, 101.9], [100, 100.1, 97.5, 97.6]] as Row[]) {     // closes above its high, below its low
    const h = after('up', [DOJI, next]).find(x => x.name === 'doji')!;
    expect(h).toMatchObject({ bias: 'neutral', status: 'confirmed', startIdx: 26, endIdx: 26, points: [{ idx: 26, price: 100.05, role: 'bar' }] });
    expect(h).not.toHaveProperty('invalidation');
    expect(h).not.toHaveProperty('target');
  }
});
it('names follow the signal sign', () => {
  expect(after('up', [[100.2, 100.3, 98.6, 98.7]]).find(h => h.name === 'bearish_engulfing')?.bias).toBe('bearish');
  expect(after('up', [[100, 103.2, 99.8, 103], [102.4, 102.5, 101.7, 101.8]]).map(h => h.name)).toContain('bearish_harami');
  expect(after('down', [[99.8, 101.4, 99.7, 101.3]]).find(h => h.name === 'bullish_engulfing')?.bias).toBe('bullish');
  expect(after('down', [[100, 102.1, 99.9, 102]]).find(h => h.name === 'bullish_marubozu')?.bias).toBe('bullish');
  expect(after('up', [[100, 100.1, 97.9, 98]]).find(h => h.name === 'bearish_marubozu')?.bias).toBe('bearish');
});
it('a gravestone doji is bearish although TA-Lib signals it +100', () => {
  expect(after('up', [[100, 102, 99.95, 100.05]]).find(h => h.name === 'gravestone_doji'))
    .toMatchObject({ bias: 'bearish', points: [{ idx: 26, price: 102, role: 'bar' }], invalidation: 102 });
});
it('three-candle patterns span their candles', () => {
  const h = after('down', [[100, 100.2, 96.8, 97], [96.6, 96.7, 96.2, 96.4], [96.8, 99.1, 96.7, 99]]).find(x => x.name === 'morning_star')!;
  expect(h).toMatchObject({ bias: 'bullish', startIdx: 26, endIdx: 28, invalidation: 96.2 });
  expect(h.points.map(p => p.idx)).toEqual([26, 27, 28]);
  expect(h.points.map(p => p.price)).toEqual([96.8, 96.2, 96.7]);
});
it('tweezer bottom after a downtrend', () => {
  const h = after('down', [[101, 101.1, 99.4, 99.6], [99.7, 101.2, 99.4, 101]]).find(x => x.name === 'tweezer_bottom')!;
  expect(h).toMatchObject({ bias: 'bullish', startIdx: 26, endIdx: 27 });
  expect(h.score).toBeCloseTo(0.6, 9);                  // equal lows: q = 1
});
it('tweezer quality falls with the distance between the extremes', () => {
  const h = after('down', [[101, 101.1, 99.4, 99.6], [99.7, 101.2, 99.41, 101]]).find(x => x.name === 'tweezer_bottom')!;
  expect(h.score).toBeCloseTo(0.6 * (1 - 0.01 / (0.01 * 1.745)), 9);   // lows differ by 0.01, mean range (1.7 + 1.79) / 2
});
it('large-body quality is the body over three times the average body', () => {
  const h = after('up', [[100, 102.1, 99.9, 102]]).find(x => x.name === 'bullish_marubozu')!;
  expect(h.score).toBeCloseTo(0.6 * (2 / 3), 9);        // body 2, BodyVeryLong = 3 × 1
});
it('small-body quality is one minus body over range', () => {
  const h = after('up', [[100, 103.2, 99.8, 103], [102.4, 102.5, 101.7, 101.8]]).find(x => x.name === 'bearish_harami')!;
  expect(h.score).toBeCloseTo(0.6 * (1 - 0.6 / 0.8), 9);
});
it('zero-range bar yields no candle hit', () => expect(after('down', [[100, 100, 100, 100]])).toEqual([]));
it('inverted-range (suspect) bar yields no candle hit', () => {
  expect(after('down', [[100, 99, 101, 100.1]])).toEqual([]);     // h < l: the doji rule alone would fire with q = 1
});
it('a degenerate bar inside a multi-candle pattern drops the pattern', () => {
  expect(after('up', [[100, 103.2, 99.8, 103], [102.4, 102.5, 101.7, 101.8]]).map(h => h.name)).toContain('bearish_harami');
  expect(after('up', [[100, 103.2, 99.8, 103], [102.4, 101.7, 102.5, 101.8]]).map(h => h.name)).not.toContain('bearish_harami');
});
it('returns [] on an empty series', () => expect(detect([], 0)).toEqual([]));

describe('pattern names', () => {
  const names = Object.values(CANDLE_NAMES).flat();
  it('lists the 21 names the detector can emit, each once', () => {
    expect(names).toHaveLength(21);
    expect(new Set(names).size).toBe(21);
  });
  it('are keyed by rule id and split by sign for engulfing, harami and marubozu', () => {
    expect(CANDLE_NAMES.hammer).toEqual(['hammer']);
    for (const id of ['engulfing', 'harami', 'marubozu'] as const) {
      expect([...CANDLE_NAMES[id]].sort()).toEqual([`bearish_${id}`, `bullish_${id}`]);
    }
  });
  it('reversal set is every name but doji and the marubozus', () => {
    expect([...REVERSAL_CANDLES].sort()).toEqual(names.filter(n => !['doji', 'bullish_marubozu', 'bearish_marubozu'].includes(n)).sort());
    expect(REVERSAL_CANDLES.size).toBe(18);
  });
});
