// Cryptographic verification for external/paid add-on packages and v2 multi-addon entitlement tokens.
// Uses only `node:crypto` so both the Electron main process and the platform server share it.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { AddonManifest, AddonSignature } from '../../shared/addon-sdk';
import { canonicalJson, isSafePackagePath, type CatalogV2, type CommunityCatalogV3, type PackageV2 } from '../../shared/addon-registry-v2';
import type { EntitlementClaimsV2, AddonEntitlementClaim } from '../../shared/entitlements';
import type { Signer, TrustedKeys } from '../license/token';
import { verifyToken as verifyLegacyV1Token } from '../license/token';
import { mapLegacyV1ToV2 } from '../../shared/entitlements';

/** Hex-encoded SHA-256 of a package archive or file buffer. */
export function hashBufferSha256(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** The manifest fields a package signature covers. */
export type SignedManifestFields = Pick<
  AddonManifest, 'id' | 'version' | 'sdkVersion' | 'tier' | 'entitlementId' | 'main' | 'minAppVersion'
>;

/** Every file of a package except manifest.json, keyed by its path relative to the package root. */
export type PackageFiles = Readonly<Record<string, Buffer | Uint8Array>>;

/** A package-relative path in one spelling on every platform: forward slashes, no leading `./`. */
export function normalizePackagePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

/**
 * SHA-256 over every file of a package: the sorted list of [path, sha256] pairs. Signing this instead of the entry
 * alone means a file the entry imports cannot be swapped, and a file that was not shipped cannot be added.
 */
export function packageDigest(files: PackageFiles): string {
  const entries = Object.entries(files)
    .map(([p, bytes]) => [normalizePackagePath(p), hashBufferSha256(bytes)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/**
 * Canonical signing payload for an add-on package: binds id, version, sdkVersion, tier, entitlementId, main,
 * minAppVersion and the package digest. Tier and entitlementId are signed because the registry's entitlement gate reads
 * them: if they were not, a signed paid bundle could be re-labelled `tier: community` in its manifest.json and run
 * without a subscription. minAppVersion is signed so a package cannot claim to run on an older app than it was built for.
 */
function addonSigningPayload(manifest: SignedManifestFields, digest: string): Buffer {
  return Buffer.from(JSON.stringify({
    sdkVersion: manifest.sdkVersion,
    id: manifest.id,
    version: manifest.version,
    tier: manifest.tier,
    entitlementId: manifest.entitlementId ?? null,
    main: normalizePackagePath(manifest.main),
    minAppVersion: manifest.minAppVersion ?? null,
    sha256: digest,
  }));
}

/** Signs an add-on package's manifest fields and every one of its files with an Ed25519 signing key. */
export function signAddonPackage(manifest: SignedManifestFields, files: PackageFiles, signer: Signer): AddonSignature {
  const sha256 = packageDigest(files);
  const sig = sign(null, addonSigningPayload(manifest, sha256), createPrivateKey(signer.privateKeyPem)).toString('base64url');
  return { alg: 'ed25519', kid: signer.kid, sha256, sig };
}

/**
 * Verifies an external add-on package's Ed25519 signature and package digest against trusted public keys.
 * `files` must be every file of the package except manifest.json. Returns false on any mismatch, unknown key id or
 * malformed signature; never throws.
 */
export function verifyAddonPackage(
  manifest: SignedManifestFields & Pick<AddonManifest, 'signature'>,
  files: PackageFiles,
  trustedKeys: TrustedKeys,
): boolean {
  try {
    const s = manifest.signature;
    if (!s || (s.alg !== undefined && s.alg !== 'ed25519') || !Object.hasOwn(trustedKeys, s.kid)) return false;
    const actualHash = packageDigest(files);
    if (actualHash !== s.sha256) return false;
    return verify(
      null,
      addonSigningPayload(manifest, actualHash),
      createPublicKey(trustedKeys[s.kid]),
      Buffer.from(s.sig, 'base64url'),
    );
  } catch {
    return false;
  }
}

/** Signs a v2 catalog with a registry key: `kid` names the signer and is covered by the signature too. */
export function signCatalog(doc: Omit<CatalogV2, 'kid' | 'sig'>, signer: Signer): CatalogV2 {
  const signed = { ...doc, kid: signer.kid };
  const sig = sign(null, Buffer.from(canonicalJson(signed)), createPrivateKey(signer.privateKeyPem)).toString('base64url');
  return { ...signed, sig };
}

/**
 * Verifies a v2 catalog against the trusted registry keys and its own expiry. Returns null for a bad shape, an unknown
 * `kid`, a bad signature or a catalog past `expiresAt` (at `nowSec` exactly it still verifies); never throws.
 */
export function verifyCatalog(doc: unknown, trusted: TrustedKeys, nowSec: number): CatalogV2 | null {
  try {
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return null;
    const raw = doc as Record<string, unknown>;
    if (raw.schema !== 2) return null;
    if (!Array.isArray(raw.addons) || !Array.isArray(raw.revoked)) return null;
    if (typeof raw.kid !== 'string' || typeof raw.sig !== 'string') return null;
    if (!isNum(raw.issuedAt) || !isNum(raw.expiresAt)) return null;
    if (nowSec > raw.expiresAt) return null;
    if (!Object.hasOwn(trusted, raw.kid)) return null;
    const { sig: _sig, ...unsigned } = raw;
    const ok = verify(null, Buffer.from(canonicalJson(unsigned)), createPublicKey(trusted[raw.kid]), Buffer.from(raw.sig, 'base64url'));
    return ok ? (raw as unknown as CatalogV2) : null;
  } catch {
    return null;
  }
}

/** Signs a v3 GitHub-based community catalog with the dedicated community registry key. */
export function signCommunityCatalog(doc: Omit<CommunityCatalogV3, 'kid' | 'sig'>, signer: Signer): CommunityCatalogV3 {
  const signed = { ...doc, kid: signer.kid };
  const sig = sign(null, Buffer.from(canonicalJson(signed)), createPrivateKey(signer.privateKeyPem)).toString('base64url');
  return { ...signed, sig };
}

/**
 * Parses a v3 GitHub-based community catalog. When `trusted` contains keys, enforces Ed25519 signature and expiry via
 * `verifyCommunityCatalog`; when `trusted` is empty/omitted (open self-serve community mode), validates the JSON shape
 * directly without requiring verification.
 */
export function parseCommunityCatalog(doc: unknown, trusted?: TrustedKeys, nowSec?: number): CommunityCatalogV3 | null {
  if (trusted && Object.keys(trusted).length > 0) {
    return verifyCommunityCatalog(doc, trusted, nowSec ?? Math.floor(Date.now() / 1000));
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return null;
  const raw = doc as Record<string, unknown>;
  if (raw.schema !== 3 || !Array.isArray(raw.addons)) return null;
  const revoked = Array.isArray(raw.revoked) ? raw.revoked : [];
  return {
    schema: 3,
    addons: raw.addons as CommunityCatalogV3['addons'],
    revoked: revoked as CommunityCatalogV3['revoked'],
    ...(isNum(raw.issuedAt) ? { issuedAt: raw.issuedAt } : {}),
    ...(isNum(raw.expiresAt) ? { expiresAt: raw.expiresAt } : {}),
    ...(typeof raw.kid === 'string' ? { kid: raw.kid } : {}),
    ...(typeof raw.sig === 'string' ? { sig: raw.sig } : {}),
  };
}

/**
 * Verifies a v3 community catalog against trusted community registry keys and expiry. Never accepts official/licence
 * keys unless explicitly passed in `trusted`. Returns null on bad shape, bad signature, unknown kid, or expiry.
 */
export function verifyCommunityCatalog(doc: unknown, trusted: TrustedKeys, nowSec: number): CommunityCatalogV3 | null {
  try {
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return null;
    const raw = doc as Record<string, unknown>;
    if (raw.schema !== 3) return null;
    if (!Array.isArray(raw.addons) || !Array.isArray(raw.revoked)) return null;
    if (typeof raw.kid !== 'string' || typeof raw.sig !== 'string') return null;
    if (!isNum(raw.issuedAt) || !isNum(raw.expiresAt)) return null;
    if (nowSec > raw.expiresAt) return null;
    if (!Object.hasOwn(trusted, raw.kid)) return null;
    const { sig: _sig, ...unsigned } = raw;
    const ok = verify(null, Buffer.from(canonicalJson(unsigned)), createPublicKey(trusted[raw.kid]), Buffer.from(raw.sig, 'base64url'));
    return ok ? (raw as unknown as CommunityCatalogV3) : null;
  } catch {
    return null;
  }
}

/**
 * Decodes a format-2 package's files to buffers, keyed by their normalised forward-slash path. Throws on a path that
 * could escape the package root, on an unknown encoding, and on a bundled manifest.json (the manifest travels separately).
 */
export function decodePackageFiles(pkg: PackageV2): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const [path, file] of Object.entries(pkg.files)) {
    const normalized = normalizePackagePath(path);
    if (!isSafePackagePath(normalized)) throw new Error(`Unsafe file path in add-on package: ${path}`);
    if (normalized === 'manifest.json') throw new Error('Add-on package must not contain manifest.json');
    if (file.encoding === 'utf8') out[normalized] = Buffer.from(file.data, 'utf8');
    else if (file.encoding === 'base64') out[normalized] = Buffer.from(file.data, 'base64');
    else throw new Error(`Unknown file encoding in add-on package: ${path}`);
  }
  return out;
}

/** Signs v2 multi-addon entitlement claims using Ed25519 (`base64url(claims).base64url(sig)`). */
export function signEntitlementToken(claims: EntitlementClaimsV2, signer: Signer): string {
  if (claims.kid !== signer.kid) throw new Error('Entitlement claims kid does not match signer');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = sign(null, Buffer.from(body), createPrivateKey(signer.privateKeyPem));
  return `${body}.${signature.toString('base64url')}`;
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const VALID_STATUSES = new Set<string>(['active', 'trial', 'grace', 'expired', 'revoked']);

function parseEntitlementClaim(raw: unknown): AddonEntitlementClaim | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.plan !== 'string' || typeof c.status !== 'string' || !VALID_STATUSES.has(c.status)) return null;
  if (!isNum(c.paidUntil) || !isNum(c.validUntil)) return null;
  if (c.scopes !== undefined && (!Array.isArray(c.scopes) || !c.scopes.every(s => typeof s === 'string'))) return null;
  return {
    plan: c.plan,
    status: c.status as AddonEntitlementClaim['status'],
    paidUntil: c.paidUntil,
    validUntil: c.validUntil,
    ...(c.scopes !== undefined ? { scopes: c.scopes } : {}),
  };
}

function parseClaimsV2(raw: unknown): EntitlementClaimsV2 | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (c.v !== 2) return null;
  if (typeof c.sub !== 'string' || c.sub === '' || typeof c.deviceId !== 'string' || typeof c.kid !== 'string') return null;
  if (!isNum(c.maxDevices) || !isNum(c.checkedAt)) return null;
  if (typeof c.entitlements !== 'object' || c.entitlements === null || Array.isArray(c.entitlements)) return null;
  const entitlements: Record<string, AddonEntitlementClaim> = {};
  for (const [k, v] of Object.entries(c.entitlements as Record<string, unknown>)) {
    const parsed = parseEntitlementClaim(v);
    if (parsed === null) return null;
    entitlements[k] = parsed;
  }
  return {
    v: 2,
    sub: c.sub,
    deviceId: c.deviceId,
    maxDevices: c.maxDevices,
    checkedAt: c.checkedAt,
    entitlements,
    kid: c.kid,
  };
}

/**
 * Verifies either a v2 multi-addon entitlement token or a legacy v1 Pro licence token (mapped to v2).
 * Returns null for malformed, untrusted or forged tokens; never throws.
 */
export function verifyEntitlementToken(token: string, trusted: TrustedKeys): EntitlementClaimsV2 | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { v?: unknown };
    if (raw?.v === 1) {
      const legacy = verifyLegacyV1Token(token, trusted);
      return legacy ? mapLegacyV1ToV2(legacy) : null;
    }
    const claims = parseClaimsV2(raw);
    if (claims === null || !Object.hasOwn(trusted, claims.kid)) return null;
    const ok = verify(null, Buffer.from(body), createPublicKey(trusted[claims.kid]), Buffer.from(sig, 'base64url'));
    return ok ? claims : null;
  } catch {
    return null;
  }
}
