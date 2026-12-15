import { describe, expect, it } from 'vitest';
import { scanSeries } from '../../../src/engine/index';
import type { Bar, Bias, PatternHit, PatternStatus } from '../../../src/engine/index';
import type { ChartPayload } from '../../../src/shared/ipc';
import { COLORS } from '../../../src/renderer/chart/theme';
import {
  RECENT_BARS, TARGET_SPAN, buildOverlays, findMatchingHit, hiddenHitMessage, hitKey, nearDistance, paneView, patternListItems, pointOffsets, recentHits, splitFailed,
  autoDetectTitle, focusRange, isFaded, nextPatternMode, visibleHits, zoomRange, type ChartFilter, type Segment,
} from '../../../src/renderer/chart/overlays';
import { REG_BULL_ANCHORS } from '../../helpers/app-db';
import { flatBars, synth } from '../../helpers/synth';

// Fixtures (`i@p` is { idx: i, price: p }):
//   DB   classic double_bottom bullish breakout 30–61; points trough1 30@99.5, neck 40@110.5, trough2 50@99.5; neckline 30@110.5→61@110.5;
//        target 121.5, invalidation 99.5, score 1, confluence [regular_bullish_rsi]
//   FLAG classic bull_flag bullish breakout 18–49; points pole_start 18@86.5, pole_end 33@103.5; upper 33@103.5→49@100.3, lower 35@99.5→49@97.5;
//        target 117.3, invalidation 97.5, score 0.588
//   DIV  divergence regular_bullish_rsi bullish breakout 60–91; points p1 60@99.5, p2 85@98.5; price 60@99.5→85@98.5, rsi 60@10.83→85@24.18;
//        invalidation 98.5, score 1
//   SUP  level support bullish confirmed 30–70; points touch 30@89.5; level 30@89.5→75@89.5; score 0.65
const DB: PatternHit = {
  kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'breakout', startIdx: 30, endIdx: 61,
  points: [{ idx: 30, price: 99.5, role: 'trough1' }, { idx: 40, price: 110.5, role: 'neck' }, { idx: 50, price: 99.5, role: 'trough2' }],
  lines: [{ from: { idx: 30, price: 110.5 }, to: { idx: 61, price: 110.5 }, role: 'neckline' }],
  target: 121.5, invalidation: 99.5, score: 1, confluence: [{ name: 'regular_bullish_rsi', kind: 'divergence' }],
};
const FLAG: PatternHit = {
  kind: 'classic', name: 'bull_flag', bias: 'bullish', status: 'breakout', startIdx: 18, endIdx: 49,
  points: [{ idx: 18, price: 86.5, role: 'pole_start' }, { idx: 33, price: 103.5, role: 'pole_end' }],
  lines: [
    { from: { idx: 33, price: 103.5 }, to: { idx: 49, price: 100.3 }, role: 'upper' },
    { from: { idx: 35, price: 99.5 }, to: { idx: 49, price: 97.5 }, role: 'lower' },
  ],
  target: 117.3, invalidation: 97.5, score: 0.588,
};
const DIV: PatternHit = {
  kind: 'divergence', name: 'regular_bullish_rsi', bias: 'bullish', status: 'breakout', startIdx: 60, endIdx: 91,
  points: [{ idx: 60, price: 99.5, role: 'p1' }, { idx: 85, price: 98.5, role: 'p2' }],
  lines: [
    { from: { idx: 60, price: 99.5 }, to: { idx: 85, price: 98.5 }, role: 'price' },
    { from: { idx: 60, price: 10.83 }, to: { idx: 85, price: 24.18 }, role: 'rsi' },
  ],
  invalidation: 98.5, score: 1,
};
const SUP: PatternHit = {
  kind: 'level', name: 'support', bias: 'bullish', status: 'confirmed', startIdx: 30, endIdx: 70,
  points: [{ idx: 30, price: 89.5, role: 'touch' }],
  lines: [{ from: { idx: 30, price: 89.5 }, to: { idx: 75, price: 89.5 }, role: 'level' }],
  score: 0.65,
};
/** One `bar` point at price 100 per idx; a 'breakout' candle ends on the bar after its last. */
function candle(name: string, bias: Bias, idxs: number[], status: PatternStatus = 'confirmed'): PatternHit {
  const last = idxs[idxs.length - 1];
  return {
    kind: 'candle', name, bias, status, startIdx: idxs[0], endIdx: status === 'breakout' ? last + 1 : last,
    points: idxs.map(idx => ({ idx, price: 100, role: 'bar' })), score: 0.5,
  };
}

