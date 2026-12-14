import { expect, it } from 'vitest';
import {
  BACKTEST_HIT_GONE, FOOTER_NOTE, HIT_CHANGED, INTRADAY_LIVE_DELAY, INTRADAY_LIVE_TITLE, INTRADAY_LOCKED_TITLE, INTRADAY_PROVIDER_TITLE, INTRADAY_SCAN_IDX_ONLY_TITLE, INTRADAY_SCAN_LOCKED_TITLE,
  SCAN_ABORTED,
  SCAN_NOTHING, SCAN_SYNC_TITLE,
} from '../../src/renderer/copy';

it('the footer note is the exact disclaimer', () => {
  expect(FOOTER_NOTE).toBe('Personal research tool — not investment advice.');
});

it('the intraday buttons name what they need', () => {
  expect(INTRADAY_LOCKED_TITLE).toBe('Intraday charts need Chartwizard Pro');
  expect(INTRADAY_PROVIDER_TITLE).toBe('Intraday needs the Yahoo Finance provider (Settings → Data provider)');
});

it('the intraday legend says how late its forming bar is', () => {
  expect(INTRADAY_LIVE_DELAY).toBe('about 10 min delay');
  expect(INTRADAY_LIVE_TITLE).toBe("The bar still forming, from Yahoo Finance's delayed quotes");
});

it('the intraday scan says what it needs and why it stopped', () => {
  expect(INTRADAY_SCAN_LOCKED_TITLE).toBe('Intraday scans need Chartwizard Pro');
  expect(INTRADAY_SCAN_IDX_ONLY_TITLE).toBe('Intraday scans cover IDX stocks only');
  expect(SCAN_SYNC_TITLE).toBe('Wait for the sync to finish');
  expect(SCAN_ABORTED).toBe('Yahoo Finance stopped answering after 5 failures in a row. Try again later.');
  expect(SCAN_NOTHING).toBe('The scan could not fetch any stock. Try again later.');
});

it('the chart says when an opened intraday hit changed since the scan', () => {
  expect(HIT_CHANGED).toBe('This pattern changed since the scan. Scan again to refresh the list.');
});

it('the chart says when an opened backtest signal is no longer among its hits', () => {
  expect(BACKTEST_HIT_GONE).toBe('This pattern is no longer on the chart: it changed after the signal day.');
});
