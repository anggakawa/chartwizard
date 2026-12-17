// Checks open paper positions and pending orders against the live quotes of their tickers, whether or not a chart shows them.
// Quotes come from the live store: the Arthara add-on's stream, which is asked to carry these tickers, and the local live feed.
import { laterKey, minuteKey } from '../../shared/bar-time';
import { WIB_OFFSET_S, isSessionQuote, type LiveTickerQuote } from '../../shared/live-feed';
import { marketOf } from '../../shared/markets';
import type { EvaluateBarsRequest } from '../../shared/paper';
import { planLiveEvaluation, type LiveView } from '../../shared/trading/live';
import type { OhlcBar, TradingBook } from '../../shared/trading/types';
import type { PaperEvalResponse } from './service';

export type PaperWatch = {
  /** Reads the portfolio again: after every change of it, and once at start. */
  changed(): void;
  /** Takes the quotes the live store just pushed. */
  quotes(list: readonly LiveTickerQuote[]): void;
  /** The current minute when `code` streamed a quote today, else undefined: a level set now is not triggered by earlier prices. */
  seenAt(code: string): number | undefined;
};

/**
 * A quote as a chart would show it: the session as one day bar, its minutes, then the latest price. The day bar counts only for
 * a position held from an earlier day, as `evaluateBars` takes no day bar of the day an order or bracket was made.
 */
function viewOf(q: LiveTickerQuote): LiveView {
  const p = q.lastPrice;
  const at = (v: number) => (v > 0 ? v : p);
  const day: OhlcBar = { t: q.date, o: at(q.open), h: Math.max(at(q.high), p), l: Math.min(at(q.low), p), c: p };
  const bars: OhlcBar[] = [day, ...q.minutes];
  const last = bars[bars.length - 1];
  const t = laterKey(last.t, minuteKey(q.asOf, WIB_OFFSET_S));
  if (t === last.t) bars[bars.length - 1] = { ...last, h: Math.max(last.h, p), l: Math.min(last.l, p), c: p };
  else bars.push({ t, o: p, h: p, l: p, c: p });
  // Nothing settles: the stream may have missed minutes that a chart's own bars still bring.
  return { code: q.code, bars, loadedTo: undefined, live: { asOf: q.asOf, source: 'realtime' } };
}

export function createPaperWatch(d: {
  /** The active IDR paper book; live quotes here only watch IDX tickers. */
  read: () => TradingBook;
  /** Evaluates against the stored portfolio and stores the result. */
  evaluate: (req: EvaluateBarsRequest) => PaperEvalResponse;
  /** Asks the add-on's stream for these tickers; called only when the list changes. */
  want: (codes: string[]) => void;
  /** Tells the window about fills. */
  push: (r: PaperEvalResponse) => void;
  now: () => number;
  warn: (m: string) => void;
}): PaperWatch {
  /** The stored portfolio as last read, so quotes that change nothing never touch the database. */
  let state: TradingBook | null = null;
  let codes: string[] = [];
  /** The session date of each ticker's latest quote. */
  const quoted = new Map<string, number>();

  function take(next: TradingBook): void {
    state = next;
    const openOrders = next.orders.filter(o => o.status === 'open');
    const found = [...new Set([...next.positions, ...openOrders].map(x => x.code))].filter(c => marketOf(c) === 'IDX').sort();
    if (found.join() === codes.join()) return;
    codes = found;
    d.want(found);
  }

  const guarded = (what: string, run: () => void): void => {
    try {
      run();
    } catch (e) {
      d.warn(`paper trading: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return {
    changed() {
      guarded('reading the portfolio', () => take(d.read()));
    },
    quotes(list) {
      const nowMs = d.now();
      for (const q of list) {
        if (q.lastPrice <= 0 || !isSessionQuote(q, nowMs)) continue;
        quoted.set(q.code, q.date);
        if (state === null || !codes.includes(q.code)) continue;
        const req = planLiveEvaluation(state, viewOf(q), nowMs);
        if (req === null) continue;
        guarded(`checking ${q.code}`, () => {
          const r = d.evaluate(req);
          take(d.read());
          if (r.events.length > 0) d.push(r);
        });
      }
    },
    seenAt(code) {
      const now = minuteKey(Math.floor(d.now() / 1000), WIB_OFFSET_S);
      return quoted.get(code.toUpperCase()) === Math.floor(now / 10000) ? now : undefined;
    },
  };
}
