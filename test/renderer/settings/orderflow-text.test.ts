import { describe, expect, it } from 'vitest';
import {
  LIQUID_COUNT_LABEL, addonCollectionText, collectionText, historyText, orderflowEstimateText, orderflowLastRunText, orderflowStoredText,
} from '../../../src/renderer/settings/orderflow-text';
import { statusSegments } from '../../../src/renderer/status-text';
import type { AppStatus } from '../../../src/shared/ipc';
import type { OrderflowSettings } from '../../../src/shared/orderflow';

const daily: OrderflowSettings = { mode: 'daily', liquidCount: 150 };

describe('the order flow wording', () => {
  it('names the choices of stocks', () => {
    expect(LIQUID_COUNT_LABEL[0]).toBe('The watchlist only');
    expect(LIQUID_COUNT_LABEL[150]).toBe('Watchlist and the 150 most traded');
  });

  it('says how large the collection is and what it is made of', () => {
    expect(collectionText({ collection: 182, watchlist: 32 })).toBe('182 stocks: 32 on the watchlist, 150 most traded');
    expect(collectionText({ collection: 1, watchlist: 1 })).toBe('1 stock: 1 on the watchlist, 0 most traded');
    expect(collectionText({ collection: 0, watchlist: 0 })).toBe('No stocks: add some to the watchlist, or collect the most traded.');
  });

  it('says the Arthara add-on collects every active IDX stock', () => {
    expect(addonCollectionText(700)).toBe('Every active IDX stock (700 stocks) is collected at the close.');
    expect(addonCollectionText(1)).toBe('Every active IDX stock (1 stock) is collected at the close.');
    expect(addonCollectionText(0)).toBe('Every active IDX stock is collected at the close.');
  });

  it('says what collecting costs', () => {
    expect(orderflowEstimateText({ settings: daily, monthly: 11466 })).toBe('about 11,466 requests a month (3 a stock a session)');
    expect(orderflowEstimateText({ settings: { ...daily, mode: 'off' }, monthly: 11466 })).toBe('no requests');
  });

  it('says what is left of history, or where it ended', () => {
    expect(historyText({ historyLeft: 11160, historyCost: 33480, floor: null, settings: daily }))
      .toBe('History still to read: 11,160 stock-sessions, about 33,480 requests. It is read newest first, after the daily sessions, and never '
        + 'takes the quota they still need this month.');
    expect(historyText({ historyLeft: 0, historyCost: 0, floor: 20260722, settings: daily })).toBe('History is read back to where Invezgo still serves it (after 2026-07-22).');
    expect(historyText({ historyLeft: 0, historyCost: 0, floor: null, settings: daily })).toBe('No history left to read.');
    expect(historyText({ historyLeft: 0, historyCost: 0, floor: null, settings: { ...daily, mode: 'off' } })).toBe('');
  });

  it('says what is stored', () => {
    expect(orderflowStoredText({ stockSessions: 0, stocks: 0, first: null, through: null })).toBe('Nothing collected yet.');
    expect(orderflowStoredText({ stockSessions: 3780, stocks: 180, first: 20261020, through: 20261119 }))
      .toBe('Stored: 3,780 stock-sessions of 180 stocks, 2026-10-20 to 2026-11-19.');
  });

  it('shows the last run with one full stop', () => {
    expect(orderflowLastRunText(null)).toBe('No run yet.');
    const a = { at: 1, part: 'newest' as const, calls: 540, stored: 180, missing: 0, oldest: 20261119, notReady: null, ended: 'done' as const, message: '180 stocks of 2026-11-19, 540 calls' };
    expect(orderflowLastRunText(a)).toBe('Last run: 180 stocks of 2026-11-19, 540 calls.');
  });

  it('shows a running order-flow run in the status bar, and says when it is history', () => {
    const idle = { running: false, calls: 0, done: 0, total: 0 };
    const base = {
      sync: { running: false, phase: null }, scan: { running: false }, backtest: { running: false, total: 0 }, intradayScan: { running: false },
      arthara: idle, invezgo: idle, live: null,
    } as unknown as AppStatus;
    const run = (orderflow: Partial<AppStatus['orderflow']>): AppStatus =>
      ({ ...base, orderflow: { ...idle, part: null, lastAttempt: null, version: 0, ...orderflow } });
    expect(statusSegments(run({ running: true, part: 'newest', done: 120, total: 180 }))).toContain('Order flow 120/180');
    expect(statusSegments(run({ running: true, part: 'history', done: 300, total: 11160 }))).toContain('Order flow history 300/11160');
    expect(statusSegments(run({ running: true, part: 'newest' }))).toContain('Order flow…');
    expect(statusSegments(run({})).some(s => s.startsWith('Order flow'))).toBe(false);
  });
});
