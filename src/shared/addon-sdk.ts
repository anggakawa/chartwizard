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

export type AddonTrustLevel = 'official' | 'community-verified' | 'local-dev';

export type AddonInstallSource = 'builtin' | 'official' | 'community-registry' | 'local' | 'github';

export type AddonCategory =
  | 'indicators'
  | 'patterns'
  | 'screener'
  | 'themes'
  | 'panels'
  | 'data'
  | 'mcp'
  | 'workflows';

export const ADDON_CATEGORIES: readonly AddonCategory[] = [
  'indicators',
  'patterns',
  'screener',
  'themes',
  'panels',
  'data',
  'mcp',
  'workflows',
];

export const isAddonCategory = (v: unknown): v is AddonCategory =>
  typeof v === 'string' && (ADDON_CATEGORIES as readonly string[]).includes(v);

export type AddonEventKind = 'sync:complete' | 'pattern:hit' | 'trade:closed' | 'ticker:focus';

export const ADDON_EVENT_KINDS: readonly AddonEventKind[] = [
  'sync:complete',
  'pattern:hit',
  'trade:closed',
  'ticker:focus',
];

export const isAddonEventKind = (v: unknown): v is AddonEventKind =>
  typeof v === 'string' && (ADDON_EVENT_KINDS as readonly string[]).includes(v);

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
  | 'ui.theme'
  | 'ui.command'
  | 'chart.indicator'
  | 'engine.detector'
  | 'screener.metric'
  | 'screener.preset'
  | 'events.hook'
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
  'ui.theme',
  'ui.command',
  'chart.indicator',
  'engine.detector',
  'screener.metric',
  'screener.preset',
  'events.hook',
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
  | 'data:read:bars'
  | 'data:read:scanner'
  | 'data:read:screener'
  | 'data:read:journal'
  | 'stream:ingest'
  | 'ui:panel'
  | 'ui:command'
  | 'events:subscribe'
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
  'data:read:bars',
  'data:read:scanner',
  'data:read:screener',
  'data:read:journal',
  'stream:ingest',
  'ui:panel',
  'ui:command',
  'events:subscribe',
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

export interface AddonThemeContribution {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly dark: boolean;
  /** Partial or full ChartColors overrides on top of Midnight (dark) or Light (light). */
  readonly chart: Readonly<Record<string, unknown>>;
  /** Partial or full shell CSS variables (without leading `--`). */
  readonly ui: Readonly<Record<string, string>>;
}

export interface AddonIndicatorParamSpec {
  readonly kind: 'number' | 'choice';
  readonly key: string;
  readonly label: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly string[];
  readonly default: number | string;
}

export interface AddonIndicatorContribution {
  readonly id: string;
  readonly name: string;
  readonly category: 'Moving averages' | 'Trend' | 'Volatility' | 'Momentum' | 'Volume' | 'Fibonacci' | 'Community';
  readonly placement: 'price' | 'volume' | 'pane';
  readonly valueFormat: 'price' | 'number' | 'volume' | 'rp';
  readonly params: readonly AddonIndicatorParamSpec[];
  readonly description?: string;
}

export interface AddonDetectorContribution {
  readonly id: string;
  readonly name: string;
  readonly kind: 'classic' | 'candle' | 'level' | 'divergence';
  readonly description?: string;
}

export interface AddonScreenerMetricContribution {
  readonly key: string;
  readonly label: string;
  readonly format: 'number' | 'percent' | 'price' | 'rp' | 'ratio';
  readonly description?: string;
}

export interface AddonScreenerPresetContribution {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly market?: Market;
  readonly filters: readonly Record<string, unknown>[];
  readonly sort: { readonly key: string; readonly dir: 'asc' | 'desc' };
  readonly columns: readonly string[];
}

export interface AddonPanelContribution {
  readonly id: string;
  readonly title: string;
  readonly placement: 'tab' | 'chart-sidebar';
  /** HTML entry file relative to package root (loaded inside a sandboxed iframe). */
  readonly entry: string;
  readonly icon?: string;
}

export interface AddonCommandContribution {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly shortcut?: string;
  /** Named action key invoked via `invokeAddonAction(addonId, action, args)`. */
  readonly action: string;
}

