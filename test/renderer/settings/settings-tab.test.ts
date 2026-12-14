import { expect, it, vi } from 'vitest';
import type { SettingsView } from '../../../src/shared/ipc';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { saveTokenAndClear } = await import('../../../src/renderer/settings/SettingsTab');

it('the token box is cleared after a save, whether the save succeeds or is rejected', async () => {
  const view = { hasToken: true, tokenMask: '…AB12' } as SettingsView;
  let cleared = 0;
  const clear = () => { cleared++; };
  const sent: string[] = [];
  await expect(saveTokenAndClear('T1', async t => { sent.push(t); return view; }, clear)).resolves.toBe(view);
  expect(cleared).toBe(1);
  await expect(saveTokenAndClear('T2', async () => { throw new Error('safeStorage is not available'); }, clear)).rejects.toThrow('safeStorage');
  expect(cleared).toBe(2);
  expect(sent).toEqual(['T1']);
});

const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

it('the data notice names the provider, disclaims selling data and any affiliation, and calls Yahoo experimental', async () => {
  const { DATA_NOTICE_TITLE, dataNoticeParagraphs } = await import('../../../src/shared/data-notice');
  const { DataNoticeDialog } = await import('../../../src/renderer/DataNoticeDialog');
  const dialog = (provider: 'eodhd' | 'yahoo') =>
    renderToStaticMarkup(createElement(DataNoticeDialog, { title: DATA_NOTICE_TITLE, paragraphs: dataNoticeParagraphs(provider), onAgree: async () => {}, onCancel: () => {} }));
  const eodhd = dialog('eodhd');
  expect(eodhd).toContain('under your own agreement with EODHD');
  expect(eodhd).toContain('does not sell or resell market data, and is not affiliated with, endorsed by or sponsored by Yahoo or EODHD');
  expect(eodhd).toContain('It does not buy, include or guarantee any market data.');
  expect(eodhd).not.toContain('experimental');
  expect(eodhd).toContain('I agree');
  expect(dialog('yahoo')).toContain('Yahoo Finance is experimental in Chartwizard: an unofficial, free source');
  expect(dialog('yahoo')).toContain('can change, break or stop working at any time');
});
