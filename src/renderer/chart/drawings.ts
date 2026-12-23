// Drawing tools, TradingView style: trend lines, horizontal lines, rectangles, Fibonacci retracement and extension, and
// the price range ruler. What each tool draws is computed here as plain shapes in pixels, so the painter and the mouse
// hit test agree. Pure: no DOM, no lightweight-charts, no window.idx.
import type { Bar } from '../../engine/index';
import { dayOf, isMinuteKey, minuteKey, wallSeconds } from '../../shared/bar-time';
import { fmtAxisPrice, fmtChange, fmtPrice } from '../format';
import { COLORS } from './theme';

export type ToolId = 'trend' | 'ray' | 'channel' | 'hline' | 'hray' | 'rect' | 'smc' | 'fib' | 'fibext' | 'range' | 'longpos' | 'shortpos';
export type ToolDef = { id: ToolId; name: string; points: 1 | 2 | 3; group: 'lines' | 'fib' | 'shapes' | 'measure' };

export const TOOLS: readonly ToolDef[] = [
  { id: 'trend', name: 'Trend line', points: 2, group: 'lines' },
  { id: 'ray', name: 'Ray', points: 2, group: 'lines' },
  { id: 'channel', name: 'Parallel channel', points: 3, group: 'lines' },
  { id: 'hline', name: 'Horizontal line', points: 1, group: 'lines' },
  { id: 'hray', name: 'Horizontal ray', points: 1, group: 'lines' },
  { id: 'fib', name: 'Fib retracement', points: 2, group: 'fib' },
  { id: 'fibext', name: 'Trend-based fib extension', points: 3, group: 'fib' },
  { id: 'rect', name: 'Rectangle', points: 2, group: 'shapes' },
  { id: 'smc', name: 'FVG / Order block zone', points: 2, group: 'shapes' },
  { id: 'range', name: 'Price range', points: 2, group: 'measure' },
  { id: 'longpos', name: 'Long position (R:R)', points: 3, group: 'measure' },
  { id: 'shortpos', name: 'Short position (R:R)', points: 3, group: 'measure' },
];
const TOOL_BY_ID = new Map(TOOLS.map(t => [t.id, t]));
export const toolDef = (id: ToolId): ToolDef => TOOL_BY_ID.get(id)!;

/**
 * A point of a drawing. `t` is a bar date (a day key, or a minute key from an intraday chart) and `dx` bars after it, so a point stays on its day when new bars arrive or the
 * timeframe changes, and can sit in the empty space after the last bar (`dx` > 0 from the last bar).
 */
export type Anchor = { t: number; dx: number; price: number };
export type Drawing = { id: string; tool: ToolId; points: Anchor[]; hidden?: boolean; locked?: boolean };

/**
 * The index of the bar that holds `t`: the last bar on or before it (a weekly bar starts on the week's first day). `t` is
 * a day or a minute key. A day key on minute bars gives that day's first bar, or the next day's that has one, or the last
 * bar when none follows; a minute key on day or week bars gives the bar of its day.
 */
export function barIndexOf(bars: readonly Bar[], t: number): number {
  const minuteBars = bars.length > 0 && isMinuteKey(bars[0].t);
  if (!minuteBars) t = dayOf(t);
  let lo = 0, hi = bars.length - 1, found = -1;
  if (minuteBars && !isMinuteKey(t)) {
    // `found` ends as the last bar on a day before `t`, so the one after it is the first bar of `t` or of a later day.
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dayOf(bars[mid].t) < t) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return Math.max(0, Math.min(found + 1, bars.length - 1));
  }
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? 0 : found;
}

/**
 * Whether the chart can show drawing `d`: false only on minute bars when an anchor lies on a day before the first bar,
 * as the intraday history is short; true otherwise, empty bars included.
 */
export function drawnOn(bars: readonly Bar[], d: Drawing): boolean {
  if (bars.length === 0 || !isMinuteKey(bars[0].t)) return true;
  const first = dayOf(bars[0].t);
  return d.points.every(a => dayOf(a.t) >= first);
}

