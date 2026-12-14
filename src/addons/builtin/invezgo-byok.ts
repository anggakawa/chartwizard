// Built-in official-free BYOK add-on: Invezgo (user's own API key for brokers, exact flow and order flow).
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { INVEZGO_NOTICE_TITLE, INVEZGO_NOTICE_VERSION, invezgoNoticeParagraphs } from '../../shared/data-notice';
import { INVEZGO_DEFAULTS, INVEZGO_HISTORIES, INVEZGO_MAX_RESERVE, INVEZGO_MODES } from '../../shared/invezgo';
import { ORDERFLOW_DEFAULTS, ORDERFLOW_LIQUID_COUNTS } from '../../shared/orderflow';
import type { ChartwizardAddon } from '../../main/addons/context';
import { createInvezgoClient } from '../../main/invezgo/client';

export const INVEZGO_BYOK_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.invezgoByok,
  name: 'Invezgo (Own API Key)',
  version: '1.0.0',
  publisher: 'Chartwizard',
  description: 'Bring-your-own-key Invezgo adapter for IDX broker summary, exact foreign flow and historical order flow.',
  tier: 'official-free',
  capabilities: ['brokers.summary', 'flow.exact', 'orderflow'],
  markets: ['IDX'],
  permissions: ['network:outbound', 'secrets:own', 'db:write:brokers', 'db:write:flow', 'db:write:orderflow'],
  allowedHosts: ['api.invezgo.com'],
  legalNotice: {
    version: INVEZGO_NOTICE_VERSION,
    title: INVEZGO_NOTICE_TITLE,
    paragraphs: invezgoNoticeParagraphs(),
    classification: 'byok-official',
    requiresExplicitConsent: true,
    allowMcpRead: true,
  },
  settingsSchema: [
    { key: 'apiKey', label: 'Invezgo API Key', type: 'secret', sensitive: true, section: 'credentials' },
    {
      key: 'mode',
      label: 'Broker summary collection',
      type: 'select',
      defaultValue: INVEZGO_DEFAULTS.mode,
      options: INVEZGO_MODES.map(m => ({ value: m, label: m })),
      section: 'options',
    },
    {
      key: 'history',
      label: 'History (sessions)',
      type: 'select',
      defaultValue: INVEZGO_DEFAULTS.history,
      options: INVEZGO_HISTORIES.map(h => ({ value: h, label: `${h} sessions` })),
      section: 'options',
    },
    {
      key: 'orderflowLiquidCount',
      label: 'Order flow stocks',
      type: 'select',
      defaultValue: ORDERFLOW_DEFAULTS.liquidCount,
      options: ORDERFLOW_LIQUID_COUNTS.map(n => ({ value: n, label: `Top ${n}` })),
      section: 'options',
    },
    {
      key: 'reserve',
      label: 'Keep in reserve (requests)',
      type: 'number',
      defaultValue: INVEZGO_DEFAULTS.reserve,
      min: 0,
      max: INVEZGO_MAX_RESERVE,
      section: 'quota',
    },
  ],
  autoSwitchPriority: 30,
  main: 'builtin',
};

export const invezgoByokAddon: ChartwizardAddon = {
  manifest: INVEZGO_BYOK_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        const hasKey = ctx.secrets.get('apiKey') !== null;
        return {
          ready: hasKey,
          headline: hasKey ? 'Own API key configured' : 'API key required',
          detail: 'Uses your personal Invezgo subscription quota directly from this PC.',
        };
      },
      createInvezgoClient(opts) {
        return createInvezgoClient(opts);
      },
    };
  },
};