const BULL = COLORS.patternBull;
const seg = (x1: number, y1: number, x2: number, y2: number, o: Partial<Segment> = {}): Segment =>
  ({ key: 'classic:double_bottom:30:61:30.40.50', pane: 'price', x1, y1, x2, y2, color: BULL, width: 2, dash: false, ...o });

it('double bottom: dashed neckline labelled with name and status, a shape through its points, target and invalidation stubs', () => {
  expect(buildOverlays([DB], null)).toEqual({ zones: [], markers: [], segments: [
    seg(30, 110.5, 61, 110.5, { dash: true, label: 'Double bottom · breakout' }),
    seg(30, 99.5, 40, 110.5, { width: 1 }), seg(40, 110.5, 50, 99.5, { width: 1 }),
    seg(61, 121.5, 71, 121.5, { width: 1, dash: true, label: 'Target 121.5' }),
    seg(61, 99.5, 71, 99.5, { width: 1, dash: true, color: COLORS.muted, label: 'Invalidation 99.5' }),
  ] });
});

it('the hit key is kind, name, start, end and the points\' bars', () => {
  expect(hitKey(DB)).toBe('classic:double_bottom:30:61:30.40.50');
  expect(pointOffsets(DB)).toEqual([0, 10, 20]);
  expect(TARGET_SPAN).toBe(10);
});

// Two trendlines from one anchor that break on the same bar, through different touches (seen on real data).
const T1: PatternHit = {
  kind: 'level', name: 'trendline_up', bias: 'bearish', status: 'breakout', startIdx: 20, endIdx: 80,
  points: [{ idx: 20, price: 90, role: 'touch' }, { idx: 45, price: 95, role: 'touch' }],
  lines: [{ from: { idx: 20, price: 90 }, to: { idx: 101, price: 106.2 }, role: 'trendline' }], score: 0.5,
};
const T2: PatternHit = {
  ...T1, points: [{ idx: 20, price: 90, role: 'touch' }, { idx: 60, price: 98, role: 'touch' }],
  lines: [{ from: { idx: 20, price: 90 }, to: { idx: 101, price: 106.2 }, role: 'trendline' }],
};

it('two hits with the same name, start and end but different points get distinct keys, and select only themselves', () => {
  expect(hitKey(T1)).toBe('level:trendline_up:20:80:20.45');
  expect(hitKey(T2)).toBe('level:trendline_up:20:80:20.60');
  const m = buildOverlays([T1, T2], hitKey(T2));
  expect(m.segments.filter(s => s.key === hitKey(T1)).map(s => s.width)).toEqual([2]);
  expect(m.segments.filter(s => s.key === hitKey(T2)).map(s => s.width)).toEqual([3]);
});

it('findMatchingHit tells such hits apart by their points\' offsets from the first bar', () => {
  const long = synth(REG_BULL_ANCHORS);
  const at = (offsets: number[]) => ({ name: 'trendline_up', startDate: long[20].t, endDate: long[80].t, offsets });
  expect(findMatchingHit([T1, T2], long, at(pointOffsets(T2)))).toBe(T2);
  expect(findMatchingHit([T1, T2], long, at(pointOffsets(T1)))).toBe(T1);
  expect(findMatchingHit([T1, T2], long, at([0, 30]))).toBeNull();
  expect(findMatchingHit([T1, T2], long, at([0]))).toBeNull();
});

it('selecting a hit thickens its lines and shape', () => {
  expect(buildOverlays([DB], hitKey(DB)).segments.map(s => s.width)).toEqual([3, 2, 2, 1, 1]);
});

it('selecting one hit leaves the others at their normal width', () => {
  const m = buildOverlays([DB, SUP], hitKey(SUP));
  expect(m.segments.filter(s => s.key === hitKey(DB)).map(s => s.width)).toEqual([2, 1, 1, 1, 1]);
  expect(m.segments.filter(s => s.key === hitKey(SUP)).map(s => s.width)).toEqual([3]);
});

it('a failed pattern is drawn muted and its label says so (spec §1 criterion 3)', () => {
  const m = buildOverlays([{ ...DB, status: 'failed' }], null);
  expect(m.segments.every(s => s.color === COLORS.muted)).toBe(true);
  expect(m.segments[0].label).toBe('Double bottom · failed');
});

