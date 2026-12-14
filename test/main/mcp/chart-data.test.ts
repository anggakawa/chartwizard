// Tests for the chart data the MCP tools return: the window of bars and hits, indicator requests, the text answer and the image caption.
import { describe, expect, it } from 'vitest';
import { chartDataText, imageCaption, resolveIndicators, sliceChart, windowIndicators, type IndicatorRequest } from '../../../src/main/mcp/chart-data';
import { McpError } from '../../../src/main/mcp/errors';
import { hitKey } from '../../../src/renderer/chart/overlays';
import { ymdToIso } from '../../../src/renderer/format';
import type { ChartPayload } from '../../../src/shared/ipc';
import type { PatternHit } from '../../../src/shared/types';
import { synth } from '../../helpers/synth';

// 300 bars closing 100 … 399; a hit ending at bar 250 and one ending at bar 100.
const bars = synth([100, 399]);
const lateHit: PatternHit = {
  kind: 'classic', name: 'double_top', bias: 'bearish', status: 'confirmed', startIdx: 200, endIdx: 250,
  points: [{ idx: 200, price: 300, role: 'peak1' }, { idx: 225, price: 280, role: 'trough' }, { idx: 250, price: 299, role: 'peak2' }],
  lines: [{ from: { idx: 225, price: 280 }, to: { idx: 250, price: 280 }, role: 'neckline' }],
  target: 260, invalidation: 305, score: 0.8, confluence: [{ name: 'regular_bearish_rsi', kind: 'divergence' }],
};
const earlyHit: PatternHit = {
  kind: 'candle', name: 'hammer', bias: 'bullish', status: 'forming', startIdx: 99, endIdx: 100,
  points: [{ idx: 100, price: 200, role: 'body' }], score: 0.5,
};
const payload = (over: Partial<ChartPayload> = {}): ChartPayload => ({
  code: 'BBCA', name: 'Bank Central Asia', tf: 'D', adjusted: false, rsiPeriod: 14, bars, hits: [earlyHit, lateHit],
  detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false }, ...over,
});
const LABELS = ['bars', 'indicators', 'patterns', 'detectorErrors'];
/** The section after the line `name`, up to the next section label. */
const section = (text: string, name: string): string => {
  const lines = text.split('\n'), i = lines.indexOf(name);
  const rest = lines.slice(i + 1), end = rest.findIndex(l => LABELS.includes(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
};

describe('sliceChart', () => {
  it('keeps the last bars and only the hits that overlap them, re-indexed, keyed on the original', () => {
    const w = sliceChart(payload(), 120);
    expect(w.from).toBe(180);
    expect(w.bars).toHaveLength(120);
    expect(w.bars[0]).toEqual(bars[180]);
    expect(w.hits).toHaveLength(1);
    const { key, hit } = w.hits[0];
    expect(key).toBe(hitKey(lateHit));
    expect(hit.startIdx).toBe(20);
    expect(hit.endIdx).toBe(70);
    expect(hit.points.map(p => p.idx)).toEqual([20, 45, 70]);
    expect(hit.lines![0].from.idx).toBe(45);
    expect(hit.name).toBe('double_top');
    expect(lateHit.startIdx).toBe(200);
  });

  it('keeps a hit that starts before the window but ends inside it', () => {
    const straddle: PatternHit = { ...earlyHit, startIdx: 150, endIdx: 190, points: [{ idx: 150, price: 1, role: 'a' }] };
    const w = sliceChart(payload({ hits: [straddle] }), 120);
    expect(w.hits).toHaveLength(1);
    expect(w.hits[0].hit.startIdx).toBe(-30);
  });

  it('returns every bar when the payload has fewer than asked', () => {
    const w = sliceChart(payload({ bars: bars.slice(0, 40), hits: [] }), 120);
    expect(w.from).toBe(0);
    expect(w.bars).toHaveLength(40);
  });
});

describe('resolveIndicators', () => {
  it('fills missing params from the defaults', () => {
    const [r] = resolveIndicators([{ id: 'sma' }]);
    expect(r.def.id).toBe('sma');
    expect(r.params).toEqual({ length: 20 });
    expect(resolveIndicators([{ id: 'sma', params: { length: 200 } }])[0].params).toEqual({ length: 200 });
  });

  const fails = (req: IndicatorRequest, text: RegExp) => {
    try { resolveIndicators([req]); } catch (e) {
      expect(e).toBeInstanceOf(McpError);
      expect((e as McpError).code).toBe('invalid_input');
      expect((e as McpError).message).toMatch(text);
      return;
    }
    throw new Error('did not throw');
  };

  it('rejects an unknown id, pointing at list_indicators', () => fails({ id: 'nope' }, /nope.*list_indicators/));
  it('rejects a number outside min–max, naming the field and range', () => fails({ id: 'sma', params: { length: 0 } }, /length.*1.*500/));
  it('rejects an unknown param key', () => fails({ id: 'sma', params: { foo: 1 } }, /foo/));
  it('rejects a number given as text', () => fails({ id: 'sma', params: { length: 'ten' } }, /length/));
  it('rejects a choice that is not an option', () => {
    const def = resolveIndicators([{ id: 'mma' }])[0].def;
    const choice = def.params.find(p => p.kind === 'choice');
    expect(choice).toBeDefined();
    fails({ id: 'mma', params: { [choice!.key]: 'WMA' } }, /WMA/);
  });
});

describe('windowIndicators', () => {
  it('computes on the whole history, then cuts every line to the window', () => {
    const w = sliceChart(payload(), 100);
    const [{ output }] = windowIndicators(w, resolveIndicators([{ id: 'sma', params: { length: 200 } }]));
    expect(output.lines[0].values).toHaveLength(100);
    // bar 200 is the first bar sent: the average of bars 1–200.
    expect(output.lines[0].values[0]).toBeCloseTo(bars.slice(1, 201).reduce((s, b) => s + b.c, 0) / 200, 6);
  });

  it('cuts per-bar colours with the values and keeps levels', () => {
    const w = sliceChart(payload(), 50);
    const out = windowIndicators(w, resolveIndicators([{ id: 'macd' }, { id: 'stoch' }, { id: 'supertrend' }]));
    let coloured = 0;
    for (const { output } of out) for (const l of output.lines) {
      expect(l.values).toHaveLength(50);
      if (l.colors) { coloured++; expect(l.colors).toHaveLength(50); }
    }
    expect(coloured).toBeGreaterThan(0);
    const stoch = out.find(o => o.ind.def.id === 'stoch')!.output;
    expect(stoch.levels?.length).toBeGreaterThan(0);
  });

  it('re-indexes a path by the window start and drops swings before it', () => {
    const w = sliceChart(payload(), 100);
    const fake = {
      def: {
        id: 'fake', name: 'Fake', short: 'F', category: 'Trend', description: '', placement: 'price', format: 'price', params: [],
        compute: () => ({ lines: [], path: [{ idx: 50, price: 1 }, { idx: 250, price: 2 }, { idx: 299, price: 3 }] }),
      },
      params: {},
    } as unknown as Parameters<typeof windowIndicators>[1][number];
    const [{ output }] = windowIndicators(w, [fake]);
    expect(output.path).toEqual([{ idx: 50, price: 2 }, { idx: 99, price: 3 }]);
  });
});

describe('chartDataText', () => {
  const text = (p = payload(), count = 120, reqs: IndicatorRequest[] = []) => chartDataText(sliceChart(p, count), resolveIndicators(reqs));

  it('starts with a JSON header', () => {
    const header = JSON.parse(text().split('\n')[0]);
    expect(header).toEqual({ code: 'BBCA', name: 'Bank Central Asia', tf: 'D', adjusted: false, from: ymdToIso(bars[180].t), to: ymdToIso(bars[299].t), live: null });
  });

  it('passes the live object through', () => {
    const live = { date: bars[299].t, asOf: 1780000000 };
    expect(JSON.parse(text(payload({ live })).split('\n')[0]).live).toEqual(live);
  });

  it('prints the bars as CSV with ISO dates and plain numbers', () => {
    const rows = section(text(), 'bars').split('\n');
    expect(rows[0]).toBe('date,open,high,low,close,volume');
    expect(rows).toHaveLength(121);
    const b = bars[180];
    expect(rows[1]).toBe(`${ymdToIso(b.t)},${b.o},${b.h},${b.l},${b.c},${b.v}`);
  });

  it('has a 200-period average on the first bar sent, and prints NaN as null', () => {
    const t = text(payload(), 100, [{ id: 'sma', params: { length: 200 } }]);
    const [ind] = JSON.parse(section(t, 'indicators'));
    expect(ind.id).toBe('sma');
    expect(ind.params).toEqual({ length: 200 });
    expect(ind.lines[0].values).toHaveLength(100);
    expect(typeof ind.lines[0].values[0]).toBe('number');
    // A 120-bar window starts at bar 180, 19 bars before the first value: those cells are null.
    const warm = JSON.parse(section(text(payload(), 120, [{ id: 'sma', params: { length: 200 } }]), 'indicators'))[0];
    expect(warm.lines[0].values[0]).toBeNull();
    expect(warm.lines[0].values[18]).toBeNull();
    expect(typeof warm.lines[0].values[19]).toBe('number');
  });

  it('rounds indicator values to four decimals', () => {
    const t = text(payload(), 100, [{ id: 'ema', params: { length: 7 } }]);
    const [ind] = JSON.parse(section(t, 'indicators'));
    for (const v of ind.lines[0].values as number[]) expect(Math.abs(v * 1e4 - Math.round(v * 1e4))).toBeLessThan(1e-6);
  });

  it('prints patterns with dated points, dated lines and no idx', () => {
    const t = text();
    const hits = JSON.parse(section(t, 'patterns'));
    expect(hits).toHaveLength(1);
    const h = hits[0];
    expect(h.key).toBe(hitKey(lateHit));
    expect(h).toMatchObject({ name: 'double_top', kind: 'classic', bias: 'bearish', status: 'confirmed', score: 0.8, target: 260, invalidation: 305 });
    expect(h.start).toBe(ymdToIso(bars[200].t));
    expect(h.end).toBe(ymdToIso(bars[250].t));
    expect(h.points[0]).toEqual({ role: 'peak1', date: ymdToIso(bars[200].t), price: 300 });
    expect(h.lines[0]).toEqual({ role: 'neckline', from: { date: ymdToIso(bars[225].t), price: 280 }, to: { date: ymdToIso(bars[250].t), price: 280 } });
    expect(h.confluence).toEqual([{ name: 'regular_bearish_rsi', kind: 'divergence' }]);
    expect(t).not.toContain('"idx"');
  });

  it('dates a point before the window from the whole history', () => {
    const straddle: PatternHit = { ...earlyHit, startIdx: 150, endIdx: 190, points: [{ idx: 150, price: 1, role: 'a' }] };
    const h = JSON.parse(section(text(payload({ hits: [straddle] })), 'patterns'))[0];
    expect(h.points[0].date).toBe(ymdToIso(bars[150].t));
    expect(h.start).toBe(ymdToIso(bars[150].t));
  });

  it('lists detector errors only when there are some', () => {
    expect(text()).not.toContain('detectorErrors');
    const t = text(payload({ detectorErrors: ['triangle: boom'] }));
    expect(JSON.parse(section(t, 'detectorErrors'))).toEqual(['triangle: boom']);
  });
});

describe('imageCaption', () => {
  it('names the code, range, last close, indicators and each drawn pattern', () => {
    const w = sliceChart(payload(), 120);
    const key = w.hits[0].key;
    const c = imageCaption(w, resolveIndicators([{ id: 'sma', params: { length: 200 } }]), [key]);
    expect(c).toContain('BBCA (Bank Central Asia), D');
    expect(c).toContain(`${ymdToIso(bars[180].t)} to ${ymdToIso(bars[299].t)}, 120 bars`);
    expect(c).toContain(`Last close ${bars[299].c} on ${ymdToIso(bars[299].t)}`);
    expect(c).toContain('MA 200');
    expect(c).toContain(`${key} (double_top, confirmed)`);
    expect(c).toContain('get_chart_data');
    expect(c).not.toContain('\n');
  });

  it('says none when nothing is drawn', () => {
    const c = imageCaption(sliceChart(payload(), 120), [], []);
    expect(c).toContain('Indicators: none');
    expect(c).toContain('Patterns drawn: none');
  });
});

describe('Net Foreign over MCP', () => {
  const NF: IndicatorRequest[] = [{ id: 'netForeign' }];
  const ind = (p: ChartPayload) => JSON.parse(section(chartDataText(sliceChart(p, 120), resolveIndicators(NF)), 'indicators'))[0];
  it('computes with the payload flow: the values are the points\' nets', () => {
    const w = sliceChart(payload(), 120), t1 = w.bars.at(-1)!.t, t0 = w.bars.at(-2)!.t;
    const out = ind(payload({ flow: { state: 'ok', points: [{ t: t0, net: 1500, est: true }, { t: t1, net: -2500, est: true }] } }));
    expect(out.lines[0].values.slice(-3)).toEqual([null, 1500, -2500]);
    expect(out.note).toBeUndefined();
  });
  it('carries the note next to a series with no values', () => {
    const out = ind(payload({ flow: { state: 'off' } }));
    expect(out.note).toBe('Foreign flow is off. Turn it on in Settings.');
    expect(out.lines[0].values.every((v: unknown) => v === null)).toBe(true);
  });
  it('windowIndicators passes the flow and keeps the note', () => {
    const [r] = windowIndicators(sliceChart(payload({ flow: { state: 'intraday' } }), 50), resolveIndicators(NF));
    expect(r.output.note).toBe('Foreign flow is daily IDX stock data.');
  });
});
