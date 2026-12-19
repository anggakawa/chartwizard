// Paints indicator shaded bands, Fibonacci levels/fills, and paper-trading SL/TP zones on the price pane.
// Uses a Photoshop-style offscreen layer compositor at `zOrder: 'bottom'` (strictly behind candlesticks & indicator lines):
// layers paint bottom-to-top in `layerOrder`, knocking out lower layers inside their own opaque/tinted region so overlapping
// fills (e.g. VWAP Bands vs. SL risk zone) cleanly override each other without muddy color mixing, while transparent areas
// let lower layers show through. Non-fill strokes, level lines, and badges paint in a separate `normal` foreground view.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { fmtPrice } from '../format';
import { haloText } from './DrawingsPrimitive';
import type { IndicatorLine, IndicatorOutput, TrendBand, WaveOverlay } from './indicators';
import { placeClear, type TagRect } from './label-place';
import { PAPER_ZONES_LAYER } from './layers';
import type { PaperZone } from './PaperTradePrimitive';
import { CHART_FONT, COLORS } from './theme';

/** A level as drawn: its line, the bar it starts at and its price. */
export type LevelRow = { line: IndicatorLine; start: number; price: number };

/** One indicator output tagged with its layer id (`ind:<uid>`). */
export type LevelLayerInput = { id: string; out: IndicatorOutput };

/** The output's levels that have a value, in the output's order. */
export function levelRows(out: IndicatorOutput): LevelRow[] {
  return out.lines.flatMap(line => {
    if (line.kind !== 'level') return [];
    const start = line.values.findIndex(v => Number.isFinite(v));
    return start < 0 ? [] : [{ line, start, price: line.values[start] }];
  });
}

/** `#rrggbb` at opacity `a` (0–1), as `#rrggbbaa`. */
export function withAlpha(color: string, a: number): string {
  return `${color.slice(0, 7)}${Math.round(Math.min(1, Math.max(0, a)) * 255).toString(16).padStart(2, '0')}`;
}

const DASHES: Record<'solid' | 'dashed' | 'dotted', number[]> = { solid: [], dashed: [6, 4], dotted: [2, 3] };
/** How far apart, in pixels, two level labels must sit to both be shown. */
const LABEL_GAP = 13;
const MAX_WIDTH_CACHE = 512;

type PreparedLevel = LevelRow & { text: string; fillColor: string | null; dash: number[]; width: number };
type PreparedBand = TrendBand & { fillColor: string; firstIdx: number; lastIdx: number };
type PreparedSet = { id: string; path: IndicatorOutput['path']; waves?: readonly WaveOverlay[]; bands: PreparedBand[]; rows: PreparedLevel[] };

function prepareBand(b: TrendBand | undefined): PreparedBand | null {
  if (!b) return null;
  let firstIdx = -1, lastIdx = -1;
  const n = Math.min(b.upper.length, b.lower.length);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(b.upper[i]) && Number.isFinite(b.lower[i])) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
    }
  }
  if (firstIdx < 0 || lastIdx <= firstIdx) return null;
  return { ...b, fillColor: withAlpha(b.color, b.alpha), firstIdx, lastIdx };
}

/**
 * Draws a filled shape onto the offscreen layer canvas using Photoshop-style override compositing:
 * first punches out any lower-layer fill inside the shape (`destination-out`), then fills this layer's tint (`source-over`).
 */
function paintOverrideShape(ctx: CanvasRenderingContext2D, fillColor: string, trace: () => void): void {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  trace();
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = fillColor;
  trace();
  ctx.fill();
  ctx.restore();
}

export class LevelsPrimitive implements ISeriesPrimitive<Time> {
  private prepared: PreparedSet[] = [];
  private tradeZones: readonly PaperZone[] = [];
  /** Top-to-bottom layer IDs (`layerOrder[0]` is painted last / on top). */
  private layerOrder: readonly string[] = [];
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The library caches views by array identity, so this array never changes. */
  private readonly views: readonly IPrimitivePaneView[];
  private readonly widthCache = new Map<string, number>();
  private offscreen: HTMLCanvasElement | null = null;

