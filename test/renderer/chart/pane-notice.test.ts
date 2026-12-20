import { expect, it } from 'vitest';
import type { ChartPayload, ChartRequest, ChartTf } from '../../../src/shared/ipc';
import type { PaneLoad } from '../../../src/renderer/chart/pane-loader';
import { loadingText, noBarsText, paneError, paneNotice } from '../../../src/renderer/chart/pane-notice';

const payload = (code: string, bars: number): ChartPayload => ({ code, bars: Array.from({ length: bars }, () => ({})) } as unknown as ChartPayload);

it('says a failed load with the pane\'s code', () => {
  expect(paneNotice('BBCA', null, 'database is locked')).toBe('BBCA: database is locked');
});

it('says a ticker with no stored bars, in the words the messages bar uses', () => {
  expect(paneNotice('BBCA', payload('BBCA', 0), null)).toBe(noBarsText('BBCA', 'D'));
  expect(noBarsText('BBCA', 'D')).toBe('No bars stored for BBCA yet. Run Sync now, or check the code.');
});

it('a US ticker without bars names EODHD and its bare code, since a sync never fetches it', () => {
  expect(noBarsText('AAPL.US', 'D')).toBe('No bars from EODHD for AAPL.');
  expect(noBarsText('AAPL.US', '15m')).toBe('No intraday bars from Yahoo Finance for AAPL.');
});

it('a crypto pair without bars names Binance and OKX on every timeframe', () => {
  expect(noBarsText('BTC-USD.CC', 'D')).toBe('No bars from the crypto source in Settings → Data for BTC-USD.');
  expect(noBarsText('BTC-USD.CC', 'W')).toBe('No bars from the crypto source in Settings → Data for BTC-USD.');
  expect(noBarsText('BTC-USD.CC', '5m')).toBe('No bars from Binance or OKX for BTC-USD.');
  expect(noBarsText('BTC-USD.CC', '15m', 'arthara')).toBe('No bars from Binance or OKX for BTC-USD.');
  expect(paneNotice('BTC-USD.CC', payload('BTC-USD.CC', 0), null)).toBe('No bars from the crypto source in Settings → Data for BTC-USD.');
});

it('says nothing for a chart with bars, or one still loading', () => {
  expect(paneNotice('BBCA', payload('BBCA', 3), null)).toBeNull();
  expect(paneNotice('BBCA', null, null)).toBeNull();
});

it('a pane with a notice shows it instead of the no-bars text', () => {
  const noticed = { ...payload('AAPL.US', 0), notice: 'Could not refresh AAPL: x' } as ChartPayload;
  expect(paneNotice('AAPL.US', noticed, null)).toBe('Could not refresh AAPL: x');
});

it('says an intraday chart has no bars without telling the user to sync', () => {
  expect(noBarsText('BBCA', '15m')).toBe('No intraday bars from Yahoo Finance for BBCA.');
  expect(noBarsText('BBCA', '15m', 'arthara')).toBe('No intraday bars from Arthara for BBCA.');
  expect(paneNotice('BBCA', { ...payload('BBCA', 0), tf: '15m', historyVendor: 'arthara' }, null)).toBe('No intraday bars from Arthara for BBCA.');
  expect(noBarsText('BBCA', 'D')).toBe('No bars stored for BBCA yet. Run Sync now, or check the code.');
});

const req = (code: string, tf: ChartTf = 'D'): ChartRequest => ({ code, tf, adjusted: true });
/** A pane showing the adjusted chart of `code` on `tf`. */
const shown = (code: string, tf: ChartTf = 'D'): PaneLoad =>
  ({ loaded: { payload: { code, tf, adjusted: true, bars: [{}] } as unknown as ChartPayload, load: 1 }, error: null, errorKey: null });

it('says which chart is on its way until it is the one shown', () => {
  expect(loadingText(req('BBCA', '15m'), { loaded: null, error: null, errorKey: null })).toBe('Loading BBCA 15m…');
  expect(loadingText(req('BBCA', '15m'), shown('BBCA', 'D'))).toBe('Loading BBCA 15m…');
  expect(loadingText(req('AAPL.US'), shown('BBCA'))).toBe('Loading AAPL 1D…');
  expect(loadingText({ code: 'BBCA', tf: 'D', adjusted: false }, shown('BBCA'))).toBe('Loading BBCA 1D…');   // the other price basis
  // A reload of the chart on screen (the minute refresh, a new day's bar) is silent.
  expect(loadingText(req('BBCA', '15m'), shown('BBCA', '15m'))).toBeNull();
});

it('a failed chart is not loading and shows its error; another chart asked for after it is loading, without that error', () => {
  const failed: PaneLoad = { loaded: null, error: 'boom', errorKey: 'BBCA:15m:adj' };
  expect(loadingText(req('BBCA', '15m'), failed)).toBeNull();
  expect(paneError(req('BBCA', '15m'), failed)).toBe('boom');
  expect(loadingText(req('BBCA', '1h'), failed)).toBe('Loading BBCA 1h…');
  expect(paneError(req('BBCA', '1h'), failed)).toBeNull();
  expect(paneError(req('BBCA'), shown('BBCA'))).toBeNull();
});