it('two-line patterns get a zone over the lines\' common span and no shape', () => {
  const m = buildOverlays([FLAG], null);
  expect(m.zones).toHaveLength(1);
  expect(m.zones[0]).toMatchObject({ key: 'classic:bull_flag:18:49:18.33', x1: 35, x2: 49, top2: 100.3, bottom1: 99.5, bottom2: 97.5, color: `${BULL}1f` });
  expect(m.zones[0].top1).toBeCloseTo(103.1, 9);
  expect(m.segments.map(s => s.label ?? s.width)).toEqual(['Bull flag · breakout', 2, 'Target 117.3', 'Invalidation 97.5']);
});

it('a failed zone is muted too', () => {
  expect(buildOverlays([{ ...FLAG, status: 'failed' }], null).zones[0].color).toBe(`${COLORS.muted}1f`);
});

it('divergence draws its price line and its RSI line on the RSI pane; stubs only when selected', () => {
  expect(buildOverlays([DIV], null).segments.map(s => [s.pane, s.x1, s.y1, s.x2, s.y2])).toEqual([['price', 60, 99.5, 85, 98.5], ['rsi', 60, 10.83, 85, 24.18]]);
  expect(buildOverlays([DIV], hitKey(DIV)).segments.flatMap(s => s.label ?? [])).toEqual(['Regular bullish RSI · breakout', 'Invalidation 98.5']);
});

it('levels draw one dashed line and no stubs', () => {
  expect(buildOverlays([SUP], null).segments).toEqual([{ key: 'level:support:30:70:30', pane: 'price', x1: 30, y1: 89.5, x2: 75, y2: 89.5,
    color: BULL, width: 2, dash: true, label: 'Support · confirmed' }]);
});

it('candles become glyph markers on their last pattern bar, sorted by bar: no letters, the hover card names them', () => {
  const candles = [candle('bearish_engulfing', 'bearish', [40, 41]), candle('hammer', 'bullish', [26], 'breakout'), candle('doji', 'neutral', [30])];
  // The audit's crops (no options) have no hover card, so they keep the letters.
  expect(buildOverlays(candles, null).markers.map(m => m.text)).toEqual(['H', 'D', 'BE']);
  expect(buildOverlays(candles, null, { mode: 'all', hoverKey: null }).markers).toEqual([
    { key: 'candle:hammer:26:27:26', idx: 26, position: 'belowBar', shape: 'arrowUp', color: COLORS.patternBull, text: '' },
    { key: 'candle:doji:30:30:30', idx: 30, position: 'aboveBar', shape: 'circle', color: COLORS.neutral, text: '' },
    { key: 'candle:bearish_engulfing:40:41:40.41', idx: 41, position: 'aboveBar', shape: 'arrowDown', color: COLORS.patternBear, text: '' }]);
});

it('a candle draws no lines, and its stubs only when it is selected', () => {
  const hammer: PatternHit = { ...candle('hammer', 'bullish', [26]), invalidation: 95 };
  expect(buildOverlays([hammer], null).segments).toEqual([]);
  expect(buildOverlays([hammer], hitKey(hammer)).segments).toEqual([
    { key: 'candle:hammer:26:26:26', pane: 'price', x1: 26, y1: 95, x2: 36, y2: 95, color: COLORS.muted, width: 1, dash: true, label: 'Invalidation 95' }]);
});

it('a shape follows its points in bar order, whatever order they come in, and the input stays untouched', () => {
  const shuffled: PatternHit = {
    ...DB, lines: undefined, target: undefined, invalidation: undefined,
    points: [DB.points[2], DB.points[0], DB.points[1]].map(p => Object.freeze({ ...p })),
  };
  Object.freeze(shuffled.points);
  const m = buildOverlays([shuffled], null);
  expect(m.segments.map(s => [s.x1, s.y1, s.x2, s.y2])).toEqual([[30, 99.5, 40, 110.5], [40, 110.5, 50, 99.5]]);
  expect(m.segments[0].label).toBe('Double bottom · breakout');          // with no lines, the shape's first segment carries the label
  expect(shuffled.points.map(p => p.idx)).toEqual([50, 30, 40]);
});

it('a classic with fewer than two points and no lines draws nothing but its stubs', () => {
  const lone: PatternHit = { ...DB, lines: undefined, points: [DB.points[0]] };
  expect(buildOverlays([lone], null).segments.map(s => s.label)).toEqual(['Target 121.5', 'Invalidation 99.5']);
});

