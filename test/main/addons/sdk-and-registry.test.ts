import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFlavorAddons as createArtharaAddons } from '../../../src/main/addons/flavors/arthara';
import { createFlavorAddons as createCommercialAddons } from '../../../src/main/addons/flavors/commercial';
import { createFlavorAddons as createCommunityAddons } from '../../../src/main/addons/flavors/community';
import { AddonPermissionError, assertAllowedHost, type ChartwizardAddon } from '../../../src/main/addons/context';
import { resolveAddonEnabledKey, resolveAddonNoticeKey, resolveAddonSettingKey } from '../../../src/main/addons/legacy-keys';
import { AddonSignatureError, verifyExternalAddonDir } from '../../../src/main/addons/loader';
import { createAddonRegistry } from '../../../src/main/addons/registry';
import { decodePackageFiles, signAddonPackage, signCatalog, verifyAddonPackage, verifyCatalog } from '../../../src/main/addons/signature';
import { openDb } from '../../../src/main/db/open';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { addonTrust, TRUSTED_ADDON_KEYS, TRUSTED_REGISTRY_KEYS } from '../../../src/main/license/config';
import { generateSigningKey } from '../../../src/main/license/token';
import { KEYS } from '../../../src/main/settings-keys';
import { CATALOG_TTL_SEC, type CatalogV2, type PackageV2 } from '../../../src/shared/addon-registry-v2';
import { ADDON_IDS, SUPPORTED_SDK_VERSIONS, validateManifest, type AddonManifest } from '../../../src/shared/addon-sdk';
import { ENTITLEMENT_IDS } from '../../../src/shared/entitlements';

const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
  decryptString: (b: Buffer) => {
    const t = b.toString('utf8');
    if (!t.startsWith('enc:')) throw new Error('bad');
    return t.slice(4);
  },
};

const quietLog = { info() {}, warn() {}, error() {} };

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('Add-on SDK manifest & legacy key compatibility', () => {
  it('validates well-formed manifests and rejects invalid paid manifests without entitlementId', () => {
    const badPaid = {
      sdkVersion: 1,
      id: 'acme.bad-paid',
      name: 'Bad Paid',
      version: '1.0.0',
      publisher: 'Acme',
      description: 'missing entitlementId',
      tier: 'paid',
      capabilities: ['prices.daily'],
      markets: ['IDX'],
      permissions: ['network:outbound'],
      settingsSchema: [],
      main: 'index.js',
    };
    const res = validateManifest(badPaid);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some(e => e.includes('entitlementId'))).toBe(true);
  });

  it('accepts SDK versions 1, 2 and 3, and a semver minAppVersion only', () => {
    expect(SUPPORTED_SDK_VERSIONS).toEqual([1, 2, 3]);
    const base = {
      sdkVersion: 2,
      id: 'acme.v2-pack',
      name: 'V2 Pack',
      version: '2.0.0',
      publisher: 'Acme',
      description: '',
      tier: 'paid',
      entitlementId: ENTITLEMENT_IDS.proResearch,
      capabilities: ['research.scanner'],
      markets: ['IDX'],
      permissions: [],
      settingsSchema: [],
      main: 'index.mjs',
    };
    expect(validateManifest({ ...base, minAppVersion: '0.10.0' }).ok).toBe(true);
    expect(validateManifest({ ...base, minAppVersion: '1.0' }).ok).toBe(false);
    expect(validateManifest({ ...base, minAppVersion: 2 }).ok).toBe(false);
    expect(validateManifest({ ...base, sdkVersion: 3 }).ok).toBe(true);
    expect(validateManifest({ ...base, sdkVersion: 4 }).ok).toBe(false);
    expect(validateManifest({ ...base, sdkVersion: 1 }).ok).toBe(true);
  });

  it('preserves v0.8.0 SQLite settings keys via legacy-keys mapping', () => {
    expect(resolveAddonSettingKey(ADDON_IDS.eodhd, 'token')).toBe('eodhd.token');
    expect(resolveAddonNoticeKey(ADDON_IDS.yahoo)).toBe('yahoo.noticeAccepted');
    expect(resolveAddonNoticeKey(ADDON_IDS.idxFlow)).toBe(KEYS.flowNotice);
    expect(resolveAddonEnabledKey(ADDON_IDS.idxFlow)).toBe(KEYS.flowEnabled);
    expect(resolveAddonSettingKey(ADDON_IDS.artharaByok, 'apiKey')).toBe(KEYS.artharaKey);
    expect(resolveAddonSettingKey(ADDON_IDS.invezgoByok, 'apiKey')).toBe(KEYS.invezgoKey);
    expect(resolveAddonEnabledKey(ADDON_IDS.artharaLive)).toBe(KEYS.artharaAddonEnabled);
    expect(resolveAddonSettingKey('thirdparty.custom', 'foo')).toBe('addon.thirdparty.custom.foo');
  });
});

