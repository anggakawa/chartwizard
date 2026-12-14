// Tests for Settings → Providers, rendered without a window: which providers are listed, and what each shows.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { settingsView as view, type ViewOver } from '../../helpers/settings-view';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { ProvidersSection } = await import('../../../src/renderer/settings/ProvidersSection');

const section = (over: ViewOver = {}): string =>
  renderToStaticMarkup(createElement(ProvidersSection, { settings: view(over), onSettings: () => {} }));

it('lists every provider once, in order', () => {
  const html = section();
  const at = ['EODHD', 'Yahoo Finance', 'idx.co.id', 'Arthara', 'Invezgo'].map(n => html.indexOf(`>${n}<`));
  expect(at.every(i => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(html.match(/data-testid="invezgo-key"/g)).toHaveLength(1);
  expect(html.match(/data-testid="arthara-key"/g)).toHaveLength(1);
});

it('shows the token box only while EODHD is the price provider', () => {
  const eodhd = section();
  expect(eodhd).toContain('EODHD token saved: ••••T123');
  expect(eodhd).toContain('aria-label="EODHD API token"');
  const yahoo = section({ provider: 'yahoo', hasToken: true, tokenMask: null });
  expect(yahoo).not.toContain('aria-label="EODHD API token"');
  expect(yahoo).not.toContain('token saved');
  expect(yahoo).toContain('Pick EODHD under Prices to add its token.');
});

it('says when no EODHD token is saved', () => {
  expect(section({ hasToken: false, tokenMask: null })).toContain('No EODHD token saved.');
});

it('shows each paid provider its quota, what is planned and the reserve', () => {
  const html = section();
  expect(html).toContain('data-testid="invezgo-account"');
  expect(html).toContain('ADVANCE · 10,000 of 50,000 requests left');
  expect(html).toContain('data-testid="arthara-account"');
  expect(html).toContain('Planned: about 15,456 requests a month, 43,570 still to read once.');
  expect(html).toContain('That is more than the 8,000 left above the reserve');
  expect(html).toMatch(/data-testid="invezgo-planned" class="settings-error"/);
  expect(html).toMatch(/data-testid="invezgo-reserve"[^>]*value="2000"/);
  expect(html).toMatch(/data-testid="arthara-reserve"[^>]*value="500"/);
  expect(html).toMatch(/data-testid="arthara-planned" class="settings-note">Nothing planned\./);
});

it('draws what is planned as a plain line while it fits', () => {
  const html = section({ extraSource: 'arthara', orderflowMode: 'off' });
  expect(html).toMatch(/data-testid="arthara-planned" class="settings-note">Planned: about 1,500 requests a month\./);
  expect(html).toMatch(/data-testid="invezgo-planned" class="settings-note">Nothing planned\./);
});

it('leaves out a provider this install cannot use, and what is planned without a key', () => {
  const html = section({ arthara: null });
  expect(html).not.toContain('>Arthara<');
  expect(html).toContain('>Invezgo<');
  const noKey = section({ invezgoHasKey: false });
  expect(noKey).not.toContain('data-testid="invezgo-planned"');
  expect(noKey).toMatch(/data-testid="invezgo-reserve"[^>]*disabled/);
  expect(section({ invezgo: null, orderflow: null })).not.toContain('>Invezgo<');
});

it('keeps the Invezgo key here whichever source is chosen', () => {
  expect(section({ extraSource: 'arthara' })).toContain('data-testid="invezgo-key"');
  expect(section({ extraSource: 'invezgo' })).toContain('data-testid="arthara-key"');
});

it('never shows a key or token, only its mask', () => {
  const html = section();
  expect(html).toContain('Key saved: ••••••••_key');
  expect(html).toContain('Key saved: ••••••••c1b2');
});

// `toReset`: what the view counts until the reset, what is due now included (562: the market due now and once more before it).
const fund = (source: 'prices' | 'arthara', dueCalls = 0, toReset: number | null = 562) =>
  ({ source, perRefresh: 281, dueCalls, monthly: 602, toReset, stored: 0, lastAttempt: null });

it('shows the Financials line only while fundamentals come from Arthara and the account was read', () => {
  const html = section({ fundamentals: fund('arthara'), artharaFinancialsRemaining: 1792 });
  expect(html).toMatch(/data-testid="arthara-financials" class="settings-note">Financials 1,792 of 2,000 left · planned about 602 a month</);
  expect(section()).not.toContain('data-testid="arthara-financials"');
  expect(section({ fundamentals: fund('prices') })).not.toContain('data-testid="arthara-financials"');
  expect(section({ fundamentals: fund('arthara'), artharaAccount: null })).not.toContain('data-testid="arthara-financials"');
});

it('draws the Financials line plainly on day 14 of a cycle that is on plan', () => {
  // 719 left, 619 spendable; 281 due now and 281 more before the reset: 562 fit.
  expect(section({ fundamentals: fund('arthara', 281), artharaFinancialsRemaining: 719 }))
    .toMatch(/data-testid="arthara-financials" class="settings-note">Financials 719 of 2,000 left · planned about 602 a month</);
});

it('draws the Financials line as a warning, saying so, when the rest of the cycle needs more than is spendable', () => {
  expect(section({ fundamentals: fund('arthara', 281), artharaFinancialsRemaining: 600 })).toMatch(
    /data-testid="arthara-financials" class="settings-error">Financials 600 of 2,000 left · planned about 602 a month\. Until the reset that needs 562, more than the 500 left above the reserve: runs stop at the reserve and go on after the reset\.</,
  );
});
