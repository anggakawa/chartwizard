// Tests for the Backtest tab before Pro Research is installed: the install's progress replaces the upgrade panel.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppStatus } from '../../../src/shared/ipc';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { BacktestTab } = await import('../../../src/renderer/backtest/BacktestTab');

const IDLE: AppStatus = { provider: 'eodhd', noticeAccepted: true, latestDate: 20261009, live: null, callsToday: 301, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: null, banner: null, addonIntraday: false, addonServes: false, engineVersion: '1.0.0',
  license: { state: 'none', paidUntil: null },
  update: { auto: true, current: '0.3.0', state: { kind: 'idle' } },
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 } };

const render = (install?: AppStatus['proResearchInstall'], proResearch = false): string => renderToStaticMarkup(createElement(BacktestTab, {
  status: { ...IDLE, proResearch, ...(install === undefined ? {} : { proResearchInstall: install }) },
  active: true, onOpen: () => {},
}));
const panel = (html: string): string => /<div[^>]*data-testid="pro-research-install"[^>]*>/.exec(html)?.[0] ?? '';

it('installing: says so instead of the upgrade panel', () => {
  const html = render({ state: 'installing' });
  expect(panel(html)).toContain('role="status"');
  expect(html).toContain('Installing Pro Research…');
  expect(html).not.toContain('data-testid="locked-panel"');
});

it('failed: shows the failure the status carries', () => {
  const message = 'Pro Research could not be installed: Add-on catalog has expired. It will try again.';
  const html = render({ state: 'failed', message });
  expect(panel(html)).toContain('role="status"');
  expect(html).toContain(message);
  expect(html).not.toContain('data-testid="locked-panel"');
});

it('offline: says the download waits for a connection', () => {
  const html = render({ state: 'offline' });
  expect(panel(html)).toContain('role="status"');
  expect(html).toContain('Pro Research downloads when you are online.');
  expect(html).not.toContain('data-testid="locked-panel"');
});

it('idle or absent: the existing upgrade panel', () => {
  for (const install of [undefined, { state: 'idle' as const }]) {
    const html = render(install);
    expect(html).toContain('data-testid="locked-panel"');
    expect(html).not.toContain('data-testid="pro-research-install"');
  }
});

it('an installed add-on keeps the tab while an update installs', () => {
  const html = render({ state: 'installing' }, true);
  expect(html).not.toContain('data-testid="pro-research-install"');
  expect(html).toContain('data-testid="backtest-coverage"');
});
