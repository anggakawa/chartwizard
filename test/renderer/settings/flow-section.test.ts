// Tests for the foreign-flow row of Settings → Data: the status line and what the picker shows, rendered without a window.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { FlowView } from '../../../src/shared/foreign-flow';
import type { AppStatus, SettingsView } from '../../../src/shared/ipc';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { flowStatusText } = await import('../../../src/renderer/settings/flow-text');
const { DataSection } = await import('../../../src/renderer/settings/DataSection');

const view = (over: Partial<FlowView>): FlowView => ({ enabled: true, stored: 57, wanted: 60, through: 20261109, lastAttempt: null, ...over });
/** A Settings view with nothing but the price provider and foreign flow: the other rows are not drawn. */
const settingsWith = (flow: FlowView): SettingsView =>
  ({
    provider: 'yahoo', hasToken: true, tokenMask: null, acceptedNotices: ['yahoo'], flow, extraSource: 'arthara', arthara: null, invezgo: null,
    orderflow: null, fundamentals: null,
    intradayStore: { enabled: false, available: false, refusal: null, stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null }, bytes: 0, source: null, lastRun: null },
  }) as unknown as SettingsView;
const section = (flow: FlowView) => renderToStaticMarkup(createElement(DataSection, { settings: settingsWith(flow), onSettings: () => {} }));
const ON = '<option value="idx" selected="">idx.co.id</option>';

it('says off', () => expect(flowStatusText(view({ enabled: false }))).toBe('Off. Chartwizard makes no request to idx.co.id.'));
it('waits for the first sync', () => expect(flowStatusText(view({ wanted: 0, stored: 0, through: null }))).toBe('On. Waiting for the first sync.'));
it('counts the days and reports the last attempt', () =>
  expect(flowStatusText(view({ lastAttempt: { at: Date.UTC(2026, 10, 10, 10, 4) / 1000, outcome: 'refused', stored: 0, message: 'refused by idx.co.id (HTTP 403)' } })))
    .toBe('57 of 60 days, through 2026-11-09. Last attempt 2026-11-10 17:04 WIB: refused by idx.co.id (HTTP 403).'));
it('counts the days without a last attempt or a through date', () =>
  expect(flowStatusText(view({ through: null, stored: 0 }))).toBe('0 of 60 days.'));
it('the row is labelled an estimate and experimental, and its picker is Off by default', () => {
  const html = section(view({ enabled: false }));
  expect(html).toContain('Foreign flow (estimated)');
  expect(html).toContain('Free. Experimental.');
  expect(html).toContain('data-testid="flow-source"');
  expect(html).toContain('<option value="off" selected="">Off</option>');
  expect(html).not.toContain(ON);
});
it('the picker shows idx.co.id when foreign flow is on', () => expect(section(view({ enabled: true }))).toContain(ON));
it('the row shows the live status view when a status is given, and the settings view without one', () => {
  const settings = settingsWith(view({ enabled: false, stored: 0, through: null }));
  const live = { flow: view({ enabled: true, stored: 15, through: 20261109 }) } as AppStatus;
  const withStatus = renderToStaticMarkup(createElement(DataSection, { settings, status: live, onSettings: () => {} }));
  expect(withStatus).toContain('15 of 60 days, through 2026-11-09.');
  expect(withStatus).toContain(ON);
  const without = renderToStaticMarkup(createElement(DataSection, { settings, status: null, onSettings: () => {} }));
  expect(without).toContain('Off. Chartwizard makes no request to idx.co.id.');
  expect(without).not.toContain(ON);
});
it('the status line is styled as a settings note', () =>
  expect(section(view({}))).toContain('<p class="settings-note" data-testid="flow-status">'));
