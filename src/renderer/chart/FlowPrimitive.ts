// Paints order flow on the price pane: the Order-flow levels (horizontal bars at the pane's right edge, green for volume
// bought at the offer and red for volume sold at the bid, adaptively binned to readable row heights with the buyers' and
// sellers' zones shaded across the chart, named by their role against the last price and marked on the price axis) and the Big trades (a circle above the candle for a trade that bought at the offer,
// a diamond below it for one that sold at the bid).
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { tickSize } from '../../shared/orderflow-math';
import type { Bar } from '../../engine/index';
import { haloText } from './DrawingsPrimitive';
import { withAlpha } from './LevelsPrimitive';
import type { Zone } from '../../shared/orderflow-math';
import { binFlowRows, flowBarGamma, zoneLabel, type FlowBar, type FlowProfile, type TradeMark } from './orderflow-indicators';
import { CHART_FONT, COLORS } from './theme';

/** The share of the pane's width the longest level bar takes, and its pixel cap on wide screens. */
const PROFILE_WIDTH = 0.22;
const MAX_PROFILE_PX = 260;
/** Minimum row pitch in pixels before neighbouring ticks are grouped into a single bucket. */
const MIN_ROW_PX = 9;
/** Vertical gap between adjacent profile bars and maximum single-bar thickness when zoomed far in. */
const ROW_GAP = 2;
const MAX_BAR_H = 16;
/** Minimum visible bar width in pixels for any non-empty level. */
const MIN_BAR_W = 2;
/** Right-edge padding between the profile bars and the price axis border. */
const RIGHT_PAD = 2;
/** Marker radius in pixels, by size step. */
const RADIUS = { 1: 4, 2: 6, 3: 9 } as const;
/** How far a marker sits from its candle's high or low, in pixels. */
const GAP = 6;

const MAX_WIDTH_CACHE = 512;
/** The width of a zone's strip at the price axis's inner edge, in pixels: it ties the zone to the prices it spans. */
const AXIS_STRIP = 4;

type PaintedBar = FlowBar & { x: number; y: number; w: number; h: number };
const barKey = (b: Pick<FlowBar, 'low' | 'high'>): string => `${b.low}:${b.high}`;

