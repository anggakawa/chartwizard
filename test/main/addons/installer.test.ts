import { mkdtempSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAddonInstaller } from '../../../src/main/addons/installer';
import { scanExternalAddons } from '../../../src/main/addons/loader';
import { createAddonRegistry } from '../../../src/main/addons/registry';
import { hashBufferSha256, signAddonPackage, signCatalog } from '../../../src/main/addons/signature';
import { createRelayClient } from '../../../src/main/arthara-addon/relay-client';
import { openDb } from '../../../src/main/db/open';
import type { Db } from '../../../src/main/db/open';
import { generateSigningKey } from '../../../src/main/license/token';
import type { Signer, TrustedKeys } from '../../../src/main/license/token';
import type { FetchFn } from '../../../src/main/providers/types';
import type { AddonManifest } from '../../../src/shared/addon-sdk';
import { ADDON_IDS } from '../../../src/shared/addon-sdk';
import type { CatalogRelease, CatalogV2, PackageV2File } from '../../../src/shared/addon-registry-v2';
import { MAX_PACKAGE_BYTES } from '../../../src/shared/addon-registry-v2';
import { ENTITLEMENT_IDS } from '../../../src/shared/entitlements';
import { fakeSafe } from '../../helpers/fake-safe';

const ADDON_ID = ADDON_IDS.proResearch;
const BASE = 'https://registry.test';
const NOW = 1_780_000_000;
const quietLog = { info() {}, warn() {}, error() {} };
/** `fetch`'s BodyInit does not name Node's Buffer, though the runtime takes it. */
const bodyOf = (bytes: Uint8Array): BodyInit => bytes as unknown as BodyInit;

const addonKey = generateSigningKey();
const addonKeys: TrustedKeys = { [addonKey.kid]: addonKey.publicKeyPem };
const addonSigner: Signer = { kid: addonKey.kid, privateKeyPem: addonKey.privateKeyPem };
const registryKey = generateSigningKey();
const registryKeys: TrustedKeys = { [registryKey.kid]: registryKey.publicKeyPem };
const registrySigner: Signer = { kid: registryKey.kid, privateKeyPem: registryKey.privateKeyPem };

const temps: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()!.close();
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

type Pkg = { bytes: Buffer; sha256: string; version: string; manifest: AddonManifest };

type BuildOpts = {
  version?: string;
  id?: string;
  entry?: string;
  /** Extra files beside the entry, keyed by package-relative path. */
  files?: Record<string, Buffer>;
  sdkVersion?: number;
  /** `null` leaves minAppVersion out of the manifest. */
  minAppVersion?: string | null;
  signer?: Signer;
};

const activateEntry = (headline: string): string => `export default {
  activate() {
    return {
      deactivate() {},
      getStatus() { return { ready: true, headline: ${JSON.stringify(headline)} }; },
    };
  },
};`;

const throwingEntry = 'export default { activate() { throw new Error("engine exploded"); } };';

/** A format-2 package signed by an add-on key, ready for the fake registry to serve. */
function buildPackage(opts: BuildOpts = {}): Pkg {
  const version = opts.version ?? '2.0.0';
  const bytes: Record<string, Buffer> = {
    'index.mjs': Buffer.from(opts.entry ?? activateEntry(`Pro Research ${version}`), 'utf8'),
    ...opts.files,
  };
  const manifest: AddonManifest = {
    sdkVersion: (opts.sdkVersion ?? 2) as AddonManifest['sdkVersion'],
    id: opts.id ?? ADDON_ID,
    name: 'Pro Research (Scanner & Backtest)',
    version,
    publisher: 'Chartwizard',
    description: 'Scanner and backtest engine',
    tier: 'paid',
    entitlementId: ENTITLEMENT_IDS.proResearch,
    capabilities: ['research.scanner', 'research.backtest'],
    markets: ['IDX'],
    permissions: [],
    settingsSchema: [],
    main: 'index.mjs',
    ...(opts.minAppVersion === null ? {} : { minAppVersion: opts.minAppVersion ?? '0.9.0' }),
  };
  const signature = signAddonPackage(manifest, bytes, opts.signer ?? addonSigner);
  const files: Record<string, PackageV2File> = {};
  for (const [path, content] of Object.entries(bytes)) {
    files[path] = path === 'index.mjs'
      ? { encoding: 'utf8', data: content.toString('utf8') }
      : { encoding: 'base64', data: content.toString('base64') };
  }
  const pkgBytes = Buffer.from(JSON.stringify({ format: 2, manifest: { ...manifest, signature }, files }), 'utf8');
  return { bytes: pkgBytes, sha256: hashBufferSha256(pkgBytes), version, manifest: { ...manifest, signature } };
}

