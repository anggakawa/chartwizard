// Paints the Fibonacci indicators on the price pane: each level from its first bar on to the pane's right edge, the
// bands between levels, a label with the level and its price, and the swing measured as a dashed zigzag. Their levels
// are not line series, so they neither stretch the price scale nor crowd it with labels.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { fmtPrice } from '../format';
import { haloText } from './DrawingsPrimitive';
import type { IndicatorLine, IndicatorOutput, TrendBand } from './indicators';
import { placeClear, type TagRect } from './label-place';
import { CHART_FONT, COLORS } from './theme';

/** A level as drawn: its line, the bar it starts at and its price. */
export type LevelRow = { line: IndicatorLine; start: number; price: number };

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
type PreparedSet = { path: IndicatorOutput['path']; band: PreparedBand | null; rows: PreparedLevel[] };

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

export class LevelsPrimitive implements ISeriesPrimitive<Time> {
  private prepared: PreparedSet[] = [];
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The library caches views by array identity, so this array never changes. */
  private readonly views: readonly IPrimitivePaneView[];
  private readonly widthCache = new Map<string, number>();

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width)),
    };
    this.views = [{ renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  /** The Fibonacci & auto-trend indicators' outputs, styles applied; their bar indexes are the candles' logical indexes. */
  setModel(sets: readonly IndicatorOutput[]): void {
    // Precompute start indexes (avoids O(N) scans per frame), formatted labels, band bounds, and alpha fill strings once on model change.
    this.prepared = sets.map(out => ({
      path: out.path,
      band: prepareBand(out.band),
      rows: levelRows(out).map(r => ({
        ...r,
        text: `${r.line.label} (${fmtPrice(r.price)})`,
        fillColor: r.line.fill ? withAlpha(r.line.color, r.line.fill) : null,
        dash: DASHES[r.line.dash ?? 'solid'],
        width: r.line.width ?? 1,
      })),
    }));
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

  private paint(ctx: CanvasRenderingContext2D, width: number): void {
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
      if (out.band) {
        const b = out.band;
        const x1 = xOf(b.firstIdx), x2 = xOf(b.lastIdx);
        const yUp1 = series.priceToCoordinate(b.upper[b.firstIdx]);
        const yUp2 = series.priceToCoordinate(b.upper[b.lastIdx]);
        const yLo1 = series.priceToCoordinate(b.lower[b.firstIdx]);
        const yLo2 = series.priceToCoordinate(b.lower[b.lastIdx]);
        if (x1 !== null && x2 !== null && yUp1 !== null && yUp2 !== null && yLo1 !== null && yLo2 !== null
          && Math.max(x1, x2) >= -2 && Math.min(x1, x2) <= width + 2) {
          ctx.fillStyle = b.fillColor;
          ctx.beginPath();
          ctx.moveTo(x1, yUp1);
          ctx.lineTo(x2, yUp2);
          ctx.lineTo(x2, yLo2);
          ctx.lineTo(x1, yLo1);
          ctx.closePath();
          ctx.fill();
          if (b.label) {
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
      const labels: { text: string; x: number; y: number; color: string }[] = [];
      let prevY: number | null = null;
      for (const row of out.rows) {
        const x1 = xOf(row.start), y = series.priceToCoordinate(row.price);
        if (x1 === null || y === null || x1 > width) continue;
        const x = Math.max(0, x1);
        if (row.fillColor && prevY !== null) {
          ctx.fillStyle = row.fillColor;
          ctx.fillRect(x, Math.min(prevY, y), width - x, Math.abs(y - prevY));
        }
        ctx.strokeStyle = row.line.color;
        ctx.lineWidth = row.width;
        ctx.setLineDash(row.dash);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        // On the line's left end, just above it, but never past the pane's right edge (a level starting at the last bars);
        // a label that would overlap one already placed is left out.
        const w = this.measure(ctx, row.text);
        const lx = Math.max(4, Math.min(x + 4, width - w - 4)), ly = y - 7;
        if (placed.every(p => Math.abs(p.y - ly) >= LABEL_GAP || lx > p.x + p.w + 6 || p.x > lx + w + 6)) {
          placed.push({ x: lx, y: ly, w });
          labels.push({ text: row.text, x: lx, y: ly, color: row.line.color });
        }
        prevY = y;
      }
      ctx.setLineDash(DASHES.solid);
      for (const l of labels) {
        haloText(ctx, l.text, l.x, l.y);
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, l.x, l.y);
      }
    }
  }
}
