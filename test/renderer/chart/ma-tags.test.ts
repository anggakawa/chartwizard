// Clear lines' tags on the price axis: one coloured label a moving average, at its last value, where the axis spreads
// overlapping labels apart; nothing of them is drawn over the candles.
import { describe, expect, it } from 'vitest';
import type { SeriesAttachedParameter, Time } from 'lightweight-charts';
import { MaTagsPrimitive, TAG_H, axisTagText, fullTags, textOn } from '../../../src/renderer/chart/MaTagsPrimitive';

/** A host whose price scale puts price p at y = 1000 - p, its last price `last` (none by default). */
const host = (last?: number): SeriesAttachedParameter<Time> => ({
  chart: {}, requestUpdate() {},
  series: { priceToCoordinate: (p: number) => 1000 - p, lastValueData: () => (last === undefined ? { noData: true } : { noData: false, price: last }) },
} as unknown as SeriesAttachedParameter<Time>);

const tags = [
  { key: 'a:0', text: '20', period: 20, color: '#f7a600', values: [100, 110, NaN] },
  { key: 'a:1', text: 'EMA 50', period: 50, color: '#2962ff', values: [90, 95, 70] },
  { key: 'a:2', text: '200', period: 200, color: '#2962ff', values: [NaN, NaN, NaN] },
];

it('names a plain period as a moving average, so the label is not read as a price', () => {
  expect(axisTagText('20')).toBe('MA 20');
  expect(axisTagText('EMA 20')).toBe('EMA 20');
});

it('picks dark text on a light line colour and white on a dark one', () => {
  expect(textOn('#f7a600')).toBe('#131722');
  expect(textOn('#2962ff')).toBe('#ffffff');
});

it('keeps MA axis labels hidden by default so only Last Price stays pinned, and nothing in the pane', () => {
  const p = new MaTagsPrimitive();
  p.attached(host());
  p.setModel(tags, null);
  const views = p.priceAxisViews();
  expect(views.map(v => [v.text(), v.coordinate(), v.backColor(), v.visible?.() ?? true])).toEqual([
    ['MA 20', 890, '#f7a600', false], ['EMA 50', 930, '#2962ff', false], ['MA 200', -1, '#2962ff', false],
  ]);
  expect(p.paneViews()).toEqual([]);
});

it('shows only the spotlit moving average label on hover or pin', () => {
  const p = new MaTagsPrimitive();
  p.attached(host());
  p.setModel(tags, 'a:1');
  const [a, b, c] = p.priceAxisViews();
  expect(a.visible?.()).toBe(false);
  expect(b.visible?.()).toBe(true);
  expect(b.backColor()).toBe('#2962ff');
  expect(c.visible?.()).toBe(false);
});

it('gives a new list when the tags change, which is how the chart knows to rebuild its labels', () => {
  const p = new MaTagsPrimitive();
  p.attached(host());
  p.setModel(tags, null);
  const first = p.priceAxisViews();
  expect(p.priceAxisViews()).toBe(first);
  p.setModel(tags.slice(1), null);
  expect(p.priceAxisViews()).not.toBe(first);
});

describe('crowded labels', () => {
  it('keeps the slower average’s label where two would overlap, and none that would cover the last price’s', () => {
    // Periods 3, 20, 200 at y 100, 110, 300; the last price at 500.
    expect(fullTags([100, 110, 300], [3, 20, 200], 500, -1)).toEqual([false, true, true]);
    // The last price at 305 takes its place first: the 200 gives way to it.
    expect(fullTags([100, 110, 300], [3, 20, 200], 305, -1)).toEqual([false, true, false]);
    // Labels a whole label apart all stay.
    expect(fullTags([100, 100 + TAG_H, 100 + 2 * TAG_H], [3, 5, 10], null, -1)).toEqual([true, true, true]);
  });

  it('always keeps the spotlit line’s label, before any other', () => {
    expect(fullTags([100, 110], [3, 20], 105, 0)).toEqual([true, false]);
  });

  it('skips a line with no value', () => {
    expect(fullTags([null, 110], [200, 20], null, -1)).toEqual([false, true]);
  });

  it('draws no axis ticks or labels at rest, and reveals the spotlit label when hovered or pinned', () => {
    const crowd = [
      { key: 'b:0', text: '3', period: 3, color: '#ff9800', values: [240] },
      { key: 'b:1', text: '20', period: 20, color: '#e91e63', values: [243] },
      { key: 'b:2', text: '5', period: 5, color: '#ff5722', values: [238] },
    ];
    const p = new MaTagsPrimitive();
    p.attached(host(242));
    p.setModel(crowd, null);
    p.updateAllViews();
    expect(p.priceAxisViews().map(v => v.visible?.() ?? true)).toEqual([false, false, false]);
    const rects: [number, number, number, number, string][] = [];
    const ctx = { fillStyle: '', fillRect(x: number, y: number, w: number, h: number) { rects.push([x, y, w, h, this.fillStyle]); } };
    p.priceAxisPaneViews()[0].renderer()?.draw({ useMediaCoordinateSpace: (f: (s: { context: unknown }) => void) => f({ context: ctx }) } as never);
    expect(rects).toEqual([]);
    // Spotlit, the line gets its label on the axis.
    p.setModel(crowd, 'b:1');
    p.updateAllViews();
    expect(p.priceAxisViews().map(v => v.visible?.() ?? true)).toEqual([false, true, false]);
  });
});
