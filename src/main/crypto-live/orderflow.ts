// The Delta of a crypto chart: who started the trades of each bar, as Binance reports it for its candles. Pure.
import { weekKey } from '../../engine/aggregate';
import type { ChartOrderflow, OfBar } from '../../shared/orderflow';
import type { TakerBar } from '../providers/types';
import type { TakerDays } from './taker-days';

const of = (bars: OfBar[]): ChartOrderflow =>
  ({ state: 'ok', fetching: false, thin: false, arthara: false, crypto: true, bars, levels: [], trades: [], daily: [], minLots: null, cut: false });

/** An intraday chart's, from the sides its bars came with; `flow` is absent when the exchange (OKX) does not give them. */
export const intradayDelta = (flow: readonly TakerBar[] | undefined): ChartOrderflow =>
  (flow === undefined ? { state: 'noCryptoSides', fetching: false } : of([...flow]));

/** A daily or weekly chart's, from the days; the day still forming is left to the live stream. */
export function dayDelta(days: TakerDays, tf: 'D' | 'W', bars: readonly { t: number }[], today: number): ChartOrderflow {
  if (days.state !== 'ok') return { state: days.state === 'none' ? 'noCryptoSides' : 'cryptoFailed', fetching: false };
  const closed = days.days.filter((x) => x.t < today);
  const shown = new Set(bars.map((b) => b.t));
  if (tf === 'D') return of(closed.filter((x) => shown.has(x.t)));
  const weeks = new Map<number, OfBar>();
  // The first week is whole only when the days start on its Monday.
  const firstWhole = closed.length === 0 ? Infinity : closed[0].t === weekKey(closed[0].t) ? weekKey(closed[0].t) : weekKey(closed[0].t) + 1;
  for (const x of closed) {
    const t = weekKey(x.t);
    if (t < firstWhole || !shown.has(t)) continue;
    const w = weeks.get(t) ?? { t, buy: 0, sell: 0 };
    w.buy += x.buy;
    w.sell += x.sell;
    weeks.set(t, w);
  }
  return of([...weeks.values()]);
}
