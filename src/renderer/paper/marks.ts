// The price each paper position is marked at. The order panel's P&L and equity use it, and its Close button fills at it.
import { isSessionQuote, type LiveTickerQuote } from '../../shared/live-feed';

/** What a chart pane shows; only the last bar's close is read. */
type PaneView = { code: string; bars: readonly { c: number }[] };

/**
 * A stock's price by code: what a chart on screen shows, else today's live quote, else its latest stored close. The live stream
 * carries every held stock, so one no chart shows is not left at a close that can be days old.
 */
export function paperMarks({ stored, quotes, panes, nowMs }: {
  stored: Readonly<Record<string, number>>;
  /** Quotes of IDX stocks: only those stream, and a US stock can have the same letters. */
  quotes: Readonly<Record<string, LiveTickerQuote>>;
  panes: readonly (PaneView | null | undefined)[];
  nowMs: number;
}): Map<string, number> {
  const marks = new Map(Object.entries(stored));
  for (const q of Object.values(quotes)) {
    if (q.lastPrice > 0 && isSessionQuote(q, nowMs)) marks.set(q.code, q.lastPrice);
  }
  for (const p of panes) {
    const last = p?.bars.at(-1);
    if (p && last) marks.set(p.code, last.c);
  }
  return marks;
}