it('upper and lower lines with no common span give no zone, so the shape is drawn instead and nothing is NaN', () => {
  const apart: PatternHit = { ...FLAG, target: undefined, invalidation: undefined, lines: [
    { from: { idx: 40, price: 100 }, to: { idx: 40, price: 100 }, role: 'upper' },
    { from: { idx: 35, price: 90 }, to: { idx: 49, price: 92 }, role: 'lower' }] };
  const m = buildOverlays([apart], null);
  expect(m.zones).toEqual([]);
  expect(m.segments.map(s => [s.x1, s.y1, s.x2, s.y2])).toEqual([[40, 100, 40, 100], [35, 90, 49, 92], [18, 86.5, 33, 103.5]]);
});

it('visibleHits applies kind toggles, the minimum score and "reversal + confirmation"', () => {
  const hammer = candle('hammer', 'bullish', [26]); const all = [DB, FLAG, DIV, hammer];
  const f: ChartFilter = { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: false };
  expect(visibleHits(all, f)).toEqual(all);
  expect(visibleHits(all, { ...f, kinds: { ...f.kinds, candle: false } })).toEqual([DB, FLAG, DIV]);
  expect(visibleHits(all, { ...f, minScore: 0.6 })).toEqual([DB, DIV]);
  expect(visibleHits(all, { ...f, reversalConfirmed: true })).toEqual([DB]);
});

it('"reversal + confirmation" needs a reversal: a confirmed continuation or hidden divergence does not pass', () => {
  const f: ChartFilter = { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: true };
  const confirmed = [{ name: 'regular_bullish_rsi', kind: 'divergence' as const }];
  const hidden: PatternHit = { ...DIV, name: 'hidden_bullish_rsi', confluence: confirmed };
  const flag: PatternHit = { ...FLAG, confluence: confirmed };
  const regular: PatternHit = { ...DIV, confluence: [{ name: 'hammer', kind: 'candle' }] };
  expect(visibleHits([hidden, flag, SUP, regular], f)).toEqual([regular]);
});

it('a selected hit that the chart filters hide (a scanner hit, say) gets a message naming it', () => {
  const all: ChartFilter = { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: false };
  const hits = [DB, SUP];
  const noLevels = visibleHits(hits, { ...all, kinds: { ...all.kinds, level: false } });
  expect(hiddenHitMessage(hits, noLevels, hitKey(SUP))).toBe('This pattern is hidden by the chart filters (Support).');
  expect(hiddenHitMessage(hits, visibleHits(hits, { ...all, minScore: 0.9 }), hitKey(SUP))).toBe('This pattern is hidden by the chart filters (Support).');
  expect(hiddenHitMessage(hits, noLevels, hitKey(DB))).toBeNull();
  expect(hiddenHitMessage(hits, noLevels, null)).toBeNull();
  expect(hiddenHitMessage(hits, noLevels, 'level:resistance:1:2:1')).toBeNull();   // no such hit: nothing to explain
});

it('visibleHits returns a new array and leaves the input alone', () => {
  const all = [DB, FLAG];
  const out = visibleHits(all, { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: false });
  expect(out).not.toBe(all);
  expect(all).toEqual([DB, FLAG]);
});

it('zoomRange pads the pattern span by 20 %, at least 5 bars', () => {
  expect(zoomRange(DB)).toEqual({ from: 24, to: 67 });
  expect(zoomRange(candle('hammer', 'bullish', [26], 'breakout'))).toEqual({ from: 21, to: 32 });
});

it('zoomRange reaches the end of a line that runs past the pattern', () => {
  expect(zoomRange(SUP)).toEqual({ from: 30 - 9, to: 75 + 9 });            // span 45 → pad 9
});

