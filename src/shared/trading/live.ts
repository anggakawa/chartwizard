// Live-quote planning for v2 books: decides whether the quotes/bars a chart shows would change a book, so callers ask
// the main process only when an actual fill, bracket change or evaluation watermark moves. Pure.
import { laterKey, minuteKey } from '../bar-time';
import { WIB_OFFSET_S } from '../live-feed';
import { marketOf } from '../markets';
import type { EvaluateBarsRequest } from '../paper';
import { evaluateBars, isBarAfter } from './engine';
import type { OhlcBar, TradingBook } from './types';

export type LiveView = {
  code: string;
  /** The bars on screen, live quote included. */
  bars: readonly OhlcBar[];
  /** The last of the bars that were loaded, before the live quote was laid over them; undefined when none were. */
  loadedTo: number | undefined;
  live: { asOf: number; source?: 'provider' | 'realtime' } | null;
};

/**
 * How recent a chart's price is: the time of its last bar or, for a live IDX chart, the minute of its quote. A real-time
 * quote stands until the next one, so its price is as of now (`nowMs`); a provider's delayed quote is as of its own time.
 */
export function seenKey(
  code: string,
  lastBarTime: number,
  live: { asOf: number; source?: 'provider' | 'realtime' } | null,
  nowMs: number,
): number {
  if (live === null || marketOf(code) !== 'IDX') return lastBarTime;
  const asOf = live.source === 'realtime' ? Math.max(live.asOf, Math.floor(nowMs / 1000)) : live.asOf;
  return laterKey(lastBarTime, minuteKey(asOf, WIB_OFFSET_S));
}

/**
 * The bar evaluation the main process should run for `view`, or null while it would change nothing. The last close of the
 * preview book is aligned first so a mere mark-price change never schedules a write; only triggers and watermarks do.
 */
export function planLiveEvaluation(book: TradingBook, view: LiveView, nowMs: number): EvaluateBarsRequest | null {
  const { bars } = view;
  if (bars.length === 0) return null;
  const code = view.code.toUpperCase();
  const hasAny = book.positions.some(p => p.code === code)
    || book.orders.some(o => o.code === code && o.status === 'open');
  if (!hasAny) return null;
  const from = [
    ...book.positions.filter(p => p.code === code).map(p => p.lastEvalBarTime),
    ...book.orders.filter(o => o.code === code && o.status === 'open').map(o => o.lastEvalBarTime),
  ];
  if (from.length === 0) return null;
  const first = bars.findIndex(b => from.some(t => isBarAfter(b.t, t)));
  // The last bar always goes along: its close is the latest price.
  const unseen = (first === -1 ? bars.slice(-1) : bars.slice(first))
    .map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }));
  const last = unseen[unseen.length - 1];
  const seenAt = seenKey(code, last.t, view.live, nowMs);
  const req: EvaluateBarsRequest = {
    code,
    bars: unseen,
    settledBefore: view.loadedTo ?? bars[0].t,
    seenAt,
  };
  const preview: TradingBook = book.lastCloses[code] === last.c
    ? book
    : { ...book, lastCloses: { ...book.lastCloses, [code]: last.c } };
  const { book: next } = evaluateBars(preview, code, unseen, { nowMs, settledBefore: req.settledBefore, seenAt });
  return next === preview ? null : req;
}
