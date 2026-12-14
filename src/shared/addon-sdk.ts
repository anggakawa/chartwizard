// Pure Add-on SDK manifest, capability, permission, legal-notice and settings schema contracts.
// Shared across main process, renderer, preload and external add-ons: zero Node or Electron imports.
import type { Market } from './markets';
import { compareVersions } from './addon-registry-v2';

/** Scoped reverse-domain or slug identifier, e.g. 'chartwizard.yahoo' or 'chartwizard.arthara-live'. */
export type AddonId = string;

export type BuildFlavor = 'community' | 'commercial' | 'arthara';

export const BUILD_FLAVORS: readonly BuildFlavor[] = ['community', 'commercial', 'arthara'];

export const isBuildFlavor = (v: unknown): v is BuildFlavor =>
  typeof v === 'string' && (BUILD_FLAVORS as readonly string[]).includes(v);

export type AddonTier = 'builtin' | 'community' | 'official-free' | 'paid';

export type AddonCapabilityKind =
  | 'prices.daily'
  | 'prices.intraday'
  | 'prices.live-quotes'
  | 'stream.realtime'
  | 'fundamentals'
  | 'flow.estimated'
  | 'flow.exact'
  | 'brokers.summary'
  | 'orderflow'
  | 'research.scanner'
  | 'research.backtest'
  | 'mcp.tools'
  | 'ui.panel'
  | 'sync.cloud';

export const ADDON_CAPABILITIES: readonly AddonCapabilityKind[] = [
  'prices.daily',
  'prices.intraday',
  'prices.live-quotes',
  'stream.realtime',
  'fundamentals',
  'flow.estimated',
  'flow.exact',
  'brokers.summary',
  'orderflow',
  'research.scanner',
  'research.backtest',
  'mcp.tools',
  'ui.panel',
  'sync.cloud',
];

export const isAddonCapabilityKind = (v: unknown): v is AddonCapabilityKind =>
  typeof v === 'string' && (ADDON_CAPABILITIES as readonly string[]).includes(v);

export type AddonPermission =
  | 'network:outbound'
  | 'network:loopback'
  | 'secrets:own'
  | 'storage:own'
  | 'db:write:bars'
  | 'db:write:flow'
  | 'db:write:brokers'
  | 'db:write:orderflow'
  | 'stream:ingest'
  | 'mcp:expose'
  | 'browser:open-url';

export const ADDON_PERMISSIONS: readonly AddonPermission[] = [
  'network:outbound',
  'network:loopback',
  'secrets:own',
  'storage:own',
  'db:write:bars',
  'db:write:flow',
  'db:write:brokers',
  'db:write:orderflow',
  'stream:ingest',
  'mcp:expose',
  'browser:open-url',
];

export type LegalClassification =
  | 'official-partner'
  | 'byok-official'
  | 'unofficial-experimental'
  | 'local-user-data';

export interface LegalNoticeSpec {
  readonly version: string;
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly classification: LegalClassification;
  /** Must be accepted by the user before any outbound network request runs. */
  readonly requiresExplicitConsent: boolean;
  /** Mandatory attribution credit shown wherever data from this add-on is rendered (e.g. 'Data: Arthara'). */
  readonly attributionText?: string;
  /** Policy flag: whether data supplied by this add-on may be read by local MCP AI agents. */
  readonly allowMcpRead: boolean;
}

export type SettingFieldType = 'secret' | 'select' | 'boolean' | 'number' | 'string';

export interface SettingFieldSchema {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: SettingFieldType;
  readonly defaultValue?: string | number | boolean;
  readonly options?: readonly { readonly value: string | number; readonly label: string }[];
  readonly min?: number;
  readonly max?: number;
  /** When true, stored encrypted via safeStorage; raw values never cross IPC. */
  readonly sensitive?: boolean;
  readonly section: 'credentials' | 'options' | 'quota';
}

