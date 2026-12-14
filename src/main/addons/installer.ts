// External add-on installer v2: verifies the registry-signed catalog, downloads a format-2 package through a short-lived
// entitlement-checked grant, and installs it under `<installRoot>/<id>/versions/<version>/` with an atomic `current.json`
// switch and a rollback to the previous version. Imports no `electron`.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  SUPPORTED_SDK_VERSIONS, type AddonId, type AddonManifest, type AddonSummary, type BuildFlavor,
} from '../../shared/addon-sdk';
import {
  MAX_PACKAGE_BYTES, compareVersions, type CatalogV2, type DownloadGrant, type PackageV2,
} from '../../shared/addon-registry-v2';
import type { TrustedKeys } from '../license/token';
import type { Log } from '../log';
import type { FetchFn } from '../providers/types';
import {
  previousVersion, pruneVersions, readCurrent, safeSegment, stageVersion, switchCurrent, versionDir,
} from './install-layout';
import { loadExternalAddonDir, readAddonFiles, verifyExternalAddonDir } from './loader';
import type { AddonRegistry } from './registry';
import { decodePackageFiles, hashBufferSha256, verifyAddonPackage, verifyCatalog } from './signature';

export type AddonInstallerDeps = {
  registry: AddonRegistry;
  installRoot: string;
  platformBaseUrl: string;
  /** The keys trusted to sign add-on packages. Kept apart from `registryKeys`: a catalog key must never install a package. */
  addonKeys: TrustedKeys;
  /** The keys trusted to sign the catalog (and the package links it hands out). */
  registryKeys: TrustedKeys;
  appVersion: string;
  flavor: BuildFlavor;
  /** `process.platform`: the grant asks for a package built for this OS. */
  platform: string;
  /** Unix seconds, for the catalog's expiry. */
  now: () => number;
  allowUnsignedCommunity: boolean;
  getAccessToken: () => Promise<string | null>;
  fetch: FetchFn;
  log?: Log;
};

export interface AddonInstaller {
  fetchCatalog(): Promise<CatalogV2>;
  installFromRegistry(id: AddonId, version?: string): Promise<AddonSummary>;
  rollback(id: AddonId): Promise<AddonSummary | null>;
  installFromLocalDir(sourceDir: string): Promise<AddonSummary>;
  uninstall(id: AddonId): Promise<void>;
}

type GrantBody = Partial<DownloadGrant> & { error?: string; minAppVersion?: string };

