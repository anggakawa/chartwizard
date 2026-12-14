// First-party official partner paid add-on: Arthara Live Data (relayed via ES256 partner relay).
// Server-enforced monetization: private partner key never leaves Chartwizard's relay VPS.
import { ADDON_IDS, type AddonManifest } from '../../shared/addon-sdk';
import { ADDON_ATTRIBUTION, ADDON_RELAY_URL } from '../../shared/arthara-addon';
import { ENTITLEMENT_IDS } from '../../shared/entitlements';
import type { ChartwizardAddon } from '../../main/addons/context';

const RELAY_HOST = new URL(ADDON_RELAY_URL).hostname;

export type ArtharaLiveAddonOptions = {
  /** Whether local MCP AI-agent reads of Arthara-sourced data are permitted under the active partner contract. */
  allowMcpRead?: boolean;
  /** Optional custom relay host (for staging/tests). */
  relayHost?: string;
  /** Optional hook to read live status from the wired AddonStatus service. */
  readStatus?: () => { serves: boolean; state: string; currentPeriodEnd: number | null };
  /** Optional hook to trigger partner checkout link activation. */
  triggerActivate?: () => Promise<unknown>;
};

export function createArtharaLiveManifest(opts: { allowMcpRead?: boolean; relayHost?: string } = {}): AddonManifest {
  return {
    sdkVersion: 1,
    id: ADDON_IDS.artharaLive,
    name: 'Arthara Live Data',
    version: '1.0.0',
    publisher: 'Chartwizard × Arthara',
    description: 'Official licensed IDX real-time stream (live bars, 10-level order book, running trades, done table), intraday history, broker summary, exact foreign flow and closing order-flow snapshots.',
    tier: 'paid',
    entitlementId: ENTITLEMENT_IDS.artharaLive,
    requiresOnlineAuth: true,
    capabilities: ['prices.intraday', 'stream.realtime', 'brokers.summary', 'flow.exact', 'orderflow'],
    markets: ['IDX'],
    permissions: ['network:outbound', 'db:write:brokers', 'db:write:flow', 'db:write:orderflow', 'stream:ingest', 'browser:open-url'],
    allowedHosts: [opts.relayHost ?? RELAY_HOST],
    legalNotice: {
      version: '1',
      title: 'Arthara Official Partner Data Terms',
      paragraphs: [
        'Real-time IDX market data, intraday bars, broker summary, foreign flow and order flow are supplied via Chartwizard\'s official Arthara partner relay for your personal research display.',
        'Data is strictly isolated to your authenticated account (up to 2 concurrent devices), never pooled across users, and may not be redistributed or resold.',
        'All charts, technical overlays and market metrics are neutral analytical research tools and do not constitute investment advice or buy/sell recommendations.',
      ],
      classification: 'official-partner',
      requiresExplicitConsent: false,
      attributionText: ADDON_ATTRIBUTION,
      allowMcpRead: opts.allowMcpRead ?? true,
    },
    settingsSchema: [],
    autoSwitchPriority: 100,
    main: 'builtin',
  };
}

export function createArtharaLiveAddon(opts: ArtharaLiveAddonOptions = {}): ChartwizardAddon {
  const manifest = createArtharaLiveManifest({ allowMcpRead: opts.allowMcpRead, relayHost: opts.relayHost });
  return {
    manifest,
    activate(ctx) {
      return {
        deactivate() {},
        getStatus() {
          const live = opts.readStatus?.();
          if (live) {
            return {
              ready: live.serves,
              headline: live.serves ? `Active (${ADDON_ATTRIBUTION})` : `State: ${live.state}`,
              detail: live.currentPeriodEnd
                ? `Paid through ${new Date(live.currentPeriodEnd * 1000).toISOString().slice(0, 10)}`
                : 'Licensed IDX real-time stream, broker summary and order flow.',
              extra: { state: live.state, currentPeriodEnd: live.currentPeriodEnd },
            };
          }
          const entitled = ctx.auth.isEntitled(ENTITLEMENT_IDS.artharaLive);
          return {
            ready: entitled,
            headline: entitled ? `Active (${ADDON_ATTRIBUTION})` : 'Subscription required',
            detail: 'Licensed IDX real-time stream, broker summary and order flow.',
          };
        },
        actions: {
          ...(opts.triggerActivate ? { activate: async () => opts.triggerActivate!() } : {}),
        },
      };
    },
  };
}

export const artharaLiveAddon: ChartwizardAddon = createArtharaLiveAddon();
