export const FOOTER_NOTE = 'Personal research tool — not investment advice.';
/** The title of an intraday timeframe button without a Pro licence, and with a provider that has no intraday bars. */
export const INTRADAY_LOCKED_TITLE = 'Intraday charts need Chartwizard Pro';
export const INTRADAY_PROVIDER_TITLE = 'Intraday needs the Yahoo Finance provider (Settings → Data provider)';
/** The end of the legend's "Live 11:59 WIB · …" label on an intraday chart, and its title. */
export const INTRADAY_LIVE_DELAY = 'about 10 min delay';
export const INTRADAY_LIVE_TITLE = "The bar still forming, from Yahoo Finance's delayed quotes";
/** The title of the Scanner tab's intraday scan button without a Pro licence, and while the daily sync still runs. */
export const INTRADAY_SCAN_LOCKED_TITLE = 'Intraday scans need Chartwizard Pro';
/** The title of the Scanner tab's intraday timeframe buttons on the US or crypto market. */
export const INTRADAY_SCAN_IDX_ONLY_TITLE = 'Intraday scans cover IDX stocks only';
export const SCAN_SYNC_TITLE = 'Wait for the sync to finish';
/** The title of the Scanner tab's scan button while a scan of the other intraday timeframe runs (the main process's refusal). */
export const SCAN_RUNNING_TITLE = 'A scan is already running.';
/** What the Scanner tab says when a scan gave up after five Yahoo Finance failures in a row. */
export const SCAN_ABORTED = 'Yahoo Finance stopped answering after 5 failures in a row. Try again later.';
/** What the Scanner tab says when a scan ended without fetching a single stock. */
export const SCAN_NOTHING = 'The scan could not fetch any stock. Try again later.';
/** What the chart says when the intraday Scanner hit it opened is no longer among its own hits. */
export const HIT_CHANGED = 'This pattern changed since the scan. Scan again to refresh the list.';
/** What a daily or weekly chart says when the backtest signal it opened is no longer among its own hits. */
export const BACKTEST_HIT_GONE = 'This pattern is no longer on the chart: it changed after the signal day.';
