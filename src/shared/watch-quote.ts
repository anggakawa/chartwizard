// A watchlist row's price: the last close, its change on the session before, and the closes of a small sparkline.
import type { Bar } from './types';

/** How many of the newest closes the sparkline draws: about a month of sessions. */
export const SPARK_BARS = 20;

/**
 * `last` is the newest close (today's live bar while it shows, then `live` is true), `change` and `changePct` its move on the
 * bar before (null with one bar), and `spark` the newest `SPARK_BARS` closes, oldest first. The closes are adjusted, so a
 * split does not show as a crash; the newest close is the traded one.
 */
export type WatchQuote = {
  code: string; date: number; last: number; change: number | null; changePct: number | null; live: boolean; spark: number[];
  /** Set when the price is the live stream's, not a stored or delayed one. */
  realtime?: true;
};

/** The quote from a code's newest bars, ascending; null without bars. */
export function watchQuote(code: string, bars: readonly Bar[], live: boolean): WatchQuote | null {
  const last = bars.at(-1);
  if (last === undefined) return null;
  const prev = bars.at(-2);
  const change = prev === undefined ? null : last.c - prev.c;
  const changePct = prev === undefined || change === null || prev.c <= 0 ? null : (change / prev.c) * 100;
  return { code, date: last.t, last: last.c, change, changePct, live, spark: bars.slice(-SPARK_BARS).map(b => b.c) };
}
