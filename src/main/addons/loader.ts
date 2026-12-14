// External add-on bundle loader: reads manifest.json, enforces Ed25519 + SHA-256 verification for
// official/paid bundles, and dynamically imports the entry module. Imports no `electron`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isReservedAddonId, validateManifest, type AddonManifest } from '../../shared/addon-sdk';
import type { TrustedKeys } from '../license/token';
import type { Log } from '../log';
import type { ChartwizardAddon } from './context';
import { readCurrent, versionDir } from './install-layout';
import { verifyAddonPackage, hashBufferSha256, type PackageFiles } from './signature';

export class AddonSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddonSignatureError';
  }
}

export type ExternalLoaderOptions = {
  trustedKeys: TrustedKeys;
  /** Must be explicitly true to load unsigned third-party community add-ons. Paid add-ons ALWAYS require a valid signature. */
  allowUnsignedCommunity: boolean;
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
export function verifyExternalAddonDir(dir: string, opts: ExternalLoaderOptions): { manifest: AddonManifest; entryPath: string } {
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

  const entryPath = resolve(dir, manifest.main);
  const rootPath = resolve(dir);
  if (!entryPath.startsWith(rootPath + sep)) {
    throw new AddonSignatureError(`Add-on "${manifest.id}" main entry escapes package root`);
  }
  if (!existsSync(entryPath)) {
    throw new Error(`Add-on "${manifest.id}" entry not found: ${manifest.main}`);
  }

  // Unsigned code is only ever allowed for a third-party community add-on. Anything that uses an official Chartwizard
  // id or names an entitlement must be signed: otherwise an unsigned folder named `chartwizard.pro-research` would
  // count as the Pro Research bundle and unlock its paywall.
  const requiresSignature = manifest.tier === 'paid'
    || manifest.tier === 'official-free'
    || manifest.entitlementId !== undefined
    || isReservedAddonId(manifest.id)
    || !opts.allowUnsignedCommunity;

  if (manifest.signature !== undefined) {
    // Every file is covered, so an import the entry makes, or a file dropped in later, cannot run unverified.
    if (!verifyAddonPackage(manifest, readAddonFiles(dir, manifest.id), opts.trustedKeys)) {
      throw new AddonSignatureError(`Add-on "${manifest.id}" failed Ed25519 signature or SHA-256 verification`);
    }
  } else if (requiresSignature) {
    throw new AddonSignatureError(`Add-on "${manifest.id}" (${manifest.tier}) is unsigned and cannot be loaded`);
  }

  return { manifest, entryPath };
}

/** Loads and verifies a single external add-on package directory. */
export async function loadExternalAddonDir(dir: string, opts: ExternalLoaderOptions): Promise<ChartwizardAddon> {
  const { manifest, entryPath } = verifyExternalAddonDir(dir, opts);
  const cacheKey = manifest.signature?.sha256 ?? manifest.version;
  // The worker compares this against the entry's bytes before it imports them: computed here, where the package is verified.
  const entrySha256 = hashBufferSha256(readFileSync(entryPath));
  const modUrl = `${pathToFileURL(entryPath).href}?h=${encodeURIComponent(cacheKey)}`;
  const mod = (await import(modUrl)) as { default?: ChartwizardAddon; addon?: ChartwizardAddon };
  const loaded = mod.default ?? mod.addon;
  if (!loaded || typeof loaded.activate !== 'function') {
    throw new Error(`Add-on "${manifest.id}" module does not export an activate() function`);
  }
  return { manifest, externalMeta: { entryPath, cacheKey, entrySha256 }, activate: loaded.activate.bind(loaded) };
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
      results.push(await loadExternalAddonDir(dir, opts));
    } catch (e) {
      opts.log?.warn(`skipped external add-on at ${dir}`, e);
    }
  }
  return results;
}
