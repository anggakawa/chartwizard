import { afterEach, describe, expect, it } from 'vitest';
import { rsi, type Bar } from '../../../src/engine/index';
import {
  DISTINCT_COLORS, applyStyles, distinctStyles, effectiveColor, lineTemplates, looksAlike, parseStyles, type IndicatorInstance,
  INDICATORS, accumulationDistribution, anchoredVwap, chaikinMoneyFlow, defaultParams, moneyFlowIndex, moneyFlowVolume, fmtIndicatorValue, indicatorDef, instanceLabel, lastSwings, legendApprox, legendLines, lineVisible, parseParam, parseSaved, searchIndicators, toIndicatorPoints,
  addonIndicatorDefsVersion, availableInstances, setAddonIndicators, setCachedAddonIndicator,
  type NumberParam, type ParamValues, adoptEnginePeriod, divergenceRsiUid, migrateRsi, withPreview, FLOW_NOTES,
} from '../../../src/renderer/chart/indicators';
import type { ChartFlow } from '../../../src/shared/foreign-flow';
import { randomWalk, synth } from '../../helpers/synth';
import { REG_BULL_ANCHORS } from '../../helpers/app-db';

const bars = synth(REG_BULL_ANCHORS);                       // 102 bars
const run = (id: string, over: Record<string, number | string> = {}) => {
  const def = indicatorDef(id)!;
  return def.compute(bars, { ...defaultParams(def), ...over });
};
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

it('every indicator gives one value per bar for each line, finite once warmed up', () => {
  const long = randomWalk(7, 400);                          // past the 200-bar warm-up of the longest default
  for (const def of INDICATORS.filter(d => !['netForeign', 'delta', 'flowLevels', 'bigTrades', 'bookPressure', 'bookWalls', 'bookMicroprice', 'bookOfi', 'bookImpact'].includes(d.id))) {   // These draw only the data the app collected: their own tests cover them
    const out = def.compute(long, defaultParams(def));
    expect(out.lines.length, def.id).toBeGreaterThan(0);
    // Some line has a value on the last bar (Supertrend only its current side), and every line has one somewhere.
    expect(out.lines.some(l => Number.isFinite(l.values[long.length - 1])), `${def.id} last value`).toBe(true);
    for (const l of out.lines) {
      expect(l.values, `${def.id} ${l.label}`).toHaveLength(long.length);
      expect(l.values.some(Number.isFinite), `${def.id} ${l.label} has values`).toBe(true);
      if (l.colors) expect(l.colors).toHaveLength(long.length);
    }
  }
});

it('every indicator picks up again after a long flat stretch (a suspension: high = low = close, no volume)', () => {
  const walk = randomWalk(7, 400);
  const long = walk.map((b, i) => (i >= 150 && i < 250 ? { ...b, o: walk[149].c, h: walk[149].c, l: walk[149].c, c: walk[149].c, v: 0 } : b));
  for (const def of INDICATORS.filter(d => !['netForeign', 'delta', 'flowLevels', 'bigTrades', 'bookPressure', 'bookWalls', 'bookMicroprice', 'bookOfi', 'bookImpact'].includes(d.id))) {   // These draw only the data the app collected: their own tests cover them
    const out = def.compute(long, defaultParams(def));
    expect(out.lines.some(l => Number.isFinite(l.values[long.length - 1])), `${def.id} last value`).toBe(true);
  }
});

it('Stochastic has no value over a flat range, and its %K and %D come back once the range opens again', () => {
  const walk = randomWalk(3, 120);
  const flat = walk.map((b, i) => (i >= 40 && i < 70 ? { ...b, o: 50, h: 50, l: 50, c: 50 } : b));
  const [k, d] = indicatorDef('stoch')!.compute(flat, { k: 14, smooth: 1, d: 3 }).lines.map(l => l.values);
  expect(Number.isNaN(k[69])).toBe(true);
  // Bar 70 is the first with a range in its 14 bars; %D needs three %K values.
  expect([Number.isFinite(k[70]), Number.isNaN(d[71]), Number.isFinite(d[72])]).toEqual([true, true, true]);
});

it('ids are unique and every setting has a default inside its range', () => {
  expect(new Set(INDICATORS.map(d => d.id)).size).toBe(INDICATORS.length);
  for (const def of INDICATORS) for (const p of def.params) {
    if (p.kind === 'number') expect(p.default >= p.min && p.default <= p.max, `${def.id}.${p.key}`).toBe(true);
    else expect(p.options).toContain(p.default);
  }
});

it('a moving average of length 3 is the mean of the last three closes, NaN before', () => {
  const ma = run('sma', { length: 3 }).lines[0].values;
  expect(Number.isNaN(ma[1])).toBe(true);
  expect(close(ma[2], (bars[0].c + bars[1].c + bars[2].c) / 3)).toBe(true);
});

it('multiple moving averages draws four lines of the chosen type and lengths', () => {
  const out = run('mma', { type: 'EMA', len1: 5, len2: 10, len3: 20, len4: 50 });
  expect(out.lines.map(l => l.label)).toEqual(['EMA 5', 'EMA 10', 'EMA 20', 'EMA 50']);
  expect(close(out.lines[0].values[50], run('ema', { length: 5 }).lines[0].values[50])).toBe(true);
});

it('Bollinger Bands sit symmetric around the basis', () => {
  const [basis, upper, lower] = run('bb').lines.map(l => l.values);
  expect(close(upper[60] - basis[60], basis[60] - lower[60])).toBe(true);
  expect(upper[60]).toBeGreaterThan(lower[60]);
});

