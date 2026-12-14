// Tests for the wording of Settings → Arthara.
import { expect, it } from 'vitest';
import type { ArtharaAccount, ArtharaAttempt } from '../../../src/shared/arthara';
import {
  FLOW_MODE_NOTE, HISTORY_LABEL, LIQUID_LABEL, MODE_LABEL, accountText, classificationText, coverageText, estimateText, flowCoverageText, lastRunText,
  liquidText,
} from '../../../src/renderer/settings/arthara-text';

const q = { limit: 1000, remaining: 900 };
const a: ArtharaAccount = {
  plan: 'Investor (1 month)', batchMax: 3, historyYears: 3, market: { limit: 7500, remaining: 7412 }, financials: q, macro: q,
  resetsAt: '2026-12-16T08:58:32Z',
};
const attempt = (o: Partial<ArtharaAttempt> = {}): ArtharaAttempt =>
  ({ at: 1, asOf: 20261113, calls: 402, brokers: 359, flow: 0, historyLeft: 0, ended: 'done', message: 'brokers 359 stocks, 402 calls', ...o });

it('labels every mode and history', () => {
  expect(MODE_LABEL).toEqual({ off: 'Off', open: 'Open stock only', weekly: 'Weekly', liquidDaily: 'Liquid daily, rest weekly', daily: 'Daily' });
  expect(HISTORY_LABEL).toEqual({ 60: '60 sessions', 250: '1 year', 750: '3 years' });
});

it('says under the flow mode that Liquid daily keeps the foreign columns current for the liquid stocks only', () => {
  expect(FLOW_MODE_NOTE).toBe("Daily keeps the Screener's foreign columns current without idx.co.id; Liquid daily does so for liquid stocks"
    + ' only. Weekly fills history and corrects estimates: keep the idx.co.id switch on for the days in between.');
});

it('labels the liquid thresholds', () => {
  expect(LIQUID_LABEL).toEqual({ 5e8: 'Rp 500M a day', 1e9: 'Rp 1B a day', 5e9: 'Rp 5B a day' });
});

it('words the estimate', () => {
  expect(estimateText(3217)).toBe('about 3,217 calls a month');
  expect(estimateText(0)).toBe('no calls in a sync');
});

it('words the account, with the reset in WIB', () => {
  expect(accountText(a)).toBe('Investor (1 month) · Market 7,412 of 7,500 left · resets 16 Dec');
  expect(accountText({ ...a, resetsAt: '2026-12-16T18:00:00Z' })).toContain('resets 17 Dec');
  expect(accountText(null)).toBe('Plan not read yet.');
});

it('words the liquid count', () => {
  expect(liquidText(359, 843)).toBe('359 of 843 stocks');
});

it('words the coverage', () => {
  expect(coverageText({ stocks: 843, current: 359, through: 20261113, historyLeft: 212 })).toBe('Brokers: 843 stocks, 359 through 2026-11-13. History: 212 stocks to go.');
  expect(coverageText({ stocks: 843, current: 843, through: 20261113, historyLeft: 0 })).toBe('Brokers: 843 stocks, 843 through 2026-11-13.');
  expect(coverageText({ stocks: 0, current: 0, through: null, historyLeft: 0 })).toBe('Nothing collected yet.');
});

it('shows when the IDX-IC classification was refreshed', () => {
  expect(classificationText(20261116)).toBe('Sectors: IDX-IC, refreshed 2026-11-16.');
  expect(classificationText(null)).toBe('Sectors: IDX-IC not read yet; it is read on the next run.');
});

it('words the last run', () => {
  expect(lastRunText(attempt())).toBe('Last run: brokers 359 stocks, 402 calls.');
  expect(lastRunText(attempt({ message: 'stopped at the reserve, 128 stocks still behind.' }))).toBe('Last run: stopped at the reserve, 128 stocks still behind.');
  expect(lastRunText(null)).toBe('No run yet.');
});

it('words the flow coverage', () => {
  expect(flowCoverageText({ stocks: 843, current: 359, through: 20261113 })).toBe('Flow: 843 stocks, 359 through 2026-11-13.');
  expect(flowCoverageText({ stocks: 0, current: 0, through: null })).toBe('');
});
