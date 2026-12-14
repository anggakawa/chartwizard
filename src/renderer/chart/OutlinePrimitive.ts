// The bold candle outline. Lightweight Charts draws a candle's border 1 px wide, with no option to widen it, so for Bold
// this paints a second ring just inside that border, in the same colour. It works out each candle's box the way the library's
// candlestick renderer does (`optimalCandlestickWidth` and the parity fix in 5.2.1), so the two rings line up to the pixel.
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { Bar } from '../../engine/index';
import { OUTLINE_COLOR } from './theme';

/** A candle body's width in bitmap pixels at `barSpacing` media pixels, as lightweight-charts 5.2.1 draws it. */
export function candleBodyWidth(barSpacing: number, pixelRatio: number): number {
  let width: number;
  if (barSpacing >= 2.5 && barSpacing <= 4) width = Math.floor(3 * pixelRatio);
  else {
    const coeff = 1 - 0.2 * Math.atan(Math.max(4, barSpacing) - 4) / (Math.PI * 0.5);
    width = Math.max(Math.floor(pixelRatio), Math.min(Math.floor(barSpacing * coeff * pixelRatio), Math.floor(barSpacing * pixelRatio)));
  }
  // Odd or even like the wick, so the wick sits in the middle of the body.
  if (width >= 2 && Math.floor(pixelRatio) % 2 !== width % 2) width--;
  return width;
}

/** A rectangle in bitmap pixels. */
export type Box = { x: number; y: number; w: number; h: number };

/**
 * The second ring of a bold outline for a body `width` bitmap pixels wide, centred on `x` and running from `y1` to `y2`
 * (media pixels): the box just inside the library's 1 px border, and that ring's width. Null when the body is too narrow
 * for the library to draw a border inside it.
 */
export function innerRing(x: number, y1: number, y2: number, width: number, hpr: number, vpr: number): { box: Box; ring: number } | null {
  const border = Math.max(Math.floor(hpr), 1);
  if (width <= border * 2) return null;
  const left = Math.round(x * hpr) - Math.floor(width * 0.5);
  const top = Math.round(Math.min(y1, y2) * vpr), bottom = Math.round(Math.max(y1, y2) * vpr);
  const box = { x: left + border, y: top + border, w: width - border * 2, h: bottom - top + 1 - border * 2 };
  return box.w > 0 && box.h > 0 ? { box, ring: border } : null;
}

/** Fills the ring of width `ring` just inside `b`, or the whole box when it is too small to have a hole. */
function fillRing(ctx: CanvasRenderingContext2D, b: Box, ring: number): void {
  if (b.w <= ring * 2 || b.h <= ring * 2) {
    ctx.fillRect(b.x, b.y, b.w, b.h);
    return;
  }
  ctx.fillRect(b.x, b.y, b.w, ring);
  ctx.fillRect(b.x, b.y + b.h - ring, b.w, ring);
  ctx.fillRect(b.x, b.y + ring, ring, b.h - ring * 2);
  ctx.fillRect(b.x + b.w - ring, b.y + ring, ring, b.h - ring * 2);
}

export class OutlinePrimitive implements ISeriesPrimitive<Time> {
  private bars: readonly Bar[] = [];
  private lastIsLive = false;
  private on = false;
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The library caches views by array identity, so this array never changes. */
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio, verticalPixelRatio }) =>
        this.paint(context, horizontalPixelRatio, verticalPixelRatio)),
    };
    this.views = [{ renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  /** The candles' bars (their indexes are the logical indexes) and whether the last is the hollow live bar, which keeps its own outline. */
  setBars(bars: readonly Bar[], lastIsLive: boolean): void {
    this.bars = bars;
    this.lastIsLive = lastIsLive;
    this.host?.requestUpdate();
  }

  setEnabled(on: boolean): void {
    this.on = on;
    this.host?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private paint(ctx: CanvasRenderingContext2D, hpr: number, vpr: number): void {
    if (!this.on || !this.host || this.bars.length === 0) return;
    const ts = this.host.chart.timeScale(), series = this.host.series;
    const range = ts.getVisibleLogicalRange();
    const x0 = ts.logicalToCoordinate(0 as Logical), x1 = ts.logicalToCoordinate(1 as Logical);
    if (!range || x0 === null || x1 === null) return;
    const width = candleBodyWidth(x1 - x0, hpr);
    const last = this.lastIsLive ? this.bars.length - 1 : this.bars.length;
    ctx.fillStyle = OUTLINE_COLOR;
    for (let i = Math.max(0, Math.floor(range.from)); i < Math.min(last, Math.ceil(range.to) + 1); i++) {
      const b = this.bars[i], x = ts.logicalToCoordinate(i as Logical);
      const yo = series.priceToCoordinate(b.o), yc = series.priceToCoordinate(b.c);
      if (x === null || yo === null || yc === null) continue;
      const r = innerRing(x, yo, yc, width, hpr, vpr);
      if (r) fillRing(ctx, r.box, r.ring);
    }
  }
}
