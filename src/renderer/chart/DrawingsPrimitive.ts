// Paints the user's drawings on the price pane and finds the one under the mouse. The shapes come from drawings.ts;
// this class only maps bar positions and prices to pixels and strokes them, and labels the highlighted drawing's points
// on the price and time axes.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, Logical, PrimitiveHoveredItem,
  SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import {
  DRAW_COLOR, HIT_TOLERANCE, axisMarks, drawingShape, highlightOf, hitShape, type AxisMarks, type Drawing, type ScreenPoint,
  type Shape, type ToolId,
} from './drawings';
import { CHART_FONT, COLORS } from './theme';

/**
 * A drawing with its points as bar positions, each with the date the time axis shows for it; `preview` is the one being
 * placed, drawn but not selectable.
 */
export type DrawItem = { id: string; tool: ToolId; points: { logical: number; price: number; date: string }[] };
export type DrawModel = { items: DrawItem[]; preview: DrawItem | null; selectedId: string | null; hidden: boolean };
/** What the mouse is on: a drawing, and which of its points when it is on a handle of the selected one. */
export type DrawHit = { id: string; handle: number | null };

const EMPTY: DrawModel = { items: [], preview: null, selectedId: null, hidden: false };
const HANDLE_R = 5;
/** The axes' band over the span of the highlighted drawing's points. */
const AXIS_BAND = 'rgba(41, 98, 255, 0.15)';
const DASH_ON: number[] = [4, 4];
const DASH_OFF: number[] = [];
const MAX_WIDTH_CACHE = 512;

/** Fast key for axis marks without JSON.stringify allocation on every pan/zoom frame. */
function marksSignature(m: AxisMarks | null): string {
  if (!m) return '';
  let key = m.yBand ? `${Math.round(m.yBand[0])}:${Math.round(m.yBand[1])}|` : '|';
  key += m.xBand ? `${Math.round(m.xBand[0])}:${Math.round(m.xBand[1])}|` : '|';
  for (const p of m.prices) key += `${Math.round(p.y * 2)}:${p.text},`;
  key += '|';
  for (const t of m.times) key += `${Math.round(t.x * 2)}:${t.text},`;
  return key;
}

/** A label on an axis at `coordinate`, white on the drawing colour. */
const axisLabel = (coordinate: number, text: string): ISeriesPrimitiveAxisView =>
  ({ coordinate: () => coordinate, text: () => text, textColor: () => '#ffffff', backColor: () => DRAW_COLOR });

/** A view filling `band()` across an axis: rows of the price axis, columns of the time axis. */
function axisBandView(band: () => [number, number] | null, along: 'y' | 'x'): IPrimitivePaneView {
  const renderer: IPrimitivePaneRenderer = {
    draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const b = band();
      if (!b) return;
      context.fillStyle = AXIS_BAND;
      if (along === 'y') context.fillRect(0, b[0], mediaSize.width, b[1] - b[0]);
      else context.fillRect(b[0], 0, b[1] - b[0], mediaSize.height);
    }),
  };
  return { renderer: () => renderer, zOrder: () => 'bottom' };
}

/** Strokes `text` in the chart's background, three pixels wide: drawn under the text, it clears what is behind it. */
export function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = COLORS.bg;
  ctx.strokeText(text, x, y);
  ctx.restore();
}