it('MACD is fast EMA minus slow EMA, and the histogram is MACD minus signal', () => {
  const ema12 = run('ema', { length: 12 }).lines[0].values, ema26 = run('ema', { length: 26 }).lines[0].values;
  const [hist, macd, signal] = run('macd').lines.map(l => l.values);
  expect(close(macd[80], ema12[80] - ema26[80])).toBe(true);
  expect(close(hist[80], macd[80] - signal[80])).toBe(true);
  // The signal starts once 9 MACD values exist: MACD's first value is at bar 25.
  expect([Number.isNaN(signal[32]), Number.isNaN(signal[33])]).toEqual([true, false]);
});

it('Stochastic stays between 0 and 100', () => {
  for (const l of run('stoch').lines) for (const v of l.values) if (!Number.isNaN(v)) expect(v >= 0 && v <= 100).toBe(true);
});

it('new Vela-inspired indicators compute accurate ranges and structures', () => {
  const long = randomWalk(11, 200);
  // HMA tags itself for Clear lines and stays close to recent price
  const hmaOut = indicatorDef('hma')!.compute(long, { length: 16 });
  expect(hmaOut.lines[0].ma).toEqual({ type: 'HMA', period: 16 });
  expect(Number.isFinite(hmaOut.lines[0].values[long.length - 1])).toBe(true);

  // Ichimoku produces 5 lines (Tenkan, Kijun, Span A, Span B, Chikou)
  const ichi = indicatorDef('ichimoku')!.compute(long, defaultParams(indicatorDef('ichimoku')!));
  expect(ichi.lines.map(l => l.label)).toEqual(['Tenkan', 'Kijun', 'Span A', 'Span B', 'Chikou']);
  expect(Number.isFinite(ichi.lines[0].values[long.length - 1])).toBe(true);
  expect(Number.isNaN(ichi.lines[4].values[long.length - 1])).toBe(true);

  // Parabolic SAR splits into mutually exclusive Up/Down lines
  const psarOut = indicatorDef('psar')!.compute(long, defaultParams(indicatorDef('psar')!));
  for (let i = 1; i < long.length; i++) {
    const up = Number.isFinite(psarOut.lines[0].values[i]);
    const dn = Number.isFinite(psarOut.lines[1].values[i]);
    expect(up !== dn).toBe(true);
  }

  // Keltner Channels sit symmetric around EMA basis
  const [kcBasis, kcUp, kcLo] = indicatorDef('kc')!.compute(long, defaultParams(indicatorDef('kc')!)).lines.map(l => l.values);
  expect(close(kcUp[100] - kcBasis[100], kcBasis[100] - kcLo[100])).toBe(true);
  expect(kcUp[100]).toBeGreaterThan(kcLo[100]);

  // VWAP Bands order: +2σ >= +1σ >= VWAP >= -1σ >= -2σ
  const vb = indicatorDef('vwapBands')!.compute(long, { back: 60, mult: 1 }).lines.map(l => l.values);
  const last = long.length - 1;
  expect(vb[3][last]).toBeGreaterThanOrEqual(vb[1][last]);
  expect(vb[1][last]).toBeGreaterThanOrEqual(vb[0][last]);
  expect(vb[0][last]).toBeGreaterThanOrEqual(vb[2][last]);
  expect(vb[2][last]).toBeGreaterThanOrEqual(vb[4][last]);

  // Stoch RSI stays within 0..100, Williams %R within -100..0
  for (const l of indicatorDef('stochRsi')!.compute(long, defaultParams(indicatorDef('stochRsi')!)).lines) {
    for (const v of l.values) if (Number.isFinite(v)) expect(v >= 0 && v <= 100).toBe(true);
  }
  for (const v of indicatorDef('willr')!.compute(long, { length: 14 }).lines[0].values) {
    if (Number.isFinite(v)) expect(v >= -100 && v <= 0).toBe(true);
  }

  // ROC matches exact percentage formula
  const rocVals = indicatorDef('roc')!.compute(long, { length: 9 }).lines[0].values;
  expect(close(rocVals[50], ((long[50].c - long[41].c) / long[41].c) * 100)).toBe(true);

  // CCI returns 0 on a flat bar window rather than NaN
  const flatBars: Bar[] = Array.from({ length: 30 }, (_, i) => ({ t: 20260101 + i, o: 100, h: 100, l: 100, c: 100, v: 1000 }));
  expect(indicatorDef('cci')!.compute(flatBars, { length: 20 }).lines[0].values[25]).toBe(0);

  // Classic Pivots produce 7 level lines ordered R3 >= R2 >= R1 >= P >= S1 >= S2 >= S3
  const piv = indicatorDef('pivots')!.compute(long, { period: 20 }).lines;
  expect(piv.map(l => l.label)).toEqual(['R3', 'R2', 'R1', 'P', 'S1', 'S2', 'S3']);
  expect(piv.every(l => l.kind === 'level')).toBe(true);
  for (let i = 1; i < piv.length; i++) {
    expect(piv[i - 1].values[last]).toBeGreaterThanOrEqual(piv[i].values[last]);
  }
});

