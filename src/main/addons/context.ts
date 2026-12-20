// Main-process runtime context and capability interfaces for Chartwizard add-ons.
// Enforces manifest permissions (`allowedHosts`, scoped settings/secrets, validated sinks). Imports no `electron`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AddonEventKind,
  AddonId,
  AddonInstallSource,
  AddonManifest,
  AddonPermission,
  AddonRuntimeStatus,
  AddonTrustLevel,
} from '../../shared/addon-sdk';
import type { FlowSource } from '../../shared/foreign-flow';
import type { LiveFocus } from '../../shared/ipc';
import type { LiveBridgeIngest } from '../../shared/live-feed';
import type { Bar, PatternHit } from '../../shared/types';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import type { InvezgoClient } from '../invezgo/client';
import type { Log } from '../log';
import type { DataProvider, FetchFn } from '../providers/types';
import { loadSecret, maskToken, saveSecret, type SafeStorageLike } from '../secrets';
import { resolveAddonSettingKey } from './legacy-keys';
import type { ProResearchRuntime } from './research-contract';

export class AddonPermissionError extends Error {
  readonly addonId: AddonId;
  readonly permission: string;

  constructor(addonId: AddonId, permission: string, detail: string) {
    super(`Add-on "${addonId}" denied (${permission}): ${detail}`);
    this.name = 'AddonPermissionError';
    this.addonId = addonId;
    this.permission = permission;
  }
}

export interface AddonEntitlementProvider {
  isEntitled(entitlementId: string): boolean;
  hasScope(entitlementId: string, scope: string): boolean;
  getAccessToken(): Promise<string | null>;
}

export interface AddonSinks {
  liveFeed?: {
    ingest(source: string, payload: LiveBridgeIngest): void;
    clear(source: string, codes?: readonly string[]): void;
  };
}

export interface AddonMarketDataReader {
  getBars?(code: string, tf: 'D' | 'W', limit?: number): Promise<readonly Bar[]>;
  listTickers?(): Promise<readonly { code: string; name: string; market: string }[]>;
  listScanner?(): Promise<readonly unknown[]>;
  listScreener?(market?: string): Promise<readonly unknown[]>;
  getJournalSummary?(): Promise<unknown>;
}

export interface AddonEvent {
  readonly kind: AddonEventKind;
  readonly timestamp: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface AddonContext {
  readonly addonId: AddonId;
  readonly appVersion: string;
  readonly isHeadless: boolean;
  readonly log: Log;
  readonly dataDir: string;
  readonly settings: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    delete(key: string): void;
  };
  readonly secrets: {
    get(key: string): string | null;
    set(key: string, value: string, label?: string): void;
    clear(key: string): void;
    mask(key: string): string | null;
  };
  /** Host-enforced HTTP client: blocks outbound calls (and redirects) unless permitted by manifest.permissions and manifest.allowedHosts. */
  readonly fetch: FetchFn;
  /** Official add-ons receive real entitlement/auth access; community add-ons receive a locked no-op stub. */
  readonly auth: AddonEntitlementProvider;
  /** Permission-gated read-only access to Chartwizard market, scanner, screener and journal data (SDK v3). */
  readonly marketData: {
    getBars(code: string, tf: 'D' | 'W', limit?: number): Promise<readonly Bar[]>;
    listTickers(): Promise<readonly { code: string; name: string; market: string }[]>;
    listScanner(): Promise<readonly unknown[]>;
    listScreener(market?: string): Promise<readonly unknown[]>;
    getJournalSummary(): Promise<unknown>;
  };
  readonly sinks: {
    liveFeed?: {
      ingest(payload: LiveBridgeIngest): void;
      clear(codes?: readonly string[]): void;
    };
  };
  emitStatusChange(): void;
  openExternal(url: string): Promise<void>;
}

