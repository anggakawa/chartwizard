// Tests for the Scanner tab's intraday timeframes before Pro Research is installed: the install's progress sits by them.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppStatus } from '../../../src/shared/ipc';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { ScannerTab } = await import('../../../src/renderer/scanner/ScannerTab');

const IDLE: AppStatus = { provider: 'eodhd', noticeAccepted: true, latestDate: 20261009, live: null, callsToday: 301, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: null, banner: null, addonIntraday: false, addonServes: false, engineVersion: '1.0.0',
  license: { state: 'none', paidUntil: null },
  update: { auto: true, current: '0.3.0', state: { kind: 'idle' } },
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 } };

const render = (install?: AppStatus['proResearchInstall']): string => renderToStaticMarkup(createElement(ScannerTab, {
  status: { ...IDLE, proResearch: false, ...(install === undefined ? {} : { proResearchInstall: install }) },
  active: true, onOpen: () => {}, onUnlock: () => {}, multiMarket: false, summary: null,
}));
const statusLine = (html: string): string => /<(?:span|div)[^>]*data-testid="pro-research-install"[^>]*>/.exec(html)?.[0] ?? '';

it('installing: says so beside the intraday timeframes', () => {
  const html = render({ state: 'installing' });
  expect(statusLine(html)).toContain('role="status"');
  expect(html).toContain('Installing Pro Research…');
  // Both intraday timeframes are still there, locked.
  expect(html).toContain('>1h<');
  expect(html).toContain('>4h<');
});

it('failed: shows the failure the status carries', () => {
  const message = 'Pro Research could not be installed: The add-on registry is unavailable (503). It will try again.';
  const html = render({ state: 'failed', message });
  expect(statusLine(html)).toContain('role="status"');
  expect(html).toContain(message);
});

it('offline: says the download waits for a connection', () => {
  const html = render({ state: 'offline' });
  expect(statusLine(html)).toContain('role="status"');
  expect(html).toContain('Pro Research downloads when you are online.');
});

it('idle or absent: no install line', () => {
  for (const install of [undefined, { state: 'idle' as const }]) {
    expect(render(install)).not.toContain('data-testid="pro-research-install"');
  }
});