export interface AddonMcpToolContribution {
  readonly name: string;
  readonly description: string;
  /** JSON Schema object describing the tool's input arguments. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly readOnly?: boolean;
}

/** Declarative extension contributions declared in `manifest.json` (SDK v3). */
export interface AddonContributions {
  readonly themes?: readonly AddonThemeContribution[];
  readonly indicators?: readonly AddonIndicatorContribution[];
  readonly detectors?: readonly AddonDetectorContribution[];
  readonly screenerMetrics?: readonly AddonScreenerMetricContribution[];
  readonly screenerPresets?: readonly AddonScreenerPresetContribution[];
  readonly panels?: readonly AddonPanelContribution[];
  readonly commands?: readonly AddonCommandContribution[];
  readonly mcpTools?: readonly AddonMcpToolContribution[];
  readonly events?: readonly AddonEventKind[];
}

/** Snapshot of all declarative contributions exposed by currently active add-ons (shared across main & renderer). */
export interface ActiveAddonContributions {
  readonly themes: readonly (AddonThemeContribution & { readonly addonId: AddonId })[];
  readonly indicators: readonly (AddonIndicatorContribution & { readonly addonId: AddonId })[];
  readonly detectors: readonly (AddonDetectorContribution & { readonly addonId: AddonId })[];
  readonly screenerMetrics: readonly (AddonScreenerMetricContribution & { readonly addonId: AddonId })[];
  readonly screenerPresets: readonly (AddonScreenerPresetContribution & { readonly addonId: AddonId })[];
  readonly panels: readonly (AddonPanelContribution & { readonly addonId: AddonId; readonly rootDir?: string })[];
  readonly commands: readonly (AddonCommandContribution & { readonly addonId: AddonId })[];
  readonly mcpTools: readonly (AddonMcpToolContribution & { readonly addonId: AddonId })[];
}

export interface AddonIndicatorOutputData {
  readonly lines: readonly {
    readonly label: string;
    readonly values: readonly number[];
    readonly color: string;
    readonly kind: 'line' | 'histogram' | 'level';
    readonly width?: 1 | 2 | 3 | 4;
    readonly dash?: 'solid' | 'dashed' | 'dotted';
    readonly colors?: readonly string[];
  }[];
  readonly levels?: readonly number[];
  readonly note?: string;
  readonly info?: string;
}

export interface AddonManifest {
  readonly sdkVersion: 1 | 2 | 3;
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
  /** Entry point relative to package root (for external bundles), 'builtin', or 'declarative' for JSON-only add-ons. */
  readonly main: string;
  /** Optional compute-sandbox module entry relative to package root (indicators, detectors, screener metrics). */
  readonly computeEntry?: string;
  /** Declarative contributions (SDK v3): themes, indicators, detectors, screener, panels, commands, MCP tools, events. */
  readonly contributions?: AddonContributions;
  /** Optional community metadata for Store discovery. */
  readonly categories?: readonly AddonCategory[];
  readonly tags?: readonly string[];
  readonly homepage?: string;
  readonly repository?: string;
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
  /** Trust classification: official first-party, community-verified (signed GitHub registry), or local-dev sideload. */
  readonly trustLevel?: AddonTrustLevel;
  /** Where the add-on was installed from. */
  readonly installSource?: AddonInstallSource;
  /** Original local path or GitHub repo URL (used by Developer Mode hot-reload). */
  readonly sourceUrl?: string;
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
export const SUPPORTED_SDK_VERSIONS = [1, 2, 3] as const;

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

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MCP_TOOL_RE = /^[a-z][a-z0-9_]{1,47}$/;

function validateContributions(raw: unknown, errors: string[]): void {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    errors.push('contributions must be an object');
    return;
  }
  const c = raw as Record<string, unknown>;
  if (c.themes !== undefined) {
    if (!Array.isArray(c.themes)) {
      errors.push('contributions.themes must be an array');
    } else {
      for (const t of c.themes) {
        const o = t as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.label !== 'string' || o.label.trim() === '' || typeof o.dark !== 'boolean'
          || typeof o.chart !== 'object' || o.chart === null || typeof o.ui !== 'object' || o.ui === null) {
          errors.push('contributions.themes contains an invalid theme entry');
          break;
        }
      }
    }
  }
  if (c.indicators !== undefined) {
    if (!Array.isArray(c.indicators)) {
      errors.push('contributions.indicators must be an array');
    } else {
      const placements = new Set(['price', 'volume', 'pane']);
      const formats = new Set(['price', 'number', 'volume', 'rp']);
      for (const ind of c.indicators) {
        const o = ind as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.name !== 'string' || o.name.trim() === ''
          || !placements.has(String(o.placement)) || !formats.has(String(o.valueFormat))
          || !Array.isArray(o.params)) {
          errors.push('contributions.indicators contains an invalid indicator entry');
          break;
        }
      }
    }
  }
  if (c.detectors !== undefined) {
    if (!Array.isArray(c.detectors)) {
      errors.push('contributions.detectors must be an array');
    } else {
      const kinds = new Set(['classic', 'candle', 'level', 'divergence']);
      for (const d of c.detectors) {
        const o = d as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.name !== 'string' || o.name.trim() === '' || !kinds.has(String(o.kind))) {
          errors.push('contributions.detectors contains an invalid detector entry');
          break;
        }
      }
    }
  }
  if (c.screenerMetrics !== undefined) {
    if (!Array.isArray(c.screenerMetrics)) {
      errors.push('contributions.screenerMetrics must be an array');
    } else {
      const fmts = new Set(['number', 'percent', 'price', 'rp', 'ratio']);
      for (const sm of c.screenerMetrics) {
        const o = sm as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.key !== 'string' || !SLUG_RE.test(o.key)
          || typeof o.label !== 'string' || o.label.trim() === '' || !fmts.has(String(o.format))) {
          errors.push('contributions.screenerMetrics contains an invalid metric entry');
          break;
        }
      }
    }
  }
  if (c.screenerPresets !== undefined) {
    if (!Array.isArray(c.screenerPresets)) {
      errors.push('contributions.screenerPresets must be an array');
    } else {
      for (const p of c.screenerPresets) {
        const o = p as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.name !== 'string' || o.name.trim() === '' || !Array.isArray(o.filters)
          || !Array.isArray(o.columns) || typeof o.sort !== 'object' || o.sort === null) {
          errors.push('contributions.screenerPresets contains an invalid preset entry');
          break;
        }
      }
    }
  }
  if (c.panels !== undefined) {
    if (!Array.isArray(c.panels)) {
      errors.push('contributions.panels must be an array');
    } else {
      const placements = new Set(['tab', 'chart-sidebar']);
      for (const p of c.panels) {
        const o = p as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.title !== 'string' || o.title.trim() === ''
          || !placements.has(String(o.placement))
          || typeof o.entry !== 'string' || o.entry.trim() === '' || o.entry.includes('..') || o.entry.startsWith('/')) {
          errors.push('contributions.panels contains an invalid panel entry');
          break;
        }
      }
    }
  }
  if (c.commands !== undefined) {
    if (!Array.isArray(c.commands)) {
      errors.push('contributions.commands must be an array');
    } else {
      for (const cmd of c.commands) {
        const o = cmd as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.id !== 'string' || !SLUG_RE.test(o.id)
          || typeof o.label !== 'string' || o.label.trim() === ''
          || typeof o.action !== 'string' || o.action.trim() === '') {
          errors.push('contributions.commands contains an invalid command entry');
          break;
        }
      }
    }
  }
  if (c.mcpTools !== undefined) {
    if (!Array.isArray(c.mcpTools)) {
      errors.push('contributions.mcpTools must be an array');
    } else {
      for (const tool of c.mcpTools) {
        const o = tool as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || typeof o.name !== 'string' || !MCP_TOOL_RE.test(o.name)
          || typeof o.description !== 'string' || o.description.trim() === ''
          || typeof o.inputSchema !== 'object' || o.inputSchema === null || Array.isArray(o.inputSchema)) {
          errors.push('contributions.mcpTools contains an invalid MCP tool entry');
          break;
        }
      }
    }
  }
  if (c.events !== undefined) {
    if (!Array.isArray(c.events) || !c.events.every(isAddonEventKind)) {
      errors.push('contributions.events contains unknown event kinds');
    }
  }
}

