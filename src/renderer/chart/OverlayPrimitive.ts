// Draws the pattern overlay (zones, lines, labels) on the pane of the series it is attached to.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { isFaded, type OverlayModel, type Pane } from './overlays';
import { placeClear, placeLabelClear, type TagRect } from './label-place';
import { edgeTags, projectSegments, projectZones, segmentAt, type PixelSegment, type XY } from './project';
import { CHART_FONT, COLORS } from './theme';

const EMPTY: OverlayModel = { segments: [], zones: [], markers: [] };
const DASH_ON: number[] = [6, 4];
const DASH_OFF: number[] = [];
const MAX_WIDTH_CACHE = 512;
/** How near a pattern's line the mouse has to be to hover it, in pixels. */
const HIT_TOLERANCE = 5;

export class OverlayPrimitive implements ISeriesPrimitive<Time> {
  private readonly pane: Pane;
  private readonly onDraw: ((drawn: number) => void) | undefined;
  private model: OverlayModel = EMPTY;
  /** The selected hit: drawn at full strength while the others fade, and its labels placed first. */
  private selectedKey: string | null = null;
  /** The hovered hit: drawn at full strength too, as a preview. */
  private hoverKey: string | null = null;
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The library caches views by array identity, so this array never changes. */
  private readonly views: readonly IPrimitivePaneView[];
  /** Cached label text widths for the fixed 11px chart font, avoiding per-frame ctx.measureText calls. */
  private readonly widthCache = new Map<string, number>();
  /** The segments the last frame drew, in pixels, for the hit test between frames. */
  private drawnSegments: PixelSegment[] = [];

  /** `onDraw` receives how many zones and segments the last frame drew. */
  constructor(pane: Pane, onDraw?: (drawn: number) => void) {
    this.pane = pane;
    this.onDraw = onDraw;
    // An object literal typed as the renderer, so `target` takes its type from lightweight-charts (no fancy-canvas import).
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width, mediaSize.height)),
    };
    this.views = [{ renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  setModel(m: OverlayModel, selectedKey: string | null = null, hoverKey: string | null = null): void {
    this.model = m;
    this.selectedKey = selectedKey;
    this.hoverKey = hoverKey;
    this.host?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** A pattern's line under the mouse names its hit, as its dot does, so the chart can preview it, card it and select it on a click. */
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const s = segmentAt(this.drawnSegments, x, y, HIT_TOLERANCE);
    return s === null ? null : { externalId: s.seg.key, zOrder: 'normal', cursorStyle: 'pointer' };
  }

  private measureLabel(ctx: CanvasRenderingContext2D, text: string): number {
    let w = this.widthCache.get(text);
    if (w === undefined) {
      if (this.widthCache.size >= MAX_WIDTH_CACHE) this.widthCache.clear();
      w = ctx.measureText(text).width + 10;
      this.widthCache.set(text, w);
    }
    return w;
  }

  private paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this.host) return;
    const { chart, series } = this.host;
    const timeScale = chart.timeScale();
    const xy: XY = { x: i => timeScale.logicalToCoordinate(i as Logical), y: p => series.priceToCoordinate(p) };
    let drawn = 0;
    const focus = this.selectedKey;
    const faded = (key: string) => isFaded(key, focus, this.hoverKey);

    if (this.pane === 'price') {
      for (const z of projectZones(this.model.zones, xy)) {
        drawn++;
        if (Math.max(z.x1, z.x2) < -2 || Math.min(z.x1, z.x2) > width + 2) continue;
        ctx.globalAlpha = faded(z.zone.key) ? FADED_ALPHA : 1;
        ctx.fillStyle = z.zone.color;
        ctx.beginPath();
        ctx.moveTo(z.x1, z.top1);
        ctx.lineTo(z.x2, z.top2);
        ctx.lineTo(z.x2, z.bottom2);
        ctx.lineTo(z.x1, z.bottom1);
        ctx.closePath();
        ctx.fill();
      }
    }

    const firstLabels: { text: string; x: number; y: number; color: string }[] = [];
    const otherLabels: { text: string; x: number; y: number; color: string }[] = [];
    let lastDash = false;
    ctx.setLineDash(DASH_OFF);
    const segments = projectSegments(this.model.segments, this.pane, xy);
    this.drawnSegments = segments;
    for (const s of segments) {
      drawn++;
      if (Math.max(s.x1, s.x2) < -2 || Math.min(s.x1, s.x2) > width + 2) continue;
      const fade = faded(s.seg.key);
      ctx.globalAlpha = fade ? FADED_ALPHA : 1;
      ctx.strokeStyle = s.seg.color;
      ctx.lineWidth = s.seg.width;
      if (s.seg.dash !== lastDash) {
        ctx.setLineDash(s.seg.dash ? DASH_ON : DASH_OFF);
        lastDash = s.seg.dash;
      }
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
      // A faded hit keeps its lines but not its labels: they would crowd the selected one's.
      if (s.seg.label && !fade) {
        const entry = { text: s.seg.label, x: s.x2, y: s.y2, color: s.seg.color };
        if (s.seg.key === focus) firstLabels.push(entry);
        else otherLabels.push(entry);
      }
    }
    ctx.globalAlpha = 1;
    if (lastDash) ctx.setLineDash(DASH_OFF);

    // Labels go on top of every line, the selected hit's first, placed clear of candles and already-placed labels.
    if (firstLabels.length > 0 || otherLabels.length > 0) {
      const candles = this.pane === 'price' ? visibleCandleBoxes(timeScale, series) : [];
      ctx.font = `11px ${CHART_FONT}`;
      ctx.textBaseline = 'middle';
      const placed: TagRect[] = [];
      const bounds = { width, height };
      const placeGroup = (group: { text: string; x: number; y: number; color: string }[]) => {
        for (const l of group) {
          const w = this.measureLabel(ctx, l.text);
          const fit = placeLabelClear({ x: l.x, y: l.y }, { w, h: LABEL_H }, bounds, candles, placed);
          if (fit === null) continue;
          placed.push(fit.rect);
          if (fit.shifted) drawLeader(ctx, l.x, l.y, fit.rect, l.color);
          drawLabel(ctx, l.text, fit.rect, l.color);
        }
      };
      placeGroup(firstLabels);
      placeGroup(otherLabels);
    }

    // A called-out level off the top or bottom of the price pane gets a tag at that edge, by the price axis, stacked clear of
    // the others: the overlay keeps out of the price scale, so without it a target above the view would just be gone.
    if (this.pane === 'price') {
      const tags = edgeTags(segments, width, height).filter(t => !faded(t.key));
      if (tags.length > 0) {
        ctx.font = `11px ${CHART_FONT}`;
        ctx.textBaseline = 'middle';
        const placed: TagRect[] = [];
        for (const t of tags) {
          const w = this.measureLabel(ctx, t.text);
          const rect = placeClear({ x: width - w - 4, y: t.edge === 'top' ? 4 : height - LABEL_H - 4, w, h: LABEL_H }, placed);
          placed.push(rect);
          drawLabel(ctx, t.text, rect, t.color);
        }
      }
    }

    this.onDraw?.(drawn);
  }
}

