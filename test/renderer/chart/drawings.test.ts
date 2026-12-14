import { expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import {
  TOOLS, anchorDate, anchorToLogical, axisMarks, barIndexOf, distToSegment, drawingShape, drawnOn, fibColor, highlightOf, hitShape, logicalToAnchor, parseSavedDrawings, shiftPoints,
  snapToBar, type ScreenPoint, type ShapeSpace,
} from '../../../src/renderer/chart/drawings';
import { COLORS } from '../../../src/renderer/chart/theme';

const bar = (t: number, o: number, h: number, l: number, c: number): Bar => ({ t, o, h, l, c, v: 1000 });
const bars: Bar[] = [bar(20261005, 100, 110, 95, 105), bar(20261006, 105, 120, 100, 118), bar(20261007, 118, 119, 101, 102)];
/** A pane 500 px wide where price p sits at y = 1000 − 5p. */
const space: ShapeSpace = { width: 500, yOf: p => 1000 - 5 * p };
const pt = (x: number, price: number, logical = x / 10): ScreenPoint => ({ x, y: 1000 - 5 * price, price, logical });

it('anchors keep a point on its date, or a number of bars before the first or after the last', () => {
  expect(logicalToAnchor(bars, 1.4, 50)).toEqual({ t: 20261006, dx: 0, price: 50 });
  expect(logicalToAnchor(bars, 5, 50)).toEqual({ t: 20261007, dx: 3, price: 50 });
  expect(logicalToAnchor(bars, -2, 50)).toEqual({ t: 20261005, dx: -2, price: 50 });
  for (const l of [-2, 0, 1, 2, 5]) expect(anchorToLogical(bars, logicalToAnchor(bars, l, 1))).toBe(l);
});

it('a daily date finds its weekly bar: the last bar starting on or before it', () => {
  const weeks: Bar[] = [bar(20261005, 1, 1, 1, 1), bar(20261012, 1, 1, 1, 1)];
  expect([barIndexOf(weeks, 20261008), barIndexOf(weeks, 20261012), barIndexOf(weeks, 20261020), barIndexOf(weeks, 20260101)]).toEqual([0, 1, 1, 0]);
});

it('the magnet snaps to the nearest open, high, low or close, and leaves prices off the bars alone', () => {
  expect([snapToBar(bars, 1, 119), snapToBar(bars, 1, 101), snapToBar(bars, 0.6, 107)]).toEqual([120, 100, 105]);
  expect(snapToBar(bars, 9, 77)).toBe(77);
  // Within reach only: 119 is 1 from the high, 110 is 8 from the close.
  expect([snapToBar(bars, 1, 119, 2), snapToBar(bars, 1, 110, 2)]).toEqual([120, 110]);
});

it('shifting a drawing moves every point by the same bars and price', () => {
  const pts = [logicalToAnchor(bars, 0, 100), logicalToAnchor(bars, 2, 110)];
  expect(shiftPoints(bars, pts, 1, -5)).toEqual([{ t: 20261006, dx: 0, price: 95 }, { t: 20261007, dx: 1, price: 105 }]);
});

const ELEVEN = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236];
const levelOf = (text: string) => Number(text.split(' ')[0]);

it('Fibonacci retracement: TradingView levels, 0 at the second point, every band shaded, labels on the left', () => {
  const shape = drawingShape('fib', [pt(100, 100), pt(300, 200)], space);
  expect(shape.labels.map(l => l.text)).toEqual([
    '0 (200)', '0.236 (176.4)', '0.382 (161.8)', '0.5 (150)', '0.618 (138.2)', '0.786 (121.4)', '1 (100)', '1.618 (38.2)',
    '2.618 (-61.8)', '3.618 (-161.8)', '4.236 (-223.6)',
  ]);
  expect(shape.lines.filter(l => !l.dash).every(l => l.x1 === 100 && l.x2 === 300)).toBe(true);
  // One band per pair of neighbouring levels, in the outer level's colour at 20%.
  expect(shape.fills.map(f => f.color)).toEqual(ELEVEN.slice(1).map(l => `${fibColor(l)}33`));
  expect(shape.labels.every(l => l.align === 'right' && l.x === 94)).toBe(true);
});