export interface AddonInstance {
  deactivate(): Promise<void> | void;
  getStatus(): AddonRuntimeStatus;
  /** Daily / live / intraday price provider factory (for `prices.daily` / `prices.intraday` / `prices.live-quotes`). */
  createPriceProvider?(opts?: { rateLimitPerMinute?: number; timeoutMs?: number }): DataProvider;
  /** Estimated foreign-flow source factory (for `flow.estimated`). */
  createFlowSource?(): FlowSource;
  /** Optional BYOK Invezgo client factory (kept out of co-branded Arthara flavor bundles). */
  createInvezgoClient?(opts: { key: string; userAgent: string }): InvezgoClient;
  /** Downloaded Pro Research runtime, apiVersion 2 (Intraday Scanner + the backtest rules' version). */
  proResearch?: ProResearchRuntime;
  /** Realtime focus notification (for `stream.realtime`). */
  setLiveFocus?(focus: LiveFocus): void;
  /** Named custom actions invoked via `invokeAddonAction(id, action, args)` (also backs `ui.command` and `ui.panel`). */
  actions?: Record<string, (args: unknown) => Promise<unknown>>;
  /** Custom MCP tool handlers (for `mcp.tools`, SDK v3). */
  callMcpTool?(toolName: string, args: unknown): Promise<{ text: string; png?: string }>;
  /** Lifecycle event handler (for `events.hook`, SDK v3). */
  onEvent?(event: AddonEvent): Promise<void> | void;
  /** Custom chart indicator evaluation (for `chart.indicator`, SDK v3). */
  computeIndicator?(indicatorId: string, bars: readonly Bar[], params: Record<string, number | string>): Promise<unknown> | unknown;
  /** Custom pattern detection (for `engine.detector`, SDK v3). */
  detectPatterns?(detectorId: string, bars: readonly Bar[]): Promise<readonly PatternHit[]> | readonly PatternHit[];
  /** Custom screener metric computation (for `screener.metric`, SDK v3). */
  computeScreenerMetric?(metricKey: string, input: { code: string; bars: readonly Bar[] }): Promise<number | null> | number | null;
}

export interface AddonExternalMeta {
  readonly entryPath: string;
  readonly rootDir: string;
  readonly computeEntryPath?: string;
  readonly cacheKey: string;
  readonly entrySha256: string;
  readonly trustLevel: AddonTrustLevel;
  readonly installSource: AddonInstallSource;
  readonly sourceUrl?: string;
}

export interface ChartwizardAddon {
  readonly manifest: AddonManifest;
  /** Populated by `loadExternalAddonDir` for verified on-disk external bundles: the pattern worker / sandbox loads from it. */
  readonly externalMeta?: AddonExternalMeta;
  activate(ctx: AddonContext): Promise<AddonInstance> | AddonInstance;
}

const safeDirSegment = (id: AddonId): string => id.replace(/[^a-z0-9._-]/gi, '_');

function hasPermission(manifest: AddonManifest, perm: AddonPermission): boolean {
  return manifest.permissions.includes(perm);
}

/** True for loopback and RFC1918/link-local addresses blocked unless `network:loopback` is declared. */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/** Validates that a URL targets an allowed HTTPS/HTTP host declared in `manifest.allowedHosts`. */
export function assertAllowedHost(manifest: AddonManifest, urlString: string): void {
  if (!hasPermission(manifest, 'network:outbound')) {
    throw new AddonPermissionError(manifest.id, 'network:outbound', 'Outbound network permission is not declared');
  }
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Invalid URL: ${urlString}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Unsupported protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host) && !hasPermission(manifest, 'network:loopback')) {
    throw new AddonPermissionError(manifest.id, 'network:loopback', `Host "${host}" is loopback/private and network:loopback is not declared`);
  }
  const allowed = manifest.allowedHosts ?? [];
  const ok = allowed.some(h => h.toLowerCase() === host);
  if (!ok) {
    throw new AddonPermissionError(manifest.id, 'network:outbound', `Host "${host}" is not in allowedHosts`);
  }
}

const LOCKED_AUTH: AddonEntitlementProvider = {
  isEntitled: () => false,
  hasScope: () => false,
  getAccessToken: async () => null,
};

const MAX_REDIRECT_HOPS = 5;

export type CreateAddonContextDeps = {
  manifest: AddonManifest;
  db: Db;
  safe: SafeStorageLike;
  userDataDir: string;
  appVersion: string;
  isHeadless: boolean;
  log: Log;
  fetch: FetchFn;
  auth: AddonEntitlementProvider;
  /** Only official/builtin/paid add-ons receive real `ctx.auth`; community add-ons get a locked stub. */
  isOfficial?: boolean;
  marketData?: AddonMarketDataReader;
  sinks?: AddonSinks;
  emitStatusChange: () => void;
  openExternal: (url: string) => Promise<void>;
};