/** The chart's bar position (logical index) of an anchor. */
export function anchorToLogical(bars: readonly Bar[], a: Anchor): number {
  return barIndexOf(bars, a.t) + a.dx;
}

/** The anchor at bar position `logical` (rounded to a bar); before the first or after the last bar it counts from that bar. */
export function logicalToAnchor(bars: readonly Bar[], logical: number, price: number): Anchor {
  const i = Math.round(logical), last = bars.length - 1;
  if (last < 0) return { t: 0, dx: i, price };
  if (i < 0) return { t: bars[0].t, dx: i, price };
  if (i > last) return { t: bars[last].t, dx: i - last, price };
  return { t: bars[i].t, dx: 0, price };
}

/**
 * The magnet: the bar's open, high, low or close nearest to `price` when it is within `reach` (a price distance; the
 * caller turns its pixel reach into one), else `price` itself, as it is off the bars.
 */
export function snapToBar(bars: readonly Bar[], logical: number, price: number, reach = Infinity): number {
  const b = bars[Math.round(logical)];
  if (!b) return price;
  const near = [b.o, b.h, b.l, b.c].reduce((best, p) => (Math.abs(p - price) < Math.abs(best - price) ? p : best));
  return Math.abs(near - price) <= reach ? near : price;
}

/** `points` moved by `dBars` bars and `dPrice`: dragging a whole drawing. */
export function shiftPoints(bars: readonly Bar[], points: readonly Anchor[], dBars: number, dPrice: number): Anchor[] {
  return points.map(a => logicalToAnchor(bars, anchorToLogical(bars, a) + dBars, a.price + dPrice));
}

// ---- Shapes ----

/** A drawing's point on screen: pixels, plus the price and bar position it stands for. */
export type ScreenPoint = { x: number; y: number; price: number; logical: number };
export type ShapeLine = { x1: number; y1: number; x2: number; y2: number; color: string; width: number; dash: boolean };
export type ShapeFill = { points: { x: number; y: number }[]; color: string };
export type ShapeLabel = { text: string; x: number; y: number; color: string; align: 'left' | 'right' | 'center'; boxed: boolean };
export type Shape = { lines: ShapeLine[]; fills: ShapeFill[]; labels: ShapeLabel[]; /** Fills that select the drawing when clicked. */ solid: boolean };
/** The pane the shape is drawn in: its width (the price scale excluded) and the y of a price, null when off the scale. */
export type ShapeSpace = { width: number; yOf(price: number): number | null };

/** Where the chart keeps the drawings in local storage, by ticker code. */
export const DRAWINGS_KEY = 'idx-chart.drawings.v1';

export const DRAW_COLOR = '#2962ff';

/** TradingView's Fibonacci colours by level; any other level is grey. */
const FIB_COLORS: ReadonlyMap<number, string> = new Map([
  [0, '#787b86'], [0.236, '#f23645'], [0.382, '#ff9800'], [0.5, '#4caf50'], [0.618, '#089981'], [0.65, '#ffb300'], [0.786, '#00bcd4'],
  [1, '#787b86'], [1.272, '#9c27b0'], [1.618, '#2962ff'], [2, '#e91e63'], [2.618, '#f23645'], [3.618, '#9c27b0'], [4.236, '#e91e63'],
]);
export const fibColor = (level: number): string => FIB_COLORS.get(level) ?? '#787b86';

/** TradingView's default levels, for the retracement and the trend-based extension alike. */
export const FIB_LEVELS: readonly number[] = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236];
/** The order level labels are kept in when two would overlap: the levels traders read first win. */
const LABEL_RANK: readonly number[] = [0, 1, 0.618, 1.618, 0.5, 0.382, 2.618, 0.786, 0.236, 3.618, 4.236];
/** How far apart, in pixels, two level labels must sit to both be shown. */
const LABEL_GAP = 13;

const emptyShape = (): Shape => ({ lines: [], fills: [], labels: [], solid: false });
const seg = (a: { x: number; y: number }, b: { x: number; y: number }, color = DRAW_COLOR, width = 2, dash = false): ShapeLine =>
  ({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, color, width, dash });