describe('focusRange', () => {
  const doji = (idx: number) => candle('doji', 'neutral', [idx]);            // zoomRange: idx - 5 .. idx + 5
  it('leaves the view alone when the pattern is already on screen', () => {
    expect(focusRange(DB, 300, { from: 0, to: 200 })).toBeNull();
    expect(focusRange(doji(250), 300, { from: 120, to: 308 })).toBeNull();
  });
  it('goes to the normal view when the pattern is in the latest bars', () => {
    expect(focusRange(doji(250), 300, { from: 0, to: 11 })).toEqual({ from: 120, to: 308 });   // defaultRange(300)
    expect(focusRange(doji(250), 300, null)).toEqual({ from: 120, to: 308 });
  });
  it('centres an older pattern in a window as wide as the normal view, not zoomed in', () => {
    expect(focusRange(doji(100), 1000, null)).toEqual({ from: 6, to: 194 });                    // 188 bars around 100
  });
  it('widens the window to fit a pattern longer than the normal view', () => {
    const long: PatternHit = { ...DB, startIdx: 500, endIdx: 750, lines: [] };               // zoomRange 450..800
    expect(focusRange(long, 2000, null)).toEqual({ from: 450, to: 800 });
  });
});

it('pattern list: newest first, with a hover tooltip of score, status, target, invalidation and confluence', () => {
  const long = synth(REG_BULL_ANCHORS);                         // 102 bars: t[61] = 2020-03-27, t[91] = 2020-05-08
  const items = patternListItems([DB, DIV], long);
  expect(items.map(i => [i.title, i.endDate])).toEqual([['Regular bullish RSI', '2020-05-08'], ['Double bottom', '2020-03-27']]);
  expect(items[1].tooltip).toEqual(['Score 1.00 · breakout', 'Target 121.5', 'Invalidation 99.5', 'Confluence: Regular bullish RSI']);
  expect(items[0].tooltip).toEqual(['Score 1.00 · breakout', 'Invalidation 98.5']);
});

it('pattern list rows carry the hit key, kind, bias, status and score', () => {
  const [row] = patternListItems([DB], synth(REG_BULL_ANCHORS));
  expect(row).toMatchObject({ key: hitKey(DB), kind: 'classic', bias: 'bullish', status: 'breakout', score: 1 });
});

it('pattern list rows carry a record only where recordOf gives one', () => {
  const long = synth(REG_BULL_ANCHORS);
  const rec = { text: '56% · 412', title: 'Double bottom, breakout, on IDX: 412 past signals.' };
  const items = patternListItems([DB, DIV], long, h => (h === DB ? rec : null));
  expect(items.find(i => i.key === hitKey(DB))?.record).toEqual(rec);
  expect(items.find(i => i.key === hitKey(DIV))).not.toHaveProperty('record');
  expect(patternListItems([DB], long)[0]).not.toHaveProperty('record');
});

it('pattern list breaks an end-bar tie by score and does not reorder its input', () => {
  const long = synth(REG_BULL_ANCHORS);
  const weak = { ...SUP, endIdx: 61, score: 0.3 }, strong = { ...SUP, name: 'resistance', endIdx: 61, score: 0.9 };
  const input = [weak, strong];
  expect(patternListItems(input, long).map(i => i.score)).toEqual([0.9, 0.3]);
  expect(input).toEqual([weak, strong]);
});

it('findMatchingHit locates a scanner hit by name, dates and point offsets', () => {
  const long = synth(REG_BULL_ANCHORS);
  const offsets = pointOffsets(DB);
  expect(findMatchingHit([DIV, DB], long, { name: 'double_bottom', startDate: long[30].t, endDate: long[61].t, offsets })).toBe(DB);
  expect(findMatchingHit([DIV, DB], long, { name: 'double_bottom', startDate: long[31].t, endDate: long[61].t, offsets })).toBeNull();
  expect(findMatchingHit([DIV, DB], long, { name: 'double_top', startDate: long[30].t, endDate: long[61].t, offsets })).toBeNull();
});

it('findMatchingHit with null offsets matches by name and start date alone', () => {
  const long = synth(REG_BULL_ANCHORS);
  // A backtest signal stores no point offsets, and its end date may be earlier than the chart's hit once that hit resolved.
  expect(findMatchingHit([DIV, DB], long, { name: 'double_bottom', startDate: long[30].t, endDate: long[45].t, offsets: null })).toBe(DB);
  expect(findMatchingHit([DIV, { ...DB, points: [] }], long, { name: 'double_bottom', startDate: long[30].t, endDate: long[61].t, offsets: null }))
    .toMatchObject({ name: 'double_bottom', startIdx: 30 });
  expect(findMatchingHit([DIV, DB], long, { name: 'double_bottom', startDate: long[31].t, endDate: long[61].t, offsets: null })).toBeNull();
  expect(findMatchingHit([DIV, DB], long, { name: 'double_top', startDate: long[30].t, endDate: long[61].t, offsets: null })).toBeNull();
});

