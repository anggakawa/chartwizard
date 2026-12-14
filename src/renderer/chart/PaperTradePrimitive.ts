// Paints paper-trading horizontal lines (entry, SL, TP, Limit/Stop), subtle risk/reward zones,
// price-axis tags, and the Bar Replay cut-line cursor. Syncs each line's Y pixel coordinate to the
// DOM pill overlay on every frame with zero React re-renders.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, Logical,
  SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { fmtAxisPrice } from '../format';

export type PaperLineKind = 'entry' | 'sl' | 'tp' | 'limit' | 'stop' | 'preview';

export type PaperLineItem = {
  id: string;
  kind: PaperLineKind;
  price: number;
  color: string;
  dashed: boolean;
};

export type PaperZone = {
  fromPrice: number;
  toPrice: number;
  color: string;
};

export type PaperPrimitiveModel = {
  lines: PaperLineItem[];
  zones: PaperZone[];
  /** Current last bar close: suppresses a duplicate price-axis label when entry == last close. */
  lastPrice?: number | null;
  /** Logical bar index of the hovered cut point while picking a Bar Replay start bar. */
  replayCutLogical?: number | null;
};

export type PaperLayoutSnapshot = {
  coords: Map<string, number | null>;
  paneHeight: number;
  paneWidth: number;
};

const EMPTY_MODEL: PaperPrimitiveModel = { lines: [], zones: [], replayCutLogical: null };

function axisLabel(coordinate: number, text: string, backColor: string): ISeriesPrimitiveAxisView {
  return {
    coordinate: () => coordinate,
    text: () => text,
    textColor: () => '#ffffff',
    backColor: () => backColor,
  };
}

