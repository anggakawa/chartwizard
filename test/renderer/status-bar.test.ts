import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppStatus } from '../../src/shared/ipc';
import type { UpdateState } from '../../src/shared/update';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../src/renderer/api', () => ({ api: {} }));
const { StatusBar } = await import('../../src/renderer/StatusBar');
const { installOutcomeText } = await import('../../src/renderer/RestartButton');
const { tabStatusKey } = await import('../../src/renderer/App');

const IDLE: AppStatus = { provider: 'eodhd', noticeAccepted: true, latestDate: 20261009, live: null, callsToday: 301, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: null, banner: null, addonIntraday: false, addonServes: false, engineVersion: '1.0.0',
  license: { state: 'active', paidUntil: null },
  update: { auto: true, current: '0.3.0', state: { kind: 'idle' } },
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 } };
const render = (status: AppStatus | null) => renderToStaticMarkup(createElement(StatusBar, { status }));
const count = (html: string, text: string) => html.split(text).length - 1;

it('shows the progress segments, an enabled Sync now button and the footer note once', () => {
  const html = render(IDLE);
  expect(html).toContain('Data through 2026-10-09 · API calls today: 301');
  expect(html).toMatch(/<button type="button">Sync now<\/button>/);
  expect(count(html, 'data-testid="footer-note"')).toBe(1);
  expect(html).toContain('>Personal research tool — not investment advice.</span>');
});

it('disables Sync now while a sync runs', () => {
  const html = render({ ...IDLE, sync: { running: true, phase: 'daily', done: 3, total: 9, apiCalls: 3 } });
  expect(html).toMatch(/<button type="button" disabled="">Sync now<\/button>/);
  expect(html).toContain('Sync (daily) 3/9');
});

it('before the first status arrives it still has the button and the footer note, but no progress text', () => {
  const html = render(null);
  expect(html).not.toContain('data-testid="status-text"');
  expect(html).toContain('Sync now');
  expect(count(html, 'data-testid="footer-note"')).toBe(1);
});

const withUpdate = (state: UpdateState, running = false): AppStatus =>
  ({ ...IDLE, sync: { ...IDLE.sync, running }, update: { auto: true, current: '0.3.0', state } });

it('a downloaded update shows the prompt and an enabled Restart now button', () => {
  const html = render(withUpdate({ kind: 'ready', version: '0.4.0' }));
  expect(html).toMatch(/<span[^>]*data-testid="update-prompt"[^>]*>Chartwizard 0\.4\.0 is ready\.<\/span>/);
  const button = /<button[^>]*data-testid="update-restart"[^>]*>Restart now<\/button>/.exec(html)?.[0] ?? '';
  expect(button).not.toBe('');
  expect(button).not.toContain('disabled');
  // The prompt comes right before the footer note.
  expect(html.indexOf('data-testid="update-restart"')).toBeLessThan(html.indexOf('data-testid="footer-note"'));
});

it('Restart now waits for a running sync, and says why', () => {
  const html = render(withUpdate({ kind: 'ready', version: '0.4.0' }, true));
  const button = /<button[^>]*data-testid="update-restart"[^>]*>/.exec(html)?.[0] ?? '';
  expect(button).toContain('disabled=""');
  expect(button).toContain('title="Available once the sync finishes"');
});

it('no other update state shows the prompt', () => {
  const states: UpdateState[] = [{ kind: 'idle' }, { kind: 'checking' }, { kind: 'up-to-date', checkedAt: 0 },
    { kind: 'downloading', version: '0.4.0', percent: 50 }, { kind: 'error', message: 'offline', checkedAt: 0 }, { kind: 'unsupported' }];
  for (const state of states) expect(render(withUpdate(state))).not.toContain('update-prompt');
});

it('the status bar shows why Restart now did nothing', () => {
  expect(installOutcomeText('busy')).toBe('A sync is running. Restart once it finishes.');
  expect(installOutcomeText('not-ready')).toBe('The update is not ready yet.');
  expect(installOutcomeText('restarting')).toBeNull();
});

it('tabStatusKey changes when Arthara add-on serving or intraday access changes', () => {
  expect(tabStatusKey({ ...IDLE, addonIntraday: true })).not.toBe(tabStatusKey(IDLE));
  expect(tabStatusKey({ ...IDLE, addonServes: true })).not.toBe(tabStatusKey(IDLE));
});