const rectFill = (x1: number, y1: number, x2: number, y2: number, color: string): ShapeFill =>
  ({ color, points: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }] });

/**
 * The level lines of a Fibonacci tool between x1 and x2 with their labels on the left, as on TradingView. Every band
 * between two neighbouring levels is shaded in the colour of the level further out, at 20%. A label that would overlap
 * one already kept is left out, the more-read levels kept first, so close levels never print on top of each other.
 */
function fibLevels(shape: Shape, levels: readonly number[], priceAt: (l: number) => number, x1: number, x2: number, s: ShapeSpace) {
  let prevY: number | null = null;
  const labels: (ShapeLabel & { level: number })[] = [];
  for (const level of levels) {
    const price = priceAt(level), y = s.yOf(price), color = fibColor(level);
    if (y === null) continue;
    if (prevY !== null) shape.fills.push(rectFill(x1, prevY, x2, y, `${color}33`));
    shape.lines.push({ x1, y1: y, x2, y2: y, color, width: 1, dash: false });
    labels.push({ level, text: `${level} (${fmtPrice(price)})`, x: x1 - 6, y, color, align: 'right', boxed: false });
    prevY = y;
  }
  const rank = (l: number) => { const r = LABEL_RANK.indexOf(l); return r < 0 ? LABEL_RANK.length : r; };
  const kept: typeof labels = [];
  for (const lb of [...labels].sort((p, q) => rank(p.level) - rank(q.level))) {
    if (kept.every(k => Math.abs(k.y - lb.y) >= LABEL_GAP)) kept.push(lb);
  }
  for (const { level, ...lb } of labels) if (kept.some(k => k.level === level)) shape.labels.push(lb);
}

/**
 * What a drawing looks like for `pts`, its points on screen (fewer than the tool needs while it is being placed: the
 * shape then shows what the points so far give).
 */