export class PaperTradePrimitive implements ISeriesPrimitive<Time> {
  private model: PaperPrimitiveModel = EMPTY_MODEL;
  /** Temporary drag override (`id -> price` or a new preview line) updated at 60fps without React re-renders. */
  private dragOverride: { id: string; price: number; color: string; kind: PaperLineKind; dashed: boolean } | null = null;
  private replayCut: number | null = null;
  private host: SeriesAttachedParameter<Time> | null = null;
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];
  private axisKey = '';
  private lastLayoutSig = '';
  private onLayout: ((snap: PaperLayoutSnapshot) => void) | null = null;

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        this.paint(context, mediaSize.width, mediaSize.height);
      }),
    };
    this.views = [{ renderer: () => renderer, zOrder: () => 'top' }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
    this.refreshAxisViews();
  }

  detached(): void {
    this.host = null;
  }

  setLayoutListener(fn: ((snap: PaperLayoutSnapshot) => void) | null): void {
    this.onLayout = fn;
    this.lastLayoutSig = '';
    if (fn && this.host) this.host.requestUpdate();
  }

  setModel(model: PaperPrimitiveModel): void {
    this.model = model;
    if (model.replayCutLogical !== undefined) this.replayCut = model.replayCutLogical;
    this.refreshAxisViews();
    this.host?.requestUpdate();
  }

  /** Imperatively sets the vertical replay cut-line cursor during Bar Replay picking mode. */
  setReplayCut(logical: number | null): void {
    if (this.replayCut === logical) return;
    this.replayCut = logical;
    this.host?.requestUpdate();
  }

  /** Imperatively previews a dragged SL, TP, or Pending Order line at 60fps. */
  setDragOverride(override: { id: string; price: number; color: string; kind: PaperLineKind; dashed: boolean } | null): void {
    this.dragOverride = override;
    this.refreshAxisViews();
    this.host?.requestUpdate();
  }

  /** Converts a Y pixel in the price pane to a chart price. */
  coordinateToPrice(y: number): number | null {
    return this.host ? this.host.series.coordinateToPrice(y) : null;
  }

  /** Converts a chart price to a Y pixel in the price pane. */
  priceToCoordinate(price: number): number | null {
    return this.host ? this.host.series.priceToCoordinate(price) : null;
  }

  /** Height of the price pane (pane 0). */
  paneHeight(): number {
    return this.host ? this.host.chart.panes()[0]?.getHeight() ?? 0 : 0;
  }

  /** Width of the price pane excluding the right price scale. */
  paneWidth(): number {
    return this.host ? this.host.chart.timeScale().width() : 0;
  }

  updateAllViews(): void {
    this.refreshAxisViews();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  private effectiveLines(): PaperLineItem[] {
    const base = this.model.lines;
    const ov = this.dragOverride;
    if (!ov) return base;
    const exists = base.some(l => l.id === ov.id);
    if (exists) return base.map(l => (l.id === ov.id ? { ...l, price: ov.price } : l));
    return [...base, { id: ov.id, kind: ov.kind, price: ov.price, color: ov.color, dashed: ov.dashed }];
  }

  private refreshAxisViews(): void {
    if (!this.host) {
      this.axisViews = [];
      this.axisKey = '';
      return;
    }
    const series = this.host.series;
    const lastPx = this.model.lastPrice ?? null;
    const lastY = lastPx !== null ? series.priceToCoordinate(lastPx) : null;
    const items: { y: number; text: string; color: string }[] = [];
    for (const l of this.effectiveLines()) {
      const y = series.priceToCoordinate(l.price);
      if (y === null || !Number.isFinite(y)) continue;
      // Avoid double-stacking an entry tag directly on top of lightweight-charts' own last-price axis badge.
      if (l.kind === 'entry' && lastY !== null && Math.abs(y - lastY) < 18) continue;
      items.push({ y, text: fmtAxisPrice(l.price), color: l.color });
    }
    const key = items.map(i => `${Math.round(i.y)}:${i.text}:${i.color}`).join('|');
    if (key === this.axisKey) return;
    this.axisKey = key;
    this.axisViews = items.map(i => axisLabel(i.y, i.text, i.color));
  }

  private paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this.host) return;
    const series = this.host.series;

    // 1. Replay cut-line cursor & future-bar shade when picking a replay start bar.
    if (this.replayCut !== null) {
      const x = this.host.chart.timeScale().logicalToCoordinate(this.replayCut as Logical);
      if (x !== null && Number.isFinite(x)) {
        const clampedX = Math.max(0, Math.min(width, x));
        ctx.save();
        ctx.fillStyle = 'rgba(41, 98, 255, 0.08)';
        ctx.fillRect(clampedX, 0, Math.max(0, width - clampedX), height);
        ctx.strokeStyle = '#2962ff';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(clampedX + 0.5, 0);
        ctx.lineTo(clampedX + 0.5, height);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2. Risk/reward shading zones (e.g. between entry and SL/TP).
    for (const z of this.model.zones) {
      const y1 = series.priceToCoordinate(z.fromPrice);
      const y2 = series.priceToCoordinate(z.toPrice);
      if (y1 === null || y2 === null) continue;
      const top = Math.min(y1, y2);
      const h = Math.abs(y2 - y1);
      if (h < 1) continue;
      ctx.save();
      ctx.fillStyle = z.color;
      ctx.fillRect(0, top, width, h);
      ctx.restore();
    }

    // 3. Horizontal price lines (Entry, SL, TP, Limit, Stop, drag preview).
    const lines = this.effectiveLines();
    const coords = new Map<string, number | null>();
    const sigParts: string[] = [String(Math.round(width)), String(Math.round(height))];

    for (const l of lines) {
      const y = series.priceToCoordinate(l.price);
      coords.set(l.id, y);
      sigParts.push(`${l.id}:${y === null ? 'n' : Math.round(y * 2)}`);
      if (y === null || !Number.isFinite(y) || y < -20 || y > height + 20) continue;
      ctx.save();
      ctx.strokeStyle = l.color;
      ctx.globalAlpha = l.kind === 'entry' ? 0.9 : 0.78;
      ctx.lineWidth = l.kind === 'entry' ? 1.25 : 1;
      ctx.setLineDash(l.dashed ? [4, 4] : []);
      const py = Math.round(y) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Sync pill coordinates to DOM overlay only when pixel positions changed.
    if (this.onLayout) {
      const sig = sigParts.join('|');
      if (sig !== this.lastLayoutSig) {
        this.lastLayoutSig = sig;
        this.onLayout({ coords, paneHeight: height, paneWidth: width });
      }
    }
  }
}