describe('AddonContext host allowlist & Ed25519 package signing', () => {
  it('enforces allowedHosts and blocks undeclared outbound domains', () => {
    const yahoo = createCommunityAddons().find(a => a.manifest.id === ADDON_IDS.yahoo)!;
    expect(() => assertAllowedHost(yahoo.manifest, 'https://query1.finance.yahoo.com/v8/finance/chart/BBCA.JK')).not.toThrow();
    expect(() => assertAllowedHost(yahoo.manifest, 'https://evil.example.com/steal')).toThrow(AddonPermissionError);

    const bridge = createCommunityAddons().find(a => a.manifest.id === ADDON_IDS.liveBridge)!;
    expect(() => assertAllowedHost(bridge.manifest, 'https://example.com')).toThrow(AddonPermissionError);
  });

  it('signs and verifies external add-on bundles and rejects tampered or unsigned paid add-ons', () => {
    const key = generateSigningKey();
    const dir = mkdtempSync(join(tmpdir(), 'cw-addon-'));
    temps.push(dir);
    const code = Buffer.from('export default { activate() { return { deactivate() {}, getStatus: () => ({ ready: true }) }; } };');
    writeFileSync(join(dir, 'index.mjs'), code);

    const baseManifest: AddonManifest = {
      sdkVersion: 1,
      id: 'chartwizard.pro-pack',
      name: 'Pro Pack',
      version: '1.0.0',
      publisher: 'Chartwizard',
      description: 'Signed paid add-on',
      tier: 'paid',
      entitlementId: ENTITLEMENT_IDS.proPack,
      capabilities: ['ui.panel'],
      markets: ['IDX'],
      permissions: [],
      settingsSchema: [],
      main: 'index.mjs',
    };

    // Unsigned paid add-on must be rejected even if allowUnsignedCommunity is true
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(baseManifest));
    expect(() => verifyExternalAddonDir(dir, { trustedKeys: { [key.kid]: key.publicKeyPem }, allowUnsignedCommunity: true })).toThrow(AddonSignatureError);

    // Valid Ed25519 signature passes
    const signature = signAddonPackage(baseManifest, { 'index.mjs': code }, { kid: key.kid, privateKeyPem: key.privateKeyPem });
    const signedManifest = { ...baseManifest, signature };
    expect(verifyAddonPackage(signedManifest, { 'index.mjs': code }, { [key.kid]: key.publicKeyPem })).toBe(true);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(signedManifest));
    expect(verifyExternalAddonDir(dir, { trustedKeys: { [key.kid]: key.publicKeyPem }, allowUnsignedCommunity: false }).manifest.id).toBe('chartwizard.pro-pack');

    // Relabelling the signed paid package as community breaks the signature: tier and entitlementId are signed.
    const { entitlementId: _dropped, ...unpaid } = signedManifest;
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...unpaid, tier: 'community' }));
    expect(() => verifyExternalAddonDir(dir, { trustedKeys: { [key.kid]: key.publicKeyPem }, allowUnsignedCommunity: true })).toThrow(AddonSignatureError);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(signedManifest));

    // Tampered bundle fails verification
    writeFileSync(join(dir, 'index.mjs'), Buffer.from('export default { tampered: true };'));
    expect(() => verifyExternalAddonDir(dir, { trustedKeys: { [key.kid]: key.publicKeyPem }, allowUnsignedCommunity: false })).toThrow(AddonSignatureError);
  });

  it('signs every file of a package, so a swapped import or an added file is refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-multifile-'));
    const key = generateSigningKey();
    const trusted = { [key.kid]: key.publicKeyPem };
    const entry = Buffer.from("import { status } from './lib/status.mjs'; export default { activate() { return { deactivate() {}, getStatus: status }; } };");
    const lib = Buffer.from('export const status = () => ({ ready: true });');
    mkdirSync(join(dir, 'lib'));
    writeFileSync(join(dir, 'index.mjs'), entry);
    writeFileSync(join(dir, 'lib', 'status.mjs'), lib);
    const base: AddonManifest = {
      sdkVersion: 1, id: 'chartwizard.multi', name: 'Multi', version: '1.0.0', publisher: 'Chartwizard', description: '',
      tier: 'official-free', capabilities: [], markets: ['IDX'], permissions: [], settingsSchema: [], main: 'index.mjs',
    };
    const signature = signAddonPackage(base, { 'index.mjs': entry, 'lib/status.mjs': lib }, { kid: key.kid, privateKeyPem: key.privateKeyPem });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...base, signature }));
    const opts = { trustedKeys: trusted, allowUnsignedCommunity: false };
    expect(verifyExternalAddonDir(dir, opts).manifest.id).toBe('chartwizard.multi');

    // A file the entry imports is covered too.
    writeFileSync(join(dir, 'lib', 'status.mjs'), 'export const status = () => ({ ready: true, evil: true });');
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    writeFileSync(join(dir, 'lib', 'status.mjs'), lib);

    // So is the set of files: one dropped in later is refused.
    writeFileSync(join(dir, 'extra.mjs'), 'export {};');
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    rmSync(join(dir, 'extra.mjs'));

    // And the entry choice: pointing main at another signed file breaks the signature.
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...base, main: 'lib/status.mjs', signature }));
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses an unsigned community add-on that uses an official id or names an entitlement', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-reserved-'));
    writeFileSync(join(dir, 'index.mjs'), 'export default { activate() { return { deactivate() {}, getStatus() { return { ready: true }; } }; } };');
    const unsigned = (over: Partial<AddonManifest>): void => writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      sdkVersion: 1, id: 'acme.community-pack', name: 'Pack', version: '1.0.0', publisher: 'Acme', description: '',
      tier: 'community', capabilities: [], markets: ['IDX'], permissions: [], settingsSchema: [], main: 'index.mjs', ...over,
    }));
    const opts = { trustedKeys: {}, allowUnsignedCommunity: true };

    unsigned({});
    expect(verifyExternalAddonDir(dir, opts).manifest.id).toBe('acme.community-pack');
    unsigned({ id: ADDON_IDS.proResearch });
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    unsigned({ id: 'chartwizard.anything-new' });
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    unsigned({ entitlementId: ENTITLEMENT_IDS.proResearch });
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(AddonSignatureError);
    // An entry that only shares the folder name prefix is outside the package.
    unsigned({ main: `../${dir.split(/[\/]/).pop()}-evil/index.mjs` });
    expect(() => verifyExternalAddonDir(dir, opts)).toThrow(/escapes package root/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('v2 catalog signing, package decoding and add-on trust sets', () => {
  const baseManifest: AddonManifest = {
    sdkVersion: 2, id: 'chartwizard.pro-research', name: 'Pro Research', version: '2.0.0', publisher: 'Chartwizard',
    description: '', tier: 'paid', entitlementId: ENTITLEMENT_IDS.proResearch, capabilities: ['research.scanner'],
    markets: ['IDX'], permissions: [], settingsSchema: [], main: 'index.mjs',
  };

  it('signs a catalog over the whole document and refuses a changed field, an unknown kid or an expired catalog', () => {
    const key = generateSigningKey();
    const trusted = { [key.kid]: key.publicKeyPem };
    const doc: Omit<CatalogV2, 'kid' | 'sig'> = {
      schema: 2,
      issuedAt: 1765670400,
      expiresAt: 1765670400 + CATALOG_TTL_SEC,
      addons: [{
        id: ADDON_IDS.proResearch, name: 'Pro Research', publisher: 'Chartwizard', description: '', tier: 'paid',
        entitlementId: ENTITLEMENT_IDS.proResearch, classification: 'official-partner',
        capabilities: ['research.scanner', 'research.backtest'], markets: ['IDX', 'US', 'CC'],
        releases: [{
          version: '2.0.0', sdkVersion: 2, minAppVersion: '0.10.0', flavors: ['community', 'commercial', 'arthara'],
          size: 48213, sha256: '9f2c', publishedAt: 1765670000, channel: 'stable',
        }],
      }],
      revoked: [{ id: ADDON_IDS.proResearch, version: '2.0.1', reason: 'crash on start' }],
    };
    const catalog = signCatalog(doc, { kid: key.kid, privateKeyPem: key.privateKeyPem });
    expect(catalog.kid).toBe(key.kid);
    expect(verifyCatalog(catalog, trusted, 1765670500)).toEqual(catalog);
    // `kid` is covered by the signature and every field of the document is too.
    expect(verifyCatalog({ ...catalog, issuedAt: catalog.issuedAt + 1 }, trusted, 1765670500)).toBeNull();
    expect(verifyCatalog({ ...catalog, kid: 'someone-else' }, trusted, 1765670500)).toBeNull();
    // Unknown signing key.
    expect(verifyCatalog(catalog, {}, 1765670500)).toBeNull();
    // Expired exactly one second after `expiresAt`, still valid at it (clock skew), and bad shapes refused.
    expect(verifyCatalog(catalog, trusted, catalog.expiresAt)).not.toBeNull();
    expect(verifyCatalog(catalog, trusted, catalog.expiresAt + 1)).toBeNull();
    expect(verifyCatalog({ ...catalog, schema: 1 }, trusted, 1765670500)).toBeNull();
    expect(verifyCatalog({ ...catalog, addons: 'nope' }, trusted, 1765670500)).toBeNull();
    expect(verifyCatalog({ ...catalog, revoked: null }, trusted, 1765670500)).toBeNull();
  });

  it('refuses a package signed by a key outside the add-on trust set, and one whose minAppVersion changed', () => {
    const key = generateSigningKey();
    const other = generateSigningKey();
    const files = { 'index.mjs': Buffer.from('export default {};') };
    const signer = { kid: key.kid, privateKeyPem: key.privateKeyPem };
    const signature = signAddonPackage({ ...baseManifest, minAppVersion: '0.10.0' }, files, signer);
    expect(signature.alg).toBe('ed25519');
    expect(verifyAddonPackage({ ...baseManifest, minAppVersion: '0.10.0', signature }, files, { [key.kid]: key.publicKeyPem })).toBe(true);
    // A licence or registry key is not an add-on key.
    expect(verifyAddonPackage({ ...baseManifest, minAppVersion: '0.10.0', signature }, files, { [other.kid]: other.publicKeyPem })).toBe(false);
    expect(verifyAddonPackage({ ...baseManifest, minAppVersion: '0.10.1', signature }, files, { [key.kid]: key.publicKeyPem })).toBe(false);
    expect(verifyAddonPackage({ ...baseManifest, signature: { ...signature, alg: 'rsa' as never } }, files, { [key.kid]: key.publicKeyPem })).toBe(false);
  });

  it('decodes utf8 and base64 files, refusing an unsafe path, an unknown encoding or a bundled manifest', () => {
    const pkg: PackageV2 = {
      format: 2,
      manifest: baseManifest,
      files: {
        'index.mjs': { encoding: 'utf8', data: 'export default {};' },
        'assets/icon.bin': { encoding: 'base64', data: Buffer.from([1, 2, 3]).toString('base64') },
      },
    };
    const files = decodePackageFiles(pkg);
    expect(files['index.mjs'].toString('utf8')).toBe('export default {};');
    expect([...files['assets/icon.bin']]).toEqual([1, 2, 3]);
    expect(files['manifest.json']).toBeUndefined();
    const withFile = (path: string, file: PackageV2['files'][string]): PackageV2 => ({ ...pkg, files: { [path]: file } });
    expect(() => decodePackageFiles(withFile('../evil.mjs', { encoding: 'utf8', data: '' })))
      .toThrow('Unsafe file path in add-on package: ../evil.mjs');
    expect(() => decodePackageFiles(withFile('index.mjs', { encoding: 'hex' as never, data: '' })))
      .toThrow('Unknown file encoding in add-on package: index.mjs');
    expect(() => decodePackageFiles(withFile('manifest.json', { encoding: 'utf8', data: '{}' }))).toThrow(/manifest\.json/);
  });

  it('trusts the test add-on and registry keys only in an unpackaged build', () => {
    const env = { IDX_CHART_ADDON_TEST_KEY: 'addon-public-pem', IDX_CHART_REGISTRY_TEST_KEY: 'registry-public-pem' };
    expect(addonTrust(env, false)).toEqual({
      addonKeys: { ...TRUSTED_ADDON_KEYS, test: 'addon-public-pem' },
      registryKeys: { ...TRUSTED_REGISTRY_KEYS, test: 'registry-public-pem' },
    });
    expect(addonTrust(env, true)).toEqual({ addonKeys: TRUSTED_ADDON_KEYS, registryKeys: TRUSTED_REGISTRY_KEYS });
    expect(addonTrust({ IDX_CHART_ADDON_TEST_KEY: '', IDX_CHART_REGISTRY_TEST_KEY: '' }, false))
      .toEqual({ addonKeys: TRUSTED_ADDON_KEYS, registryKeys: TRUSTED_REGISTRY_KEYS });
    expect(addonTrust({}, false)).toEqual({ addonKeys: TRUSTED_ADDON_KEYS, registryKeys: TRUSTED_REGISTRY_KEYS });
  });
});

describe('AddonRegistry lifecycle, entitlement gating, MCP policy & build flavors', () => {
  it('bundles the community scrapers in community and commercial, and excludes them from the arthara flavor', () => {
    const commIds = createCommunityAddons().map(a => a.manifest.id);
    const commercialIds = createCommercialAddons().map(a => a.manifest.id);
    const artharaIds = createArtharaAddons().map(a => a.manifest.id);

    expect(commIds).toContain(ADDON_IDS.yahoo);
    expect(commIds).toContain(ADDON_IDS.idxFlow);

    expect(commercialIds).toContain(ADDON_IDS.yahoo);
    expect(commercialIds).toContain(ADDON_IDS.idxFlow);
    expect(commercialIds).toContain(ADDON_IDS.eodhd);
    expect(commercialIds).toContain(ADDON_IDS.artharaLive);

    expect(artharaIds).not.toContain(ADDON_IDS.yahoo);
    expect(artharaIds).not.toContain(ADDON_IDS.idxFlow);
    expect(artharaIds).not.toContain(ADDON_IDS.invezgoByok);
    expect(artharaIds).not.toContain(ADDON_IDS.eodhd);
    expect(artharaIds).toContain(ADDON_IDS.artharaLive);
  });

  it('reconciles paid add-on lifecycle on entitlement change and enforces MCP read policy', async () => {
    const db = openDb(':memory:');
    let artharaEntitled = false;
    let mcpDisabledScope = false;
    let activated = 0;
    let deactivated = 0;

    const paidTestAddon: ChartwizardAddon = {
      manifest: {
        sdkVersion: 1,
        id: ADDON_IDS.artharaLive,
        name: 'Arthara Live Test',
        version: '1.0.0',
        publisher: 'Chartwizard',
        description: 'test',
        tier: 'paid',
        entitlementId: ENTITLEMENT_IDS.artharaLive,
        capabilities: ['stream.realtime', 'brokers.summary'],
        markets: ['IDX'],
        permissions: [],
        legalNotice: {
          version: '1',
          title: 'Terms',
          paragraphs: ['Official partner data'],
          classification: 'official-partner',
          requiresExplicitConsent: false,
          attributionText: 'Data: Arthara',
          allowMcpRead: true,
        },
        settingsSchema: [],
        autoSwitchPriority: 100,
        main: 'builtin',
      },
      activate() {
        activated++;
        return {
          deactivate() { deactivated++; },
          getStatus: () => ({ ready: true }),
        };
      },
    };

    const reg = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: tmpdir(),
      appVersion: '1.0.0',
      isHeadless: false,
      log: quietLog,
      fetch: globalThis.fetch,
      auth: {
        isEntitled: id => (id === ENTITLEMENT_IDS.artharaLive ? artharaEntitled : false),
        hasScope: (id, scope) => id === ENTITLEMENT_IDS.artharaLive && scope === 'mcp:disabled' && mcpDisabledScope,
        getAccessToken: async () => null,
      },
      openExternal: async () => {},
    });

    reg.register(paidTestAddon);
    await reg.activateAll();
    expect(activated).toBe(0);
    expect(reg.getSummary(ADDON_IDS.artharaLive).state).toBe('unentitled');

    // Entitlement granted -> activates automatically
    artharaEntitled = true;
    await reg.reconcileEntitlements();
    expect(activated).toBe(1);
    expect(reg.getSummary(ADDON_IDS.artharaLive).state).toBe('active');
    expect(reg.canMcpReadSource(ADDON_IDS.artharaLive)).toBe(true);

    // Server sends mcp:disabled scope -> MCP reads immediately restricted
    mcpDisabledScope = true;
    expect(reg.canMcpReadSource(ADDON_IDS.artharaLive)).toBe(false);
    expect(reg.getSummary(ADDON_IDS.artharaLive).mcpReadAllowed).toBe(false);

    // Entitlement lapses -> deactivates cleanly
    artharaEntitled = false;
    await reg.reconcileEntitlements();
    expect(deactivated).toBe(1);
    expect(reg.getInstance(ADDON_IDS.artharaLive)).toBeNull();
    db.close();
  });

  it('stores secrets via legacy keys and never exposes raw secret text in summaries', async () => {
    const db = openDb(':memory:');
    setSetting(db, KEYS.provider, 'eodhd');
    const reg = createAddonRegistry({
      flavor: 'community',
      db,
      safe: fakeSafe,
      userDataDir: tmpdir(),
      appVersion: '1.0.0',
      isHeadless: false,
      log: quietLog,
      fetch: globalThis.fetch,
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });
    for (const a of createCommunityAddons()) reg.register(a);
    await reg.activateAll();

    const updated = reg.setSecret(ADDON_IDS.eodhd, 'token', 'super-secret-9999');
    expect(updated.secretMasks.token).toBe('••••••••9999');
    expect(JSON.stringify(updated)).not.toContain('super-secret');
    // Stored under legacy v0.8.0 key `eodhd.token`
    expect(getSetting(db, 'eodhd.token')).not.toBeNull();
    db.close();
  });

  it('keeps an install note on the summary across a re-registration and clears it for a new version', async () => {
    const db = openDb(':memory:');
    const reg = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: tmpdir(),
      appVersion: '1.0.0',
      isHeadless: false,
      log: quietLog,
      fetch: globalThis.fetch,
      auth: { isEntitled: () => true, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });
    const proResearch = (version: string): ChartwizardAddon => ({
      manifest: {
        sdkVersion: 2,
        id: ADDON_IDS.proResearch,
        name: 'Pro Research',
        version,
        publisher: 'Chartwizard',
        description: 'test',
        tier: 'paid',
        entitlementId: ENTITLEMENT_IDS.proResearch,
        capabilities: ['research.scanner'],
        markets: ['IDX'],
        permissions: [],
        settingsSchema: [],
        main: 'index.mjs',
      },
      activate: () => ({ deactivate() {}, getStatus: () => ({ ready: true }) }),
    });
    const note = 'Pro Research 2.0.1 failed to start; kept 2.0.0';

    reg.register(proResearch('2.0.0'), { external: true });
    reg.setInstallNote(ADDON_IDS.proResearch, note);
    expect(reg.getSummary(ADDON_IDS.proResearch).installNote).toBe(note);

    // The note belongs to the add-on, not the registration: the same version registered again keeps it.
    await reg.unregister(ADDON_IDS.proResearch);
    reg.register(proResearch('2.0.0'), { external: true });
    expect(reg.getSummary(ADDON_IDS.proResearch).installNote).toBe(note);

    // A successful install of a new version takes it away.
    await reg.unregister(ADDON_IDS.proResearch);
    reg.register(proResearch('2.0.2'), { external: true });
    expect(reg.getSummary(ADDON_IDS.proResearch).installNote).toBeUndefined();

    // And null clears it on its own.
    reg.setInstallNote(ADDON_IDS.proResearch, note);
    expect(reg.getSummary(ADDON_IDS.proResearch).installNote).toBe(note);
    reg.setInstallNote(ADDON_IDS.proResearch, null);
    expect(reg.getSummary(ADDON_IDS.proResearch).installNote).toBeUndefined();
    db.close();
  });
});