it('Fibonacci labels too close to fit both keep the more-read level', () => {
  // A 10-unit swing is 50 px tall: 0.618 and 0.5 sit 5.9 px apart, so only one of them is labelled.
  const texts = drawingShape('fib', [pt(100, 100), pt(300, 110)], space).labels.map(l => l.text.split(' ')[0]);
  expect(texts).toContain('0.618');
  expect(texts).not.toContain('0.5');
  expect(texts).toEqual(expect.arrayContaining(['0', '1', '1.618']));
  const ys = drawingShape('fib', [pt(100, 100), pt(300, 110)], space).labels.map(l => l.y).sort((a, b) => a - b);
  expect(ys.every((y, i) => i === 0 || y - ys[i - 1] >= 13)).toBe(true);
});

it('trend-based extension: levels from point 2 to point 3, projecting the a → b move from c', () => {
  expect(drawingShape('fibext', [pt(0, 100), pt(100, 150)], space).labels).toEqual([]);
  const shape = drawingShape('fibext', [pt(0, 100), pt(100, 150), pt(200, 120)], space);
  expect(shape.labels.map(l => levelOf(l.text))).toEqual(ELEVEN);
  expect(shape.labels.map(l => l.text).filter(t => /^(0|1|1\.618) /.test(t))).toEqual(['0 (120)', '1 (170)', '1.618 (200.9)']);
  expect(shape.lines.filter(l => !l.dash).every(l => l.x1 === 100 && l.x2 === 200)).toBe(true);
  expect(shape.labels.every(l => l.align === 'right' && l.x === 94)).toBe(true);
  expect(shape.fills).toHaveLength(10);
});

it('trend-based extension: point 3 left of point 2 still spans the two', () => {
  const levels = drawingShape('fibext', [pt(0, 100), pt(300, 150), pt(200, 120)], space).lines.filter(l => !l.dash);
  expect(levels.every(l => l.x1 === 200 && l.x2 === 300)).toBe(true);
});

it('trend-based extension: a fall projects its targets below point 3', () => {
  const shape = drawingShape('fibext', [pt(0, 200), pt(100, 100), pt(200, 150)], space);
  expect(shape.labels.map(l => l.text).filter(t => /^(0|1|1\.618) /.test(t))).toEqual(['0 (150)', '1 (50)', '1.618 (-11.8)']);
  expect(shape.fills).toHaveLength(10);
});

it('a ray runs on to the pane edge in its direction; horizontal lines carry their price', () => {
  const [ray] = drawingShape('ray', [pt(100, 100), pt(200, 120)], space).lines;
  expect([ray.x2, ray.y2]).toEqual([500, space.yOf(180)]);
  const [back] = drawingShape('ray', [pt(200, 100), pt(100, 100)], space).lines;
  expect(back.x2).toBe(0);
  const h = drawingShape('hline', [pt(250, 6125)], space);
  expect([h.lines[0].x1, h.lines[0].x2, h.labels[0].text]).toEqual([0, 500, '6,125']);
  expect(drawingShape('hray', [pt(250, 50)], space).lines[0].x1).toBe(250);
});

it('price range measures change, percent and bars, green up and red down', () => {
  const up = drawingShape('range', [pt(100, 5000, 10), pt(200, 5250, 25)], space);
  expect(up.labels[0].text).toBe('+250 (+5.00%) · 15 bars');
  expect(up.labels[0].color).toBe(COLORS.bull);
  expect(drawingShape('range', [pt(100, 200), pt(200, 150)], space).labels[0].color).toBe(COLORS.bear);
});

it('hit testing: near a line grabs it, inside a rectangle or range grabs it, inside a fib does not', () => {
  expect(distToSegment({ x1: 0, y1: 0, x2: 10, y2: 0 }, 5, 3)).toBe(3);
  const trend = drawingShape('trend', [pt(0, 100), pt(100, 100)], space);
  expect([hitShape(trend, 50, space.yOf(100)! + 4), hitShape(trend, 50, space.yOf(100)! + 20)]).toEqual([4, null]);
  const rect = drawingShape('rect', [pt(0, 100), pt(100, 150)], space);
  expect(hitShape(rect, 50, space.yOf(125)!)).not.toBeNull();
  const fib = drawingShape('fib', [pt(0, 100), pt(100, 200)], space);
  expect(hitShape(fib, 50, space.yOf(170)!)).toBeNull();
});