it('findMatchingHit ignores a hit that points past the bars it is given', () => {
  const short: Bar[] = synth(REG_BULL_ANCHORS).slice(0, 40);
  expect(findMatchingHit([DB], short, { name: 'double_bottom', startDate: short[30].t, endDate: short[39].t, offsets: pointOffsets(DB) })).toBeNull();
});

it('real engine hits turn into finite overlays and a sorted pattern list', () => {
  const bars = synth(REG_BULL_ANCHORS);
  const hits = scanSeries(bars);
  expect(hits.length).toBeGreaterThan(0);
  const model = buildOverlays(hits, null);
  for (const s of model.segments) expect([s.x1, s.y1, s.x2, s.y2].every(Number.isFinite), s.key).toBe(true);
  for (const z of model.zones) expect([z.x1, z.x2, z.top1, z.top2, z.bottom1, z.bottom2].every(Number.isFinite), z.key).toBe(true);
  for (const m of model.markers) expect(m.idx).toBeGreaterThanOrEqual(0);
  const items = patternListItems(hits, bars);
  expect(items).toHaveLength(hits.length);
  expect(items.map(i => i.endDate)).toEqual([...items.map(i => i.endDate)].sort().reverse());
  for (const h of hits) {
    const { from, to } = zoomRange(h);
    expect(from).toBeLessThan(to);
    expect(findMatchingHit(hits, bars, { name: h.name, startDate: bars[h.startIdx].t, endDate: bars[h.endIdx].t, offsets: pointOffsets(h) })).toBe(h);
  }
  expect(new Set(hits.map(hitKey)).size).toBe(hits.length);
});

it('recentHits keeps the hits that end in the last span of bars, and the selected hit wherever it ends', () => {
  // 100 bars, the last 40: DB ends at 61, FLAG at 49, DIV at 91, SUP at 70.
  expect(recentHits([DB, FLAG, DIV, SUP], 100, null, 40)).toEqual([DB, DIV, SUP]);
  expect(recentHits([DB, FLAG, DIV, SUP], 100, hitKey(FLAG), 40)).toEqual([DB, FLAG, DIV, SUP]);
  expect(recentHits([DB, FLAG, DIV, SUP], 100, null, 5)).toEqual([]);
});

it('pattern list rows carry the target and invalidation as formatted prices, when the hit has them', () => {
  const [div, db] = patternListItems([DB, DIV], synth(REG_BULL_ANCHORS));
  expect([db.target, db.invalidation]).toEqual(['121.5', '99.5']);
  expect(div).not.toHaveProperty('target');
  expect(div.invalidation).toBe('98.5');
});

const ALL_KINDS: ChartFilter = { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: false };

it('a pane with no chart yet draws and lists nothing', () => {
  expect(paneView(null, ALL_KINDS, 'recent', null)).toEqual({
    visible: [], model: { segments: [], zones: [], markers: [] }, items: [], selected: null, hidden: null,
  });
});

it('a pane\'s view leaves out the hits older than the Recent bars, unless the scope is All or the hit is selected', () => {
  // 200 bars, so the Recent ones start at bar 80: DB ends at 61, DIV at 91.
  const bars = flatBars(100, 200);
  const payload: ChartPayload = {
    code: 'BBCA', name: 'Bank Central Asia', tf: 'D', adjusted: true, rsiPeriod: 14, bars, hits: [DB, DIV], detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false },
  };
  expect(bars.length - RECENT_BARS).toBe(80);
  const recent = paneView(payload, ALL_KINDS, 'recent', null);
  expect(recent.visible).toEqual([DIV]);
  expect(recent.items).toEqual(patternListItems([DIV], bars));
  expect(recent.model).toEqual(buildOverlays([DIV], null));
  expect([recent.selected, recent.hidden]).toEqual([null, null]);
  expect(paneView(payload, ALL_KINDS, 'all', null).visible).toEqual([DB, DIV]);

  const picked = paneView(payload, ALL_KINDS, 'recent', hitKey(DB));
  expect(picked.visible).toEqual([DB, DIV]);
  expect(picked.selected).toBe(DB);
  expect(picked.model).toEqual(buildOverlays([DB, DIV], hitKey(DB)));
  expect(picked.hidden).toBeNull();
});