it('Auto Trend Channel detects uptrend, downtrend, and sideways channels over recent bars only', () => {
  const mk = (fn: (i: number) => number): Bar[] => Array.from({ length: 80 }, (_, i) => {
    const c = fn(i);
    return { t: 20260101 + i, o: c, h: c + 2, l: c - 2, c, v: 1000 };
  });
  const upBars = mk(i => 100 + i * 2 + (i % 2 === 0 ? 1 : -1));
  const up = indicatorDef('autoChannel')!.compute(upBars, { length: 40, mult: 2 });
  expect(up.info).toContain('Uptrend');
  expect(up.band?.label).toContain('Uptrend');
  expect(Number.isNaN(up.lines[0].values[39])).toBe(true);   // NaN before the 40-bar recent window
  expect(Number.isFinite(up.lines[0].values[40])).toBe(true);
  expect(up.lines[0].values[79]).toBeGreaterThan(up.lines[1].values[79]);
  expect(up.lines[1].values[79]).toBeGreaterThan(up.lines[2].values[79]);

  const downBars = mk(i => 400 - i * 3 + (i % 2 === 0 ? 1 : -1));
  const dn = indicatorDef('autoChannel')!.compute(downBars, { length: 40, mult: 2 });
  expect(dn.info).toContain('Downtrend');

  const flatBars = mk(() => 200);
  const flat = indicatorDef('autoChannel')!.compute(flatBars, { length: 40, mult: 2 });
  expect(flat.info).toContain('Sideways');
  expect(flat.lines[1].values[79]).toBeCloseTo(200, 6);
});

it('Auto Trendlines connects recent swing highs and lows into directional channels with pivot anchors', () => {
  // Clean falling channel with distinct swings in the last 80 bars
  const downSwings: Bar[] = Array.from({ length: 120 }, (_, i) => {
    const wave = Math.sin(i * 0.45) * 15;
    const base = 600 - i * 2.5 + wave;
    return { t: 20260101 + i, o: base, h: base + 6, l: base - 6, c: base, v: 1000 };
  });
  const out = indicatorDef('autoTrendline')!.compute(downSwings, { lookback: 80, dev: 1.5 });
  expect(out.lines.map(l => l.label)).toEqual(['Resistance', 'Support']);
  expect(out.info).toBe('Downtrend channel');
  expect(out.band?.anchors).toHaveLength(4);
  expect(Number.isFinite(out.lines[0].values[119])).toBe(true);
  expect(Number.isFinite(out.lines[1].values[119])).toBe(true);
  expect(out.lines[0].values[119]).toBeGreaterThan(out.lines[1].values[119]);
});

it('the auto trend structures stay out of the price scale fit, so a far channel line never squashes the candles', () => {
  const bars: Bar[] = Array.from({ length: 120 }, (_, i) => {
    const c = 600 - i * 2.5 + Math.sin(i * 0.45) * 15;
    return { t: 20260101 + i, o: c, h: c + 6, l: c - 6, c, v: 1000 };
  });
  for (const [id, params] of [['autoChannel', { length: 40, mult: 2 }], ['autoTrendline', { lookback: 80, dev: 1.5 }]] as const) {
    const lines = indicatorDef(id)!.compute(bars, params).lines;
    expect(lines.length, id).toBeGreaterThan(0);
    for (const l of lines) expect(l.fitScale, `${id} ${l.label}`).toBe(false);
  }
  // A moving average still counts towards the fit.
  expect(indicatorDef('sma')!.compute(bars, { length: 20 }).lines[0].fitScale).toBeUndefined();
});

it('OBV adds volume on up closes and takes it off on down closes', () => {
  const b: Bar[] = [
    { t: 1, o: 1, h: 1, l: 1, c: 10, v: 100 }, { t: 2, o: 1, h: 1, l: 1, c: 11, v: 50 },
    { t: 3, o: 1, h: 1, l: 1, c: 9, v: 30 }, { t: 4, o: 1, h: 1, l: 1, c: 9, v: 999 },
  ];
  expect(indicatorDef('obv')!.compute(b, {}).lines[0].values).toEqual([0, 50, 20, 20]);
});

it('labels, search and setting parsing', () => {
  expect(instanceLabel(indicatorDef('bb')!, { length: 20, mult: 2 })).toBe('BB 20 2');
  expect(instanceLabel(indicatorDef('obv')!, {})).toBe('OBV');
  expect(searchIndicators('moving', null).map(d => d.id)).toEqual(['sma', 'ema', 'mma', 'vwma', 'hma', 'bb', 'volma']);
  expect(searchIndicators('', 'Momentum').map(d => d.id)).toEqual(['macd', 'rsi', 'stoch', 'stochRsi', 'cci', 'willr', 'roc', 'ewo']);
  expect(searchIndicators('', 'Volume').map(d => d.id)).toEqual(['volma', 'obv', 'ad', 'cmf', 'mfi', 'netForeign', 'delta', 'flowLevels', 'bigTrades', 'bookPressure', 'bookWalls', 'bookMicroprice', 'bookOfi', 'bookImpact', 'avwap', 'vwapBands']);
  expect([instanceLabel(indicatorDef('ad')!, {}), instanceLabel(indicatorDef('avwap')!, { back: 60 })]).toEqual(['A/D', 'AVWAP 60']);
  expect(searchIndicators('macd', 'Trend')).toEqual([]);
  const len = indicatorDef('sma')!.params[0] as NumberParam;
  expect([parseParam(len, '50'), parseParam(len, '12.6'), parseParam(len, '0'), parseParam(len, ''), parseParam(len, 'x')])
    .toEqual([50, 13, null, null, null]);
  const factor = indicatorDef('supertrend')!.params[1] as NumberParam;
  expect(parseParam(factor, '2.5')).toBe(2.5);
});