it('every tool draws something once it has all its points', () => {
  for (const t of TOOLS) {
    const pts = [pt(100, 100), pt(200, 150), pt(300, 120)].slice(0, t.points);
    expect(drawingShape(t.id, pts, space).lines.length, t.id).toBeGreaterThan(0);
  }
});

it("a point's date: its bar's day, or counted on from the first or last bar in weekdays (daily) or weeks (weekly)", () => {
  // bars: Mon 05, Tue 06, Wed 07 Oct 2026.
  expect(anchorDate(bars, { t: 20261007, dx: 0, price: 1 })).toBe("07 Oct '26");
  expect(anchorDate(bars, { t: 20261005, dx: 1, price: 1 })).toBe("06 Oct '26");          // inside the bars: that bar's day
  expect(anchorDate(bars, { t: 20261007, dx: 3, price: 1 })).toBe("12 Oct '26");          // Thu, Fri, then Mon
  expect(anchorDate(bars, { t: 20261005, dx: -1, price: 1 })).toBe("02 Oct '26");         // the Friday before
  const weeks: Bar[] = [bar(20261005, 1, 1, 1, 1), bar(20261012, 1, 1, 1, 1)];
  expect(anchorDate(weeks, { t: 20261012, dx: 2, price: 1 })).toBe("26 Oct '26");
  expect(anchorDate(weeks, { t: 20261008, dx: 0, price: 1 })).toBe("05 Oct '26");         // a daily date shows its week's bar
});

it('axis marks: a price and a date per point, and bands from the lowest to the highest', () => {
  const m = axisMarks([pt(100, 120), pt(300, 200), pt(200, 150)], ["05 Oct '26", "06 Oct '26", "07 Oct '26"]);
  expect(m.prices.map(p => p.y)).toEqual([400, 0, 250]);
  expect(m.times).toEqual([{ x: 100, text: "05 Oct '26" }, { x: 300, text: "06 Oct '26" }, { x: 200, text: "07 Oct '26" }]);
  expect([m.yBand, m.xBand]).toEqual([[0, 400], [100, 300]]);
  expect(axisMarks([pt(100, 120)], ["05 Oct '26"]).xBand).toBeNull();
});

it('the highlighted drawing: the one being placed, else the selected one, none while hidden', () => {
  const a = { id: 'a' }, p = { id: 'preview' };
  expect(highlightOf({ items: [a], preview: p, selectedId: 'a', hidden: false })).toBe(p);
  expect(highlightOf({ items: [a], preview: null, selectedId: 'a', hidden: false })).toBe(a);
  expect(highlightOf({ items: [a], preview: null, selectedId: null, hidden: false })).toBeNull();
  expect(highlightOf({ items: [a], preview: p, selectedId: 'a', hidden: true })).toBeNull();
});

it('saved drawings keep well-formed ones only', () => {
  const ok = { id: 'a', tool: 'fib', points: [{ t: 20261005, dx: 0, price: 100 }, { t: 20261007, dx: 2, price: 120 }] };
  const text = JSON.stringify({
    BBCA: [ok, { id: 'b', tool: 'fib', points: [ok.points[0]] }, { id: 'c', tool: 'laser', points: [] }, { tool: 'hline', points: [ok.points[0]] }],
    TLKM: 'junk', BMRI: [],
  });
  expect(parseSavedDrawings(text)).toEqual({ BBCA: [ok] });
  expect([parseSavedDrawings(null), parseSavedDrawings('['), parseSavedDrawings('[]')]).toEqual([{}, {}, {}]);
});

