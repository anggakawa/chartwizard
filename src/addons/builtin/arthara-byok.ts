// Built-in official-free BYOK add-on: Arthara (user's own API key for brokers, exact flow and fundamentals).
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { ARTHARA_DEFAULTS, ARTHARA_MAX_RESERVE, ARTHARA_MODES, BROKER_HISTORIES } from '../../shared/arthara';
import { ARTHARA_NOTICE_TITLE, ARTHARA_NOTICE_VERSION, artharaNoticeParagraphs } from '../../shared/data-notice';
import { SECTOR_MIN_VALUES } from '../../shared/sectors';
import type { ChartwizardAddon } from '../../main/addons/context';

export const ARTHARA_BYOK_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.artharaByok,
  name: 'Arthara (Own API Key)',
  version: '1.0.0',
  publisher: 'Chartwizard',
  description: 'Bring-your-own-key Arthara adapter for IDX broker summary, exact foreign flow, IDX-IC classification and fundamentals.',
  tier: 'official-free',
  capabilities: ['brokers.summary', 'flow.exact', 'fundamentals'],
  markets: ['IDX'],
  permissions: ['network:outbound', 'secrets:own', 'db:write:brokers', 'db:write:flow'],
  allowedHosts: ['data.arthara.id'],
  legalNotice: {
    version: ARTHARA_NOTICE_VERSION,
    title: ARTHARA_NOTICE_TITLE,
    paragraphs: artharaNoticeParagraphs(),
    classification: 'byok-official',
    requiresExplicitConsent: true,
    allowMcpRead: true,
  },
  settingsSchema: [
    { key: 'apiKey', label: 'Arthara API Key', type: 'secret', sensitive: true, section: 'credentials' },
    {
      key: 'brokersMode',
      label: 'Broker summary collection',
      type: 'select',
      defaultValue: ARTHARA_DEFAULTS.brokersMode,
      options: ARTHARA_MODES.map(m => ({ value: m, label: m })),
      section: 'options',
    },
    {
      key: 'flowMode',
      label: 'Foreign flow collection',
      type: 'select',
      defaultValue: ARTHARA_DEFAULTS.flowMode,
      options: ARTHARA_MODES.map(m => ({ value: m, label: m })),
      section: 'options',
    },
    {
      key: 'liquidMin',
      label: 'Liquidity threshold (IDR)',
      type: 'select',
      defaultValue: ARTHARA_DEFAULTS.liquidMin,
      options: SECTOR_MIN_VALUES.map(v => ({ value: v, label: `Rp ${v.toLocaleString('en-US')}` })),
      section: 'options',
    },
    {
      key: 'history',
      label: 'Broker history (sessions)',
      type: 'select',
      defaultValue: ARTHARA_DEFAULTS.history,
      options: BROKER_HISTORIES.map(h => ({ value: h, label: `${h} sessions` })),
      section: 'options',
    },
    {
      key: 'reserve',
      label: 'Keep in reserve (requests)',
      type: 'number',
      defaultValue: ARTHARA_DEFAULTS.reserve,
      min: 0,
      max: ARTHARA_MAX_RESERVE,
      section: 'quota',
    },
  ],
  autoSwitchPriority: 40,
  main: 'builtin',
};

export const artharaByokAddon: ChartwizardAddon = {
  manifest: ARTHARA_BYOK_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        const hasKey = ctx.secrets.get('apiKey') !== null;
        return {
          ready: hasKey,
          headline: hasKey ? 'Own API key configured' : 'API key required',
          detail: 'Uses your personal Arthara API plan quota directly from this PC.',
        };
      },
    };
  },
};