/** Validates an untrusted manifest object (e.g. loaded from an external add-on bundle). */
export function validateManifest(raw: unknown): { ok: true; manifest: AddonManifest } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['Manifest must be a JSON object'] };
  }
  const m = raw as Record<string, unknown>;
  if (m.sdkVersion !== 1 && m.sdkVersion !== 2 && m.sdkVersion !== 3) errors.push('sdkVersion must be 1, 2 or 3');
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
  if (m.computeEntry !== undefined && (typeof m.computeEntry !== 'string' || m.computeEntry.trim() === '' || m.computeEntry.includes('..'))) {
    errors.push('computeEntry must be a safe relative path');
  }
  if (m.contributions !== undefined) validateContributions(m.contributions, errors);
  if (m.categories !== undefined && (!Array.isArray(m.categories) || !m.categories.every(isAddonCategory))) {
    errors.push('categories contains unknown entries');
  }
  if (m.tags !== undefined && (!Array.isArray(m.tags) || !m.tags.every(t => typeof t === 'string' && t.trim() !== '' && t.length <= 32))) {
    errors.push('tags must be short non-empty strings');
  }
  if (m.minAppVersion !== undefined) {
    if (typeof m.minAppVersion !== 'string' || !isSemver(m.minAppVersion)) errors.push('minAppVersion must be a semver version');
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, manifest: raw as AddonManifest };
}
