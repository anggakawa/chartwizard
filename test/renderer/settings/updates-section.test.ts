import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppStatus } from '../../../src/shared/ipc';
import type { UpdateState } from '../../../src/shared/update';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { UpdatesSection } = await import('../../../src/renderer/settings/UpdatesSection');

const BASE: AppStatus = { provider: 'eodhd', noticeAccepted: true, latestDate: 20261009, live: null, callsToday: 301, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: null, banner: null, addonIntraday: false, addonServes: false, engineVersion: '1.0.0',
  license: { state: 'active', paidUntil: null },
  update: { auto: true, current: '0.3.0', state: { kind: 'idle' } },
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 } };
const render = (state: UpdateState, auto = true, sync = false) => renderToStaticMarkup(createElement(UpdatesSection, {
  status: { ...BASE, sync: { ...BASE.sync, running: sync }, update: { auto, current: '0.3.0', state } },
}));
/** The opening tag of the element with this test id. */
const tag = (html: string, id: string) => new RegExp(`<[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';

it('unsupported: says so, disables Check now and still offers the checkbox', () => {
  const html = render({ kind: 'unsupported' });
  expect(html).toMatch(/data-testid="update-text"[^>]*>Updates work only in the installed app\.</);
  expect(tag(html, 'update-check')).toContain('disabled=""');
  expect(tag(html, 'update-auto')).toContain('type="checkbox"');
  expect(html).toContain('Check for updates automatically');
});

it('Check now is disabled while checking, downloading or ready (the service ignores checks once ready), and enabled when idle', () => {
  expect(tag(render({ kind: 'checking' }), 'update-check')).toContain('disabled=""');
  expect(tag(render({ kind: 'downloading', version: '0.4.0', percent: 10 }), 'update-check')).toContain('disabled=""');
  expect(tag(render({ kind: 'ready', version: '0.4.0' }), 'update-check')).toContain('disabled=""');
  expect(tag(render({ kind: 'idle' }), 'update-check')).not.toContain('disabled');
});

it('the checkbox follows the auto-update setting', () => {
  expect(tag(render({ kind: 'idle' }, true), 'update-auto')).toContain('checked=""');
  expect(tag(render({ kind: 'idle' }, false), 'update-auto')).not.toContain('checked');
});

it('ready: also renders Restart now, disabled while a sync runs', () => {
  const html = render({ kind: 'ready', version: '0.4.0' });
  expect(tag(html, 'update-restart')).not.toContain('disabled');
  expect(render({ kind: 'ready', version: '0.4.0' }, true, true)).toContain('title="Available once the sync finishes"');
  expect(render({ kind: 'idle' })).not.toContain('update-restart');
});

it('before the first status arrives it shows only a loading line', () => {
  const html = renderToStaticMarkup(createElement(UpdatesSection, { status: null }));
  expect(html).toContain('Updates');
  expect(html).not.toContain('update-check');
});
