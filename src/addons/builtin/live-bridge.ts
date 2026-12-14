// Built-in official-free local add-on: Local 127.0.0.1 HTTP Live Bridge (bring-your-own local stream).
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { LIVE_BRIDGE_NOTICE_TITLE, LIVE_BRIDGE_NOTICE_VERSION, liveBridgeNoticeParagraphs } from '../../shared/data-notice';
import { DEFAULT_LIVE_BRIDGE_PORT, LIVE_BRIDGE_PORT_MAX, LIVE_BRIDGE_PORT_MIN } from '../../shared/live-feed';
import type { ChartwizardAddon } from '../../main/addons/context';

export const LIVE_BRIDGE_ADDON_MANIFEST: AddonManifest = {
  sdkVersion: 1,
  id: ADDON_IDS.liveBridge,
  name: 'Local Live Feed Bridge',
  version: '1.0.0',
  publisher: 'Chartwizard',
  description: 'Localhost-only (127.0.0.1) HTTP ingest bridge for pushing your own real-time quotes, order books and tape alerts.',
  tier: 'official-free',
  capabilities: ['stream.realtime'],
  markets: ['IDX', 'US', 'CC'],
  permissions: ['network:loopback', 'stream:ingest'],
  allowedHosts: [],
  legalNotice: {
    version: LIVE_BRIDGE_NOTICE_VERSION,
    title: LIVE_BRIDGE_NOTICE_TITLE,
    paragraphs: liveBridgeNoticeParagraphs(),
    classification: 'local-user-data',
    requiresExplicitConsent: false,
    allowMcpRead: true,
  },
  settingsSchema: [
    {
      key: 'port',
      label: 'Localhost port (127.0.0.1)',
      type: 'number',
      defaultValue: DEFAULT_LIVE_BRIDGE_PORT,
      min: LIVE_BRIDGE_PORT_MIN,
      max: LIVE_BRIDGE_PORT_MAX,
      section: 'options',
    },
  ],
  autoSwitchPriority: 20,
  main: 'builtin',
};

export const liveBridgeAddon: ChartwizardAddon = {
  manifest: LIVE_BRIDGE_ADDON_MANIFEST,
  activate(ctx) {
    return {
      deactivate() {},
      getStatus() {
        const on = ctx.settings.get('enabled') === 'on';
        const port = ctx.settings.get('port') ?? String(DEFAULT_LIVE_BRIDGE_PORT);
        return {
          ready: on,
          headline: on ? `Listening on 127.0.0.1:${port}` : 'Off',
          detail: 'Local loopback only; zero external network requests.',
        };
      },
    };
  },
};