const M = [202611091545, 202611100900, 202611101140, 202611101145, 202611101330].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
const D = [20261106, 20261109, 20261110].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
it('places an anchor of either key on bars of either key', () => {
  expect(barIndexOf(M, 202611101142)).toBe(2);
  expect(barIndexOf(M, 20261110)).toBe(1);
  expect(barIndexOf(M, 20261107)).toBe(0);
  expect(barIndexOf(M, 20261111)).toBe(4);
  expect(barIndexOf(D, 202611091545)).toBe(1);
});
it('leaves a drawing anchored before the fetched history off an intraday chart only', () => {
  const old = { id: 'a', tool: 'trend' as const, points: [{ t: 20261001, dx: 0, price: 1 }, { t: 20261110, dx: 0, price: 2 }] };
  const recent = { id: 'b', tool: 'hline' as const, points: [{ t: 20261109, dx: 0, price: 1 }] };
  expect([drawnOn(M, old), drawnOn(M, recent), drawnOn(D, old), drawnOn([], old)]).toEqual([false, true, true, true]);
});
it('dates a point on minute bars with its time, and past the last bar by whole intervals', () => {
  expect(anchorDate(M, { t: 202611101140, dx: 0, price: 1 })).toBe("10 Nov '26 11:40");
  expect(anchorDate(M, { t: 202611101330, dx: 2, price: 1 })).toBe("10 Nov '26 13:40");
  expect(anchorDate(D, { t: 20261110, dx: 0, price: 1 })).toBe("10 Nov '26");
});

it('parallel channel draws two parallel rails, a dashed midline, and a solid shaded fill', () => {
  const ch = drawingShape('channel', [pt(100, 100), pt(200, 120), pt(150, 140)], space);
  expect(ch.lines).toHaveLength(3);
  expect(ch.lines[2].dash).toBe(true);
  expect(ch.fills).toHaveLength(1);
  expect(ch.solid).toBe(true);
  // Top rail should be shifted by exact dy = y(140) - y(110) = -150 px
  expect(ch.lines[1].y1 - ch.lines[0].y1).toBeCloseTo(ch.lines[1].y2 - ch.lines[0].y2, 6);
});

it('FVG / Order block zone extends to pane width with a dashed 50% equilibrium line and bias colour', () => {
  const bull = drawingShape('smc', [pt(100, 100), pt(160, 120)], space);
  expect(bull.lines.some(l => l.x2 === space.width)).toBe(true);
  expect(bull.lines.some(l => l.dash)).toBe(true);
  expect(bull.labels[0].text).toContain('Bull Zone');
  expect(bull.labels[0].color).toBe(COLORS.bull);
  expect(bull.solid).toBe(true);

  const bear = drawingShape('smc', [pt(100, 120), pt(160, 100)], space);
  expect(bear.labels[0].text).toContain('Bear Zone');
  expect(bear.labels[0].color).toBe(COLORS.bear);
});

it('Long and Short position tools compute exact Risk:Reward ratios and TP/SL percentages', () => {
  // Long: entry 100, TP 130 (+30%), SL 90 (-10%) => R:R = 3.00
  const long = drawingShape('longpos', [pt(100, 100), pt(200, 130), pt(200, 90)], space);
  expect(long.fills).toHaveLength(2);
  expect(long.labels.map(l => l.text)).toEqual([
    'TP 130 (+30.00%)',
    'Long · R:R 3.00',
    'SL 90 (-10.00%)',
  ]);
  expect(long.solid).toBe(true);

  // Short: entry 100, TP 80 (-20%), SL 110 (+10%) => R:R = 2.00
  const short = drawingShape('shortpos', [pt(100, 100), pt(200, 80), pt(200, 110)], space);
  expect(short.labels.map(l => l.text)).toEqual([
    'TP 80 (-20.00%)',
    'Short · R:R 2.00',
    'SL 110 (+10.00%)',
  ]);
});

it('parseSavedDrawings preserves optional hidden and locked flags cleanly', () => {
  const saved = JSON.stringify({
    BBCA: [
      { id: '1', tool: 'hline', points: [{ t: 20261005, dx: 0, price: 9000 }], hidden: true, locked: true },
      { id: '2', tool: 'hline', points: [{ t: 20261006, dx: 0, price: 9500 }], hidden: false, locked: false },
    ],
  });
  expect(parseSavedDrawings(saved)).toEqual({
    BBCA: [
      { id: '1', tool: 'hline', points: [{ t: 20261005, dx: 0, price: 9000 }], hidden: true, locked: true },
      { id: '2', tool: 'hline', points: [{ t: 20261006, dx: 0, price: 9500 }] },
    ],
  });
});