it('saved instances keep known indicators and valid settings, and fall back to defaults otherwise', () => {
  const saved = JSON.stringify([
    { uid: 'a', id: 'sma', params: { length: 50 }, hidden: true },
    { uid: 'b', id: 'mma', params: { type: 'WMA', len1: 9999, len2: 30 } },
    { uid: 'c', id: 'gone' }, { id: 'sma' }, 'junk',
  ]);
  expect(parseSaved(saved)).toEqual([
    { uid: 'a', id: 'sma', params: { length: 50 }, hidden: true, styles: {} },
    { uid: 'b', id: 'mma', params: { type: 'SMA', len1: 20, len2: 30, len3: 100, len4: 200 }, hidden: false, styles: {} },
  ]);
  expect([parseSaved(null), parseSaved('{'), parseSaved('{}')]).toEqual([[], [], []]);
});

describe('saved add-on indicators', () => {
  const contribution = {
    addonId: 'acme.pack', id: 'squeeze', name: 'Squeeze', category: 'Community' as const, placement: 'pane' as const, valueFormat: 'number' as const,
    params: [
      { kind: 'number' as const, key: 'length', label: 'Length', min: 5, max: 100, step: 1, default: 20 },
      { kind: 'number' as const, key: 'mult', label: 'Mult', min: 0.5, max: 4, step: 0.1, default: 2 },
    ],
    description: '',
  };
  const text = JSON.stringify([
    { uid: 'a', id: 'sma', params: { length: 50 }, hidden: false, styles: {} },
    { uid: 'b', id: 'acme.pack:squeeze', params: { length: 30, junk: { a: 1 } }, hidden: true, styles: { 0: { color: '#ff9800' } } },
  ]);
  afterEach(() => setAddonIndicators([]));

  it('are kept while their add-on is not loaded, but not drawn', () => {
    const saved = parseSaved(text);
    expect(saved[1]).toEqual({ uid: 'b', id: 'acme.pack:squeeze', params: { length: 30 }, hidden: true, styles: { 0: { color: '#ff9800' } } });
    expect(availableInstances(saved).map(i => i.uid)).toEqual(['a']);
  });

  it('come back with their settings, filled in from the defaults, once the add-on loads', () => {
    const saved = parseSaved(text);
    setAddonIndicators([contribution]);
    expect(availableInstances(saved)[1]).toEqual({ ...saved[1], params: { length: 30, mult: 2 } });
  });

  it('leave the list itself as it is when every indicator is available and complete', () => {
    setAddonIndicators([contribution]);
    const saved = availableInstances(parseSaved(text));
    expect(availableInstances(saved)).toBe(saved);
  });

  it('change the definitions version when add-ons change, not when a value is computed', () => {
    const before = addonIndicatorDefsVersion();
    setCachedAddonIndicator('k', null);
    expect(addonIndicatorDefsVersion()).toBe(before);
    setAddonIndicators([contribution]);
    expect(addonIndicatorDefsVersion()).not.toBe(before);
  });
});

it('legend values and chart points: NaN becomes a dash and whitespace, per-bar colours are kept', () => {
  expect([fmtIndicatorValue(6125.4, 'price'), fmtIndicatorValue(47.271, 'number'), fmtIndicatorValue(1.5e9, 'volume')])
    .toEqual(['6,125', '47.27', '1.5B']);
  expect([fmtIndicatorValue(NaN, 'price'), fmtIndicatorValue(undefined, 'number')]).toEqual(['—', '—']);
  const two: Bar[] = [{ t: 20261008, o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: 20261009, o: 1, h: 1, l: 1, c: 1, v: 1 }];
  expect(toIndicatorPoints(two, { label: 'x', values: [NaN, 5], color: '#fff', kind: 'line', colors: ['#a', '#b'] }))
    .toEqual([{ time: '2026-10-08' }, { time: '2026-10-09', value: 5, color: '#b' }]);
});

it('Supertrend is two broken lines, one per trend side, and the legend shows the side in force', () => {
  const [up, down] = run('supertrend').lines;
  for (let i = 0; i < bars.length; i++) expect(Number.isFinite(up.values[i]) && Number.isFinite(down.values[i])).toBe(false);
  const last = bars.length - 1;
  expect(legendLines([up, down], last)).toHaveLength(1);
  expect(legendLines([up, down], 0)).toHaveLength(2);            // warm-up: both, as dashes
});

/** A bar from its high, low, close and volume; the open does not matter to the volume indicators. */
const hlcv = (h: number, l: number, c: number, v: number): Bar => ({ t: 1, o: c, h, l, c, v });

it('money flow volume is +volume at the high, −volume at the low, 0 at the middle and on a bar with no range', () => {
  expect([hlcv(10, 8, 10, 100), hlcv(10, 8, 8, 100), hlcv(10, 8, 9, 100), hlcv(9, 9, 9, 100)].map(moneyFlowVolume))
    .toEqual([100, -100, 0, 0]);
  expect(moneyFlowVolume(hlcv(12, 8, 11, 200))).toBe(100);                       // (3 − 1) / 4 × 200
});

it('Accumulation/Distribution adds up money flow volume', () => {
  const b = [hlcv(10, 8, 10, 100), hlcv(10, 8, 8, 30), hlcv(12, 8, 11, 200), hlcv(9, 9, 9, 999)];
  expect(accumulationDistribution(b)).toEqual([100, 70, 170, 170]);
  expect(indicatorDef('ad')!.compute(b, {}).lines[0].values).toEqual([100, 70, 170, 170]);
});