const FOCUS = { mode: 'focus', hoverKey: null } as const;
const BEAR_CANDLE = candle('bearish_engulfing', 'bearish', [20, 21]);

it('focus mode draws one small arrow per hit, pointing the way of its bias, and no lines', () => {
  const doji = candle('doji', 'neutral', [40]);
  const hits = [DB, SUP, DIV, BEAR_CANDLE, doji];
  const m = buildOverlays(hits, null, FOCUS);
  expect(m.segments).toEqual([]);
  expect(m.zones).toEqual([]);
  const glyph = { bullish: 'arrowUp', bearish: 'arrowDown', neutral: 'circle' } as const;
  expect(m.markers.map(d => [d.key, d.idx, d.shape, d.text, d.size])).toEqual(
    [...hits].sort((a, b) => a.endIdx - b.endIdx).map(h => [hitKey(h), h.endIdx, glyph[h.bias], '', 0.6]));
  expect(m.markers.find(d => d.key === hitKey(BEAR_CANDLE))!.position).toBe('aboveBar');
  expect(m.markers.find(d => d.key === hitKey(DB))!.position).toBe('belowBar');
});

it('focus mode draws the selected and the hovered hits in full; the hovered one keeps its dot, so it stays hovered and clickable', () => {
  const all = buildOverlays([DB], null);
  const m = buildOverlays([DB, SUP], null, { mode: 'focus', hoverKey: hitKey(DB) });
  expect(m.segments.filter(s => s.key === hitKey(DB))).toEqual(all.segments);
  expect(m.markers.map(d => d.key)).toEqual([hitKey(DB), hitKey(SUP)]);
  const sel = buildOverlays([BEAR_CANDLE], hitKey(BEAR_CANDLE), FOCUS);
  expect(sel.markers).toEqual(buildOverlays([BEAR_CANDLE], hitKey(BEAR_CANDLE), { mode: 'all', hoverKey: null }).markers);
});

it('focus mode: hovering any hit, a candle pattern too, leaves every marker where it was, so the stack under a bar never shifts', () => {
  const bull = candle('bullish_marubozu', 'bullish', [30]);
  const dragonfly = candle('dragonfly_doji', 'bullish', [29, 30]);
  const hits = [DB, SUP, BEAR_CANDLE, bull, dragonfly];
  const still = buildOverlays(hits, null, FOCUS).markers;
  for (const h of hits) {
    expect(buildOverlays(hits, null, { mode: 'focus', hoverKey: hitKey(h) }).markers, hitKey(h)).toEqual(still);
  }
});

it('a failed hit\'s dot is muted', () => {
  const failed = { ...DB, status: 'failed' as const };
  expect(buildOverlays([failed], null, FOCUS).markers[0].color).toBe(COLORS.muted);
});

it('mode "all" draws every hit, but only the hovered, the selected and the two newest that held carry their callouts', () => {
  const failedDiv = { ...DIV, status: 'failed' as const };
  const hits = [FLAG, DB, SUP, failedDiv];
  const full = buildOverlays(hits, null);
  const m = buildOverlays(hits, null, { mode: 'all', hoverKey: hitKey(FLAG) });
  const bare = (x: typeof full) => x.segments.map(({ label: _, ...rest }) => rest);
  expect(bare(m)).toEqual(bare(full));
  expect(m.zones).toEqual(full.zones);
  expect(m.markers).toEqual(full.markers);
  // FLAG hovered; SUP (bar 70) and DB (61) are the newest that held, DIV having failed.
  expect([...new Set(m.segments.flatMap(x => (x.label ? [x.key] : [])))].sort()).toEqual([hitKey(DB), hitKey(FLAG), hitKey(SUP)].sort());
  const sel = buildOverlays(hits, hitKey(failedDiv), { mode: 'all', hoverKey: null });
  expect(sel.segments.some(x => x.key === hitKey(failedDiv) && x.label !== undefined)).toBe(true);
  expect(sel.segments.some(x => x.key === hitKey(FLAG) && x.label !== undefined)).toBe(false);
});

it('hovering a pattern isolates only that hovered pattern (dimming all others); otherwise selection isolates the selected hit', () => {
  expect(isFaded('a', null, null)).toBe(false);
  expect(isFaded('a', null, 'b')).toBe(true);
  expect(isFaded('b', null, 'b')).toBe(false);
  expect(isFaded('a', 'b', null)).toBe(true);
  expect(isFaded('b', 'b', null)).toBe(false);
  expect(isFaded('a', 'b', 'a')).toBe(false);
  expect(isFaded('b', 'b', 'a')).toBe(true);
  expect(isFaded('c', 'b', 'a')).toBe(true);
});

