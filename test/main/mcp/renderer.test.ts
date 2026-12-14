// Tests for what the chart image page is sent: the header line, the render job as a draw payload, and indicator colours
// moved to another theme. The window and the capture need Electron: the smoke test covers them.
import { describe, expect, it } from 'vitest';
import { resolveIndicators, sliceChart } from '../../../src/main/mcp/chart-data';
import { chartHeader, toDrawPayload } from '../../../src/main/mcp/draw-payload';
import { defaultParams, indicatorDef, type IndicatorOutput } from '../../../src/renderer/chart/indicators';
import { themeById } from '../../../src/renderer/chart/theme';
import { rethemeOutput } from '../../../src/renderer/render/payload';
import type { ChartPayload } from '../../../src/shared/ipc';
import type { Bar, PatternHit } from '../../../src/shared/types';
import { synth, weekdays } from '../../helpers/synth';

const hit: PatternHit = {
  kind: 'classic', name: 'double_top', bias: 'bearish', status: 'confirmed', startIdx: 200, endIdx: 250,
  points: [{ idx: 200, price: 300, role: 'peak1' }, { idx: 225, price: 280, role: 'trough' }, { idx: 250, price: 299, role: 'peak2' }],
  lines: [{ from: { idx: 225, price: 280 }, to: { idx: 250, price: 280 }, role: 'neckline' }], score: 0.8,
};
const payload = (over: Partial<ChartPayload> = {}): ChartPayload => ({
  code: 'BBCA', name: 'Bank Central Asia', tf: 'D', adjusted: false, rsiPeriod: 14, bars: synth([100, 399]), hits: [hit],
  detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false }, ...over,
});
/** Bars dated 2026-08-03 onward, the last two closing 9,750 then 9,875. */
const priced = (): Bar[] => {
  const t = weekdays(20260803, 3);
  return [
    { t: t[0], o: 9700, h: 9800, l: 9650, c: 9700, v: 1000 },
    { t: t[1], o: 9700, h: 9800, l: 9700, c: 9750, v: 1000 },
    { t: t[2], o: 9800, h: 9900, l: 9750, c: 9875, v: 1000 },
  ];
};

describe('chartHeader', () => {
  it('names the ticker, timeframe and range, then the last bar and its change on the close before it', () => {
    const w = sliceChart(payload({ bars: priced() }), 2);
    expect(chartHeader(w)).toBe('BBCA · Bank Central Asia · D · 2026-08-04 – 2026-08-05 · O 9,800 H 9,900 L 9,750 C 9,875 +1.28%');
  });

  it('takes the previous close from before the window, marks a live bar, and signs a fall with a minus', () => {
    const bars = priced();
    bars[2] = { ...bars[2], c: 9600 };
    const w = sliceChart(payload({ bars, live: { date: bars[2].t, asOf: 0 } }), 1);
    expect(chartHeader(w)).toBe('BBCA · Bank Central Asia · D · 2026-08-05 – 2026-08-05 · O 9,800 H 9,900 L 9,750 C 9,600 −1.54% · LIVE');
  });

  it('leaves the change out with no close before the last bar', () => {
    const w = sliceChart(payload({ bars: priced().slice(0, 1) }), 5);
    expect(chartHeader(w)).toBe('BBCA · Bank Central Asia · D · 2026-08-03 – 2026-08-03 · O 9,700 H 9,800 L 9,650 C 9,700');
  });
});

describe('toDrawPayload', () => {
  it('sends the window, its hits and the indicators computed on the whole history, cut to the window', () => {
    const w = sliceChart(payload(), 120);
    const inds = resolveIndicators([{ id: 'sma', params: { length: 50 } }, { id: 'rsi' }, { id: 'rsi', params: { length: 7 } }]);
    const p = toDrawPayload({ window: w, indicators: inds, hits: w.hits, theme: 'light' });
    expect(p.bars).toEqual(w.bars);
    expect(p.live).toBe(false);
    expect(p.theme).toBe('light');
    expect(p.hits).toEqual(w.hits.map(x => x.hit));
    expect(p.hits[0].startIdx).toBe(20);
    expect(p.indicators.map(i => [i.label, i.placement, i.format, i.divergenceHost])).toEqual([
      ['MA 50', 'price', 'price', false], ['RSI 14 close', 'pane', 'number', true], ['RSI 7 close', 'pane', 'number', false],
    ]);
    // The first MA value shown has its 50 bars of history behind it.
    const ma = p.indicators[0].output.lines[0].values;
    expect(ma).toHaveLength(120);
    expect(ma[0]).toBeCloseTo(w.payload.bars.slice(131, 181).reduce((s, b) => s + b.c, 0) / 50, 9);
    expect(p.indicators[1].output.levels).toEqual([70, 30]);
  });

  it('leaves out the lines an indicator ships hidden', () => {
    const def = indicatorDef('autofib')!;
    const w = sliceChart(payload({ bars: synth([100, 200, 150, 250, 180]) }), 300);
    const p = toDrawPayload({ window: w, indicators: resolveIndicators([{ id: 'autofib' }]), hits: [], theme: null });
    const all = def.compute(w.payload.bars, defaultParams(def)).lines;
    expect(all.some(l => l.off)).toBe(true);
    expect(p.indicators[0].output.lines.map(l => l.label)).toEqual(all.filter(l => !l.off).map(l => l.label));
  });
});

describe('rethemeOutput', () => {
  const midnight = themeById('midnight').chart, light = themeById('light').chart;
  const out: IndicatorOutput = {
    lines: [
      { label: 'RSI', values: [1], color: midnight.rsi, kind: 'line' },
      { label: 'Up', values: [1, 2], color: '#2962ff', kind: 'line', colors: [midnight.bull, midnight.bear] },
    ],
    levels: [70, 30],
  };

  it("swaps the computing theme's chart colours for the drawn theme's and keeps the indicators' own", () => {
    const r = rethemeOutput(out, midnight, light);
    expect(r.lines[0].color).toBe(light.rsi);
    expect(r.lines[1].color).toBe('#2962ff');
    expect(r.lines[1].colors).toEqual([light.bull, light.bear]);
    expect(r.levels).toEqual([70, 30]);
    expect(out.lines[0].color).toBe(midnight.rsi);                     // the input is left as it was
  });

  it('returns the output as it is when the themes are the same', () => {
    expect(rethemeOutput(out, midnight, midnight)).toBe(out);
  });
});

describe('toDrawPayload with Net Foreign', () => {
  it('draws the flow points and keeps the note', () => {
    const w0 = sliceChart(payload(), 120), t = w0.bars.at(-1)!.t;
    const w = sliceChart(payload({ flow: { state: 'ok', points: [{ t, net: 700, est: true }] } }), 120);
    const p = toDrawPayload({ window: w, indicators: resolveIndicators([{ id: 'netForeign' }]), hits: [], theme: null });
    expect(p.indicators[0].output.lines[0].values.at(-1)).toBe(700);
    const off = toDrawPayload({ window: sliceChart(payload({ flow: { state: 'off' } }), 120), indicators: resolveIndicators([{ id: 'netForeign' }]), hits: [], theme: null });
    expect(off.indicators[0].output.note).toBe('Foreign flow is off. Turn it on in Settings.');
  });
});
