import { expect, it } from 'vitest';
import {
  costDialogParagraphs, EODHD_TOKEN_NOTE, FUNDAMENTALS_SECTORS_NOTE, financialsPlannedText, fundamentalsCostText, fundamentalsStatusText, noKeyText, overBudgetNote, plannedText,
  bytesText, etaText, INTRADAY_STORE_DETAIL, INTRADAY_STORE_LABEL, INTRADAY_STORE_NEEDS_PRO, INTRADAY_STORE_SHORT, INTRADAY_STORE_STOPPED,
  INTRADAY_STORE_UNOPENED, intradayStoreProgressText, intradayStoreSummaryText, monthText,
} from '../../../src/renderer/settings/data-text';

it('words what is planned', () => {
  expect(plannedText({ monthly: 15456, once: 43570 })).toBe('Planned: about 15,456 requests a month, 43,570 still to read once.');
  expect(plannedText({ monthly: 3900, once: 0 })).toBe('Planned: about 3,900 requests a month.');
  expect(plannedText({ monthly: 0, once: 570 })).toBe('Planned: 570 requests still to read once.');
  expect(plannedText({ monthly: 0, once: 0 })).toBe('Nothing planned.');
});

it('adds a note only when over what is left', () => {
  expect(overBudgetNote({ monthly: 1, once: 1 }, 8000)).toBe('');
  expect(overBudgetNote({ monthly: 9000, once: 0 }, 8000))
    .toBe(' That is more than the 8,000 left above the reserve: runs stop at the reserve and go on after the reset.');
  expect(overBudgetNote({ monthly: 9000, once: 0 }, null)).toBe(' The plan was not read yet.');
  expect(overBudgetNote({ monthly: 0, once: 0 }, null)).toBe('');
});

it('words the missing key and the dialog', () => {
  expect(noKeyText('Invezgo')).toBe('Add the Invezgo key under Providers.');
  expect(EODHD_TOKEN_NOTE).toBe('Pick EODHD under Prices to add its token.');
  const priced = costDialogParagraphs({ provider: 'invezgo', after: { monthly: 11466, once: 43000 }, left: 8000, reserve: 2000 }, 'Invezgo');
  expect(priced.join(' ')).toContain('11,466');
  expect(priced.join(' ')).toContain('43,000');
  expect(priced.join(' ')).toContain('8,000');
  expect(priced.join(' ')).toContain('2,000');
  expect(priced.at(-1)).toBe('Runs stop at the reserve and go on after the quota resets.');
  const unpriced = costDialogParagraphs({ provider: 'invezgo', after: null, left: null, reserve: 2000 }, 'Invezgo');
  expect(unpriced[0]).toBe('What this costs is not known until it is saved; it will show in Planned under Invezgo.');
  expect(unpriced.join(' ')).toContain('The plan was not read yet');
});

const attempt = { at: 1_795_000_000, stocks: 281, left: 0, calls: 94, ended: 'done', message: 'fundamentals 281 stocks, 94 calls.' } as const;
const fview = { source: 'arthara', perRefresh: 281, dueCalls: 0, monthly: 602, toReset: 281, stored: 843, lastAttempt: attempt } as const;

it('words the Financials cost, what was read and the Financials line', () => {
  expect(fundamentalsCostText(fview)).toBe('about 602 Financials requests a month');
  expect(fundamentalsStatusText(fview, 843)).toBe('Read for 843 of 843 stocks. Last run: fundamentals 281 stocks, 94 calls.');
  expect(fundamentalsStatusText({ ...fview, stored: 0, lastAttempt: null }, 843)).toBe('Nothing read yet.');
  expect(fundamentalsStatusText({ ...fview, stored: 0 }, 843)).toBe('Nothing read yet. Last run: fundamentals 281 stocks, 94 calls.');
  expect(financialsPlannedText({ monthly: 602, once: 281 }, { financials: { limit: 1000, remaining: 792 } }))
    .toBe('Financials 792 of 1,000 left · planned about 602 a month');
  expect(financialsPlannedText({ monthly: 602, once: 0 }, { financials: { limit: 1000, remaining: 600 } }, { need: 562, left: 500 }))
    .toBe('Financials 600 of 1,000 left · planned about 602 a month. Until the reset that needs 562, more than the 500 left above the'
      + ' reserve: runs stop at the reserve and go on after the reset.');
  expect(FUNDAMENTALS_SECTORS_NOTE).toBe(
    "Sectors come from Arthara's IDX-IC classification, which is read with the fundamentals when it is missing or a week old (about 2"
    + " Market requests); until it is read the price provider's sectors are kept.",
  );
});