export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  private model: DrawModel = EMPTY;
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The pane width of the last frame: the shapes need it, and hit tests run between frames. */
  private width = 0;
  private cachedWidth = -1;
  private readonly views: readonly IPrimitivePaneView[];
  /** Cached projected points and shapes per DrawItem for the current viewport, shared by paint() and hitTest(). */
  private readonly shapeCache = new Map<DrawItem, { pts: ScreenPoint[]; shape: Shape }>();
  private readonly widthCache = new Map<string, number>();
  /** The highlighted drawing's axis marks, and the label views made from them (kept while they do not change). */
  private marks: AxisMarks | null = null;
  private marksKey = '';
  private priceLabels: readonly ISeriesPrimitiveAxisView[] = [];
  private timeLabels: readonly ISeriesPrimitiveAxisView[] = [];
  private readonly priceBand = [axisBandView(() => this.marks?.yBand ?? null, 'y')];
  private readonly timeBand = [axisBandView(() => this.marks?.xBand ?? null, 'x')];

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        if (this.width !== mediaSize.width) {
          this.width = mediaSize.width;
          this.shapeCache.clear();
        }
        this.paint(context);
      }),
    };
    this.views = [{ renderer: () => renderer, zOrder: () => 'top' }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
    this.shapeCache.clear();
  }

  detached(): void {
    this.host = null;
    this.shapeCache.clear();
  }

  setModel(m: DrawModel): void {
    this.model = m;
    this.shapeCache.clear();
    this.refreshMarks();
    this.host?.requestUpdate();
  }

  /** The library calls this when the view moves: the axis marks follow the points. */
  updateAllViews(): void {
    this.shapeCache.clear();
    this.refreshMarks();
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.priceLabels;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.timeLabels;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.priceBand;
  }

  timeAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.timeBand;
  }

  /** Recomputes the axis marks; the label arrays are new only when a mark changed, as the library caches them by reference. */
  private refreshMarks(): void {
    const h = highlightOf(this.model);
    const pts = h ? this.project(h) : null;
    this.marks = h && pts ? axisMarks(pts, h.points.map(p => p.date)) : null;
    const key = marksSignature(this.marks);
    if (key === this.marksKey) return;
    this.marksKey = key;
    this.priceLabels = this.marks?.prices.map(p => axisLabel(p.y, p.text)) ?? [];
    this.timeLabels = this.marks?.times.map(t => axisLabel(t.x, t.text)) ?? [];
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** The drawing under (x, y), topmost first; a handle of the selected drawing wins over any line. */
  hit(x: number, y: number): DrawHit | null {
    if (this.model.hidden || this.model.items.length === 0) return null;
    if (this.model.selectedId !== null) {
      const sel = this.model.items.find(i => i.id === this.model.selectedId);
      if (sel) {
        const entry = this.projectedShape(sel);
        const handle = entry ? entry.pts.findIndex(p => Math.hypot(p.x - x, p.y - y) <= HANDLE_R + 3) : -1;
        if (handle >= 0) return { id: sel.id, handle };
      }
    }
    for (let i = this.model.items.length - 1; i >= 0; i--) {
      const item = this.model.items[i];
      const entry = this.projectedShape(item);
      if (entry && hitShape(entry.shape, x, y) !== null) return { id: item.id, handle: null };
    }
    return null;
  }

  /** The library asks this for the cursor: a hand over a handle, a move cursor over a drawing. */
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const h = this.hit(x, y);
    if (!h) return null;
    return { externalId: h.id, zOrder: 'top', cursorStyle: h.handle === null ? 'move' : 'pointer', distance: HIT_TOLERANCE };
  }

  private project(item: DrawItem): ScreenPoint[] | null {
    if (!this.host) return null;
    const ts = this.host.chart.timeScale(), series = this.host.series;
    const pts: ScreenPoint[] = [];
    for (const p of item.points) {
      const x = ts.logicalToCoordinate(p.logical as Logical), y = series.priceToCoordinate(p.price);
      if (x === null || y === null) return null;
      pts.push({ x, y, price: p.price, logical: p.logical });
    }
    return pts;
  }

  private projectedShape(item: DrawItem): { pts: ScreenPoint[]; shape: Shape } | null {
    if (!this.host) return null;
    if (this.cachedWidth !== this.width) {
      this.shapeCache.clear();
      this.cachedWidth = this.width;
    }
    const cached = this.shapeCache.get(item);
    if (cached) return cached;
    const pts = this.project(item);
    if (!pts) return null;
    const series = this.host.series;
    const entry = { pts, shape: drawingShape(item.tool, pts, { width: this.width, yOf: p => series.priceToCoordinate(p) }) };
    this.shapeCache.set(item, entry);
    return entry;
  }

  private measure(ctx: CanvasRenderingContext2D, text: string): number {
    let w = this.widthCache.get(text);
    if (w === undefined) {
      if (this.widthCache.size >= MAX_WIDTH_CACHE) this.widthCache.clear();
      w = ctx.measureText(text).width;
      this.widthCache.set(text, w);
    }
    return w;
  }

  private paint(ctx: CanvasRenderingContext2D): void {
    if (this.model.hidden || (this.model.items.length === 0 && this.model.preview === null)) return;
    const all = this.model.preview ? [...this.model.items, this.model.preview] : this.model.items;
    ctx.font = `11px ${CHART_FONT}`;
    ctx.textBaseline = 'middle';
    for (const item of all) {
      const entry = this.projectedShape(item);
      if (!entry) continue;
      const { pts, shape } = entry;
      const selected = item.id === this.model.selectedId;
      for (const f of shape.fills) {
        ctx.fillStyle = f.color;
        ctx.beginPath();
        f.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.fill();
      }
      let lastDash = false;
      ctx.setLineDash(DASH_OFF);
      for (const l of shape.lines) {
        ctx.strokeStyle = l.color;
        ctx.lineWidth = l.width;
        if (l.dash !== lastDash) {
          ctx.setLineDash(l.dash ? DASH_ON : DASH_OFF);
          lastDash = l.dash;
        }
        ctx.beginPath();
        ctx.moveTo(l.x1, l.y1);
        ctx.lineTo(l.x2, l.y2);
        ctx.stroke();
      }
      if (lastDash) ctx.setLineDash(DASH_OFF);
      for (const lb of shape.labels) {
        const w = this.measure(ctx, lb.text);
        const left = lb.align === 'left' ? lb.x : lb.align === 'right' ? lb.x - w : lb.x - w / 2;
        if (lb.boxed) {
          ctx.fillStyle = lb.color;
          ctx.beginPath();
          ctx.roundRect(left - 5, lb.y - 9, w + 10, 18, 3);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
        } else {
          // A halo in the chart's background keeps the text readable over candles and other lines.
          haloText(ctx, lb.text, left, lb.y + 0.5);
          ctx.fillStyle = lb.color;
        }
        ctx.fillText(lb.text, left, lb.y + 0.5);
      }
      // The selected drawing and the one being placed show their points as handles.
      if (selected || item === this.model.preview) {
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, HANDLE_R, 0, Math.PI * 2);
          ctx.fillStyle = COLORS.bg;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = DRAW_COLOR;
          ctx.stroke();
        }
      }
    }
  }
}