export function createAddonInstaller(d: AddonInstallerDeps): AddonInstaller {
  const base = d.platformBaseUrl.replace(/\/+$/, '');
  const loaderOpts = {
    trustedKeys: d.addonKeys,
    allowUnsignedCommunity: d.allowUnsignedCommunity,
    log: d.log,
  };
  const addonRootOf = (id: AddonId): string => join(d.installRoot, safeSegment(id));

  /** Loads the version directory, registers it, and treats a summary in `error` as a failed start. */
  async function activateVersion(id: AddonId, version: string): Promise<AddonSummary> {
    const addon = await loadExternalAddonDir(versionDir(addonRootOf(id), version), loaderOpts);
    if (d.registry.has(id)) await d.registry.unregister(id);
    d.registry.register(addon, { external: true });
    await d.registry.reconcileEntitlements();
    const summary = d.registry.getSummary(id);
    if (summary.state === 'error') {
      await d.registry.unregister(id);
      throw new Error(summary.status.error ?? `Add-on "${id}" failed to start`);
    }
    return summary;
  }

  /** Puts the previous version back after a failed install; with none it forgets the failed one. */
  async function keepPrevious(addonRoot: string, id: AddonId, previous: string | null): Promise<void> {
    if (previous === null) {
      rmSync(join(addonRoot, 'current.json'), { force: true });
    } else {
      switchCurrent(addonRoot, previous, null);
      try {
        await activateVersion(id, previous);
      } catch (e) {
        d.log?.warn(`add-on "${id}" ${previous} could not be reloaded after a failed install`, e);
      }
    }
    pruneVersions(addonRoot);
  }

  async function requestGrant(id: AddonId, version?: string): Promise<DownloadGrant> {
    let token: string | null = null;
    try {
      token = await d.getAccessToken();
    } catch {
      token = null;
    }
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    if (token !== null) headers.authorization = `Bearer ${token}`;

    let res: Response;
    try {
      res = await d.fetch(`${base}/v2/addons/${encodeURIComponent(id)}/download`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(version === undefined ? {} : { version }),
          appVersion: d.appVersion,
          sdkVersion: 2,
          flavor: d.flavor,
          platform: d.platform,
        }),
      });
    } catch {
      throw new Error('Could not reach the add-on registry. Check your connection and try again.');
    }

    const body = (await res.json().catch(() => null)) as GrantBody | null;
    if (res.status === 401) throw new Error('Sign in to Chartwizard to install add-ons.');
    if (res.status === 403) throw new Error(`An active subscription is required to install "${id}".`);
    if (res.status === 409) throw new Error(`Update Chartwizard to ${body?.minAppVersion ?? 'a newer version'} or later to install this add-on.`);
    if (res.status === 410) throw new Error('That version was withdrawn.');
    if (!res.ok) throw new Error(`The add-on registry is unavailable (${res.status}).`);
    if (body === null) throw new Error('Add-on download grant is unreadable');

    if (typeof body.url !== 'string' || body.url === '') throw new Error('Add-on download grant has no download URL');
    if (typeof body.version !== 'string' || body.version === '') throw new Error('Add-on download grant names no version');
    if (body.id !== id) throw new Error(`Add-on download grant is for "${String(body.id)}", not "${id}"`);
    if (typeof body.sha256 !== 'string' || body.sha256 === '') throw new Error('Add-on download grant has no SHA-256');
    if (typeof body.size !== 'number' || !Number.isFinite(body.size) || body.size < 0) {
      throw new Error('Add-on download grant has no package size');
    }
    if (body.size > MAX_PACKAGE_BYTES) throw new Error('Add-on package is too large');
    return {
      id,
      version: body.version,
      url: body.url,
      sha256: body.sha256,
      size: body.size,
      expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : 0,
    };
  }

  /** Streams the package, refusing a body larger than the granted size before reading it whole. */
  async function downloadPackage(grant: DownloadGrant): Promise<Buffer> {
    let res: Response;
    try {
      res = await d.fetch(grant.url, { headers: { accept: 'application/vnd.chartwizard.addon+json' } });
    } catch {
      throw new Error('Could not download the add-on package. Check your connection and try again.');
    }
    if (!res.ok) throw new Error(`Downloading the add-on package failed (${res.status}).`);
    if (res.body === null) throw new Error('Add-on package response has no body');

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total <= grant.size) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
    } catch {
      await reader.cancel().catch(() => {});
      throw new Error('The add-on download was interrupted.');
    }
    if (total > grant.size) {
      await reader.cancel().catch(() => {});
      throw new Error(`Add-on package is larger than its grant (${grant.size} bytes)`);
    }
    if (total < grant.size) throw new Error(`Add-on package is smaller than its grant (${total} of ${grant.size} bytes)`);
    const bytes = Buffer.concat(chunks);
    if (hashBufferSha256(bytes) !== grant.sha256.toLowerCase()) {
      throw new Error(`Add-on package "${grant.id}" SHA-256 does not match the grant`);
    }
    return bytes;
  }

  /** Reads a format-2 package and checks the identity it must share with the grant. */
  function parsePackage(bytes: Buffer, id: AddonId, grant: DownloadGrant): PackageV2 {
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error(`Add-on package "${id}" is not valid JSON`);
    }
    const pkg = raw as Partial<PackageV2> | null;
    if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error(`Add-on package "${id}" is unreadable`);
    if (pkg.format !== 2) throw new Error(`Add-on package "${id}" is not in format 2`);
    const manifest = pkg.manifest as Partial<AddonManifest> | undefined;
    const files = pkg.files as Record<string, unknown> | undefined;
    const fileIsReadable = (f: unknown): boolean =>
      typeof f === 'object' && f !== null && typeof (f as { data?: unknown }).data === 'string';
    if (typeof manifest !== 'object' || manifest === null || typeof files !== 'object' || files === null || Array.isArray(files)
      || !Object.values(files).every(fileIsReadable)) {
      throw new Error(`Add-on package "${id}" has an unreadable bundle format`);
    }
    if (manifest.id !== id) throw new Error(`Add-on package for "${id}" declares a different id ("${String(manifest.id)}").`);
    if (manifest.version !== grant.version) {
      throw new Error(`Add-on package "${id}" declares version "${String(manifest.version)}", not the granted "${grant.version}".`);
    }
    return pkg as PackageV2;
  }

  function assertInstallable(manifest: AddonManifest, id: AddonId): void {
    if (!SUPPORTED_SDK_VERSIONS.includes(manifest.sdkVersion)) {
      throw new Error(`Add-on package "${id}" needs SDK ${String(manifest.sdkVersion)}, which this app does not support.`);
    }
    if (manifest.minAppVersion === undefined) return;
    let needsNewer: boolean;
    try {
      needsNewer = compareVersions(manifest.minAppVersion, d.appVersion) > 0;
    } catch {
      throw new Error(`Add-on package "${id}" has an invalid minAppVersion "${manifest.minAppVersion}".`);
    }
    if (needsNewer) throw new Error(`Add-on package "${id}" needs Chartwizard ${manifest.minAppVersion} or later.`);
  }

  return {
    async fetchCatalog() {
      const url = `${base}/v2/catalog?appVersion=${encodeURIComponent(d.appVersion)}&flavor=${encodeURIComponent(d.flavor)}`;
      let res: Response;
      try {
        res = await d.fetch(url, { headers: { accept: 'application/json' } });
      } catch {
        throw new Error('Could not reach the add-on catalog. Check your connection and try again.');
      }
      if (!res.ok) throw new Error(`Add-on catalog request failed (${res.status})`);
      const body = (await res.json().catch(() => null)) as unknown;
      const now = d.now();
      const catalog = verifyCatalog(body, d.registryKeys, now);
      if (catalog !== null) return catalog;
      // `verifyCatalog` answers null for both a bad signature and an expired document. One that verifies with the clock
      // moved before any expiry is well signed and merely stale, and the app reports the two apart.
      const expiresAt = (body as { expiresAt?: unknown } | null)?.expiresAt;
      if (typeof expiresAt === 'number' && expiresAt < now && verifyCatalog(body, d.registryKeys, 0) !== null) {
        throw new Error('Add-on catalog has expired');
      }
      throw new Error('Add-on catalog signature is not valid');
    },

    async installFromRegistry(id, version) {
      const grant = await requestGrant(id, version);
      if (version !== undefined && grant.version !== version) {
        throw new Error(`Add-on download grant is for version "${grant.version}", not "${version}".`);
      }
      const bytes = await downloadPackage(grant);
      const pkg = parsePackage(bytes, id, grant);
      // Paths are checked before anything is written; a `..` segment or a drive letter stops the install here.
      const files = decodePackageFiles(pkg);
      if (!verifyAddonPackage(pkg.manifest, files, d.addonKeys)) {
        throw new Error(`Add-on package "${id}" failed Ed25519 signature verification.`);
      }
      assertInstallable(pkg.manifest, id);

      const addonRoot = addonRootOf(id);
      // A version already current is no fallback: staging replaces its directory with the new bytes.
      const current = readCurrent(addonRoot);
      const previous = current === pkg.manifest.version ? null : current;
      stageVersion(addonRoot, pkg.manifest.version, files, pkg.manifest);
      try {
        verifyExternalAddonDir(versionDir(addonRoot, pkg.manifest.version), loaderOpts);
      } catch (e) {
        pruneVersions(addonRoot);
        throw e;
      }
      switchCurrent(addonRoot, pkg.manifest.version);
      try {
        const summary = await activateVersion(id, pkg.manifest.version);
        pruneVersions(addonRoot);
        return summary;
      } catch (cause) {
        d.log?.warn(`add-on "${id}" ${pkg.manifest.version} failed to start; switching back to ${String(previous)}`, cause);
        await keepPrevious(addonRoot, id, previous);
        // Pro Research is the only add-on installed from the registry: the Settings card reads this message as is.
        throw new Error(previous === null
          ? `Pro Research ${pkg.manifest.version} failed to start`
          : `Pro Research ${pkg.manifest.version} failed to start; kept ${previous}`);
      }
    },

    async rollback(id) {
      const addonRoot = addonRootOf(id);
      const previous = previousVersion(addonRoot);
      if (previous === null) return null;
      if (!existsSync(join(versionDir(addonRoot, previous), 'manifest.json'))) {
        d.log?.warn(`cannot roll "${id}" back to ${previous}: that version is not installed`);
        return null;
      }
      switchCurrent(addonRoot, previous, null);
      const summary = await activateVersion(id, previous);
      pruneVersions(addonRoot);
      return summary;
    },

    async installFromLocalDir(sourceDir) {
      const { manifest } = verifyExternalAddonDir(sourceDir, loaderOpts);
      const addonRoot = addonRootOf(manifest.id);
      stageVersion(addonRoot, manifest.version, readAddonFiles(sourceDir, manifest.id), manifest);
      switchCurrent(addonRoot, manifest.version);
      const summary = await activateVersion(manifest.id, manifest.version);
      pruneVersions(addonRoot);
      return summary;
    },

    async uninstall(id) {
      await d.registry.unregister(id);
      const dir = addonRootOf(id);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}
