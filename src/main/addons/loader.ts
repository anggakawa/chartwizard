// External add-on bundle loader: reads manifest.json, enforces Ed25519 + SHA-256 verification for
// official/paid bundles, and dynamically imports the entry module. Imports no `electron`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isReservedAddonId, validateManifest, type AddonInstallSource, type AddonManifest, type AddonTrustLevel } from '../../shared/addon-sdk';
import type { TrustedKeys } from '../license/token';
import type { Log } from '../log';
import type { ChartwizardAddon } from './context';
import { readCurrent, readInstallMeta, versionDir, type AddonInstallMeta } from './install-layout';
import { hashBufferSha256, packageDigest, verifyAddonPackage, type PackageFiles } from './signature';

export class AddonSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddonSignatureError';
  }
}

export type ExternalLoaderOptions = {
  trustedKeys: TrustedKeys;
  /** Must be explicitly true to load unsigned third-party community add-ons (local dev / GitHub sideloads). Paid add-ons ALWAYS require a valid signature. */
  allowUnsignedCommunity: boolean;
  /** When true, loads community-tier add-ons verified at install time via the signed GitHub community catalog (`meta.json` digest check). Defaults to true. */
  allowCommunityVerified?: boolean;
  /** Optional install metadata read from `<addonRoot>/meta.json` (used for trust level & digest verification). */
  installMeta?: AddonInstallMeta | null;
  /** Optional cache-busting token for live hot-reload (`reloadAddon`). */
  reloadNonce?: string;
  log?: Log;
};

/** Every regular file under `dir` except its manifest.json, keyed by forward-slash path. Links are refused. */
export function readAddonFiles(dir: string, id: string): PackageFiles {
  const files: Record<string, Buffer> = {};
  const walk = (at: string): void => {
    for (const d of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, d.name);
      if (d.isSymbolicLink()) throw new AddonSignatureError(`Add-on "${id}" contains a link, which packages may not ship`);
      if (d.isDirectory()) { walk(full); continue; }
      if (!d.isFile()) continue;
      const rel = relative(dir, full).split(sep).join('/');
      if (rel !== 'manifest.json') files[rel] = readFileSync(full);
    }
  };
  walk(dir);
  return files;
}

/** Verifies manifest + package file integrity for an extracted external add-on directory. */
export function verifyExternalAddonDir(dir: string, opts: ExternalLoaderOptions): {
  manifest: AddonManifest;
  entryPath: string;
  computeEntryPath?: string;
  trustLevel: AddonTrustLevel;
  installSource: AddonInstallSource;
  sourceUrl?: string;
} {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`Missing manifest.json in ${dir}`);

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    throw new Error(`Unreadable manifest.json in ${dir}: ${e instanceof Error ? e.message : String(e)}`);
  }

  const checked = validateManifest(parsedRaw);
  if (!checked.ok) {
    throw new Error(`Invalid manifest.json in ${dir}: ${checked.errors.join('; ')}`);
  }
  const { manifest } = checked;

  const rootPath = resolve(dir);
  const declarative = manifest.main === 'declarative';
  const entryPath = declarative ? manifestPath : resolve(dir, manifest.main);
  if (!declarative) {
    if (!entryPath.startsWith(rootPath + sep)) {
      throw new AddonSignatureError(`Add-on "${manifest.id}" main entry escapes package root`);
    }
    if (!existsSync(entryPath)) {
      throw new Error(`Add-on "${manifest.id}" entry not found: ${manifest.main}`);
    }
  }

  let computeEntryPath: string | undefined;
  if (manifest.computeEntry !== undefined) {
    const resolvedCompute = resolve(dir, manifest.computeEntry);
    if (!resolvedCompute.startsWith(rootPath + sep)) {
      throw new AddonSignatureError(`Add-on "${manifest.id}" computeEntry escapes package root`);
    }
    if (!existsSync(resolvedCompute)) {
      throw new Error(`Add-on "${manifest.id}" computeEntry not found: ${manifest.computeEntry}`);
    }
    computeEntryPath = resolvedCompute;
  }

  const meta = opts.installMeta ?? null;
  const allowCommunityVerified = opts.allowCommunityVerified ?? true;
  const isOfficialClass = manifest.tier === 'paid'
    || manifest.tier === 'official-free'
    || manifest.entitlementId !== undefined
    || isReservedAddonId(manifest.id);

  // Check if this package was installed from the signed GitHub community catalog and its on-disk bytes still match.
  const isVerifiedCommunity = !isOfficialClass
    && manifest.tier === 'community'
    && allowCommunityVerified
    && meta?.trustLevel === 'community-verified'
    && typeof meta.packageDigest === 'string'
    && meta.packageDigest.length === 64;

  let trustLevel: AddonTrustLevel = 'local-dev';
  let installSource: AddonInstallSource = meta?.installSource ?? 'local';

  if (manifest.signature !== undefined) {
    // Every file is covered, so an import the entry makes, or a file dropped in later, cannot run unverified.
    if (!verifyAddonPackage(manifest, readAddonFiles(dir, manifest.id), opts.trustedKeys)) {
      throw new AddonSignatureError(`Add-on "${manifest.id}" failed Ed25519 signature or SHA-256 verification`);
    }
    trustLevel = 'official';
    installSource = meta?.installSource ?? 'official';
  } else if (isVerifiedCommunity) {
    const actualDigest = packageDigest(readAddonFiles(dir, manifest.id));
    if (actualDigest !== meta.packageDigest) {
      throw new AddonSignatureError(`Community add-on "${manifest.id}" failed on-disk integrity verification`);
    }
    trustLevel = 'community-verified';
    installSource = 'community-registry';
  } else if (isOfficialClass || !opts.allowUnsignedCommunity) {
    throw new AddonSignatureError(`Add-on "${manifest.id}" (${manifest.tier}) is unsigned and cannot be loaded`);
  }

  return {
    manifest,
    entryPath,
    ...(computeEntryPath !== undefined ? { computeEntryPath } : {}),
    trustLevel,
    installSource,
    ...(meta?.sourceUrl !== undefined ? { sourceUrl: meta.sourceUrl } : {}),
  };
}

