// The words for a chart that has nothing to draw: the active pane's go in the messages bar, the other panes' in the pane itself.
// And what a pane says while the chart it asks for is still on its way.
import { isIntradayTf } from '../../shared/intraday';
import { TF_LABEL } from '../../shared/ipc';
import type { ChartPayload, ChartRequest, ChartTf } from '../../shared/ipc';
import { bareCode, marketOf } from '../../shared/markets';
import type { PaneLoad } from './pane-loader';
import { chartKey, payloadMatches } from './state';

/**
 * Said when a chart has no bars. An intraday chart of a stock comes from Yahoo Finance whatever the market, so it is not told to sync.
 * On D and W, a US or crypto ticker is fetched on open, never by a sync, so it is not told to sync either.
 */
export function noBarsText(code: string, tf: ChartTf, vendor?: ChartPayload['historyVendor']): string {
  // Intraday crypto only ever comes from the exchanges; daily bars come from EODHD when that is the pick.
  if (marketOf(code) === 'CC') return `No bars from ${isIntradayTf(tf) ? 'Binance or OKX' : 'the crypto source in Settings → Data'} for ${bareCode(code)}.`;
  if (isIntradayTf(tf)) return `No intraday bars from ${vendor === 'arthara' ? 'Arthara' : 'Yahoo Finance'} for ${bareCode(code)}.`;
  if (marketOf(code) !== 'IDX') return `No bars from EODHD for ${bareCode(code)}.`;
  return `No bars stored for ${code} yet. Run Sync now, or check the code.`;
}

/**
 * What a pane that is not the active one says in place of its chart: its load error, the payload's own notice (a failed
 * refresh of a US or crypto ticker), or that its ticker has no bars.
 * A failed load clears the payload, so without this the pane would be blank. Null when the pane has a chart to show or is still loading.
 */
export function paneNotice(code: string, payload: ChartPayload | null, error: string | null): string | null {
  if (error !== null) return `${code}: ${error}`;
  if (payload?.notice) return payload.notice;
  if (payload && payload.bars.length === 0) return noBarsText(payload.code, payload.tf, payload.historyVendor);
  return null;
}

/**
 * The pane's load error when it is about the chart the pane asks for (`req`), else null: the error of a chart asked for
 * earlier is not this one's, so it stops showing as soon as another chart is asked for.
 */
export function paneError(req: ChartRequest, load: PaneLoad): string | null {
  return load.error !== null && load.errorKey === chartKey(req) ? load.error : null;
}

/**
 * What a pane says while the chart it asks for is on its way (`Loading BBCA 15m…`), or null once that chart is shown or has
 * failed. An intraday chart is fetched when asked for and can take seconds, and until it arrives the pane still shows the
 * chart before it. A reload of the chart already on screen (the minute refresh, a new day's bar) is silent.
 */
export function loadingText(req: ChartRequest, load: PaneLoad): string | null {
  const arrived = load.loaded !== null ? payloadMatches(req, load.loaded.payload) : paneError(req, load) !== null;
  return arrived ? null : `Loading ${bareCode(req.code)} ${TF_LABEL[req.tf]}…`;
}
