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
