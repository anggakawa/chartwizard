// Clear lines' tags (`MA 20`, `EMA 200`) as labels on the price axis, at each moving average's last value, in its colour.
// On the axis they stay off the candles. Where labels would crowd (fast averages bunch at the last price), the slower average
// keeps its label and the rest become a short tick in their colour, so the last price's label and the zones behind stay
// readable; the spotlit line always gets its label. Attached to the candles' series, whose price scale the averages share.
import type { IPrimitivePaneRenderer, ISeriesPrimitive, ISeriesPrimitiveAxisView, IPrimitivePaneView, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { lastFinite, withAlpha, type MaTag } from './clear-lines';

/** A plain period (`20`) names a moving average on the axis (`MA 20`), so the label is not read as a price; `EMA 20` stays. */
export const axisTagText = (text: string): string => (/^\d+$/.test(text) ? `MA ${text}` : text);

/** The text colour that reads on a label of `hex`: dark on a light colour, white on a dark one (YIQ brightness). */
export function textOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  const yiq = ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114;
  return yiq >= 150 ? '#131722' : '#ffffff';
}

const NO_PANE_VIEWS: readonly IPrimitivePaneView[] = [];
/** The height of an axis label in pixels: two labels whose values are nearer than this would overlap. */
export const TAG_H = 18;
/** The tick a crowded tag leaves on the axis, in pixels. */
const TICK_W = 5, TICK_H = 2;

/**
 * Which tags keep their label, by index: the spotlit one (`spot`, -1 for none) first, then the slowest first, each unless it
 * would overlap the last price's label (at `lastY`) or one kept before it. A tag with no value (null) keeps none.
 */
export function fullTags(ys: readonly (number | null)[], periods: readonly number[], lastY: number | null, spot: number): boolean[] {
  const taken = lastY === null ? [] : [lastY];
  const full = ys.map(() => false);
  const order = ys.flatMap((y, i) => (y === null ? [] : [i])).sort((a, b) => (a === spot ? -1 : b === spot ? 1 : periods[b] - periods[a]));
  for (const i of order) {
    const y = ys[i] as number;
    if (i !== spot && taken.some(t => Math.abs(t - y) < TAG_H)) continue;
    full[i] = true;
    taken.push(y);
  }
  return full;
}

export class MaTagsPrimitive implements ISeriesPrimitive<Time> {
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The labels; a new array when the tags change, since the library rebuilds an axis view list only for a new array. */
  private views: readonly ISeriesPrimitiveAxisView[] = [];
  private tags: readonly MaTag[] = [];
  private spot: string | null = null;
  /** Which tags have their label this frame, by index; the rest are ticks. Recomputed whenever the view moves. */
  private full: boolean[] = [];
  private readonly tickViews: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context }) => {
        if (this.spot === null) return;
        this.tags.forEach((tag, i) => {
          const y = this.yOf(tag);
          if (y === null || this.full[i] || tag.key !== this.spot) return;
          context.fillStyle = tag.color;
          context.fillRect(0, y - TICK_H / 2, TICK_W, TICK_H);
        });
      }),
    };
    // Over the labels: a tick at a labelled price shows as a notch at the label's edge, so the line is not lost under it.
    this.tickViews = [{ renderer: () => renderer, zOrder: () => 'top' }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  /** The tags, and the spotlit line's key: axis tags show only for the hovered or pinned line, keeping the Y-axis clean. */
  setModel(tags: readonly MaTag[], spot: string | null): void {
    this.tags = tags;
    this.spot = spot;
    this.views = tags.map((tag, k) => {
      const y = (): number | null => this.yOf(tag);
      return {
        coordinate: () => y() ?? -1,
        visible: () => y() !== null && this.spot !== null && tag.key === this.spot && this.full[k] !== false,
        text: () => axisTagText(tag.text),
        textColor: () => textOn(tag.color),
        backColor: () => tag.color,
      };
    });
    this.relayout();
    this.host?.requestUpdate();
  }

  /** The library calls this when the view moves: which labels fit depends on where the lines and the last price are. */
  updateAllViews(): void {
    this.relayout();
  }

  private yOf(tag: MaTag): number | null {
    const i = lastFinite(tag.values);
    return i < 0 ? null : this.host?.series.priceToCoordinate(tag.values[i]) ?? null;
  }

  private relayout(): void {
    const series = this.host?.series;
    const last = series?.lastValueData(false);
    const lastY = last && !last.noData ? series?.priceToCoordinate(last.price) ?? null : null;
    this.full = fullTags(this.tags.map(t => this.yOf(t)), this.tags.map(t => t.period), lastY, this.tags.findIndex(t => t.key === this.spot));
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.views;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.tickViews;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return NO_PANE_VIEWS;
  }
}
