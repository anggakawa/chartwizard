// A short-lived column in the accent colour over a picked pattern's bars, behind the candles: it marks where the pattern
// is without zooming in on it. It shows at full strength for a second, then fades out.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time,
} from 'lightweight-charts';

/** How long a highlight lasts, fade included. */
export const HIGHLIGHT_MS = 3000;
const HOLD_MS = 1000;
/** The column's fill at full strength, and its edges'. */
const FILL_ALPHA = 0.2;
const EDGE_ALPHA = 0.7;
/** A one-bar pattern on a zoomed-out chart is a few pixels wide: the column is at least this wide. */
const MIN_WIDTH = 14;

/** How strongly the highlight is drawn `elapsed` milliseconds after it started: 1 for a second, then down to 0. */
export function highlightStrength(elapsed: number): number {
  if (elapsed <= HOLD_MS) return 1;
  return Math.max(0, 1 - (elapsed - HOLD_MS) / (HIGHLIGHT_MS - HOLD_MS));
}

export class HighlightPrimitive implements ISeriesPrimitive<Time> {
  private host: SeriesAttachedParameter<Time> | null = null;
  /** The bars to highlight (logical indexes, inclusive) and when the highlight started. */
  private span: { from: number; to: number; started: number } | null = null;
  private color = '#2962ff';
  private frame = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onChange: ((active: boolean) => void) | undefined;
  private readonly onDraw: ((centre: number) => void) | undefined;
  /** The library caches views by array identity, so this array never changes. */
  private readonly views: readonly IPrimitivePaneView[];

  /** `onChange` hears when a highlight starts and when it has faded out; `onDraw` where each frame put the column's centre. */
  constructor(onChange?: (active: boolean) => void, onDraw?: (centre: number) => void) {
    this.onChange = onChange;
    this.onDraw = onDraw;
    const renderer: IPrimitivePaneRenderer = {
      draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.height)),
    };
    this.views = [{ renderer: () => renderer, zOrder: () => 'bottom' }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.clear();
    this.host = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Highlights bars `from` to `to`, starting over if a highlight is still fading. */
  flash(from: number, to: number): void {
    cancelAnimationFrame(this.frame);
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    this.color = accentColor();
    this.span = { from, to, started: performance.now() };
    this.onChange?.(true);
    this.host?.requestUpdate();
    // During HOLD_MS the strength stays 1.0, so avoid spinning 60fps chart repaints until the fade begins.
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.tick();
    }, HOLD_MS);
  }

  /** Ends any highlight at once, e.g. when the chart shows other bars. */
  clear(): void {
    cancelAnimationFrame(this.frame);
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    if (this.span === null) return;
    this.span = null;
    this.onChange?.(false);
    this.host?.requestUpdate();
  }

  private readonly tick = (): void => {
    if (this.span === null) return;
    if (performance.now() - this.span.started >= HIGHLIGHT_MS) {
      this.clear();
      return;
    }
    this.host?.requestUpdate();
    this.frame = requestAnimationFrame(this.tick);
  };

  private paint(ctx: CanvasRenderingContext2D, height: number): void {
    if (!this.host || this.span === null) return;
    const strength = highlightStrength(performance.now() - this.span.started);
    const timeScale = this.host.chart.timeScale();
    // Bar centres from whole logical indexes (5.2.1 answers 0 for a fractional one), widened by half a bar each side.
    const first = timeScale.logicalToCoordinate(this.span.from as Logical);
    const last = timeScale.logicalToCoordinate(this.span.to as Logical);
    const next = timeScale.logicalToCoordinate((this.span.from + 1) as Logical);
    if (strength === 0 || first === null || last === null || next === null) return;
    const half = (next - first) / 2;
    const a = first - half, b = last + half;
    const grow = Math.max(0, MIN_WIDTH - (b - a)) / 2;
    const x = a - grow, w = b - a + 2 * grow;
    ctx.fillStyle = this.color;
    ctx.globalAlpha = FILL_ALPHA * strength;
    ctx.fillRect(x, 0, w, height);
    ctx.globalAlpha = EDGE_ALPHA * strength;
    ctx.fillRect(x, 0, 1, height);
    ctx.fillRect(x + w - 1, 0, 1, height);
    ctx.globalAlpha = 1;
    this.onDraw?.(x + w / 2);
  }
}

/** The theme's accent, read where the page sets it so a theme change applies at once. */
function accentColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2962ff';
}
