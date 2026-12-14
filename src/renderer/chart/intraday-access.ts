// What the intraday timeframe buttons do: locked (opens Settings), off (the provider has no intraday bars), or usable.
/**
 * With the add-on serving intraday (`addonIntraday`) the licence, the provider's capability and the Yahoo data notice do not
 * matter: the bars come through the relay. Otherwise intraday needs Pro, a provider with intraday bars and its accepted notice.
 * `on` is whether an intraday pane can load.
 */
export function intradayAccess(a: { pro: boolean; canIntraday: boolean; noticeAccepted: boolean; addonIntraday: boolean }): { locked: boolean; off: boolean; on: boolean } {
  if (a.addonIntraday) return { locked: false, off: false, on: true };
  const locked = !a.pro;
  return { locked, off: !locked && !a.canIntraday, on: a.pro && a.canIntraday && a.noticeAccepted };
}