it('words the intraday store setting and its summary', () => {
  expect(INTRADAY_STORE_LABEL).toBe('Store intraday history');
  expect(INTRADAY_STORE_SHORT).toBe('5m and 1h bars of liquid stocks, kept on this PC.');
  expect(INTRADAY_STORE_DETAIL).toBe('Tops them up after each sync. With the Arthara add-on the first fill takes everything Arthara holds (about 16 months of 5m and 13 years of 1h); a sync pauses it and it carries on afterwards.');
  expect(INTRADAY_STORE_NEEDS_PRO).toBe('Needs Pro Research');
  expect(INTRADAY_STORE_UNOPENED).toBe('The intraday store could not be opened; see the log.');
  expect(INTRADAY_STORE_STOPPED('HTTP 403')).toBe('Last fill stopped: HTTP 403');
  expect(bytesText(512 * 1024)).toBe('512 KB');
  expect(bytesText(1536 * 1024)).toBe('1.5 MB');
  expect(bytesText(2.5 * 1024 ** 3)).toBe('2.5 GB');
  expect(monthText(20250908)).toBe('Sep 2025');
  expect(monthText(20140102)).toBe('Jan 2014');
  expect(intradayStoreSummaryText({ stocks: 148, firstDays: { '5m': 20250908, '1h': 20140102 }, bytes: 1536 * 1024, source: 'arthara' }))
    .toBe('148 stocks · 5m from Sep 2025 · 1h from Jan 2014 · 1.5 MB · Arthara');
  expect(intradayStoreSummaryText({ stocks: 5, firstDays: { '5m': 20250102, '1h': null }, bytes: 1024, source: null }))
    .toBe('5 stocks · 5m from Jan 2025 · 1 KB · Yahoo Finance');
  expect(intradayStoreSummaryText({ stocks: 0, firstDays: { '5m': null, '1h': null }, bytes: 0, source: null })).toBe('');
  expect(intradayStoreProgressText(180, 296, '~4 min left')).toBe('180 / 296 · ~4 min left');
  expect(intradayStoreProgressText(180, 296, '')).toBe('180 / 296');
});

it('estimates the time left from the progress so far', () => {
  expect(etaText(2, 12, 0, 30_000)).toBe('');
  expect(etaText(3, 12, 0, 9_999)).toBe('');
  expect(etaText(3, 12, 0, 30_000)).toBe('~2 min left');
  expect(etaText(3, 6, 0, 30_000)).toBe('<1 min left');
  expect(etaText(3, 753, 0, 30_000)).toBe('~2 h 5 min left');
});

it('words the fundamentals dialog as the Financials budget', () => {
  const ask = { provider: 'arthara', after: { monthly: 602, once: 281 }, left: 900, reserve: 100, quota: 'financials' } as const;
  const text = costDialogParagraphs(ask, 'Arthara').join(' ');
  for (const part of ['Financials', '900', '100', 'about 602 requests a month', '281 more at the next sync']) expect(text).toContain(part);
  expect(costDialogParagraphs({ ...ask, after: { monthly: 602, once: 0 } }, 'Arthara')[0])
    .toBe("Arthara's Financials quota is asked for about 602 requests a month.");
  const unread = costDialogParagraphs({ ...ask, left: null }, 'Arthara').join(' ');
  expect(unread).toContain('Financials');
  expect(unread).toContain('not read yet');
  expect(unread).toContain('100');
});