it("Chaikin Money Flow is the window's money flow volume over its volume, NaN in warm-up and on no volume", () => {
  const b = [hlcv(10, 8, 10, 100), hlcv(10, 8, 8, 300), hlcv(10, 8, 9, 100), hlcv(10, 8, 10, 0), hlcv(10, 8, 10, 0)];
  const cmf = chaikinMoneyFlow(b, 2);
  expect(Number.isNaN(cmf[0])).toBe(true);
  expect(cmf.slice(1, 4)).toEqual([-200 / 400, -300 / 400, 0]);
  expect(Number.isNaN(cmf[4])).toBe(true);                                         // two bars with no volume
  // On real bars it stays between −1 and 1.
  for (const v of run('cmf').lines[0].values) if (!Number.isNaN(v)) expect(Math.abs(v)).toBeLessThanOrEqual(1);
});

it('Money Flow Index splits typical-price flow by the direction of the typical price', () => {
  // Typical prices 10, 11, 10, 10, 12: flows +11×2, −10×1, 0, +12×1.
  const b = [hlcv(10, 10, 10, 5), hlcv(11, 11, 11, 2), hlcv(10, 10, 10, 1), hlcv(10, 10, 10, 7), hlcv(12, 12, 12, 1)];
  const mfi = moneyFlowIndex(b, 2);
  expect([Number.isNaN(mfi[0]), Number.isNaN(mfi[1])]).toEqual([true, true]);
  expect(close(mfi[2], (100 * 22) / 32)).toBe(true);
  expect(mfi.slice(3)).toEqual([0, 100]);                                          // −10 and an unchanged bar; then 0 and +12
  expect(Number.isNaN(moneyFlowIndex([hlcv(10, 10, 10, 5), hlcv(10, 10, 10, 5), hlcv(10, 10, 10, 5)], 2)[2])).toBe(true);
  for (const v of run('mfi').lines[0].values) if (!Number.isNaN(v)) expect(v >= 0 && v <= 100).toBe(true);
});

it('anchored VWAP averages the typical price by volume from N bars before the end', () => {
  const b = [hlcv(10, 10, 10, 100), hlcv(20, 20, 20, 0), hlcv(30, 30, 30, 1), hlcv(60, 60, 60, 3)];
  const v = anchoredVwap(b, 3);
  expect([Number.isNaN(v[0]), Number.isNaN(v[1])]).toEqual([true, true]);        // before the anchor; then no volume yet
  expect(v.slice(2)).toEqual([30, (30 + 180) / 4]);
  expect(anchoredVwap(b, 99)[0]).toBe(10);                                         // fewer bars than asked: anchored on the first
  // On real bars it stays inside the anchored window's price range.
  const av = run('avwap', { back: 30 }).lines[0].values, win = bars.slice(-30);
  expect(Number.isNaN(av[bars.length - 31])).toBe(true);
  expect(av[bars.length - 1]).toBeGreaterThanOrEqual(Math.min(...win.map(x => x.l)));
  expect(av[bars.length - 1]).toBeLessThanOrEqual(Math.max(...win.map(x => x.h)));
});

const inst = (id: string, styles = {}, params?: Record<string, number | string>): IndicatorInstance =>
  ({ uid: id + Math.random(), id, params: params ?? defaultParams(indicatorDef(id)!), hidden: false, styles });