function release(pkg: Pkg, version = pkg.version): CatalogRelease {
  return {
    version,
    sdkVersion: 2,
    minAppVersion: pkg.manifest.minAppVersion ?? '0.9.0',
    flavors: ['community', 'commercial', 'arthara'],
    size: pkg.bytes.byteLength,
    sha256: pkg.sha256,
    publishedAt: NOW,
    channel: 'stable',
  };
}

function catalogFor(releases: CatalogRelease[], opts: { signer?: Signer; expiresAt?: number } = {}): CatalogV2 {
  return signCatalog({
    schema: 2,
    issuedAt: NOW,
    expiresAt: opts.expiresAt ?? NOW + 7 * 24 * 3600,
    addons: [{
      id: ADDON_ID,
      name: 'Pro Research (Scanner & Backtest)',
      publisher: 'Chartwizard',
      description: 'Scanner and backtest engine',
      tier: 'paid',
      entitlementId: ENTITLEMENT_IDS.proResearch,
      priceIdrMonthly: 149_000,
      classification: 'official-partner',
      capabilities: ['research.scanner', 'research.backtest'],
      markets: ['IDX', 'US', 'CC'],
      releases,
    }],
    revoked: [],
  }, opts.signer ?? registrySigner);
}

type Grant = { id: string; version: string; url: string; sha256: string; size: number; expiresAt: number };

