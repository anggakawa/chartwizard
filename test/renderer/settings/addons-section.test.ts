// Tests for Settings → Add-ons rendered without a window: the automatic-update switch, install notes and the v2 catalog rows.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AddonSummary } from '../../../src/shared/addon-sdk';
import type { CatalogAddonV2 } from '../../../src/shared/addon-registry-v2';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { AutoUpdateToggle, CatalogCard, InstalledAddonCard } = await import('../../../src/renderer/settings/AddonsSection');

/** The opening tag of the element with this test id. */
const tag = (html: string, id: string): string => new RegExp(`<[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';

const addon = (over: Partial<AddonSummary> = {}): AddonSummary => ({
  manifest: {
    sdkVersion: 2, id: 'chartwizard.pro-research', name: 'Pro Research', version: '2.0.0', publisher: 'Chartwizard',
    description: 'Scanner and backtest engine.', tier: 'paid', entitlementId: 'pro_research',
    capabilities: ['research.scanner', 'research.backtest'], markets: ['IDX'], permissions: [], settingsSchema: [], main: 'index.mjs',
  },
  enabled: true, state: 'active', noticeAccepted: true, entitled: true, mcpReadAllowed: false, status: { ready: true },
  settings: {}, secretMasks: {}, ...over,
});

const catalogItem = (over: Partial<CatalogAddonV2> = {}): CatalogAddonV2 => ({
  id: 'chartwizard.pro-research', name: 'Pro Research', publisher: 'Chartwizard', description: 'Scanner and backtest engine.',
  tier: 'paid', entitlementId: 'pro_research', priceIdrMonthly: 99000, classification: 'official-partner',
  capabilities: ['research.scanner', 'research.backtest'], markets: ['IDX'],
  releases: [
    { version: '2.1.0', sdkVersion: 2, minAppVersion: '0.8.0', flavors: ['community'], size: 1000, sha256: 'a'.repeat(64), publishedAt: 1, channel: 'stable' },
    { version: '2.0.0', sdkVersion: 2, minAppVersion: '0.8.0', flavors: ['community'], size: 900, sha256: 'b'.repeat(64), publishedAt: 0, channel: 'stable' },
  ],
  ...over,
});

const renderToggle = (on: boolean): string =>
  renderToStaticMarkup(createElement(AutoUpdateToggle, { on, busy: false, onChange: () => {} }));

it('the auto-update checkbox is labelled and follows its setting', () => {
  const on = renderToggle(true);
  expect(tag(on, 'addon-auto-update')).toContain('type="checkbox"');
  expect(tag(on, 'addon-auto-update')).toContain('checked=""');
  expect(on).toContain('Update add-ons automatically');
  expect(tag(renderToggle(false), 'addon-auto-update')).not.toContain('checked');
});

it('an installed add-on card shows its install note', () => {
  const html = renderToStaticMarkup(createElement(InstalledAddonCard, {
    addon: addon({ installNote: 'Pro Research 2.0.1 failed to start; kept 2.0.0' }),
    busy: false, onToggle: () => {}, onNotice: () => {}, onUninstall: () => {},
  }));
  expect(html).toContain('data-testid="addon-install-note"');
  expect(html).toContain('Pro Research 2.0.1 failed to start; kept 2.0.0');
  const plain = renderToStaticMarkup(createElement(InstalledAddonCard, {
    addon: addon(), busy: false, onToggle: () => {}, onNotice: () => {}, onUninstall: () => {},
  }));
  expect(plain).not.toContain('data-testid="addon-install-note"');
});

it('a catalog row names the newest v2 release and its monthly price', () => {
  const html = renderToStaticMarkup(createElement(CatalogCard, { item: catalogItem(), busy: false, onInstall: () => {} }));
  expect(html).toContain('data-testid="catalog-item-chartwizard.pro-research"');
  expect(html).toContain('Pro Research');
  expect(html).toContain('v2.1.0');
  expect(html).not.toContain('v2.0.0');
  expect(html).toContain('Rp 99.000/month');
  expect(html).toContain('>Install<');
  expect(html).not.toContain('/mo<');
});

it('a free catalog row carries no monthly price', () => {
  const html = renderToStaticMarkup(createElement(CatalogCard, { item: catalogItem({ priceIdrMonthly: undefined }), busy: false, onInstall: () => {} }));
  expect(html).not.toContain('/month');
  expect(html).toContain('Free');
});
