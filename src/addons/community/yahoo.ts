// Community open-source add-on: Yahoo Finance (unofficial client-side adapter).
// Lives under src/addons/community/ so commercial and co-branded Arthara builds exclude it at compile time.
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { DATA_NOTICE_TITLE, DATA_NOTICE_VERSION, dataNoticeParagraphs } from '../../shared/data-notice';
import type { ChartwizardAddon } from '../../main/addons/context';
import { createYahooProvider } from '../../main/providers/yahoo';

export const YAHOO_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.yahoo,
  name: 'Yahoo Finance',
  version: '1.0.0',
  publisher: 'Chartwizard Community',
  description: 'Unofficial client-side Yahoo Finance adapter for IDX daily bars, delayed quotes, fundamentals and intraday history. Zero API keys, zero server proxying.',
  tier: 'community',
  capabilities: ['prices.daily', 'prices.intraday', 'prices.live-quotes', 'fundamentals'],
  markets: ['IDX'],
  permissions: ['network:outbound', 'db:write:bars'],
  allowedHosts: ['query1.finance.yahoo.com', 'fc.yahoo.com'],
  legalNotice: {
    version: DATA_NOTICE_VERSION,
    title: DATA_NOTICE_TITLE,
    paragraphs: dataNoticeParagraphs('yahoo'),
    classification: 'unofficial-experimental',
    requiresExplicitConsent: true,
    allowMcpRead: true,
  },
  settingsSchema: [],
  autoSwitchPriority: 10,
  main: 'builtin',
};

export const yahooAddon: ChartwizardAddon = {
  manifest: YAHOO_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        return {
          ready: true,
          headline: 'Unofficial client-side source (free, no key)',
          detail: 'Downloads directly from Yahoo Finance to this PC. May change or break without notice.',
        };
      },
      createPriceProvider(opts) {
        return createYahooProvider({
          token: '',
          fetch: ctx.fetch,
          rateLimitPerMinute: opts?.rateLimitPerMinute,
        });
      },
    };
  },
};