export function createAddonContext(d: CreateAddonContextDeps): AddonContext {
  const { manifest, db, safe } = d;
  const addonId = manifest.id;
  const dataDir = join(d.userDataDir, 'addons', 'data', safeDirSegment(addonId));
  const official = d.isOfficial ?? (manifest.tier === 'builtin' || manifest.tier === 'official-free' || manifest.tier === 'paid');

  const guardedFetch: FetchFn = async (url, init) => {
    let currentUrl = url;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      assertAllowedHost(manifest, currentUrl);
      const res = await d.fetch(currentUrl, { ...init, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        if (!loc) return res;
        if (hop === MAX_REDIRECT_HOPS) {
          throw new AddonPermissionError(addonId, 'network:outbound', 'Too many HTTP redirects');
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      return res;
    }
    throw new AddonPermissionError(addonId, 'network:outbound', 'Too many HTTP redirects');
  };

  function requirePerm(perm: AddonPermission, detail: string): void {
    if (!hasPermission(manifest, perm)) throw new AddonPermissionError(addonId, perm, detail);
  }

  return {
    addonId,
    appVersion: d.appVersion,
    isHeadless: d.isHeadless,
    log: d.log,
    get dataDir() {
      if (!hasPermission(manifest, 'storage:own')) {
        throw new AddonPermissionError(addonId, 'storage:own', 'Local storage permission is not declared');
      }
      mkdirSync(dataDir, { recursive: true });
      return dataDir;
    },
    settings: {
      get(key) {
        return getSetting(db, resolveAddonSettingKey(addonId, key));
      },
      set(key, value) {
        setSetting(db, resolveAddonSettingKey(addonId, key), value);
      },
      delete(key) {
        deleteSetting(db, resolveAddonSettingKey(addonId, key));
      },
    },
    secrets: {
      get(key) {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        return loadSecret(db, safe, resolveAddonSettingKey(addonId, key));
      },
      set(key, value, label = 'API key') {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        saveSecret(db, safe, resolveAddonSettingKey(addonId, key), value, label);
      },
      clear(key) {
        if (!hasPermission(manifest, 'secrets:own')) {
          throw new AddonPermissionError(addonId, 'secrets:own', 'Secret storage permission is not declared');
        }
        deleteSetting(db, resolveAddonSettingKey(addonId, key));
      },
      mask(key) {
        if (!hasPermission(manifest, 'secrets:own')) return null;
        return maskToken(loadSecret(db, safe, resolveAddonSettingKey(addonId, key)));
      },
    },
    fetch: guardedFetch,
    auth: official ? d.auth : LOCKED_AUTH,
    marketData: {
      async getBars(code, tf, limit) {
        requirePerm('data:read:bars', 'Reading OHLCV bars requires data:read:bars');
        return d.marketData?.getBars ? d.marketData.getBars(code, tf, limit) : [];
      },
      async listTickers() {
        requirePerm('data:read:bars', 'Listing tickers requires data:read:bars');
        return d.marketData?.listTickers ? d.marketData.listTickers() : [];
      },
      async listScanner() {
        requirePerm('data:read:scanner', 'Reading scanner hits requires data:read:scanner');
        return d.marketData?.listScanner ? d.marketData.listScanner() : [];
      },
      async listScreener(market) {
        requirePerm('data:read:screener', 'Reading screener rows requires data:read:screener');
        return d.marketData?.listScreener ? d.marketData.listScreener(market) : [];
      },
      async getJournalSummary() {
        requirePerm('data:read:journal', 'Reading journal summary requires data:read:journal');
        return d.marketData?.getJournalSummary ? d.marketData.getJournalSummary() : null;
      },
    },
    sinks: {
      ...(hasPermission(manifest, 'stream:ingest') && d.sinks?.liveFeed
        ? {
            liveFeed: {
              ingest: payload => d.sinks!.liveFeed!.ingest(addonId, payload),
              clear: codes => d.sinks!.liveFeed!.clear(addonId, codes),
            },
          }
        : {}),
    },
    emitStatusChange: d.emitStatusChange,
    async openExternal(url) {
      if (!hasPermission(manifest, 'browser:open-url')) {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Browser open URL permission is not declared');
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Invalid external URL');
      }
      if (parsed.protocol !== 'https:') {
        throw new AddonPermissionError(addonId, 'browser:open-url', 'Only HTTPS URLs may be opened externally');
      }
      await d.openExternal(url);
    },
  };
}