export interface AddonSignature {
  readonly kid: string;
  readonly sha256: string;
  readonly sig: string;
  /** The signature's algorithm; absent reads as Ed25519, the only one the app accepts. */
  readonly alg?: 'ed25519';
}

export interface AddonManifest {
  readonly sdkVersion: 1 | 2;
  readonly id: AddonId;
  readonly name: string;
  readonly version: string;
  readonly publisher: string;
  readonly description: string;
  readonly tier: AddonTier;
  /** Required when tier === 'paid'; matches key in EntitlementClaimsV2.entitlements. */
  readonly entitlementId?: string;
  /** If true, add-on requires active online auth (cannot serve offline). */
  readonly requiresOnlineAuth?: boolean;
  readonly capabilities: readonly AddonCapabilityKind[];
  readonly markets: readonly Market[];
  readonly permissions: readonly AddonPermission[];
  /** Exact outbound hostnames permitted by AddonContext.fetch. */
  readonly allowedHosts?: readonly string[];
  readonly legalNotice?: LegalNoticeSpec;
  readonly settingsSchema: readonly SettingFieldSchema[];
  /** Higher priority wins on automatic capability switch (e.g. official paid live data over community scraper). */
  readonly autoSwitchPriority?: number;
  /** Entry point relative to package root (for external bundles) or 'builtin'. */
  readonly main: string;
  /** The oldest app version that may install the package; absent means no minimum. */
  readonly minAppVersion?: string;
  readonly signature?: AddonSignature;
}

export type AddonLifecycleState =
  | 'registered'
  | 'disabled'
  | 'awaiting_consent'
  | 'unentitled'
  | 'active'
  | 'error';

export interface AddonRuntimeStatus {
  readonly ready: boolean;
  readonly headline?: string;
  readonly detail?: string;
  readonly error?: string | null;
  readonly extra?: Record<string, unknown>;
}

/** Renderer-safe snapshot of an installed/registered add-on. Never contains raw secrets. */
export interface AddonSummary {
  readonly manifest: AddonManifest;
  readonly enabled: boolean;
  readonly state: AddonLifecycleState;
  readonly noticeAccepted: boolean;
  readonly entitled: boolean;
  readonly mcpReadAllowed: boolean;
  readonly status: AddonRuntimeStatus;
  /** True when loaded from `<userData>/addons/installed/` and eligible for uninstall. */
  readonly external?: boolean;
  /** What the user should know about this add-on's install, e.g. that it was rolled back; absent when there is nothing. */
  readonly installNote?: string;
  /** Non-sensitive setting values (key -> raw string or default). */
  readonly settings: Record<string, string | number | boolean | null>;
  /** Sensitive secret masks only (key -> masked string or null). */
  readonly secretMasks: Record<string, string | null>;
}

/** Active add-on ID bound to each capability kind (null when disabled / unbound). */
export type CapabilityBindings = Partial<Record<AddonCapabilityKind, AddonId | null>>;

/** Built-in canonical IDs for first-party and community extracted add-ons. */
export const ADDON_IDS = {
  eodhd: 'chartwizard.eodhd',
  yahoo: 'chartwizard.yahoo',
  idxFlow: 'chartwizard.idx-flow',
  artharaByok: 'chartwizard.arthara-byok',
  invezgoByok: 'chartwizard.invezgo-byok',
  artharaLive: 'chartwizard.arthara-live',
  proResearch: 'chartwizard.pro-research',
  liveBridge: 'chartwizard.live-bridge',
} as const;

const RESERVED_IDS = new Set<string>(Object.values(ADDON_IDS));

/** The manifest SDK versions this app can load. */
export const SUPPORTED_SDK_VERSIONS = [1, 2] as const;

/** True for ids only Chartwizard may publish: every `chartwizard.*` id. External packages using one must be signed. */
export function isReservedAddonId(id: string): boolean {
  return RESERVED_IDS.has(id) || id.startsWith('chartwizard.');
}

const ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const TIERS = new Set<string>(['builtin', 'community', 'official-free', 'paid']);
const MARKETS = new Set<string>(['IDX', 'US', 'CC']);
const PERMISSIONS = new Set<string>(ADDON_PERMISSIONS);
const CAPABILITIES = new Set<string>(ADDON_CAPABILITIES);
const CLASSIFICATIONS = new Set<string>(['official-partner', 'byok-official', 'unofficial-experimental', 'local-user-data']);

const isSemver = (v: string): boolean => {
  try {
    compareVersions(v, '0.0.0');
    return true;
  } catch {
    return false;
  }
};

/** Validates an untrusted manifest object (e.g. loaded from an external add-on bundle). */
export function validateManifest(raw: unknown): { ok: true; manifest: AddonManifest } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['Manifest must be a JSON object'] };
  }
  const m = raw as Record<string, unknown>;
  if (m.sdkVersion !== 1 && m.sdkVersion !== 2) errors.push('sdkVersion must be 1 or 2');
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) errors.push('id must match /^[a-z0-9][a-z0-9.-]{1,63}$/');
  if (typeof m.name !== 'string' || m.name.trim() === '') errors.push('name is required');
  if (typeof m.version !== 'string' || m.version.trim() === '') errors.push('version is required');
  if (typeof m.publisher !== 'string' || m.publisher.trim() === '') errors.push('publisher is required');
  if (typeof m.description !== 'string') errors.push('description must be a string');
  if (typeof m.tier !== 'string' || !TIERS.has(m.tier)) errors.push('tier is invalid');
  if (m.tier === 'paid' && (typeof m.entitlementId !== 'string' || m.entitlementId.trim() === '')) {
    errors.push('paid add-on requires entitlementId');
  }
  if (!Array.isArray(m.capabilities) || !m.capabilities.every(c => typeof c === 'string' && CAPABILITIES.has(c))) {
    errors.push('capabilities contains unknown or non-string entries');
  }
  if (!Array.isArray(m.markets) || !m.markets.every(mk => typeof mk === 'string' && MARKETS.has(mk))) {
    errors.push('markets contains unknown entries');
  }
  if (!Array.isArray(m.permissions) || !m.permissions.every(p => typeof p === 'string' && PERMISSIONS.has(p))) {
    errors.push('permissions contains unknown entries');
  }
  if (m.allowedHosts !== undefined) {
    if (!Array.isArray(m.allowedHosts) || !m.allowedHosts.every(h => typeof h === 'string' && h.trim() !== '' && !h.includes('/'))) {
      errors.push('allowedHosts must be an array of hostnames without paths');
    }
  }
  if (m.legalNotice !== undefined) {
    const ln = m.legalNotice as Record<string, unknown> | null;
    if (typeof ln !== 'object' || ln === null) {
      errors.push('legalNotice must be an object');
    } else {
      if (typeof ln.version !== 'string' || ln.version === '') errors.push('legalNotice.version is required');
      if (typeof ln.title !== 'string' || ln.title === '') errors.push('legalNotice.title is required');
      if (!Array.isArray(ln.paragraphs) || !ln.paragraphs.every(p => typeof p === 'string')) errors.push('legalNotice.paragraphs must be strings');
      if (typeof ln.classification !== 'string' || !CLASSIFICATIONS.has(ln.classification)) errors.push('legalNotice.classification is invalid');
      if (typeof ln.requiresExplicitConsent !== 'boolean') errors.push('legalNotice.requiresExplicitConsent must be boolean');
      if (typeof ln.allowMcpRead !== 'boolean') errors.push('legalNotice.allowMcpRead must be boolean');
    }
  }
  if (!Array.isArray(m.settingsSchema)) errors.push('settingsSchema must be an array');
  if (typeof m.main !== 'string' || m.main.trim() === '') errors.push('main entry is required');
  if (m.minAppVersion !== undefined) {
    if (typeof m.minAppVersion !== 'string' || !isSemver(m.minAppVersion)) errors.push('minAppVersion must be a semver version');
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, manifest: raw as AddonManifest };
}
