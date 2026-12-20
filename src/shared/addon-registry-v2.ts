// The v2 add-on distribution contract shared by the app, the packaging pipeline and the platform server: catalog,
// download grant and package format 2. Pure: no Node or Electron imports, and only types from the SDK, so `addon-sdk.ts`
// can import `compareVersions` from here without a runtime import cycle.
import type {
  AddonCapabilityKind, AddonCategory, AddonId, AddonManifest, AddonPermission, AddonTier, BuildFlavor, LegalClassification,
} from './addon-sdk';
import type { Market } from './markets';

/** One published package of an add-on, as the catalog lists it. */
export interface CatalogRelease {
  readonly version: string;
  readonly sdkVersion: 1 | 2 | 3;
  /** The oldest app version that may install it. */
  readonly minAppVersion: string;
  readonly flavors: readonly BuildFlavor[];
  /** The package file's size in bytes. */
  readonly size: number;
  /** Hex SHA-256 of the package file the server stores. */
  readonly sha256: string;
  /** Unix seconds the package was published. */
  readonly publishedAt: number;
  readonly channel: 'stable' | 'beta';
}

/** One add-on in the catalog, with the releases the app may run on its own version and flavor. */
export interface CatalogAddonV2 {
  readonly id: AddonId;
  readonly name: string;
  readonly publisher: string;
  readonly description: string;
  readonly tier: AddonTier;
  readonly entitlementId?: string;
  readonly priceIdrMonthly?: number;
  readonly classification: LegalClassification;
  readonly capabilities: readonly AddonCapabilityKind[];
  readonly markets: readonly Market[];
  readonly releases: readonly CatalogRelease[];
}

/** A version the registry withdrew: the app must replace or roll it back. */
export interface RevokedRelease {
  readonly id: AddonId;
  readonly version: string;
  readonly reason: string;
}

/**
 * The registry-signed catalog: `sig` is Ed25519 over `canonicalJson(document without sig)` in base64url, so `kid` is
 * covered too. A catalog past `expiresAt` is ignored whole: no install and no revocation from it is acted on.
 */
export interface CatalogV2 {
  readonly schema: 2;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly addons: readonly CatalogAddonV2[];
  readonly revoked: readonly RevokedRelease[];
  readonly kid: string;
  readonly sig: string;
}

/** The body of `POST /v2/addons/{id}/download`; `version` left out asks for the newest compatible release. */
export interface DownloadGrantRequest {
  readonly version?: string;
  readonly appVersion: string;
  readonly sdkVersion: 1 | 2 | 3;
  readonly flavor: BuildFlavor;
  readonly platform: string;
}

/** The short-lived link the registry hands out for one package, as signed by the registry key. */
export interface DownloadGrant {
  readonly id: AddonId;
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  readonly expiresAt: number;
}

/** Every error body the download grant answers with, each paired with the status in the design. */
export type GrantError =
  | { readonly error: 'unauthorized' }
  | { readonly error: 'entitlement_required'; readonly entitlementId: string }
  | { readonly error: 'addon_not_found' }
  | { readonly error: 'version_not_found' }
  | { readonly error: 'app_too_old'; readonly minAppVersion: string }
  | { readonly error: 'version_revoked' }
  | { readonly error: 'bundle_unavailable' };

/** One file of a format-2 package; binary files travel base64-encoded. */
export interface PackageV2File {
  readonly encoding: 'utf8' | 'base64';
  readonly data: string;
}

/** A format-2 package as `GET /v2/packages/...` serves it: the signed manifest and every file beside it. */
export interface PackageV2 {
  readonly format: 2;
  readonly manifest: AddonManifest;
  readonly files: Record<string, PackageV2File>;
}

/** One release of a free community add-on hosted on GitHub Releases and indexed by `chartwizard-registry`. */
export interface CommunityReleaseV3 {
  readonly version: string;
  readonly sdkVersion: 1 | 2 | 3;
  readonly minAppVersion: string;
  readonly tag: string;
  /** Direct HTTPS URL to the Format-2 `.cwaddon.json` release asset on GitHub. */
  readonly assetUrl: string;
  /** Optional hex SHA-256 of the package bytes served by `assetUrl` (checked when provided). */
  readonly sha256?: string;
  readonly size?: number;
  readonly publishedAt: number;
  readonly channel: 'stable' | 'beta';
}

/** One free community add-on listed in the GitHub-based community store catalog. */
export interface CommunityAddonV3 {
  readonly id: AddonId;
  readonly name: string;
  readonly publisher: string;
  readonly description: string;
  readonly repo: string;
  readonly homepage?: string;
  readonly readmeUrl?: string;
  readonly categories: readonly AddonCategory[];
  readonly tags: readonly string[];
  readonly capabilities: readonly AddonCapabilityKind[];
  readonly markets: readonly Market[];
  readonly permissions: readonly AddonPermission[];
  readonly allowedHosts?: readonly string[];
  readonly releases: readonly CommunityReleaseV3[];
}

