// What the intraday timeframe buttons do: locked (opens Settings), off (the provider has no intraday bars), or usable.
import type { Market } from '../../shared/markets';

/** Crypto's intraday charts need only that crypto comes from the exchanges: no Pro, and no intraday bars from the provider. */
export const cryptoIntradayAccess = (cryptoLive: boolean): { locked: boolean; off: boolean; on: boolean } =>
  ({ locked: false, off: !cryptoLive, on: cryptoLive });

/**
 * With the add-on serving intraday (`addonIntraday`) the licence, the provider's capability and the Yahoo data notice do not
 * matter: the bars come through the relay. Otherwise intraday needs Pro, a provider with intraday bars and its accepted notice.
 * Crypto depends on its own source instead. `on` is whether an intraday pane can load.
 */
export function intradayAccess(a: {
  pro: boolean; canIntraday: boolean; noticeAccepted: boolean; addonIntraday: boolean;
  /** The active pane's market; crypto has its own source and gate. */
  market?: Market;
  /** Whether crypto comes from Binance + OKX now. */
  cryptoLive?: boolean;
}): { locked: boolean; off: boolean; on: boolean } {
  if (a.market === 'CC') return cryptoIntradayAccess(a.cryptoLive === true);
  if (a.addonIntraday) return { locked: false, off: false, on: true };
  const locked = !a.pro;
  return { locked, off: !locked && !a.canIntraday, on: a.pro && a.canIntraday && a.noticeAccepted };
}