it('every indicator lists its lines without bars, for the style tab', () => {
  // Order-flow levels and Big trades are painted, not drawn as lines: they have none to style.
  for (const def of INDICATORS.filter(d => d.id !== 'flowLevels' && d.id !== 'bigTrades')) {
    const lines = lineTemplates(def, defaultParams(def));
    expect(lines.length, def.id).toBeGreaterThan(0);
    for (const l of lines) expect(l.color, `${def.id} ${l.label}`).toMatch(/^#[0-9a-f]{6}$/i);
  }
});

it('styles replace colour, width and dash, a chosen colour drops per-bar colours, and hidden lines go', () => {
  const out = indicatorDef('macd')!.compute(bars, defaultParams(indicatorDef('macd')!));
  const styled = applyStyles(out, { 0: { color: '#ffffff' }, 1: { width: 3, dash: 'dotted' }, 2: { visible: false } });
  expect(styled.lines.map(l => l.label)).toEqual(['Histogram', 'MACD']);
  expect([styled.lines[0].color, styled.lines[0].colors]).toEqual(['#ffffff', undefined]);
  expect([styled.lines[1].width, styled.lines[1].dash, styled.lines[1].color]).toEqual([3, 'dotted', out.lines[1].color]);
  expect(applyStyles(out, {})).toEqual(out);
  expect(out.lines[0].colors).toBeDefined();          // the input is left alone
});

it('a second copy of an indicator gets colours the first does not use; the first keeps its defaults', () => {
  const ma = indicatorDef('sma')!, params = defaultParams(ma);
  expect(distinctStyles(ma, params, [])).toEqual({});
  const second = distinctStyles(ma, params, [inst('sma')]);
  expect(second).toEqual({ 0: { color: DISTINCT_COLORS[0] } });
  const third = distinctStyles(ma, params, [inst('sma'), inst('sma', second)]);
  expect(third).toEqual({ 0: { color: DISTINCT_COLORS[1] } });
  // Other indicators do not count, and a recoloured first copy frees its default.
  expect(distinctStyles(ma, params, [inst('ema')])).toEqual({});
  expect(distinctStyles(ma, params, [inst('sma', { 0: { color: '#123456' } })])).toEqual({});
});

it('a second Multiple Moving Averages gets four new colours, none shared with the first', () => {
  const mma = indicatorDef('mma')!, params = defaultParams(mma);
  const first = lineTemplates(mma, params).map((l, i) => effectiveColor(l, {}, i));
  const styles = distinctStyles(mma, params, [inst('mma')]);
  const second = lineTemplates(mma, params).map((l, i) => effectiveColor(l, styles, i));
  expect(new Set([...first, ...second]).size).toBe(8);
});

it('saved styles keep valid fields only', () => {
  expect(parseStyles({ 0: { color: '#ABCDEF', width: 3, dash: 'dotted', visible: false }, 1: { color: 'red', width: 9, dash: 'wavy' }, x: {}, 2: 'junk' }))
    .toEqual({ 0: { color: '#abcdef', width: 3, dash: 'dotted', visible: false } });
  expect([parseStyles(null), parseStyles([]), parseStyles('x')]).toEqual([{}, {}, {}]);
  const saved = JSON.stringify([{ uid: 'a', id: 'sma', params: { length: 20 }, styles: { 0: { color: '#ff9800' } } }]);
  expect(parseSaved(saved)[0].styles).toEqual({ 0: { color: '#ff9800' } });
});

it('a copy avoids colours that only look like ones in use, such as two oranges', () => {
  expect([looksAlike('#ff6d00', '#ff9800'), looksAlike('#2962ff', '#ff9800'), looksAlike('#fbc02d', '#ffeb3b')]).toEqual([true, false, true]);
  const mma = indicatorDef('mma')!, params = defaultParams(mma);
  const first = lineTemplates(mma, params).map((l, i) => effectiveColor(l, {}, i));
  const styles = distinctStyles(mma, params, [inst('mma')]);
  const second = lineTemplates(mma, params).map((l, i) => effectiveColor(l, styles, i));
  for (const c of second) expect(first.some(f => looksAlike(f, c)), c).toBe(false);
});

// ---- Fibonacci ----

const level = (out: { lines: { label: string; values: number[] }[] }, label: string) => out.lines.find(l => l.label === label)!.values;

it('auto Fib measures the latest swing: 0 at its newest pivot, 1 where it began, flat from its start to the last bar', () => {
  const walk = randomWalk(7, 400);
  const def = indicatorDef('autofib')!, out = def.compute(walk, defaultParams(def));
  const [from, to] = lastSwings(walk, 3, 2)!;
  expect(out.path).toEqual([from, to]);
  expect(to.idx).toBeGreaterThan(from.idx);
  const last = walk.length - 1;
  expect([level(out, '0')[last], level(out, '1')[last]]).toEqual([to.price, from.price]);
  expect(close(level(out, '0.618')[last], to.price + (from.price - to.price) * 0.618)).toBe(true);
  expect(Number.isNaN(level(out, '0.5')[from.idx - 1])).toBe(true);
  expect(level(out, '0.5')[from.idx]).toBe(level(out, '0.5')[last]);
  // The legend row is the name alone: the levels carry their prices on the chart.
  expect(legendLines(out.lines, last)).toEqual([]);
});

it('a bigger deviation picks a swing at least as big', () => {
  const walk = randomWalk(7, 400);
  const size = (dev: number) => { const [a, b] = lastSwings(walk, dev, 2)!; return Math.abs(b.price - a.price); };
  expect(size(8)).toBeGreaterThanOrEqual(size(1));
  expect(lastSwings(walk.slice(0, 1), 3, 2)).toBeNull();
});

it('auto Fib extension projects the A → B move from C', () => {
  const walk = randomWalk(7, 400);
  const def = indicatorDef('autofibext')!, out = def.compute(walk, defaultParams(def));
  const [a, b, c] = lastSwings(walk, 3, 3)!;
  const last = walk.length - 1;
  expect(level(out, '0')[last]).toBe(c.price);
  expect(close(level(out, '1')[last], c.price + (b.price - a.price))).toBe(true);
  expect(close(level(out, '1.618')[last], c.price + (b.price - a.price) * 1.618)).toBe(true);
  expect(Number.isNaN(level(out, '1')[c.idx - 1])).toBe(true);
});

it('the golden pocket shades 0.618–0.65 of the swing, and the same pocket past its end as a target', () => {
  const walk = randomWalk(7, 400);
  const def = indicatorDef('goldenpocket')!, out = def.compute(walk, defaultParams(def));
  const [from, to] = lastSwings(walk, 3, 2)!;
  const last = walk.length - 1, move = from.price - to.price;
  const pocket = out.lines.find(l => l.label === '0.65')!;
  expect(pocket.fill).toBeGreaterThan(0);
  expect(close(pocket.values[last], to.price + move * 0.65)).toBe(true);
  // The target sits past the swing's newest pivot, away from where it began.
  expect(close(level(out, 'Target 1.618')[last], to.price - move * 0.618)).toBe(true);
});

it('levels that ship hidden stay off until ticked; the style tab can turn any level on or off', () => {
  const def = indicatorDef('autofib')!, out = def.compute(randomWalk(7, 400), defaultParams(def));
  const i065 = out.lines.findIndex(l => l.label === '0.65'), i05 = out.lines.findIndex(l => l.label === '0.5');
  expect(out.lines[i065].off).toBe(true);
  expect(lineVisible(out.lines[i065], {}, i065)).toBe(false);
  expect(applyStyles(out, {}).lines.map(l => l.label)).not.toContain('0.65');
  const styled = applyStyles(out, { [i065]: { visible: true }, [i05]: { visible: false } }).lines.map(l => l.label);
  expect(styled).toContain('0.65');
  expect(styled).not.toContain('0.5');
});

it('RSI on close matches the engine and draws its overbought / oversold levels', () => {
  const out = run('rsi');
  const want = rsi(bars.map(b => b.c), 14);
  expect(out.lines).toHaveLength(1);
  expect(out.lines[0].label).toBe('RSI');
  out.lines[0].values.forEach((v, i) => expect(Number.isNaN(v) ? Number.isNaN(want[i]) : close(v, want[i])).toBe(true));
  expect(out.levels).toEqual([70, 30]);
  expect(run('rsi', { overbought: 80, oversold: 20 }).levels).toEqual([80, 20]);
});

it('RSI sources: hl2, hlc3 and ohlc4 are the averages of their prices', () => {
  const src = { hl2: (b: Bar) => (b.h + b.l) / 2, hlc3: (b: Bar) => (b.h + b.l + b.c) / 3, ohlc4: (b: Bar) => (b.o + b.h + b.l + b.c) / 4, high: (b: Bar) => b.h };
  for (const [source, f] of Object.entries(src)) {
    const want = rsi(bars.map(f), 14);
    run('rsi', { source }).lines[0].values.forEach((v, i) => expect(Number.isNaN(v) ? Number.isNaN(want[i]) : close(v, want[i]), source).toBe(true));
  }
});

it('RSI is labelled by its length and source only, and its inputs have the spec ranges', () => {
  const def = indicatorDef('rsi')!;
  expect(instanceLabel(def, defaultParams(def))).toBe('RSI 14 close');
  expect(def.category).toBe('Momentum');
  expect(def.placement).toBe('pane');
  const spec = (k: string) => def.params.find(p => p.key === k) as NumberParam;
  expect([spec('length').min, spec('length').max]).toEqual([2, 500]);
  expect([spec('overbought').min, spec('overbought').max]).toEqual([1, 100]);
  expect([spec('oversold').min, spec('oversold').max, spec('oversold').default]).toEqual([0, 99, 30]);
  expect(instanceLabel(indicatorDef('macd')!, defaultParams(indicatorDef('macd')!))).toBe('MACD 12 26 9');
});

const make = (id: string, params: ParamValues = {}, hidden = false): IndicatorInstance => {
  const def = indicatorDef(id)!;
  return { uid: `${id}-${JSON.stringify(params)}-${hidden}`, id, params: { ...defaultParams(def), ...params }, hidden, styles: {} };
};

it('migrateRsi puts an RSI 14 first, once', () => {
  expect(migrateRsi([], false, 'r').map(i => [i.uid, i.id, i.params.length])).toEqual([['r', 'rsi', 14]]);
  expect(migrateRsi([make('macd')], false, 'r').map(i => i.id)).toEqual(['rsi', 'macd']);
  expect(migrateRsi([make('macd')], true, 'r').map(i => i.id)).toEqual(['macd']);
});

it('migrateRsi never adds a second RSI, even when the flag was not stored', () => {
  const list = [make('macd'), make('rsi', { length: 21 })];
  expect(migrateRsi(list, false, 'r')).toBe(list);
});

it('divergenceRsiUid picks the first visible close RSI of the engine length', () => {
  const a = make('rsi', { length: 21 }), b = make('rsi'), c = { ...make('rsi'), uid: 'second' };
  expect(divergenceRsiUid([a, b, c], 14)).toBe(b.uid);
  expect(divergenceRsiUid([make('rsi', {}, true), a], 14)).toBeNull();
  expect(divergenceRsiUid([make('rsi', { source: 'hlc3' })], 14)).toBeNull();
  expect(divergenceRsiUid([make('macd')], 14)).toBeNull();
  expect(divergenceRsiUid([make('macd'), make('stoch')], 14)).toBeNull();
});

it('withPreview swaps one instance\'s params and styles, and leaves the list alone without one', () => {
  const list = [make('macd'), make('stoch')];
  expect(withPreview(list, null)).toBe(list);
  const out = withPreview(list, { uid: list[1].uid, params: { ...list[1].params, k: 5 }, styles: { 0: { color: '#ff0000' } } });
  expect(out[1].params.k).toBe(5);
  expect(out[1].styles).toEqual({ 0: { color: '#ff0000' } });
  expect(out[0]).toBe(list[0]);
  expect(list[1].params.k).toBe(14);
});

it('adoptEnginePeriod gives the migrated RSI the engine\'s period, once, and only while it is untouched', () => {
  const migrated = migrateRsi([make('macd')], false, 'r');
  const out = adoptEnginePeriod(migrated, 'r', 21);
  expect(out[0].params.length).toBe(21);
  expect(divergenceRsiUid(out, 21)).toBe('r');                         // the divergences keep their RSI side
  expect(out[1]).toBe(migrated[1]);
  expect(adoptEnginePeriod(migrated, 'r', 14)).toBe(migrated);         // the default already matches
  const edited = [{ ...migrated[0], params: { ...migrated[0].params, length: 9 } }];
  expect(adoptEnginePeriod(edited, 'r', 21)).toBe(edited);             // the user changed it first
  expect(adoptEnginePeriod(migrated, 'gone', 21)).toBe(migrated);      // removed before the first chart loaded
  expect(adoptEnginePeriod(migrated, 'r', 1)).toBe(migrated);          // outside the Length input's 2–500
});

it('MA indicators tag each line with type and period', () => {
  const mma = lineTemplates(indicatorDef('mma')!, { type: 'EMA', len1: 3, len2: 5, len3: 10, len4: 20 });
  expect(mma.map(l => l.ma)).toEqual([3, 5, 10, 20].map(period => ({ type: 'EMA', period })));
  const one = (id: string) => lineTemplates(indicatorDef(id)!, defaultParams(indicatorDef(id)!)).map(l => l.ma);
  expect(one('sma')).toEqual([{ type: 'SMA', period: 20 }]);
  expect(one('ema')).toEqual([{ type: 'EMA', period: 20 }]);
  expect(one('vwma')).toEqual([{ type: 'VWMA', period: 20 }]);
  expect(one('rsi').every(m => m === undefined)).toBe(true);
});

describe('Net Foreign', () => {
  const def = indicatorDef('netForeign')!;
  const flowBars = [20261005, 20261006, 20261007, 20261008].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
  const flow: ChartFlow = { state: 'ok', points: [{ t: 20261005, net: 30, est: true }, { t: 20261006, net: -50, est: false }, { t: 20261008, net: 5, est: false }] };
  it('daily: a histogram with a gap where a day is missing, green up and red down', () => {
    const [l] = def.compute(flowBars, { mode: 'Daily' }, { flow }).lines;
    expect(l.kind).toBe('histogram');
    expect(l.values).toEqual([30, -50, NaN, 5]);
    expect([l.colors![0], l.colors![1]]).toEqual(['#089981', '#f23645']);
  });
  it('cumulative: a running sum that resumes after a gap', () =>
    expect(def.compute(flowBars, { mode: 'Cumulative' }, { flow }).lines[0].values).toEqual([30, -20, NaN, -15]));
  it.each([[{ state: 'off' }, FLOW_NOTES.off], [{ state: 'notIdx' }, FLOW_NOTES.notDaily], [{ state: 'intraday' }, FLOW_NOTES.notDaily],
    [{ state: 'ok', points: [] }, FLOW_NOTES.none]] as const)('%j says why there is nothing to draw', (f, note) => {
    const out = def.compute(flowBars, { mode: 'Daily' }, { flow: f as ChartFlow });
    expect(out.note).toBe(note);
    expect(out.lines[0].values.every(Number.isNaN)).toBe(true);
  });
  it('Net Foreign marks estimated values', () => {
    const [l] = def.compute(flowBars, { mode: 'Daily' }, { flow }).lines;
    expect(l.approx).toEqual([true, false, false, false]);
  });
  it('a cumulative line stays marked once it has passed an estimate', () => {
    const bars = [1, 2, 3].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
    const f: ChartFlow = { state: 'ok', points: [{ t: 1, net: 1, est: false }, { t: 2, net: 1, est: true }, { t: 3, net: 1, est: false }] };
    expect(def.compute(bars, { mode: 'Cumulative' }, { flow: f }).lines[0].approx).toEqual([false, true, true]);
  });
  it('a cumulative line prints no ≈ on a gap, only before a value', () => {
    const bars = [1, 2, 3].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
    const f: ChartFlow = { state: 'ok', points: [{ t: 1, net: 1, est: true }, { t: 3, net: 1, est: false }] };   // est [true, gap, false]
    const [l] = def.compute(bars, { mode: 'Cumulative' }, { flow: f }).lines;
    expect([0, 1, 2].map(i => legendApprox(l, i))).toEqual(['≈', '', '≈']);
  });
  it('is named Net Foreign and says where its figures come from', () => {
    expect(def.name).toBe('Net Foreign');
    expect(def.description).toBe('Net rupiah foreign investors bought (above zero) or sold. Exact from Arthara where it is stored, estimated from idx.co.id elsewhere. Daily IDX stocks only.');
  });
  it('the legend prints ≈ before an estimated value only', () => {
    const l = { label: 'x', values: [1, 2, 3], color: '#000', kind: 'line' as const, approx: [false, true] };
    expect([0, 1, 2].map(i => legendApprox(l, i))).toEqual(['', '≈', '']);
    expect(legendApprox({ ...l, approx: undefined }, 1)).toBe('');
  });
  it('has a line template with no bars and no data', () => expect(lineTemplates(def, defaultParams(def))).toHaveLength(1));
  it('formats rupiah in the legend', () => expect(fmtIndicatorValue(-4.5e9, 'rp')).toBe('−Rp4.5 bn'));
  it('is listed under Volume', () => expect(searchIndicators('foreign', 'Volume').map(d => d.id)).toEqual(['netForeign']));
});

describe('VWAP Bands configurable areas', () => {
  it('applies custom band fill colours, opacity, visibility, and outer multiplier via styles and params', () => {
    const def = indicatorDef('vwapBands')!;
    const params = { ...defaultParams(def), mult: 1.5, mult2: 3 };
    const bars = randomWalk(9, 80);
    const raw = def.compute(bars, params);
    expect(raw.bands).toHaveLength(2);
    expect(raw.bands!.map(b => b.name)).toEqual(['Outer Area (±3σ)', 'Inner Area (±1.5σ)']);

    const parsed = parseStyles({ b0: { color: '#ff9800', alpha: 0.25 }, b1: { visible: false } });
    expect(parsed).toEqual({ b0: { color: '#ff9800', alpha: 0.25 }, b1: { visible: false } });

    const styled = applyStyles(raw, parsed);
    expect(styled.bands).toHaveLength(1);
    expect(styled.bands![0].color).toBe('#ff9800');
    expect(styled.bands![0].alpha).toBe(0.25);
  });
});
