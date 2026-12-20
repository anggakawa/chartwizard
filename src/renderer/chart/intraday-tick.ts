// When an intraday chart refreshes itself: a tick each minute while the pane is visible inside the IDX session, and once
// when the session closes. Pure: no DOM, no lightweight-charts.
import { isIntradayTf } from '../../shared/intraday';
import type { ChartTf } from '../../shared/ipc';

/**
 * Whether a refresh is due at a check, given whether the session was open at the previous check and is open now: while it is
 * open, when the window is visible; once as it closes, visible or not, so even a hidden window comes back showing final bars.
 */
export const tickDue = (wasOpen: boolean, isOpen: boolean, visible: boolean): boolean => (isOpen ? visible : wasOpen);

/**
 * The part of a pane's data version the refresh tick adds: only an intraday pane whose intraday can load follows the tick,
 * and switching between the provider and the Arthara add-on moves the version too so cached bars are never mixed.
 */
export const refreshVersion = (tf: ChartTf, tick: number, enabled: boolean, source: 'provider' | 'addon' = 'provider'): string =>
  (enabled && isIntradayTf(tf) ? `|${tick}${source === 'addon' ? '|addon' : ''}` : '');

/**
 * The part of a crypto pane's data version: an intraday pane follows the crypto tick each visible minute, and D and W follow
 * the UTC day so a daily chart reloads at 00:00 UTC. Empty while crypto does not come from the exchanges, so turning crypto
 * live on or off reloads its panes.
 */
export const cryptoVersion = (tf: ChartTf, tick: number, on: boolean, utcDay: number): string =>
  (!on ? '' : isIntradayTf(tf) ? `|${tick}` : `|${utcDay}`);