/** How strongly non-focused patterns dim when another pattern is hovered or selected (15% opacity). */
const FADED_ALPHA = 0.15;
const LABEL_H = 18;
const LEADER_DASH: number[] = [2, 3];

/** Bounding boxes of the visible candlesticks (wick high→low, body width), so pattern labels steer clear of price action. */
function visibleCandleBoxes(
  timeScale: SeriesAttachedParameter<Time>['chart'] extends { timeScale(): infer T } ? T : never,
  series: SeriesAttachedParameter<Time>['series'],
): TagRect[] {
  const range = timeScale.getVisibleLogicalRange();
  if (!range) return [];
  const halfW = Math.max(timeScale.options().barSpacing * 0.45, 3);
  const from = Math.max(0, Math.floor(range.from) - 1);
  const to = Math.ceil(range.to) + 1;
  const boxes: TagRect[] = [];
  for (let i = from; i <= to; i++) {
    const bar = series.dataByIndex(i as Logical) as { high?: unknown; low?: unknown } | null;
    if (!bar || typeof bar.high !== 'number' || typeof bar.low !== 'number') continue;
    const cx = timeScale.logicalToCoordinate(i as Logical);
    const yHigh = series.priceToCoordinate(bar.high);
    const yLow = series.priceToCoordinate(bar.low);
    if (cx === null || yHigh === null || yLow === null) continue;
    const top = Math.min(yHigh, yLow);
    const bottom = Math.max(yHigh, yLow);
    boxes.push({ x: cx - halfW, y: top, w: halfW * 2, h: Math.max(bottom - top, 2) });
  }
  return boxes;
}

/** A subtle dotted leader from a segment's anchor `(ax, ay)` to the nearest edge of a shifted label pill `r`. */
function drawLeader(ctx: CanvasRenderingContext2D, ax: number, ay: number, r: TagRect, color: string): void {
  const tx = Math.max(r.x, Math.min(ax, r.x + r.w));
  const ty = Math.max(r.y, Math.min(ay, r.y + r.h));
  if (Math.hypot(tx - ax, ty - ay) < 8) return;
  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(LEADER_DASH);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  ctx.restore();
}

/** A label as a crisp rounded pill tag in `r`: translucent chart surface behind it, so lines and candles stay readable. */
function drawLabel(ctx: CanvasRenderingContext2D, text: string, r: TagRect, color: string): void {
  const { x, y, w, h } = r;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 6);
  ctx.fillStyle = `${COLORS.bg}eb`;
  ctx.fill();
  ctx.fillStyle = `${color}1c`;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = `${color}73`;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillText(text, x + 5, y + h / 2 + 0.5);
}
