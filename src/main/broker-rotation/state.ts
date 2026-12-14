// A stock's price state at one session, from its daily bars: what the broker rotation sets a broker's trading against.
import { rsi } from '../../engine';
import type { StockState } from '../../shared/broker-rotation';

export type StateBar = { date: number; close: number; adjClose: number; volume: number };

/** The bars a state reads: the 52-week window plus the 20 sessions behind its oldest return. */
export const STATE_BARS = 275;
const WEEKS_52 = 252;
/** The 52-week position needs at least this much history. */
const MIN_52 = 120;
const VOLUME_SESSIONS = 20;

const last = (xs: number[]): number | null => {
  const v = xs[xs.length - 1];
  return v === undefined || Number.isNaN(v) ? null : v;
};

/** Trailing mean of the last `n` finite values, or null when fewer than `n` elements exist. */
function lastAvg(a: readonly number[], n: number): number | null {
  if (a.length < n) return null;
  let sum = 0;
  for (let i = a.length - n; i < a.length; i++) sum += a[i];
  return Number.isNaN(sum) ? null : sum / n;
}

/**
 * The state at `asOf`. `bars` are oldest first and may run past `asOf`; `timing` are the sessions the daily returns are
 * given for (0 where the stock has no bar or no bar before it). Null when the stock has no bar on `asOf`. Returns and
 * averages use the adjusted close; `close` and `ma20` are traded prices.
 */
export function priceState(bars: readonly StateBar[], asOf: number, timing: readonly number[]): StockState | null {
  const upTo = bars.filter(b => b.date <= asOf);
  const i = upTo.length - 1;
  if (i < 0 || upTo[i].date !== asOf) return null;
  const adj = upTo.map(b => b.adjClose);
  const ret = (k: number): number | null => (i >= k && adj[i - k] > 0 ? adj[i] / adj[i - k] - 1 : null);
  const ma20 = lastAvg(adj, 20);
  const ma50 = lastAvg(adj, 50);
  const ma200 = lastAvg(adj, 200);
  const vsOf = (ma: number | null): number | null => (ma !== null && ma > 0 ? adj[i] / ma - 1 : null);
  const volRatio = (at: number): number | null => {
    if (at < VOLUME_SESSIONS) return null;
    let sum = 0;
    for (let j = at - VOLUME_SESSIONS; j < at; j++) sum += upTo[j].volume;
    return sum > 0 ? upTo[at].volume / (sum / VOLUME_SESSIONS) : null;
  };
  const winStart = Math.max(0, adj.length - WEEKS_52);
  let hi = -Infinity, lo = Infinity;
  for (let j = winStart; j < adj.length; j++) {
    if (adj[j] > hi) hi = adj[j];
    if (adj[j] < lo) lo = adj[j];
  }
  const at = new Map(upTo.map((b, j) => [b.date, j]));
  return {
    close: upTo[i].close,
    r1: ret(1), r5: ret(5), r20: ret(20),
    rsi14: last(rsi(adj, 14)),
    pos52: adj.length - winStart >= MIN_52 && hi > lo ? (adj[i] - lo) / (hi - lo) : null,
    volRatio: volRatio(i), volRatioPrev: volRatio(i - 1),
    vs20: vsOf(ma20), vs50: vsOf(ma50), vs200: vsOf(ma200),
    ma20: ma20 !== null && adj[i] > 0 ? ma20 * (upTo[i].close / adj[i]) : null,
    returns: timing.map(d => {
      const j = at.get(d);
      return j !== undefined && j > 0 && adj[j - 1] > 0 ? adj[j] / adj[j - 1] - 1 : 0;
    }),
  };
}