/** Loads and verifies a single external add-on package directory. */
export async function loadExternalAddonDir(dir: string, opts: ExternalLoaderOptions): Promise<ChartwizardAddon> {
  const { manifest, entryPath, computeEntryPath, trustLevel, installSource, sourceUrl } = verifyExternalAddonDir(dir, opts);
  const baseCache = manifest.signature?.sha256 ?? opts.installMeta?.packageDigest ?? manifest.version;
  const cacheKey = opts.reloadNonce ? `${baseCache}-${opts.reloadNonce}` : baseCache;
  // The worker compares this against the entry's bytes before it imports them: computed here, where the package is verified.
  const entrySha256 = hashBufferSha256(readFileSync(entryPath));
  const externalMeta = {
    entryPath,
    rootDir: resolve(dir),
    ...(computeEntryPath !== undefined ? { computeEntryPath } : {}),
    cacheKey,
    entrySha256,
    trustLevel,
    installSource,
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  };

  if (manifest.main === 'declarative') {
    return {
      manifest,
      externalMeta,
      activate() {
        return {
          deactivate() {},
          getStatus() {
            return { ready: true, headline: 'Declarative add-on active' };
          },
        };
      },
    };
  }

  const modUrl = `${pathToFileURL(entryPath).href}?h=${encodeURIComponent(cacheKey)}`;
  const mod = (await import(modUrl)) as { default?: ChartwizardAddon; addon?: ChartwizardAddon };
  const loaded = mod.default ?? mod.addon;
  if (!loaded || typeof loaded.activate !== 'function') {
    throw new Error(`Add-on "${manifest.id}" module does not export an activate() function`);
  }
  return { manifest, externalMeta, activate: loaded.activate.bind(loaded) };
}

/**
 * The directory to load for one add-on folder: the version its `current.json` names, or the folder itself for a local
 * community add-on that keeps its manifest at the root. The old `<id>/current/` layout is not read any more.
 */
function installedDir(base: string): { dir: string | null; problem: string | null } {
  if (!existsSync(join(base, 'current.json'))) {
    return existsSync(join(base, 'manifest.json')) ? { dir: base, problem: null } : { dir: null, problem: null };
  }
  const version = readCurrent(base);
  if (version === null) return { dir: null, problem: 'its current.json is unreadable' };
  const dir = versionDir(base, version);
  return existsSync(join(dir, 'manifest.json'))
    ? { dir, problem: null }
    : { dir: null, problem: `version ${version} is not installed` };
}

/** Loads every valid external add-on under `<addonsRoot>/<addonId>/`; a broken one is logged and skipped. */
export async function scanExternalAddons(addonsRoot: string, opts: ExternalLoaderOptions): Promise<ChartwizardAddon[]> {
  if (!existsSync(addonsRoot)) return [];
  const results: ChartwizardAddon[] = [];
  for (const dirent of readdirSync(addonsRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const base = join(addonsRoot, dirent.name);
    const { dir, problem } = installedDir(base);
    if (dir === null) {
      if (problem !== null) opts.log?.warn(`skipped external add-on at ${base}: ${problem}`);
      continue;
    }
    try {
      const installMeta = readInstallMeta(base);
      results.push(await loadExternalAddonDir(dir, { ...opts, installMeta }));
    } catch (e) {
      opts.log?.warn(`skipped external add-on at ${dir}`, e);
    }
  }
  return results;
}