  constructor() {
    const bgRenderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        this.paintBackgroundLayers(context, mediaSize.width, mediaSize.height);
      }),
    };
    const fgRenderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        this.paintForeground(context, mediaSize.width);
      }),
    };
    this.views = [
      { renderer: () => bgRenderer, zOrder: () => 'bottom' },
      { renderer: () => fgRenderer, zOrder: () => 'normal' },
    ];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
    this.offscreen = null;
  }

  /** The Fibonacci, auto-trend, and curved band indicators' outputs, styles applied. */
  setModel(sets: readonly (IndicatorOutput | LevelLayerInput)[]): void {
    this.prepared = sets.map((entry, idx) => {
      const id = 'out' in entry ? entry.id : `anon:${idx}`;
      const out = 'out' in entry ? entry.out : entry;
      const rawBands: TrendBand[] = [];
      if (out.band) rawBands.push(out.band);
      if (out.bands) rawBands.push(...out.bands);
      const bands = rawBands.map(prepareBand).filter((b): b is PreparedBand => b !== null);
      return {
        id,
        path: out.path,
        waves: out.waves,
        bands,
        rows: levelRows(out).map(r => ({
          ...r,
          text: `${r.line.label} (${fmtPrice(r.price)})`,
          fillColor: r.line.fill ? withAlpha(r.line.color, r.line.fill) : null,
          dash: DASHES[r.line.dash ?? 'solid'],
          width: r.line.width ?? 1,
        })),
      };
    });
    this.host?.requestUpdate();
  }

  /** Updates paper-trading Entry->SL / Entry->TP background zones composited with indicator fills. */
  setTradeZones(zones: readonly PaperZone[]): void {
    this.tradeZones = zones;
    this.host?.requestUpdate();
  }

  /** Sets top-to-bottom layer order (`order[0]` is top-most, overriding layers below it). */
  setLayerOrder(order: readonly string[]): void {
    this.layerOrder = order;
    this.host?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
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

  private ensureOffscreen(width: number, height: number): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const pw = Math.max(1, Math.round(width * dpr));
    const ph = Math.max(1, Math.round(height * dpr));
    if (!this.offscreen) this.offscreen = document.createElement('canvas');
    if (this.offscreen.width !== pw || this.offscreen.height !== ph) {
      this.offscreen.width = pw;
      this.offscreen.height = ph;
    }
    const offCtx = this.offscreen.getContext('2d');
    if (!offCtx) return null;
    offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    offCtx.clearRect(0, 0, width, height);
    return offCtx;
  }

  /** Returns layer IDs in bottom-to-top paint order (so higher layers paint last and override lower layers). */
  private bottomToTopIds(): string[] {
    const present = new Set<string>(this.prepared.map(p => p.id));
    if (this.tradeZones.length > 0) present.add(PAPER_ZONES_LAYER);
    const ordered: string[] = [];
    const seen = new Set<string>();
    // Reverse `layerOrder` (which is top-to-bottom) to get bottom-to-top paint sequence.
    for (let i = this.layerOrder.length - 1; i >= 0; i--) {
      const id = this.layerOrder[i];
      if (present.has(id) && !seen.has(id)) {
        ordered.push(id);
        seen.add(id);
      }
    }
    // Any unranked layers: paper zones first (bottom), then remaining indicator layers.
    if (present.has(PAPER_ZONES_LAYER) && !seen.has(PAPER_ZONES_LAYER)) {
      ordered.unshift(PAPER_ZONES_LAYER);
      seen.add(PAPER_ZONES_LAYER);
    }
    for (const p of this.prepared) {
      if (!seen.has(p.id)) {
        ordered.push(p.id);
        seen.add(p.id);
      }
    }
    return ordered;
  }

  private paintBackgroundLayers(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this.host) return;
    const hasIndicatorFills = this.prepared.some(p => p.bands.length > 0 || p.rows.some(r => r.fillColor !== null));
    const hasPaperZones = this.tradeZones.length > 0;
    if (!hasIndicatorFills && !hasPaperZones) return;

    const offCtx = this.ensureOffscreen(width, height);
    const targetCtx = offCtx ?? ctx;
    const ts = this.host.chart.timeScale();
    const series = this.host.series;
    const xOf = (i: number) => ts.logicalToCoordinate(i as Logical);
    const visibleRange = ts.getVisibleLogicalRange();
    const byId = new Map(this.prepared.map(p => [p.id, p]));

    for (const layerId of this.bottomToTopIds()) {
      if (layerId === PAPER_ZONES_LAYER) {
        for (const z of this.tradeZones) {
          const y1 = series.priceToCoordinate(z.fromPrice);
          const y2 = series.priceToCoordinate(z.toPrice);
          if (y1 === null || y2 === null) continue;
          const top = Math.min(y1, y2);
          const h = Math.abs(y2 - y1);
          if (h < 1) continue;
          if (offCtx) {
            paintOverrideShape(offCtx, z.color, () => {
              offCtx.beginPath();
              offCtx.rect(0, top, width, h);
            });
          } else {
            targetCtx.fillStyle = z.color;
            targetCtx.fillRect(0, top, width, h);
          }
        }
        continue;
      }

      const out = byId.get(layerId);
      if (!out) continue;

      // 1. Curved or straight shaded bands (e.g. VWAP Bands, Auto Trend Channel).
      for (const b of out.bands) {
        if (b.curved) {
          const fromIdx = Math.max(b.firstIdx, visibleRange ? Math.floor(visibleRange.from) - 2 : b.firstIdx);
          const toIdx = Math.min(b.lastIdx, visibleRange ? Math.ceil(visibleRange.to) + 2 : b.lastIdx);
          if (toIdx <= fromIdx) continue;
          const upperPts: { x: number; y: number }[] = [];
          const lowerPts: { x: number; y: number }[] = [];
          const flushSegment = (): void => {
            if (upperPts.length >= 2) {
              const trace = () => {
                targetCtx.beginPath();
                targetCtx.moveTo(upperPts[0].x, upperPts[0].y);
                for (let k = 1; k < upperPts.length; k++) targetCtx.lineTo(upperPts[k].x, upperPts[k].y);
                for (let k = lowerPts.length - 1; k >= 0; k--) targetCtx.lineTo(lowerPts[k].x, lowerPts[k].y);
                targetCtx.closePath();
              };
              if (offCtx) paintOverrideShape(offCtx, b.fillColor, trace);
              else { targetCtx.fillStyle = b.fillColor; trace(); targetCtx.fill(); }
            }
            upperPts.length = 0;
            lowerPts.length = 0;
          };
          for (let i = fromIdx; i <= toIdx; i++) {
            const u = b.upper[i], l = b.lower[i];
            if (!Number.isFinite(u) || !Number.isFinite(l)) { flushSegment(); continue; }
            const x = xOf(i), yu = series.priceToCoordinate(u), yl = series.priceToCoordinate(l);
            if (x === null || yu === null || yl === null) { flushSegment(); continue; }
            upperPts.push({ x, y: yu });
            lowerPts.push({ x, y: yl });
          }
          flushSegment();
        } else {
          const x1 = xOf(b.firstIdx), x2 = xOf(b.lastIdx);
          const yUp1 = series.priceToCoordinate(b.upper[b.firstIdx]);
          const yUp2 = series.priceToCoordinate(b.upper[b.lastIdx]);
          const yLo1 = series.priceToCoordinate(b.lower[b.firstIdx]);
          const yLo2 = series.priceToCoordinate(b.lower[b.lastIdx]);
          if (x1 !== null && x2 !== null && yUp1 !== null && yUp2 !== null && yLo1 !== null && yLo2 !== null
            && Math.max(x1, x2) >= -2 && Math.min(x1, x2) <= width + 2) {
            const trace = () => {
              targetCtx.beginPath();
              targetCtx.moveTo(x1, yUp1);
              targetCtx.lineTo(x2, yUp2);
              targetCtx.lineTo(x2, yLo2);
              targetCtx.lineTo(x1, yLo1);
              targetCtx.closePath();
            };
            if (offCtx) paintOverrideShape(offCtx, b.fillColor, trace);
            else { targetCtx.fillStyle = b.fillColor; trace(); targetCtx.fill(); }
          }
        }
      }

      // 2. Fibonacci shaded zones between consecutive levels.
      let prevY: number | null = null;
      for (const row of out.rows) {
        const x1 = xOf(row.start), y = series.priceToCoordinate(row.price);
        if (x1 === null || y === null || x1 > width) continue;
        const x = Math.max(0, x1);
        if (row.fillColor && prevY !== null) {
          const rectTop = Math.min(prevY, y);
          const rectH = Math.abs(y - prevY);
          const rectW = width - x;
          if (offCtx) {
            paintOverrideShape(offCtx, row.fillColor, () => {
              offCtx.beginPath();
              offCtx.rect(x, rectTop, rectW, rectH);
            });
          } else {
            targetCtx.fillStyle = row.fillColor;
            targetCtx.fillRect(x, rectTop, rectW, rectH);
          }
        }
        prevY = y;
      }
    }

    if (offCtx && this.offscreen) {
      ctx.drawImage(this.offscreen, 0, 0, width, height);
    }
  }

  private paintForeground(ctx: CanvasRenderingContext2D, width: number): void {
    if (!this.host || this.prepared.length === 0) return;
    const ts = this.host.chart.timeScale(), series = this.host.series;
    const xOf = (i: number) => ts.logicalToCoordinate(i as Logical);
    ctx.font = `11px ${CHART_FONT}`;
    ctx.textBaseline = 'middle';
    // Every indicator's labels share this list, so two Fibonacci indicators never print over each other.
    const placed: { x: number; y: number; w: number }[] = [];
    // The bands' tags ("Downtrend −3.1%", "Range") end at the same last bar, so a second one stacks above the first.
    const bandTags: TagRect[] = [];
    for (const out of this.prepared) {
      for (const b of out.bands) {
        if (!b.curved && b.label) {
          const x1 = xOf(b.firstIdx), x2 = xOf(b.lastIdx);
          const yUp2 = series.priceToCoordinate(b.upper[b.lastIdx]);
          const yLo2 = series.priceToCoordinate(b.lower[b.lastIdx]);
          if (x1 !== null && x2 !== null && yUp2 !== null && yLo2 !== null
            && Math.max(x1, x2) >= -2 && Math.min(x1, x2) <= width + 2) {
            const w = this.measure(ctx, b.label) + 14;
            const tag = placeClear({ x: Math.max(4, Math.min(x2 - w - 4, width - w - 6)), y: Math.min(yUp2, yLo2) - 22, w, h: 18 }, bandTags);
            bandTags.push(tag);
            const lx = tag.x, ly = tag.y + 9;
            ctx.beginPath();
            ctx.roundRect(lx, tag.y, w, 18, 6);
            ctx.fillStyle = `${COLORS.bg}eb`;
            ctx.fill();
            ctx.fillStyle = withAlpha(b.color, 0.1);
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = withAlpha(b.color, 0.5);
            ctx.stroke();
            ctx.fillStyle = b.color;
            ctx.fillText(b.label, lx + 7, ly + 0.5);
          }
        }
        if (b.anchors) {
          ctx.fillStyle = COLORS.bg;
          ctx.strokeStyle = b.color;
          ctx.lineWidth = 1.8;
          for (const a of b.anchors) {
            const ax = xOf(a.idx), ay = series.priceToCoordinate(a.price);
            if (ax === null || ay === null || ax < -10 || ax > width + 10) continue;
            ctx.beginPath();
            ctx.arc(ax, ay, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      if (out.path) {
        ctx.strokeStyle = COLORS.muted;
        ctx.lineWidth = 1;
        ctx.setLineDash(DASHES.dashed);
        ctx.beginPath();
        out.path.forEach((p, i) => {
          const x = xOf(p.idx), y = series.priceToCoordinate(p.price);
          if (x === null || y === null) return;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
      if (out.waves && out.waves.length > 0) {
        for (const w of out.waves) {
          this.paintWaveOverlay(ctx, xOf, series, width, w);
        }
      }
      const labels: { text: string; x: number; y: number; color: string }[] = [];
      for (const row of out.rows) {
        const x1 = xOf(row.start), y = series.priceToCoordinate(row.price);
        if (x1 === null || y === null || x1 > width) continue;
        const x = Math.max(0, x1);
        ctx.strokeStyle = row.line.color;
        ctx.lineWidth = row.width;
        ctx.setLineDash(row.dash);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        const w = this.measure(ctx, row.text);
        const lx = Math.max(4, Math.min(x + 4, width - w - 4)), ly = y - 7;
        if (placed.every(p => Math.abs(p.y - ly) >= LABEL_GAP || lx > p.x + p.w + 6 || p.x > lx + w + 6)) {
          placed.push({ x: lx, y: ly, w });
          labels.push({ text: row.text, x: lx, y: ly, color: row.line.color });
        }
      }
      ctx.setLineDash(DASHES.solid);
      for (const l of labels) {
        haloText(ctx, l.text, l.x, l.y);
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, l.x, l.y);
      }
    }
  }

  private paintWaveOverlay(
    ctx: CanvasRenderingContext2D,
    xOf: (i: number) => number | null,
    series: SeriesAttachedParameter<Time>['series'],
    width: number,
    w: WaveOverlay,
  ): void {
    const coords = w.points.map(p => ({ p, x: xOf(p.idx), y: series.priceToCoordinate(p.price) }));
    ctx.save();
    ctx.globalAlpha = w.alt ? 0.65 : 1;
    ctx.strokeStyle = w.color;
    ctx.lineWidth = w.width;

    // 1. Wave legs: solid for confirmed legs, dashed for an unconfirmed live leg, dotted when invalidated.
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1], b = coords[i];
      if (a.x === null || a.y === null || b.x === null || b.y === null) continue;
      if (Math.max(a.x, b.x) < -20 || Math.min(a.x, b.x) > width + 20) continue;
      const legDash = w.dash === 'dotted' ? DASHES.dotted : (!b.p.confirmed || w.dash === 'dashed') ? DASHES.dashed : DASHES.solid;
      ctx.setLineDash(legDash);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // 2. Forward projection arrow from the last pivot into the Auto-Fibonacci primary target.
    if (w.projection) {
      const x1 = xOf(w.projection.from.idx);
      const y1 = series.priceToCoordinate(w.projection.from.price);
      const x2Raw = xOf(w.projection.toIdx);
      const x2 = x2Raw !== null ? Math.min(x2Raw, width - 14) : (x1 !== null ? Math.min(x1 + 52, width - 14) : null);
      const y2 = series.priceToCoordinate(w.projection.primaryTarget);
      if (x1 !== null && y1 !== null && x2 !== null && y2 !== null && x2 > x1 + 4) {
        ctx.strokeStyle = w.projection.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        // Crisp arrowhead pointing toward the projected Fib target.
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = 7;
        ctx.setLineDash(DASHES.solid);
        ctx.fillStyle = w.projection.color;
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      }
    }

    // 3. Wave vertex badges ('0', '1'..'5', 'A'..'C').
    ctx.setLineDash(DASHES.solid);
    ctx.font = `600 11px ${CHART_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of coords) {
      if (c.x === null || c.y === null || c.x < -12 || c.x > width + 12) continue;
      const by = c.p.side === 'above' ? c.y - 14 : c.y + 14;
      const bw = Math.max(18, ctx.measureText(c.p.label).width + 8);
      const bh = 16;
      ctx.beginPath();
      ctx.roundRect(c.x - bw / 2, by - bh / 2, bw, bh, 4);
      ctx.fillStyle = `${COLORS.bg}e8`;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(w.color, c.p.confirmed ? 0.85 : 0.55);
      ctx.stroke();
      ctx.fillStyle = w.color;
      ctx.fillText(c.p.label, c.x, by + 0.5);
    }
    ctx.restore();
  }
}