export class FlowPrimitive implements ISeriesPrimitive<Time> {
  private profile: FlowProfile | null = null;
  private marks: readonly TradeMark[] = [];
  private bars: readonly Bar[] = [];
  private host: SeriesAttachedParameter<Time> | null = null;
  /** Where each marker was last painted, for `markAt`. */
  private painted: { x: number; y: number; r: number; mark: TradeMark }[] = [];
  /** Where each profile bar was last painted, for `barAt`. */
  private paintedBars: PaintedBar[] = [];
  private lastRightEdge = 0;
  private hoverKey: string | null = null;
  private readonly views: readonly IPrimitivePaneView[];
  private readonly axisViews: readonly IPrimitivePaneView[];
  private readonly widthCache = new Map<string, number>();

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width, mediaSize.height)),
    };
    this.views = [{ renderer: () => renderer }];
    const axis: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        for (const z of this.zoneSpans()) {
          context.fillStyle = withAlpha(z.color, 0.14);
          context.fillRect(0, z.yMin, mediaSize.width, z.yMax - z.yMin);
          context.fillStyle = withAlpha(z.color, 0.85);
          context.fillRect(0, z.yMin, AXIS_STRIP, Math.max(2, z.yMax - z.yMin));
        }
      }),
    };
    this.axisViews = [{ renderer: () => axis, zOrder: () => 'bottom' }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  /** The levels (null for none), the markers, and the bars their indexes point into. */
  setModel(profile: FlowProfile | null, marks: readonly TradeMark[], bars: readonly Bar[]): void {
    this.profile = profile;
    if (profile === null) this.hoverKey = null;
    this.marks = marks;
    this.bars = bars;
    this.host?.requestUpdate();
  }

  /** Highlights the profile bar under the cursor (null to clear). */
  setHoverBar(bar: FlowBar | null): void {
    const next = bar === null ? null : barKey(bar);
    if (next === this.hoverKey) return;
    this.hoverKey = next;
    this.host?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.axisViews;
  }

  /** The marker painted under a point of the pane, the largest first; null when there is none. */
  markAt(x: number, y: number): TradeMark | null {
    let best: { r: number; mark: TradeMark } | null = null;
    for (const p of this.painted) {
      if (Math.hypot(p.x - x, p.y - y) <= p.r + 2 && (best === null || p.mark.trade.lots > best.mark.trade.lots)) best = p;
    }
    return best?.mark ?? null;
  }

  /** The profile bar painted under a point of the pane; null when there is none. */
  barAt(x: number, y: number): FlowBar | null {
    for (const b of this.paintedBars) {
      const hitLeft = Math.min(b.x - 6, this.lastRightEdge - 36);
      if (x >= hitLeft && x <= this.lastRightEdge + 4 && y >= b.y - 1 && y <= b.y + b.h + 1) return b;
    }
    return null;
  }

  /** Each zone with its colour, its side and its span in pixels: half a price step past both ends, so it covers its rows. */
  private zoneSpans(): { zone: Zone; color: string; side: 'buy' | 'sell'; yMin: number; yMax: number }[] {
    const p = this.profile, series = this.host?.series;
    if (p === null || !series) return [];
    const out: ReturnType<FlowPrimitive['zoneSpans']> = [];
    for (const [zone, color, side] of [[p.buyers, COLORS.zoneBuy, 'buy'], [p.sellers, COLORS.zoneSell, 'sell']] as const) {
      if (zone === null) continue;
      const top = series.priceToCoordinate(zone.high + tickSize(zone.high) / 2);
      const bottom = series.priceToCoordinate(zone.low - tickSize(Math.max(1, zone.low - 1)) / 2);
      if (top === null || bottom === null) continue;
      out.push({ zone, color, side, yMin: Math.min(top, bottom), yMax: Math.max(top, bottom) });
    }
    return out;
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

  private paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    this.painted = [];
    this.paintedBars = [];
    const rightEdge = width - RIGHT_PAD;
    this.lastRightEdge = rightEdge;
    if (!this.host || (this.profile === null && this.marks.length === 0)) return;
    const series = this.host.series, ts = this.host.chart.timeScale();
    const yOf = (price: number): number | null => series.priceToCoordinate(price);
    ctx.font = `11px ${CHART_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.setLineDash([]);

    const p = this.profile;
    if (p !== null && p.rows.length > 0) {
      // The zones first, under the bars; their pill labels paint afterwards so they dodge both the left legend and the bars.
      const zonePills: { text: string; color: string; yMin: number; yMax: number }[] = [];
      const last = this.bars.at(-1)?.c ?? Number.NaN;
      for (const { zone, color, side, yMin, yMax } of this.zoneSpans()) {
        if (yMax < -20 || yMin > height + 20) continue;
        ctx.fillStyle = withAlpha(color, 0.08);
        ctx.fillRect(0, yMin, width, yMax - yMin);
        ctx.strokeStyle = withAlpha(color, 0.36);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, yMin + 0.5);
        ctx.lineTo(width, yMin + 0.5);
        ctx.moveTo(0, yMax - 0.5);
        ctx.lineTo(width, yMax - 0.5);
        ctx.stroke();
        zonePills.push({ text: zoneLabel(side, zone, last), color, yMin, yMax });
      }

      // Adaptively binned rows: bought at the offer from the right edge leftwards, sold at the bid continuing left.
      const binned = binFlowRows(p.rows, yOf, height, MIN_ROW_PX);
      let maxTotal = 0;
      for (const b of binned) {
        const sum = b.buy + b.sell;
        if (sum > maxTotal) maxTotal = sum;
      }
      if (maxTotal > 0) {
        const full = Math.min(width * PROFILE_WIDTH, MAX_PROFILE_PX);
        const gamma = flowBarGamma(binned);
        const hasHover = this.hoverKey !== null && binned.some(b => barKey(b) === this.hoverKey);
        const baseAlpha = hasHover ? 0.55 : 0.75;
        const buyFill = withAlpha(COLORS.bull, baseAlpha);
        const sellFill = withAlpha(COLORS.bear, baseAlpha);
        const hoverBuyFill = withAlpha(COLORS.bull, 0.95);
        const hoverSellFill = withAlpha(COLORS.bear, 0.95);
        const hoverTint = withAlpha(COLORS.text, 0.07);
        const hoverOutline = withAlpha(COLORS.text, 0.4);

        for (const b of binned) {
          const total = b.buy + b.sell;
          if (total <= 0) continue;
          const yTop = yOf(b.spanHigh), yBot = yOf(b.spanLow);
          if (yTop === null || yBot === null) continue;
          const top = Math.min(yTop, yBot), bot = Math.max(yTop, yBot);
          if (bot < -20 || top > height + 20) continue;

          const spanH = bot - top;
          const h = spanH > MAX_BAR_H + ROW_GAP ? MAX_BAR_H : Math.max(2, spanH - ROW_GAP);
          const y = (top + bot - h) / 2;
          const wTotal = Math.max(MIN_BAR_W, ((total / maxTotal) ** gamma) * full);
          const wBuy = wTotal * (b.buy / total);
          const wSell = wTotal - wBuy;
          const x = rightEdge - wTotal;
          const hovered = hasHover && barKey(b) === this.hoverKey;

          if (hovered) {
            ctx.fillStyle = hoverTint;
            ctx.fillRect(rightEdge - full, y - 1, full + RIGHT_PAD, h + 2);
          }
          if (wBuy > 0) {
            ctx.fillStyle = hovered ? hoverBuyFill : buyFill;
            ctx.fillRect(rightEdge - wBuy, y, wBuy, h);
          }
          if (wSell > 0) {
            ctx.fillStyle = hovered ? hoverSellFill : sellFill;
            ctx.fillRect(x, y, wSell, h);
          }
          if (hovered) {
            ctx.strokeStyle = hoverOutline;
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, wTotal - 1), Math.max(0, h - 1));
          }
          this.paintedBars.push({ ...b, x, y, w: wTotal, h });
        }
      }

      // Zone pill badges: right-aligned rounded pills above each zone, shifting left of any bar in their row.
      const placedPills: number[] = [];
      for (const zp of zonePills) {
        const text = zp.text;
        const pillW = this.measure(ctx, text) + 14;
        const pillH = 18;
        let ly = zp.yMin - 11;
        if (ly - pillH / 2 < 4) ly = zp.yMax + 11;
        if (placedPills.some(py => Math.abs(py - ly) < pillH + 2)) {
          const below = zp.yMax + 11;
          ly = !placedPills.some(py => Math.abs(py - below) < pillH + 2) && below + pillH / 2 <= height - 4
            ? below
            : ly + pillH + 2;
        }
        ly = Math.max(pillH / 2 + 4, Math.min(height - pillH / 2 - 4, ly));
        placedPills.push(ly);

        let lx = rightEdge - pillW - 4;
        let minBarX = Infinity;
        for (const b of this.paintedBars) {
          if (b.y <= ly + pillH / 2 + 1 && b.y + b.h >= ly - pillH / 2 - 1 && b.x < lx + pillW) {
            if (b.x < minBarX) minBarX = b.x;
          }
        }
        if (minBarX < Infinity) lx = Math.min(lx, minBarX - pillW - 8);
        lx = Math.max(6, Math.min(lx, width - pillW - 6));

        ctx.beginPath();
        ctx.roundRect(lx, ly - pillH / 2, pillW, pillH, 6);
        ctx.fillStyle = `${COLORS.bg}eb`;
        ctx.fill();
        ctx.fillStyle = withAlpha(zp.color, 0.12);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = withAlpha(zp.color, 0.48);
        ctx.stroke();
        ctx.fillStyle = zp.color;
        ctx.fillText(text, lx + 7, ly + 0.5);
      }
    }

    if (this.marks.length === 0) return;
    const bullFill = withAlpha(COLORS.bull, 0.55);
    const bearFill = withAlpha(COLORS.bear, 0.55);
    for (const m of this.marks) {
      const bar = this.bars[m.idx];
      const x = ts.logicalToCoordinate(m.idx as Logical);
      if (!bar || x === null || x < -20 || x > width + 20) continue;
      const buy = m.trade.side === 1;
      const edge = yOf(buy ? bar.h : bar.l);
      if (edge === null) continue;
      const r = RADIUS[m.step];
      const y = buy ? edge - GAP - r : edge + GAP + r;
      const color = buy ? COLORS.bull : COLORS.bear;
      ctx.fillStyle = buy ? bullFill : bearFill;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (buy) ctx.arc(x, y, r, 0, Math.PI * 2);
      else {
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
      if (m.label !== null) {
        const ly = buy ? y - r - 8 : y + r + 8;
        const w = this.measure(ctx, m.label);
        haloText(ctx, m.label, x - w / 2, ly);
        ctx.fillStyle = color;
        ctx.fillText(m.label, x - w / 2, ly);
      }
      this.painted.push({ x, y, r, mark: m });
    }
  }
}