/**
 * Open GitHub-based community catalog (`catalog.v3.json`). Signing (`kid`/`sig`) is optional: by default community
 * add-ons are self-published and installed at the user's own responsibility, while official/paid add-ons stay strictly
 * Ed25519-signed under `CatalogV2`.
 */
export interface CommunityCatalogV3 {
  readonly schema: 3;
  readonly issuedAt?: number;
  readonly expiresAt?: number;
  readonly addons: readonly CommunityAddonV3[];
  readonly revoked?: readonly RevokedRelease[];
  readonly kid?: string;
  readonly sig?: string;
}

/** The biggest package the app downloads, in bytes. */
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
/** How long a download link stays usable, in seconds. */
export const GRANT_TTL_SEC = 300;
/** How long a catalog stays usable, in seconds (7 days). */
export const CATALOG_TTL_SEC = 7 * 24 * 3600;
/** How long a GitHub Pages community catalog stays usable, in seconds (14 days). */
export const COMMUNITY_CATALOG_TTL_SEC = 14 * 24 * 3600;

/** True when `url` is a safe HTTPS GitHub release asset download URL. */
export function isTrustedGitHubReleaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      return /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/download\/[^/]+\/[^/]+$/.test(parsed.pathname);
    }
    if (host === 'objects.githubusercontent.com' || host === 'release-assets.githubusercontent.com') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * True when `assetUrl` is either a trusted GitHub Release asset URL OR shares the exact origin of the configured
 * standalone Community Store catalog URL (`https:` in production, or `http://127.0.0.1` / `http://localhost` locally).
 */
export function isTrustedCommunityAssetUrl(assetUrl: string, catalogUrl?: string): boolean {
  if (isTrustedGitHubReleaseUrl(assetUrl)) return true;
  if (!catalogUrl) return false;
  try {
    const asset = new URL(assetUrl);
    const cat = new URL(catalogUrl);
    if (asset.origin !== cat.origin) return false;
    if (asset.protocol === 'https:') return true;
    const h = asset.hostname.toLowerCase();
    return asset.protocol === 'http:' && (h === '127.0.0.1' || h === 'localhost' || h === '::1');
  } catch {
    return false;
  }
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const NUMERIC_IDENTIFIER_RE = /^\d+$/;

/** The numeric and prerelease parts of a semver version; throws on anything else. */
function parseVersion(v: string): { nums: [number, number, number]; pre: string[] } {
  const m = VERSION_RE.exec(v);
  if (m === null) throw new Error(`Invalid version: ${v}`);
  const pre = m[4] === undefined ? [] : m[4].split('.');
  // Semver: a numeric identifier has no leading zero, and an identifier is never empty.
  if (pre.some(id => id === '' || (NUMERIC_IDENTIFIER_RE.test(id) && id.length > 1 && id.startsWith('0')))) {
    throw new Error(`Invalid version: ${v}`);
  }
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre };
}

/** Compares semver versions: negative when `a < b`, positive when `a > b`, 0 when equal; throws on a malformed one. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const d = va.nums[i] - vb.nums[i];
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  // A prerelease sorts before its release, so no prerelease wins.
  if (va.pre.length === 0 && vb.pre.length === 0) return 0;
  if (va.pre.length === 0) return 1;
  if (vb.pre.length === 0) return -1;
  for (let i = 0; i < Math.min(va.pre.length, vb.pre.length); i++) {
    const ia = va.pre[i];
    const ib = vb.pre[i];
    if (ia === ib) continue;
    const na = NUMERIC_IDENTIFIER_RE.test(ia);
    const nb = NUMERIC_IDENTIFIER_RE.test(ib);
    if (na && nb) return Number(ia) < Number(ib) ? -1 : 1;
    if (na !== nb) return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  // All shared identifiers are equal: the shorter list sorts first.
  return va.pre.length === vb.pre.length ? 0 : va.pre.length < vb.pre.length ? -1 : 1;
}

/** Recursively sorts object keys; array order is data and stays as it is. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) sorted[k] = sortKeys((value as Record<string, unknown>)[k]);
    return sorted;
  }
  return value;
}

/** JSON with object keys sorted at every depth, so a signature covers the same text however the value was built. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/**
 * A package-relative path that stays inside the package root: no `..` segment, no absolute path, no drive letter and no
 * `:` at all. Backslashes are accepted as separators; `decodePackageFiles` normalises them first.
 */
export function isSafePackagePath(p: string): boolean {
  if (p === '' || p.includes(':') || p.startsWith('/') || p.startsWith('\\')) return false;
  return p.split(/[\\/]/).every(segment => segment !== '..');
}