/** A web stream of `chunks` that records how many were pulled and whether the reader cancelled it. */
function bodyStream(chunks: Uint8Array[]): { body: ReadableStream<Uint8Array>; state: { pulled: number; cancelled: boolean } } {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      const chunk = chunks[state.pulled];
      if (chunk === undefined) {
        ctrl.close();
        return;
      }
      state.pulled += 1;
      ctrl.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

/** The fake registry and package host: `/v2/catalog`, `POST /v2/addons/<id>/download` and the package URL. */
function createRegistryServer() {
  let catalog: unknown = null;
  let pkg: Pkg | null = null;
  let grantStatus = 200;
  let grantBody: unknown = {};
  let patchGrant: (g: Grant) => Record<string, unknown> = g => g;
  let packageResponse: (() => Response) | null = null;
  let downloads = 0;
  const downloadBodies: Record<string, unknown>[] = [];
  const catalogUrls: string[] = [];

  const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

  const fetch: FetchFn = async (url, init) => {
    if (url.startsWith(`${BASE}/v2/catalog?`)) {
      catalogUrls.push(url);
      return catalog === null ? json({}, 404) : json(catalog);
    }
    if (url === `${BASE}/v2/addons/${ADDON_ID}/download`) {
      downloads += 1;
      downloadBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (grantStatus !== 200) return json(grantBody, grantStatus);
      if (pkg === null) return json({ error: 'bundle_unavailable' }, 503);
      const grant: Grant = {
        id: ADDON_ID,
        version: pkg.version,
        url: `${BASE}/v2/packages/${ADDON_ID}/${pkg.version}/token`,
        sha256: pkg.sha256,
        size: pkg.bytes.byteLength,
        expiresAt: NOW + 300,
      };
      return json(patchGrant(grant));
    }
    if (url.startsWith(`${BASE}/v2/packages/`)) {
      if (packageResponse !== null) return packageResponse();
      return pkg === null ? new Response('missing', { status: 404 }) : new Response(bodyOf(pkg.bytes));
    }
    return json({}, 404);
  };

  return {
    fetch,
    servePackage(p: Pkg) { pkg = p; },
    serveCatalog(c: unknown) { catalog = c; },
    failGrant(status: number, body: unknown) { grantStatus = status; grantBody = body; },
    resetGrant() { grantStatus = 200; grantBody = {}; patchGrant = g => g; },
    patchGrant(fn: (g: Grant) => Record<string, unknown>) { patchGrant = fn; },
    servePackageBody(fn: () => Response) { packageResponse = fn; },
    get downloads() { return downloads; },
    get downloadBodies() { return downloadBodies; },
    get catalogUrls() { return catalogUrls; },
  };
}

type Server = ReturnType<typeof createRegistryServer>;

function harness(opts: { appVersion?: string; entitled?: boolean; allowUnsignedCommunity?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cw-installer-v2-'));
  temps.push(dir);
  const db = openDb(':memory:');
  dbs.push(db);
  const appVersion = opts.appVersion ?? '1.0.0';
  const registry = createAddonRegistry({
    flavor: 'commercial',
    db,
    safe: fakeSafe,
    userDataDir: dir,
    appVersion,
    isHeadless: false,
    log: quietLog,
    fetch: async () => new Response('{}', { status: 404 }),
    auth: {
      isEntitled: () => opts.entitled ?? true,
      hasScope: () => false,
      getAccessToken: async () => 'access-token',
    },
    openExternal: async () => {},
  });
  const server = createRegistryServer();
  const installer = createAddonInstaller({
    registry,
    installRoot: join(dir, 'installed'),
    platformBaseUrl: BASE,
    addonKeys,
    registryKeys,
    appVersion,
    flavor: 'commercial',
    platform: 'win32',
    now: () => NOW,
    allowUnsignedCommunity: opts.allowUnsignedCommunity ?? false,
    getAccessToken: async () => 'access-token',
    fetch: server.fetch,
    log: quietLog,
  });
  const addonRoot = join(dir, 'installed', ADDON_ID);
  const versions = (): string[] =>
    existsSync(join(addonRoot, 'versions')) ? readdirSync(join(addonRoot, 'versions')).sort() : [];
  const current = (): unknown =>
    existsSync(join(addonRoot, 'current.json')) ? JSON.parse(readFileSync(join(addonRoot, 'current.json'), 'utf8')) : null;
  const currentText = (): string =>
    existsSync(join(addonRoot, 'current.json')) ? readFileSync(join(addonRoot, 'current.json'), 'utf8') : '';
  return { dir, addonRoot, installRoot: join(dir, 'installed'), registry, installer, server, versions, current, currentText };
}

type Harness = ReturnType<typeof harness>;

/** Serves `pkg` and its catalog entry, then runs the installer as the tests' starting point. */
async function installBaseline(h: Harness, version = '2.0.0'): Promise<Pkg> {
  const pkg = buildPackage({ version, entry: activateEntry(`Pro Research ${version}`) });
  h.server.servePackage(pkg);
  h.server.serveCatalog(catalogFor([release(pkg)]));
  await h.installer.installFromRegistry(ADDON_ID);
  return pkg;
}

/** Asserts a refused install changed neither `current.json` nor the installed versions. */
async function expectRefused(h: Harness, attempt: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  const before = h.currentText();
  await expect(attempt()).rejects.toThrow(pattern);
  expect(h.currentText()).toBe(before);
  expect(h.versions()).toEqual(['2.0.0']);
}

describe('add-on installer v2', () => {
  it('installs a signed package into versions/<version>, switching current.json and keeping the previous version', async () => {
    const h = harness();
    expect((await installBaseline(h, '2.0.0')).version).toBe('2.0.0');
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.0', 'index.mjs'))).toBe(true);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.0', 'manifest.json'))).toBe(true);
    expect(h.current()).toEqual({ version: '2.0.0', previous: null });
    const summary = h.registry.getSummary(ADDON_ID);
    expect(summary.external).toBe(true);
    expect(summary.state).toBe('active');
    expect(summary.manifest.version).toBe('2.0.0');

    await installBaseline(h, '2.0.1');
    expect(h.current()).toEqual({ version: '2.0.1', previous: '2.0.0' });

    await installBaseline(h, '2.0.2');
    expect(h.current()).toEqual({ version: '2.0.2', previous: '2.0.1' });
    expect(h.versions()).toEqual(['2.0.1', '2.0.2']);
    expect(h.registry.getSummary(ADDON_ID).manifest.version).toBe('2.0.2');

    // The grant request carries the app's version, sdk, flavor and platform; `version` only when asked for.
    await installBaseline(h, '2.0.3');
    expect(h.server.downloadBodies.at(-1)).toEqual({
      appVersion: '1.0.0', sdkVersion: 2, flavor: 'commercial', platform: 'win32',
    });
    const h2 = harness();
    h2.server.servePackage(buildPackage({ version: '2.0.0' }));
    await h2.installer.installFromRegistry(ADDON_ID, '2.0.0');
    expect(h2.server.downloadBodies.at(-1)).toEqual({
      version: '2.0.0', appVersion: '1.0.0', sdkVersion: 2, flavor: 'commercial', platform: 'win32',
    });
  });

  it('fetches and verifies the signed catalog', async () => {
    const h = harness();
    const pkg = buildPackage({ version: '2.0.0' });
    h.server.serveCatalog(catalogFor([release(pkg)]));
    const catalog = await h.installer.fetchCatalog();
    expect(catalog.addons[0]?.releases[0]?.version).toBe('2.0.0');
    expect(h.server.catalogUrls).toEqual([`${BASE}/v2/catalog?appVersion=1.0.0&flavor=commercial`]);
  });

  it('refuses a catalog signed by an untrusted key, or past its expiry', async () => {
    const h = harness();
    const pkg = buildPackage({ version: '2.0.0' });
    const rogue = generateSigningKey();
    h.server.serveCatalog(catalogFor([release(pkg)], { signer: { kid: rogue.kid, privateKeyPem: rogue.privateKeyPem } }));
    await expect(h.installer.fetchCatalog()).rejects.toThrow(/^Add-on catalog signature is not valid$/);

    h.server.serveCatalog(catalogFor([release(pkg)], { expiresAt: NOW - 1 }));
    await expect(h.installer.fetchCatalog()).rejects.toThrow(/^Add-on catalog has expired$/);
  });

  it('refuses a grant larger than the package limit before downloading', async () => {
    const h = harness();
    await installBaseline(h);
    h.server.patchGrant(g => ({ ...g, size: MAX_PACKAGE_BYTES + 1 }));
    let downloaded = false;
    h.server.servePackageBody(() => {
      downloaded = true;
      return new Response(bodyOf(buildPackage({ version: '2.0.1' }).bytes));
    });
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /^Add-on package is too large$/);
    expect(downloaded).toBe(false);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('stops a download that runs past the granted size and cancels the stream', async () => {
    const h = harness();
    const pkg = await installBaseline(h);
    const longer: Uint8Array[] = [pkg.bytes];
    for (let i = 0; i < 64; i++) longer.push(new Uint8Array(1024));
    const stream = bodyStream(longer);
    h.server.servePackage(buildPackage({ version: '2.0.1' }));
    h.server.servePackageBody(() => new Response(stream.body));
    // The grant keeps the baseline package's size, so the first extra chunk is refused.
    h.server.patchGrant(g => ({ ...g, size: pkg.bytes.byteLength }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /larger than its grant/i);
    expect(stream.state.cancelled).toBe(true);
    expect(stream.state.pulled).toBeLessThan(longer.length);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('refuses a truncated download, a missing body and a SHA-256 that does not match the grant', async () => {
    const h = harness();
    const baseline = await installBaseline(h);
    const next = buildPackage({ version: '2.0.1' });

    h.server.servePackage(next);
    h.server.servePackageBody(() => new Response(null));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /has no body/i);

    h.server.servePackageBody(() => new Response(bodyOf(next.bytes.subarray(0, 64))));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /smaller than its grant/i);

    h.server.servePackageBody(() => new Response(bodyOf(baseline.bytes)));
    h.server.patchGrant(g => ({ ...g, sha256: 'f'.repeat(64) }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /SHA-256 does not match/i);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('refuses a grant without a SHA-256', async () => {
    const h = harness();
    await installBaseline(h);
    h.server.servePackage(buildPackage({ version: '2.0.1' }));
    h.server.patchGrant(g => {
      const { sha256: _sha256, ...rest } = g;
      return rest;
    });
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /^Add-on download grant has no SHA-256$/);
  });

  it('refuses a package whose manifest does not name the granted id or version', async () => {
    const h = harness();
    await installBaseline(h);

    const otherId = buildPackage({ version: '2.0.1', id: 'acme.something-else' });
    h.server.servePackage(otherId);
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /declares a different id/i);

    const next = buildPackage({ version: '2.0.1' });
    h.server.servePackage(next);
    h.server.patchGrant(g => ({ ...g, version: '2.0.0' }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /declares version/i);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('refuses package file paths that could escape the version directory', async () => {
    const h = harness();
    await installBaseline(h);
    for (const path of ['../evil.mjs', 'C:evil.mjs', '/etc/evil.mjs', 'lib/../../evil.mjs']) {
      const pkg = buildPackage({ version: '2.0.1', files: { [path]: Buffer.from('evil') } });
      h.server.servePackage(pkg);
      await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /unsafe file path/i);
    }
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('refuses a package signed with any key but an add-on key', async () => {
    const h = harness();
    await installBaseline(h);
    h.server.servePackage(buildPackage({ version: '2.0.1', signer: registrySigner }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /signature/i);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('refuses an unsupported sdkVersion and a package that needs a newer app', async () => {
    const h = harness();
    await installBaseline(h);

    h.server.servePackage(buildPackage({ version: '2.0.1', sdkVersion: 3 }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /SDK/i);

    h.server.servePackage(buildPackage({ version: '2.0.1', minAppVersion: '99.0.0' }));
    await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), /needs Chartwizard 99\.0\.0/);
    expect(existsSync(join(h.addonRoot, 'versions', '2.0.1'))).toBe(false);
  });

  it('maps every download-grant error to its message', async () => {
    const h = harness();
    await installBaseline(h);
    h.server.servePackage(buildPackage({ version: '2.0.1' }));
    const cases: { status: number; body: unknown; pattern: RegExp }[] = [
      { status: 401, body: { error: 'unauthorized' }, pattern: /^Sign in to Chartwizard to install add-ons\.$/ },
      { status: 403, body: { error: 'entitlement_required', entitlementId: ENTITLEMENT_IDS.proResearch }, pattern: /^An active subscription is required to install "chartwizard\.pro-research"\.$/ },
      { status: 409, body: { error: 'app_too_old', minAppVersion: '9.9.9' }, pattern: /^Update Chartwizard to 9\.9\.9 or later to install this add-on\.$/ },
      { status: 410, body: { error: 'version_revoked' }, pattern: /^That version was withdrawn\.$/ },
      { status: 503, body: { error: 'bundle_unavailable' }, pattern: /^The add-on registry is unavailable \(503\)\.$/ },
      { status: 418, body: {}, pattern: /^The add-on registry is unavailable \(418\)\.$/ },
    ];
    for (const c of cases) {
      h.server.failGrant(c.status, c.body);
      await expectRefused(h, () => h.installer.installFromRegistry(ADDON_ID), c.pattern);
      h.server.resetGrant();
    }
    expect(h.versions()).toEqual(['2.0.0']);
  });

  it('switches back to the previous version when the new one fails to activate', async () => {
    const h = harness();
    await installBaseline(h, '2.0.0');
    const bad = buildPackage({ version: '2.0.1', entry: throwingEntry });
    h.server.servePackage(bad);

    await expect(h.installer.installFromRegistry(ADDON_ID))
      .rejects.toThrow(/^Pro Research 2\.0\.1 failed to start; kept 2\.0\.0$/);
    expect(h.current()).toEqual({ version: '2.0.0', previous: null });
    expect(h.versions()).toEqual(['2.0.0']);
    const summary = h.registry.getSummary(ADDON_ID);
    expect(summary.manifest.version).toBe('2.0.0');
    expect(summary.state).toBe('active');
    expect(summary.status.headline).toBe('Pro Research 2.0.0');

    // Nothing to roll back to once the failed version is gone.
    expect(await h.installer.rollback(ADDON_ID)).toBeNull();

    // A module that throws while it is imported fails to load the same way.
    const brokenImport = buildPackage({ version: '2.0.2', entry: 'throw new Error("broken at import");\nexport default {};' });
    h.server.servePackage(brokenImport);
    await expect(h.installer.installFromRegistry(ADDON_ID))
      .rejects.toThrow(/^Pro Research 2\.0\.2 failed to start; kept 2\.0\.0$/);
    expect(h.current()).toEqual({ version: '2.0.0', previous: null });
    expect(h.registry.getSummary(ADDON_ID).state).toBe('active');

    // With no previous version there is nothing to keep: the install leaves nothing registered or pointed at.
    const fresh = harness();
    fresh.server.servePackage(buildPackage({ version: '2.0.0', entry: throwingEntry }));
    await expect(fresh.installer.installFromRegistry(ADDON_ID))
      .rejects.toThrow(/^Pro Research 2\.0\.0 failed to start$/);
    expect(fresh.current()).toBeNull();
    expect(fresh.versions()).toEqual([]);
    expect(fresh.registry.has(ADDON_ID)).toBe(false);
  });

  it('rolls back to the recorded previous version and reloads it', async () => {
    const h = harness();
    await installBaseline(h, '2.0.0');
    await installBaseline(h, '2.0.1');
    expect(h.registry.getSummary(ADDON_ID).manifest.version).toBe('2.0.1');

    const summary = await h.installer.rollback(ADDON_ID);
    expect(summary?.manifest.version).toBe('2.0.0');
    expect(summary?.state).toBe('active');
    expect(h.registry.getSummary(ADDON_ID).manifest.version).toBe('2.0.0');
    expect(h.current()).toEqual({ version: '2.0.0', previous: null });
    expect(h.versions()).toEqual(['2.0.0']);
    expect(await h.installer.rollback(ADDON_ID)).toBeNull();
  });

  it('installs a local add-on folder into the versioned layout and uninstalls it', async () => {
    const h = harness({ allowUnsignedCommunity: true });
    const source = join(h.dir, 'acme-local');
    mkdirSync(source, { recursive: true });
    const manifest = (version: string): Record<string, unknown> => ({
      sdkVersion: 2,
      id: 'acme.local',
      name: 'Acme Local',
      version,
      publisher: 'Acme',
      description: 'Local test add-on',
      tier: 'community',
      capabilities: [],
      markets: ['IDX'],
      permissions: [],
      settingsSchema: [],
      main: 'index.mjs',
    });
    writeFileSync(join(source, 'manifest.json'), JSON.stringify(manifest('1.0.0')), 'utf8');
    writeFileSync(join(source, 'index.mjs'), activateEntry('Acme running'), 'utf8');

    const summary = await h.installer.installFromLocalDir(source);
    expect(summary.manifest.id).toBe('acme.local');
    expect(summary.state).toBe('active');
    const localRoot = join(h.installRoot, 'acme.local');
    expect(JSON.parse(readFileSync(join(localRoot, 'current.json'), 'utf8'))).toEqual({ version: '1.0.0', previous: null });
    expect(existsSync(join(localRoot, 'versions', '1.0.0', 'index.mjs'))).toBe(true);

    writeFileSync(join(source, 'manifest.json'), JSON.stringify(manifest('1.1.0')), 'utf8');
    await h.installer.installFromLocalDir(source);
    expect(JSON.parse(readFileSync(join(localRoot, 'current.json'), 'utf8'))).toEqual({ version: '1.1.0', previous: '1.0.0' });

    await h.installer.uninstall('acme.local');
    expect(h.registry.has('acme.local')).toBe(false);
    expect(existsSync(localRoot)).toBe(false);
  });

  it('scans the current.json version of each installed add-on and still reads a community folder', async () => {
    const h = harness({ allowUnsignedCommunity: true });
    await installBaseline(h, '2.0.0');

    // A local community add-on lives directly in `<id>/` with its manifest.json, as before.
    const community = join(h.installRoot, 'acme.community');
    mkdirSync(community, { recursive: true });
    writeFileSync(join(community, 'manifest.json'), JSON.stringify({
      sdkVersion: 1,
      id: 'acme.community',
      name: 'Acme Community',
      version: '1.0.0',
      publisher: 'Acme',
      description: 'Community add-on',
      tier: 'community',
      capabilities: [],
      markets: ['IDX'],
      permissions: [],
      settingsSchema: [],
      main: 'index.mjs',
    }), 'utf8');
    writeFileSync(join(community, 'index.mjs'), 'export default { activate() { return { deactivate() {}, getStatus() { return { ready: true }; } }; } };', 'utf8');

    // The old `<id>/current/` layout is no longer read.
    const legacy = join(h.installRoot, 'acme.legacy', 'current');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'manifest.json'), JSON.stringify({
      sdkVersion: 1, id: 'acme.legacy', name: 'Legacy', version: '1.0.0', publisher: 'Acme', description: '',
      tier: 'community', capabilities: [], markets: ['IDX'], permissions: [], settingsSchema: [], main: 'index.mjs',
    }), 'utf8');
    writeFileSync(join(legacy, 'index.mjs'), 'export default { activate() { return { deactivate() {}, getStatus() { return {}; } }; } };', 'utf8');

    // A current.json naming a version that is not on disk is skipped, not thrown.
    mkdirSync(join(h.installRoot, 'acme.broken'), { recursive: true });
    writeFileSync(join(h.installRoot, 'acme.broken', 'current.json'), JSON.stringify({ version: '9.9.9', previous: null }), 'utf8');

    const loaded = await scanExternalAddons(h.installRoot, {
      trustedKeys: addonKeys, allowUnsignedCommunity: true, log: quietLog,
    });
    expect(loaded.map(a => `${a.manifest.id}@${a.manifest.version}`).sort())
      .toEqual(['acme.community@1.0.0', 'chartwizard.pro-research@2.0.0']);
  });

  it('supports async token providers in createRelayClient', async () => {
    let seenAuth = '';
    const client = createRelayClient({
      baseUrl: 'https://relay.test',
      token: async () => 'v2-async-access-token',
      timeoutMs: 5000,
      fetch: async (_url, init) => {
        seenAuth = (init?.headers as Record<string, string>)?.authorization ?? '';
        return new Response(JSON.stringify({ linked: true, status: 'active', currentPeriodEnd: null, autoRenew: true }), { status: 200 });
      },
    });
    const status = await client.status();
    expect(status.status).toBe('active');
    expect(seenAuth).toBe('Bearer v2-async-access-token');
  });
});
