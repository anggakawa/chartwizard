// Tests for Settings → Add-ons rendered without a window: the automatic-update switch, install notes and the v2 catalog rows.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AddonSummary } from '../../../src/shared/addon-sdk';
import type { CatalogAddonV2 } from '../../../src/shared/addon-registry-v2';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const {
  AddonSettingsForm, AutoUpdateToggle, CatalogCard, CommunityCatalogCard, InstalledAddonCard, PermissionConsentDialog,
} = await import('../../../src/renderer/settings/AddonsSection');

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

it('renders community store cards, permission consent dialogs, and trust/reload controls on installed add-ons', () => {
  const communityItem = {
    id: 'acme.vwap-pro',
    name: 'VWAP Pro',
    publisher: 'acme',
    description: 'Anchored VWAP bands.',
    repo: 'https://github.com/acme/cw-vwap-pro',
    categories: ['indicators'] as const,
    tags: ['vwap'],
    capabilities: ['chart.indicator'] as const,
    markets: ['IDX'] as const,
    permissions: ['data:read:bars', 'network:outbound'] as const,
    allowedHosts: ['api.example.com'],
    releases: [{
      version: '1.2.0',
      sdkVersion: 3 as const,
      minAppVersion: '0.10.0',
      tag: 'v1.2.0',
      assetUrl: 'https://github.com/acme/cw-vwap-pro/releases/download/v1.2.0/acme.vwap-pro-1.2.0.cwaddon.json',
      sha256: 'c'.repeat(64),
      size: 2048,
      publishedAt: 100,
      channel: 'stable' as const,
    }],
  };

  const cardHtml = renderToStaticMarkup(createElement(CommunityCatalogCard, {
    item: communityItem, busy: false, onRequestInstall: () => {},
  }));
  expect(cardHtml).toContain('data-testid="community-item-acme.vwap-pro"');
  expect(cardHtml).toContain('VWAP Pro');
  expect(cardHtml).toContain('v1.2.0');
  expect(cardHtml).toContain('Community · Free');

  const modalHtml = renderToStaticMarkup(createElement(PermissionConsentDialog, {
    item: communityItem, busy: false, onConfirm: () => {}, onCancel: () => {},
  }));
  expect(modalHtml).toContain('data-testid="community-permission-dialog"');
  expect(modalHtml).toContain('data:read:bars');
  expect(modalHtml).toContain('api.example.com');
  expect(modalHtml).toContain('Allow &amp; Install');

  expect(modalHtml).toContain('own responsibility');

  const installedHtml = renderToStaticMarkup(createElement(InstalledAddonCard, {
    addon: addon({ external: true, trustLevel: 'community-verified' }),
    busy: false, onToggle: () => {}, onNotice: () => {}, onReload: () => {}, onUninstall: () => {},
  }));
  expect(installedHtml).toContain('data-testid="addon-trust-badge">Community<');
  expect(installedHtml).toContain('>Reload<');
});

it('shows Configure button for add-ons with settingsSchema and renders all field types in AddonSettingsForm', () => {
  const configurable = addon({
    manifest: {
      ...addon().manifest,
      id: 'community.idx-desk',
      name: 'IDX Desk',
      settingsSchema: [
        { key: 'riskPct', label: 'Default risk %', type: 'number', defaultValue: 1.5, min: 0.1, max: 10, description: 'Position sizing risk percent.', section: 'options' },
        { key: 'mode', label: 'Checklist preset', type: 'select', defaultValue: 'swing', options: [{ label: 'Swing', value: 'swing' }, { label: 'Intraday', value: 'intraday' }], section: 'options' },
        { key: 'autoSave', label: 'Auto-save notes', type: 'boolean', defaultValue: true, section: 'options' },
        { key: 'webhookUrl', label: 'Webhook URL', type: 'string', defaultValue: 'https://example.test/hook', section: 'options' },
        { key: 'apiKey', label: 'API Key', type: 'secret', sensitive: true, description: 'Stored encrypted.', section: 'credentials' },
      ],
    },
    settings: { riskPct: 2, mode: 'intraday', autoSave: true, webhookUrl: 'https://hooks.local/desk' },
    secretMasks: { apiKey: '••••9f1a' },
  });

  const cardWithConfig = renderToStaticMarkup(createElement(InstalledAddonCard, {
    addon: configurable,
    busy: false,
    onToggle: () => {},
    onNotice: () => {},
    onUninstall: () => {},
    onSaveSetting: () => {},
    onSaveSecret: () => {},
    onClearSecret: () => {},
  }));
  expect(cardWithConfig).toContain('>Configure<');

  const cardWithoutSchema = renderToStaticMarkup(createElement(InstalledAddonCard, {
    addon: addon(),
    busy: false,
    onToggle: () => {},
    onNotice: () => {},
    onUninstall: () => {},
    onSaveSetting: () => {},
    onSaveSecret: () => {},
    onClearSecret: () => {},
  }));
  expect(cardWithoutSchema).not.toContain('>Configure<');

  const formHtml = renderToStaticMarkup(createElement(AddonSettingsForm, {
    addon: configurable,
    busy: false,
    onSaveSetting: () => {},
    onSaveSecret: () => {},
    onClearSecret: () => {},
  }));
  expect(formHtml).toContain('data-testid="addon-settings-form-community.idx-desk"');
  expect(formHtml).toContain('data-testid="addon-setting-community.idx-desk-riskPct"');
  expect(formHtml).toContain('type="number"');
  expect(formHtml).toContain('value="2"');
  expect(formHtml).toContain('data-testid="addon-setting-community.idx-desk-mode"');
  expect(formHtml).toContain('<option value="intraday" selected="">Intraday</option>');
  expect(formHtml).toContain('data-testid="addon-setting-community.idx-desk-autoSave"');
  expect(formHtml).toContain('checked=""');
  expect(formHtml).toContain('data-testid="addon-setting-community.idx-desk-webhookUrl"');
  expect(formHtml).toContain('value="https://hooks.local/desk"');
  expect(formHtml).toContain('data-testid="addon-setting-community.idx-desk-apiKey"');
  expect(formHtml).toContain('type="password"');
  expect(formHtml).toContain('Saved (••••9f1a)');
  expect(formHtml).toContain('>Clear<');
});
