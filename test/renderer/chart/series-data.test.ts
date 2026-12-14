import { expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import { COLORS, chartOptions, biasColor } from '../../../src/renderer/chart/theme';
import {
  barTimes, barToCandle, barToVolume, isChartType, toCandles, toHeikinAshiBars, toHollowCandles, toPricePoints, toVolume,
} from '../../../src/renderer/chart/series-data';

const bars: Bar[] = [{ t: 20261008, o: 100, h: 110, l: 95, c: 105, v: 1000 }, { t: 20261009, o: 105, h: 106, l: 90, c: 92, v: 2000 }];
const UP = `${COLORS.bull}${COLORS.volumeAlpha}`, DOWN = `${COLORS.bear}${COLORS.volumeAlpha}`;

it('candles and volume use ISO business-day strings and up/down colours', () => {
  expect(toCandles(bars)).toEqual([{ time: '2026-10-08', open: 100, high: 110, low: 95, close: 105 }, { time: '2026-10-09', open: 105, high: 106, low: 90, close: 92 }]);
  expect(toVolume(bars)).toEqual([{ time: '2026-10-08', value: 1000, color: UP }, { time: '2026-10-09', value: 2000, color: DOWN }]);
});

it('the chart keeps the TradingView attribution logo (Apache-2.0 NOTICE requirement)', () => {
  expect(chartOptions().layout?.attributionLogo).toBe(true);
  expect([biasColor('bullish'), biasColor('bearish'), biasColor('neutral')]).toEqual([COLORS.patternBull, COLORS.patternBear, COLORS.neutral]);
});

it('an empty bar list gives empty series', () => {
  expect([toCandles([]), toVolume([])]).toEqual([[], []]);
});

it('a bar that closes unchanged is coloured as up in the volume series', () => {
  expect(toVolume([{ t: 20261012, o: 50, h: 51, l: 49, c: 50, v: 7 }])[0].color).toBe(UP);
});

it('the live bar is a hollow candle in its direction colour, with faded volume', () => {
  const c = toCandles(bars, true);
  expect(c[0]).not.toHaveProperty('color');
  expect(c[1]).toEqual({ time: '2026-10-09', open: 105, high: 106, low: 90, close: 92, color: 'transparent', borderColor: COLORS.bear, wickColor: COLORS.bear });
  expect(toVolume(bars, true).map(v => v.color)).toEqual([UP, `${COLORS.bear}${COLORS.liveVolumeAlpha}`]);
  expect(toCandles([bars[0]], true)[0]).toMatchObject({ color: 'transparent', borderColor: COLORS.bull, wickColor: COLORS.bull });
});

const M = [202611091545, 202611100900, 202611101140, 202611101145, 202611101330].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
const D = [20261106, 20261109, 20261110].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
it('times candles and volume by the bar key', () => {
  expect(toCandles(M)[2].time).toBe(Date.parse('2026-11-10T11:40:00Z') / 1000);
  expect(toVolume(D)[0].time).toBe('2026-11-06');
});

it('barTimes caches per bar array and single-bar converters match batch output', () => {
  const first = barTimes(bars);
  expect(barTimes(bars)).toBe(first);
  expect(barToCandle(bars[0], first[0], false)).toEqual(toCandles(bars)[0]);
  expect(barToCandle(bars[1], first[1], true)).toEqual(toCandles(bars, true)[1]);
  expect(barToVolume(bars[0], first[0], false)).toEqual(toVolume(bars)[0]);
  expect(barToVolume(bars[1], first[1], true)).toEqual(toVolume(bars, true)[1]);
});

it('hollow candles, Heikin Ashi transform, and line price points compute accurately', () => {
  expect([isChartType('candles'), isChartType('heikin'), isChartType('baseline'), isChartType('renko')]).toEqual([true, true, true, false]);
  const hollow = toHollowCandles(bars);
  // bar 0 is bullish (105 >= 100) -> hollow transparent body; bar 1 is bearish (92 < 105) -> solid
  expect(hollow[0].color).toBe('transparent');
  expect(hollow[1].color).toBeUndefined();

  const ha = toHeikinAshiBars(bars);
  expect(ha[0].c).toBe((100 + 110 + 95 + 105) / 4);
  expect(ha[0].o).toBe((100 + 105) / 2);
  expect(ha[1].o).toBe((ha[0].o + ha[0].c) / 2);
  expect(ha[1].h).toBeGreaterThanOrEqual(Math.max(bars[1].h, ha[1].o, ha[1].c));
  expect(ha[1].l).toBeLessThanOrEqual(Math.min(bars[1].l, ha[1].o, ha[1].c));

  expect(toPricePoints(bars)).toEqual([
    { time: '2026-10-08', value: 105 },
    { time: '2026-10-09', value: 92 },
  ]);
});