export function drawingShape(tool: ToolId, pts: readonly ScreenPoint[], s: ShapeSpace): Shape {
  const shape = emptyShape();
  const [a, b, c] = pts;
  if (!a) return shape;
  switch (tool) {
    case 'trend':
      if (b) shape.lines.push(seg(a, b));
      break;
    case 'ray': {
      if (!b) break;
      // On from b to the pane's edge, in the direction a → b.
      const dx = b.x - a.x, dy = b.y - a.y;
      const edge = dx >= 0 ? s.width : 0;
      const end = dx === 0 ? { x: b.x, y: dy >= 0 ? 1e5 : -1e5 } : { x: edge, y: a.y + (dy * (edge - a.x)) / dx };
      shape.lines.push(seg(a, end));
      break;
    }
    case 'channel': {
      if (!b) break;
      shape.lines.push(seg(a, b));
      if (!c) break;
      const dx = b.x - a.x;
      const baseYAtC = dx === 0 ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / dx;
      const dy = c.y - baseYAtC;
      const a2 = { x: a.x, y: a.y + dy }, b2 = { x: b.x, y: b.y + dy };
      const m1 = { x: a.x, y: a.y + dy / 2 }, m2 = { x: b.x, y: b.y + dy / 2 };
      shape.fills.push({ color: 'rgba(41, 98, 255, 0.12)', points: [a, b, b2, a2] });
      shape.lines.push(seg(a2, b2));
      shape.lines.push(seg(m1, m2, DRAW_COLOR, 1, true));
      shape.solid = true;
      break;
    }
    case 'hline':
    case 'hray': {
      const x1 = tool === 'hline' ? 0 : a.x;
      shape.lines.push({ x1, y1: a.y, x2: s.width, y2: a.y, color: DRAW_COLOR, width: 2, dash: false });
      shape.labels.push({ text: fmtPrice(a.price), x: s.width - 4, y: a.y, color: DRAW_COLOR, align: 'right', boxed: true });
      break;
    }
    case 'rect':
      if (!b) break;
      shape.fills.push(rectFill(a.x, a.y, b.x, b.y, 'rgba(41, 98, 255, 0.14)'));
      for (const [p, q] of [[{ x: a.x, y: a.y }, { x: b.x, y: a.y }], [{ x: b.x, y: a.y }, b], [b, { x: a.x, y: b.y }], [{ x: a.x, y: b.y }, a]] as const) {
        shape.lines.push(seg(p, q, DRAW_COLOR, 1));
      }
      shape.solid = true;
      break;
    case 'smc': {
      if (!b) break;
      const x1 = Math.min(a.x, b.x), x2 = Math.max(s.width, Math.max(a.x, b.x));
      const bull = b.price >= a.price;
      const color = bull ? COLORS.bull : COLORS.bear;
      const hi = Math.max(a.price, b.price), lo = Math.min(a.price, b.price);
      const midY = (a.y + b.y) / 2;
      shape.fills.push(rectFill(x1, a.y, x2, b.y, `${color}22`));
      shape.lines.push({ x1, y1: a.y, x2, y2: a.y, color, width: 1.5, dash: false });
      shape.lines.push({ x1, y1: b.y, x2, y2: b.y, color, width: 1.5, dash: false });
      shape.lines.push({ x1, y1: a.y, x2: x1, y2: b.y, color, width: 1.5, dash: false });
      shape.lines.push({ x1, y1: midY, x2, y2: midY, color, width: 1, dash: true });
      shape.labels.push({
        text: `${bull ? 'Bull' : 'Bear'} Zone · ${fmtPrice(lo)}–${fmtPrice(hi)}`,
        x: Math.min(x2 - 6, s.width - 6), y: Math.min(a.y, b.y) + 10, color, align: 'right', boxed: false,
      });
      shape.solid = true;
      break;
    }
    case 'fib': {
      if (!b) break;
      // TradingView's orientation: level 0 at the second point, 1 at the first (drawn low → high, 0 is the high).
      shape.lines.push(seg(a, b, '#787b86', 1, true));
      fibLevels(shape, FIB_LEVELS, l => b.price + (a.price - b.price) * l, Math.min(a.x, b.x), Math.max(a.x, b.x), s);
      break;
    }
    case 'fibext': {
      if (b) shape.lines.push(seg(a, b, '#787b86', 1, true));
      if (!b || !c) break;
      shape.lines.push(seg(b, c, '#787b86', 1, true));
      // Levels project the a → b move from c and span the second and third points, as on TradingView.
      fibLevels(shape, FIB_LEVELS, l => c.price + (b.price - a.price) * l, Math.min(b.x, c.x), Math.max(b.x, c.x), s);
      break;
    }
    case 'range': {
      if (!b) break;
      const diff = b.price - a.price, up = diff >= 0, color = up ? COLORS.bull : COLORS.bear;
      const pct = a.price === 0 ? 0 : (diff / a.price) * 100;
      const bars = Math.round(b.logical - a.logical);
      shape.fills.push(rectFill(a.x, a.y, b.x, b.y, `${color}29`));
      const mid = (a.x + b.x) / 2;
      shape.lines.push(seg({ x: mid, y: a.y }, { x: mid, y: b.y }, color, 1));
      shape.lines.push(seg({ x: a.x, y: b.y }, { x: b.x, y: b.y }, color, 1));
      // The label sits past the end the price moved to: above a rise, below a fall.
      shape.labels.push({
        text: `${fmtChange(diff, pct)} · ${Math.abs(bars)} bars`, x: mid, y: b.y + (up ? -14 : 14), color, align: 'center', boxed: true,
      });
      shape.solid = true;
      break;
    }
    case 'longpos':
    case 'shortpos': {
      if (!b) break;
      const isLong = tool === 'longpos';
      const x1 = c ? Math.min(a.x, b.x, c.x) : Math.min(a.x, b.x);
      let x2 = c ? Math.max(a.x, b.x, c.x) : Math.max(a.x, b.x);
      if (x2 - x1 < 4) x2 = x1 + 60;
      const mid = (x1 + x2) / 2;
      const pctOf = (px: number) => (a.price > 0 ? ((px - a.price) / a.price) * 100 : 0);
      const fmtSigned = (pct: number) => `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;

      // Profit box: entry (a) to target (b)
      shape.fills.push(rectFill(x1, a.y, x2, b.y, `${COLORS.bull}29`));
      shape.lines.push({ x1, y1: a.y, x2, y2: a.y, color: COLORS.muted, width: 1.5, dash: false });
      shape.lines.push({ x1, y1: b.y, x2, y2: b.y, color: COLORS.bull, width: 1.5, dash: false });
      shape.labels.push({
        text: `TP ${fmtPrice(b.price)} (${fmtSigned(pctOf(b.price))})`,
        x: mid, y: b.y + (b.y <= a.y ? -12 : 12), color: COLORS.bull, align: 'center', boxed: true,
      });

      if (c) {
        // Risk box: entry (a) to stop (c)
        shape.fills.push(rectFill(x1, a.y, x2, c.y, `${COLORS.bear}29`));
        shape.lines.push({ x1, y1: c.y, x2, y2: c.y, color: COLORS.bear, width: 1.5, dash: false });
        const reward = isLong ? b.price - a.price : a.price - b.price;
        const risk = isLong ? a.price - c.price : c.price - a.price;
        const rr = risk > 0 && reward > 0 ? reward / risk : 0;
        shape.labels.push({
          text: `${isLong ? 'Long' : 'Short'} · R:R ${rr.toFixed(2)}`,
          x: mid, y: a.y, color: rr >= 1 ? COLORS.bull : COLORS.bear, align: 'center', boxed: true,
        });
        shape.labels.push({
          text: `SL ${fmtPrice(c.price)} (${fmtSigned(pctOf(c.price))})`,
          x: mid, y: c.y + (c.y >= a.y ? 12 : -12), color: COLORS.bear, align: 'center', boxed: true,
        });
      }
      shape.solid = true;
      break;
    }
  }
  return shape;
}

// ---- Hit testing ----

/** Distance from (x, y) to the segment. */
export function distToSegment(l: { x1: number; y1: number; x2: number; y2: number }, x: number, y: number): number {
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1, len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - l.x1) * dx + (y - l.y1) * dy) / len2));
  return Math.hypot(x - (l.x1 + t * dx), y - (l.y1 + t * dy));
}

function insideFill(f: ShapeFill, x: number, y: number): boolean {
  const xs = f.points.map(p => p.x), ys = f.points.map(p => p.y);
  return x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys);
}

/** How near the mouse must be to a line or a point to grab it, in pixels. */
export const HIT_TOLERANCE = 6;

/** Whether (x, y) grabs the shape: near one of its lines, or inside a fill of a solid shape. Returns the distance, or null. */
export function hitShape(shape: Shape, x: number, y: number): number | null {
  let best: number | null = null;
  for (const l of shape.lines) {
    const d = distToSegment(l, x, y);
    if (d <= HIT_TOLERANCE && (best === null || d < best)) best = d;
  }
  if (best === null && shape.solid && shape.fills.some(f => insideFill(f, x, y))) best = HIT_TOLERANCE;
  return best;
}

// ---- Axis highlights ----

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;
const ymdToUtc = (t: number) => Date.UTC(Math.floor(t / 10000), Math.floor(t / 100) % 100 - 1, t % 100);

/** Seconds between minute bars: the smallest gap between consecutive bars among the last 10 (300 when there is only one bar). */
function barInterval(bars: readonly Bar[]): number {
  let gap = Infinity;
  for (let i = Math.max(1, bars.length - 9); i < bars.length; i++) gap = Math.min(gap, wallSeconds(bars[i].t) - wallSeconds(bars[i - 1].t));
  return Number.isFinite(gap) ? gap : 300;
}

/**
 * The date of the bar a point stands on, as `02 Apr '20` like the crosshair's. A point before the first or after the
 * last bar gets an estimate counted from that bar: weekdays on a daily chart, 7 days a bar on a weekly one (the last two
 * bars 5 or more days apart). On minute bars it reads `02 Apr '20 09:35`, and the estimate adds whole bar intervals (the
 * smallest gap between consecutive bars among the last 10, session breaks ignored).
 */
export function anchorDate(bars: readonly Bar[], a: Anchor): string {
  const last = bars.length - 1;
  if (last < 0) return '';
  const i = barIndexOf(bars, a.t) + a.dx;
  const edge = i < 0 ? 0 : Math.min(i, last);
  if (isMinuteKey(bars[0].t)) {
    const key = minuteKey(wallSeconds(bars[edge].t) + (i - edge) * barInterval(bars), 0);
    const day = dayOf(key), hhmm = key % 10000, pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(day % 100)} ${MONTHS[Math.floor(day / 100) % 100 - 1]} '${pad(Math.floor(day / 10000) % 100)} ${pad(Math.floor(hhmm / 100))}:${pad(hhmm % 100)}`;
  }
  let ms = ymdToUtc(bars[edge].t), n = i - edge;
  const weekly = last > 0 && (ymdToUtc(bars[last].t) - ymdToUtc(bars[last - 1].t)) / DAY_MS >= 5;
  if (weekly) ms += n * 7 * DAY_MS;
  else {
    const step = Math.sign(n) * DAY_MS;
    for (; n !== 0; n -= Math.sign(n)) {
      do ms += step; while ([0, 6].includes(new Date(ms).getUTCDay()));
    }
  }
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear() % 100).padStart(2, '0')}`;
}

/** What a drawing shows on the axes: each point's price and date, and a band over the span of its points on each. */
export type AxisMarks = {
  prices: { y: number; text: string }[]; times: { x: number; text: string }[];
  yBand: [number, number] | null; xBand: [number, number] | null;
};

/** The axis marks of a drawing with points `pts` on screen, `dates[i]` the date of `pts[i]`. */
export function axisMarks(pts: readonly ScreenPoint[], dates: readonly string[]): AxisMarks {
  const band = (vs: number[]): [number, number] | null => (vs.length < 2 ? null : [Math.min(...vs), Math.max(...vs)]);
  return {
    prices: pts.map(p => ({ y: p.y, text: fmtAxisPrice(p.price) })),
    times: pts.map((p, i) => ({ x: p.x, text: dates[i] ?? '' })),
    yBand: band(pts.map(p => p.y)), xBand: band(pts.map(p => p.x)),
  };
}

/** The drawing the axes highlight: the one being placed, else the selected one; none while the drawings are hidden. */
export function highlightOf<T extends { id: string }>(m: { items: readonly T[]; preview: T | null; selectedId: string | null; hidden: boolean }): T | null {
  if (m.hidden) return null;
  return m.preview ?? m.items.find(i => i.id === m.selectedId) ?? null;
}

// ---- Saving ----

const isTool = (v: unknown): v is ToolId => typeof v === 'string' && TOOL_BY_ID.has(v as ToolId);
const isAnchor = (v: unknown): v is Anchor => {
  if (typeof v !== 'object' || v === null) return false;
  const { t, dx, price } = v as Record<string, unknown>;
  return [t, dx, price].every(n => typeof n === 'number' && Number.isFinite(n));
};

/** The saved drawings by ticker code, keeping only well-formed ones; anything unreadable gives none rather than an error. */
export function parseSavedDrawings(text: string | null): Record<string, Drawing[]> {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, Drawing[]> = {};
  for (const [code, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const kept = list.filter((d): d is Drawing => typeof d === 'object' && d !== null && typeof d.id === 'string' && isTool(d.tool)
      && Array.isArray(d.points) && d.points.length === toolDef(d.tool).points && d.points.every(isAnchor))
      .map(d => ({
        id: d.id, tool: d.tool, points: d.points.map(p => ({ t: p.t, dx: p.dx, price: p.price })),
        ...(d.hidden === true ? { hidden: true } : {}),
        ...(d.locked === true ? { locked: true } : {}),
      }));
    if (kept.length > 0) out[code] = kept;
  }
  return out;
}
