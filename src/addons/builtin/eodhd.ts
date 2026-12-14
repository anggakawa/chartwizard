// Built-in official-free BYOK add-on: EODHD market data provider (IDX, US, Crypto).
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { DATA_NOTICE_TITLE, DATA_NOTICE_VERSION, dataNoticeParagraphs } from '../../shared/data-notice';
import type { ChartwizardAddon } from '../../main/addons/context';
import { createEodhdProvider } from '../../main/providers/eodhd';

export const EODHD_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.eodhd,
  name: 'EODHD',
  version: '1.0.0',
  publisher: 'Chartwizard',
  description: 'Official bring-your-own-key EODHD adapter for IDX, US and Crypto daily bars, fundamentals, sectors and delayed live quotes.',
  tier: 'official-free',
  capabilities: ['prices.daily', 'prices.live-quotes', 'fundamentals'],
  markets: ['IDX', 'US', 'CC'],
  permissions: ['network:outbound', 'secrets:own', 'db:write:bars'],
  allowedHosts: ['eodhd.com'],
  legalNotice: {
    version: DATA_NOTICE_VERSION,
    title: DATA_NOTICE_TITLE,
    paragraphs: dataNoticeParagraphs('eodhd'),
    classification: 'byok-official',
    requiresExplicitConsent: true,
    allowMcpRead: true,
  },
  settingsSchema: [
    {
      key: 'token',
      label: 'EODHD API Token',
      description: 'Stored encrypted via OS credential storage; never leaves this device.',
      type: 'secret',
      sensitive: true,
      section: 'credentials',
    },
  ],
  autoSwitchPriority: 50,
  main: 'builtin',
};

export const eodhdAddon: ChartwizardAddon = {
  manifest: EODHD_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        const hasToken = ctx.secrets.get('token') !== null;
        return {
          ready: hasToken,
          headline: hasToken ? 'API token configured' : 'API token required',
          detail: 'Supports IDX, US and Crypto daily history and company snapshots.',
        };
      },
      createPriceProvider(opts) {
        return createEodhdProvider({
          token: ctx.secrets.get('token') ?? '',
          fetch: ctx.fetch,
          rateLimitPerMinute: opts?.rateLimitPerMinute ?? 840,
        });
      },
    };
  },
};
