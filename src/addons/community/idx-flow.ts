// Community open-source add-on: idx.co.id daily stock summary foreign flow scraper.
// Strictly client-side (zero server proxying, never monetized), excluded at compile time in the Arthara partner build.
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { FLOW_NOTICE_TITLE, FLOW_NOTICE_VERSION, flowNoticeParagraphs } from '../../shared/data-notice';
import type { ChartwizardAddon } from '../../main/addons/context';
import { createIdxSummary, flowUserAgent } from '../../main/flow/idx-summary';

export const IDX_FLOW_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.idxFlow,
  name: 'idx.co.id Foreign Flow (Estimated)',
  version: '1.0.0',
  publisher: 'Chartwizard Community',
  description: 'Unofficial client-side reader for idx.co.id daily trading summary foreign buy/sell volume estimates.',
  tier: 'community',
  capabilities: ['flow.estimated'],
  markets: ['IDX'],
  permissions: ['network:outbound', 'db:write:flow'],
  allowedHosts: ['www.idx.co.id'],
  legalNotice: {
    version: FLOW_NOTICE_VERSION,
    title: FLOW_NOTICE_TITLE,
    paragraphs: flowNoticeParagraphs(),
    classification: 'unofficial-experimental',
    requiresExplicitConsent: true,
    allowMcpRead: true,
  },
  settingsSchema: [],
  autoSwitchPriority: 10,
  main: 'builtin',
};

export const idxFlowAddon: ChartwizardAddon = {
  manifest: IDX_FLOW_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        return {
          ready: true,
          headline: 'Unofficial client-side source (free, experimental)',
          detail: 'Estimates daily rupiah foreign flow from idx.co.id public trading summaries.',
        };
      },
      createFlowSource() {
        return createIdxSummary({
          fetch: ctx.fetch,
          userAgent: flowUserAgent(ctx.appVersion),
        });
      },
    };
  },
};