it('mode "off" draws nothing but the selected hit and the one hovered in the list, without any dots', () => {
  const hits = [DB, SUP, DIV, BEAR_CANDLE];
  expect(buildOverlays(hits, null, { mode: 'off', hoverKey: null })).toEqual({ segments: [], zones: [], markers: [] });
  const hovered = buildOverlays([DB, SUP], null, { mode: 'off', hoverKey: hitKey(DB) });
  expect(hovered.segments).toEqual(buildOverlays([DB], null).segments);
  expect(hovered.markers).toEqual([]);
  const sel = buildOverlays([BEAR_CANDLE, SUP], hitKey(BEAR_CANDLE), { mode: 'off', hoverKey: null });
  expect(sel.markers).toEqual(buildOverlays([BEAR_CANDLE], hitKey(BEAR_CANDLE), { mode: 'all', hoverKey: null }).markers);
  expect(sel.segments.every(s => s.key === hitKey(BEAR_CANDLE))).toBe(true);
});

it('Alt+A turns the pattern drawings off, and back on in the mode they were in', () => {
  expect(nextPatternMode('all', 'focus')).toBe('off');
  expect(nextPatternMode('focus', 'all')).toBe('off');
  expect(nextPatternMode('off', 'focus')).toBe('focus');
  expect(nextPatternMode('off', 'all')).toBe('all');
});

it('autoDetectTitle says how many patterns there are and how they are drawn', () => {
  expect(autoDetectTitle('all', 10)).toBe('Auto-detect: 10 patterns drawn. Alt+A hides them');
  expect(autoDetectTitle('focus', 1)).toBe('Auto-detect: 1 pattern drawn as a dot, in full on hover. Alt+A hides it');
  expect(autoDetectTitle('off', 3)).toBe('Auto-detect is off: 3 patterns found, drawn only on hover in the list. Alt+A shows them');
  expect(autoDetectTitle('all', 0)).toBe('Auto-detect: no patterns in range. Alt+A hides any that appear');
});

/** 100 flat bars closing at 100, so a price's distance in % is its difference from 100. */
const AT_100: Bar[] = Array.from({ length: 100 }, (_, i) => ({ t: 20260101 + i, o: 100, h: 101, l: 99, c: 100, v: 1 }));

it('nearDistance: the nearest of a hit’s levels to the close, as a share of it; an RSI line’s values are not prices', () => {
  expect(nearDistance(DB, 100)).toBeCloseTo(0.005, 6);        // invalidation 99.5 is nearer than the neckline 110.5
  expect(nearDistance(SUP, 100)).toBeCloseTo(0.105, 6);       // its level at 89.5
  expect(nearDistance(candle('doji', 'neutral', [20]), 100)).toBe(0);
  expect(nearDistance(DIV, 100)).toBeCloseTo(0.015, 6);       // its price line ends at 98.5; the RSI line's 24.18 is not a price
});

it('sorted near price, the list starts with what is in play at the last close and says how far each one is', () => {
  const doji = candle('doji', 'neutral', [20]);
  const items = patternListItems([SUP, DB, DIV, doji], AT_100, undefined, 'near');
  expect(items.map(i => i.key)).toEqual([doji, DB, DIV, SUP].map(hitKey));
  expect(items.map(i => i.away)).toEqual(['At price', '0.5% away', '1.5% away', '10.5% away']);
  // Newest first keeps newest order while still reporting distance for pattern cards.
  const newest = patternListItems([SUP, DB, DIV, doji], AT_100, undefined, 'new');
  expect(newest.map(i => i.key)).toEqual([DIV, SUP, DB, doji].map(hitKey));
  expect(newest.map(i => i.away)).toEqual(['1.5% away', '10.5% away', '0.5% away', 'At price']);
});

it('splitFailed keeps the list’s order and moves the failed patterns into their own group', () => {
  const items = patternListItems([SUP, { ...DB, status: 'failed' }, DIV], AT_100, undefined, 'near');
  const { active, failed } = splitFailed(items);
  expect(active.map(i => i.title)).toEqual(['Regular bullish RSI', 'Support']);
  expect(failed.map(i => i.title)).toEqual(['Double bottom']);
});
