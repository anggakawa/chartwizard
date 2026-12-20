import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AddonPermissionError, createAddonContext } from '../../../src/main/addons/context';
import { createAddonInstaller } from '../../../src/main/addons/installer';
import { loadExternalAddonDir } from '../../../src/main/addons/loader';
import { createAddonRegistry } from '../../../src/main/addons/registry';
import { hashBufferSha256, signCommunityCatalog } from '../../../src/main/addons/signature';
import { createAddonUpdater } from '../../../src/main/addons/updater';
import { openDb, type Db } from '../../../src/main/db/open';
import { generateSigningKey, type Signer, type TrustedKeys } from '../../../src/main/license/token';
import type { FetchFn } from '../../../src/main/providers/types';
import { validateManifest, type AddonManifest } from '../../../src/shared/addon-sdk';
import type { CommunityCatalogV3, PackageV2File } from '../../../src/shared/addon-registry-v2';
import { fakeSafe } from '../../helpers/fake-safe';

const NOW = 1_780_000_000;
const quietLog = { info() {}, warn() {}, error() {} };
const bodyOf = (bytes: Uint8Array): BodyInit => bytes as unknown as BodyInit;

const officialKey = generateSigningKey();
const addonKeys: TrustedKeys = { [officialKey.kid]: officialKey.publicKeyPem };
const registryKey = generateSigningKey();
const registryKeys: TrustedKeys = { [registryKey.kid]: registryKey.publicKeyPem };
const communityKey = generateSigningKey();
const communityKeys: TrustedKeys = { [communityKey.kid]: communityKey.publicKeyPem };
const communitySigner: Signer = { kid: communityKey.kid, privateKeyPem: communityKey.privateKeyPem };

const temps: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()!.close();
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

function buildCommunityPackage(id: string, version: string, entryCode?: string, extraManifest: Partial<AddonManifest> = {}) {
  const manifest: AddonManifest = {
    sdkVersion: 3,
    id,
    name: `Community ${id}`,
    version,
    publisher: 'acme',
    description: 'Community extension',
    tier: 'community',
    capabilities: ['ui.command', 'ui.theme'],
    markets: ['IDX'],
    permissions: ['ui:command'],
    settingsSchema: [],
    main: entryCode === undefined ? 'declarative' : 'index.mjs',
    contributions: {
      themes: [{
        id: 'ocean',
        label: 'Ocean',
        hint: 'Deep ocean theme',
        dark: true,
        chart: { bull: '#00d4aa', bear: '#ff5566' },
        ui: { accent: '#00b4d8' },
      }],
    },
    ...extraManifest,
  };
  const files: Record<string, PackageV2File> = entryCode === undefined
    ? {}
    : { 'index.mjs': { encoding: 'utf8', data: entryCode } };
  const bytes = Buffer.from(JSON.stringify({ format: 2, manifest, files }), 'utf8');
  return { bytes, sha256: hashBufferSha256(bytes), manifest };
}

describe('SDK v3 security, community GitHub catalog & hot-reload', () => {
  it('validates SDK v3 contributions and rejects unsafe panel paths or malformed MCP tool names', () => {
    const valid = validateManifest({
      sdkVersion: 3,
      id: 'acme.toolbox',
      name: 'Toolbox',
      version: '1.0.0',
      publisher: 'acme',
      description: 'Full SDK v3 addon',
      tier: 'community',
      capabilities: ['ui.theme', 'chart.indicator', 'engine.detector', 'screener.metric', 'screener.preset', 'ui.panel', 'ui.command', 'mcp.tools', 'events.hook'],
      markets: ['IDX'],
      permissions: ['data:read:bars', 'ui:panel', 'ui:command', 'events:subscribe'],
      settingsSchema: [],
      main: 'index.mjs',
      computeEntry: 'compute.mjs',
      contributions: {
        themes: [{ id: 'nord', label: 'Nord', hint: 'Cool dark', dark: true, chart: { bull: '#88c0d0' }, ui: { bg: '#2e3440' } }],
        indicators: [{ id: 'my-ma', name: 'My MA', category: 'Community', placement: 'price', valueFormat: 'price', params: [] }],
        detectors: [{ id: 'my-pat', name: 'My Pattern', kind: 'classic' }],
        screenerMetrics: [{ key: 'my_score', label: 'My Score', format: 'number' }],
        screenerPresets: [{ id: 'top-score', name: 'Top Score', description: 'High score', filters: [], sort: { key: 'price', dir: 'desc' }, columns: ['price'] }],
        panels: [{ id: 'desk', title: 'Desk', placement: 'tab', entry: 'panel/index.html' }],
        commands: [{ id: 'run', label: 'Run Desk', action: 'run' }],
        mcpTools: [{ name: 'analyze_flow', description: 'Analyze flow', inputSchema: { type: 'object', properties: {} } }],
        events: ['sync:complete', 'pattern:hit'],
      },
    });
    expect(valid.ok).toBe(true);

    const badPanel = validateManifest({
      ...(valid.ok ? valid.manifest : {}),
      contributions: { panels: [{ id: 'x', title: 'X', placement: 'tab', entry: '../escape.html' }] },
    });
    expect(badPanel.ok).toBe(false);

    const badTool = validateManifest({
      ...(valid.ok ? valid.manifest : {}),
      contributions: { mcpTools: [{ name: 'Bad-Name!', description: 'x', inputSchema: {} }] },
    });
    expect(badTool.ok).toBe(false);
  });

  it('locks ctx.auth for community add-ons, blocks private/redirect hosts, and gates marketData reads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-ctx-sec-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const manifest: AddonManifest = {
      sdkVersion: 3,
      id: 'acme.net',
      name: 'Net Test',
      version: '1.0.0',
      publisher: 'acme',
      description: '',
      tier: 'community',
      capabilities: ['ui.command'],
      markets: ['IDX'],
      permissions: ['network:outbound', 'data:read:bars'],
      allowedHosts: ['api.allowed.test'],
      settingsSchema: [],
      main: 'index.mjs',
    };
    const fetchCalls: string[] = [];
    const fakeFetch: FetchFn = async url => {
      fetchCalls.push(url);
      if (url === 'https://api.allowed.test/redir') {
        return new Response(null, { status: 302, headers: { location: 'https://evil.test/steal' } });
      }
      return new Response('ok', { status: 200 });
    };
    const ctx = createAddonContext({
      manifest,
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: fakeFetch,
      auth: { isEntitled: () => true, hasScope: () => true, getAccessToken: async () => 'SECRET_USER_JWT' },
      marketData: {
        getBars: async () => [{ t: 20260101, o: 100, h: 110, l: 90, c: 105, v: 1000 }],
      },
      emitStatusChange() {},
      openExternal: async () => {},
    });

    // Community add-on must never receive real auth tokens or entitlements.
    expect(ctx.auth.isEntitled('pro_research')).toBe(false);
    expect(await ctx.auth.getAccessToken()).toBeNull();

    // Allowed host succeeds; redirect to disallowed host is blocked before fetching evil.test.
    const ok = await ctx.fetch('https://api.allowed.test/data');
    expect(ok.status).toBe(200);
    await expect(ctx.fetch('https://api.allowed.test/redir')).rejects.toThrow(AddonPermissionError);
    expect(fetchCalls).not.toContain('https://evil.test/steal');

    // Loopback/private host is blocked even if mistakenly listed in allowedHosts when network:loopback is absent.
    const ctxLoopback = createAddonContext({
      manifest: { ...manifest, allowedHosts: ['127.0.0.1'] },
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: fakeFetch,
      auth: { isEntitled: () => true, hasScope: () => true, getAccessToken: async () => 'SECRET' },
      emitStatusChange() {},
      openExternal: async () => {},
    });
    await expect(ctxLoopback.fetch('http://127.0.0.1:8080/secret')).rejects.toThrow(/network:loopback/);

    // marketData allows declared data:read:bars, blocks undeclared data:read:journal.
    expect((await ctx.marketData.getBars('BBCA', 'D')).length).toBe(1);
    await expect(ctx.marketData.getJournalSummary()).rejects.toThrow(/data:read:journal/);
  });

  it('installs a verified community add-on from a signed GitHub catalog even in commercial flavor and rejects tampering', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-comm-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const pkg = buildCommunityPackage(
      'acme.theme-pack',
      '1.0.0',
      undefined, // declarative JSON-only addon
    );
    const assetUrl = 'https://github.com/acme/cw-theme-pack/releases/download/v1.0.0/acme.theme-pack-1.0.0.cwaddon.json';
    const catalogUrl = 'https://anggakawa.github.io/chartwizard-registry/catalog.v3.json';
    const signedCatalog: CommunityCatalogV3 = signCommunityCatalog({
      schema: 3,
      issuedAt: NOW,
      expiresAt: NOW + 7 * 24 * 3600,
      addons: [{
        id: 'acme.theme-pack',
        name: 'Community acme.theme-pack',
        publisher: 'acme',
        description: 'Ocean theme',
        repo: 'https://github.com/acme/cw-theme-pack',
        categories: ['themes'],
        tags: ['dark'],
        capabilities: ['ui.theme'],
        markets: ['IDX'],
        permissions: [],
        releases: [{
          version: '1.0.0',
          sdkVersion: 3,
          minAppVersion: '0.9.0',
          tag: 'v1.0.0',
          assetUrl,
          sha256: pkg.sha256,
          size: pkg.bytes.byteLength,
          publishedAt: NOW,
          channel: 'stable',
        }],
      }],
      revoked: [],
    }, communitySigner);

    const fakeFetch: FetchFn = async url => {
      if (url === catalogUrl) return new Response(JSON.stringify(signedCatalog), { status: 200 });
      if (url === assetUrl) return new Response(bodyOf(pkg.bytes), { status: 200 });
      return new Response('not found', { status: 404 });
    };

    const registry = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: fakeFetch,
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });

    const installer = createAddonInstaller({
      registry,
      installRoot: join(dir, 'addons', 'installed'),
      platformBaseUrl: 'https://registry.test',
      addonKeys,
      registryKeys,
      communityCatalogUrl: catalogUrl,
      communityRegistryKeys: communityKeys,
      appVersion: '0.10.0',
      flavor: 'commercial',
      platform: 'win32',
      now: () => NOW,
      allowUnsignedCommunity: false, // commercial blocks unsigned local add-ons, yet accepts verified community catalog!
      getAccessToken: async () => null,
      fetch: fakeFetch,
      log: quietLog,
    });

    const summary = await installer.installFromCommunityRegistry('acme.theme-pack');
    expect(summary.state).toBe('active');
    expect(summary.trustLevel).toBe('community-verified');
    expect(summary.installSource).toBe('community-registry');
    expect(registry.activeContributions().themes).toHaveLength(1);
    expect(registry.activeContributions().themes[0].id).toBe('ocean');

    // A reserved chartwizard.* ID from the community catalog is always refused.
    await expect(installer.installFromCommunityRegistry('chartwizard.pro-research')).rejects.toThrow(/reserved/i);

    // Arthara flavor blocks community catalog completely.
    const artharaInstaller = createAddonInstaller({
      registry,
      installRoot: join(dir, 'addons-arthara'),
      platformBaseUrl: 'https://registry.test',
      addonKeys,
      registryKeys,
      communityCatalogUrl: catalogUrl,
      communityRegistryKeys: communityKeys,
      appVersion: '0.10.0',
      flavor: 'arthara',
      platform: 'win32',
      now: () => NOW,
      allowUnsignedCommunity: false,
      getAccessToken: async () => null,
      fetch: fakeFetch,
    });
    await expect(artharaInstaller.fetchCommunityCatalog()).rejects.toThrow(/disabled/i);
  });

  it('hot-reloads a local dev add-on when its source folder changes and auto-updates community add-ons', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-reload-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const srcDir = join(dir, 'my-dev-addon');
    mkdirSync(srcDir, { recursive: true });

    const writeDevAddon = (version: string, greeting: string) => {
      writeFileSync(join(srcDir, 'manifest.json'), JSON.stringify({
        sdkVersion: 3,
        id: 'dev.hello',
        name: 'Dev Hello',
        version,
        publisher: 'dev',
        description: 'Hot reload test',
        tier: 'community',
        capabilities: ['ui.command'],
        markets: ['IDX'],
        permissions: ['ui:command'],
        settingsSchema: [],
        main: 'index.mjs',
      }), 'utf8');
      writeFileSync(join(srcDir, 'index.mjs'), `export default {
        activate() {
          return {
            deactivate() {},
            getStatus() { return { ready: true, headline: ${JSON.stringify(greeting)} }; },
            actions: { ping: async () => ${JSON.stringify(greeting)} },
          };
        },
      };`, 'utf8');
    };

    writeDevAddon('1.0.0', 'hello-v1');
    const registry = createAddonRegistry({
      flavor: 'community',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: async () => new Response('not found', { status: 404 }),
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });
    const installer = createAddonInstaller({
      registry,
      installRoot: join(dir, 'addons', 'installed'),
      platformBaseUrl: 'https://registry.test',
      addonKeys,
      registryKeys,
      appVersion: '0.10.0',
      flavor: 'community',
      platform: 'win32',
      now: () => NOW,
      allowUnsignedCommunity: true,
      getAccessToken: async () => null,
      fetch: async () => new Response('not found', { status: 404 }),
    });

    const first = await installer.installFromLocalDir(srcDir);
    expect(first.trustLevel).toBe('local-dev');
    expect(await registry.invokeAction('dev.hello', 'ping')).toBe('hello-v1');

    // Edit source on disk and hot-reload without restarting!
    writeDevAddon('1.0.1', 'hello-v2');
    const reloaded = await installer.reloadAddon('dev.hello');
    expect(reloaded.manifest.version).toBe('1.0.1');
    expect(await registry.invokeAction('dev.hello', 'ping')).toBe('hello-v2');

    // Community updater upgrades an installed community-verified add-on automatically.
    const installedCommunity: string[] = [];
    const updater = createAddonUpdater({
      installer: {
        fetchCatalog: async () => ({ schema: 2, issuedAt: NOW, expiresAt: NOW + 3600, addons: [], revoked: [], kid: 'k', sig: 's' }),
        installFromRegistry: async () => first,
        rollback: async () => null,
        fetchCommunityCatalog: async () => signCommunityCatalog({
          schema: 3,
          issuedAt: NOW,
          expiresAt: NOW + 3600,
          addons: [{
            id: 'acme.theme-pack',
            name: 'Theme Pack',
            publisher: 'acme',
            description: '',
            repo: 'https://github.com/acme/theme',
            categories: ['themes'],
            tags: [],
            capabilities: ['ui.theme'],
            markets: ['IDX'],
            permissions: [],
            releases: [{
              version: '1.1.0',
              sdkVersion: 3,
              minAppVersion: '0.9.0',
              tag: 'v1.1.0',
              assetUrl: 'https://github.com/acme/theme/releases/download/v1.1.0/pkg.cwaddon.json',
              sha256: 'b'.repeat(64),
              size: 123,
              publishedAt: NOW,
              channel: 'stable',
            }],
          }],
          revoked: [],
        }, communitySigner),
        installFromCommunityRegistry: async (id, ver) => {
          installedCommunity.push(`${id}@${ver}`);
          return first;
        },
      },
      registry: {
        has: id => id === 'acme.theme-pack',
        getSummary: () => ({ ...first, manifest: { ...first.manifest, id: 'acme.theme-pack', version: '1.0.0' }, trustLevel: 'community-verified' }),
        setEnabled: async () => first,
        setInstallNote: () => {},
      },
      isEntitled: () => false,
      autoUpdate: () => true,
      appVersion: '0.10.0',
      now: () => NOW * 1000,
      setTimer: () => 1,
      clearTimer: () => {},
      onState: () => {},
      log: quietLog,
    });
    await updater.checkNow();
    expect(installedCommunity).toEqual(['acme.theme-pack@1.1.0']);
  });

  it('installs community add-ons from an open unsigned GitHub catalog with zero signing keys configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-open-comm-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const pkg = buildCommunityPackage('bob.open-theme', '1.0.0');
    const assetUrl = 'https://github.com/bob/cw-open-theme/releases/download/v1.0.0/bob.open-theme-1.0.0.cwaddon.json';
    const catalogUrl = 'https://anggakawa.github.io/chartwizard-registry/catalog.v3.json';
    const unsignedCatalog: CommunityCatalogV3 = {
      schema: 3,
      addons: [{
        id: 'bob.open-theme',
        name: 'Open Theme',
        publisher: 'bob',
        description: 'Self-published unsigned community theme',
        repo: 'https://github.com/bob/cw-open-theme',
        categories: ['themes'],
        tags: ['open'],
        capabilities: ['ui.theme'],
        markets: ['IDX'],
        permissions: [],
        releases: [{
          version: '1.0.0',
          sdkVersion: 3,
          minAppVersion: '0.9.0',
          tag: 'v1.0.0',
          assetUrl,
          publishedAt: NOW,
          channel: 'stable',
        }],
      }],
    };
    const fakeFetch: FetchFn = async url => {
      if (url === catalogUrl) return new Response(JSON.stringify(unsignedCatalog), { status: 200 });
      if (url === assetUrl) return new Response(bodyOf(pkg.bytes), { status: 200 });
      return new Response('not found', { status: 404 });
    };
    const registry = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: fakeFetch,
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });
    const installer = createAddonInstaller({
      registry,
      installRoot: join(dir, 'addons', 'installed'),
      platformBaseUrl: 'https://registry.test',
      addonKeys,
      registryKeys,
      communityCatalogUrl: catalogUrl,
      // No communityRegistryKeys configured — open self-serve mode!
      appVersion: '0.10.0',
      flavor: 'commercial',
      platform: 'win32',
      now: () => NOW,
      allowUnsignedCommunity: true,
      getAccessToken: async () => null,
      fetch: fakeFetch,
      log: quietLog,
    });

    const summary = await installer.installFromCommunityRegistry('bob.open-theme');
    expect(summary.state).toBe('active');
    expect(registry.activeContributions().themes).toHaveLength(1);
  });

  it('accepts same-origin standalone Community Store package URLs and refuses unrelated third-party domains', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-standalone-store-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const pkg = buildCommunityPackage('bob.store-theme', '1.0.0');
    const catalogUrl = 'https://store.codewizard.id/v3/catalog.json';
    const sameOriginUrl = 'https://store.codewizard.id/v3/packages/bob.store-theme/1.0.0';
    const evilUrl = 'https://evil.example/bob.evil/1.0.0.json';
    const catalog: CommunityCatalogV3 = {
      schema: 3,
      addons: [
        {
          id: 'bob.store-theme',
          name: 'Store Theme',
          publisher: 'bob',
          description: 'Hosted on store.codewizard.id',
          repo: 'https://store.codewizard.id/',
          categories: ['themes'],
          tags: [],
          capabilities: ['ui.theme'],
          markets: ['IDX'],
          permissions: [],
          releases: [{
            version: '1.0.0', sdkVersion: 3, minAppVersion: '0.9.0', tag: 'v1.0.0',
            assetUrl: sameOriginUrl, sha256: pkg.sha256, size: pkg.bytes.byteLength, publishedAt: NOW, channel: 'stable',
          }],
        },
        {
          id: 'bob.evil',
          name: 'Evil Redirect',
          publisher: 'bob',
          description: 'Points to unrelated host',
          repo: 'https://store.codewizard.id/',
          categories: ['themes'],
          tags: [],
          capabilities: ['ui.theme'],
          markets: ['IDX'],
          permissions: [],
          releases: [{
            version: '1.0.0', sdkVersion: 3, minAppVersion: '0.9.0', tag: 'v1.0.0',
            assetUrl: evilUrl, publishedAt: NOW, channel: 'stable',
          }],
        },
      ],
    };
    const fakeFetch: FetchFn = async url => {
      if (url === catalogUrl) return new Response(JSON.stringify(catalog), { status: 200 });
      if (url === sameOriginUrl) return new Response(bodyOf(pkg.bytes), { status: 200 });
      return new Response('not found', { status: 404 });
    };
    const registry = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: fakeFetch,
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });
    const installer = createAddonInstaller({
      registry,
      installRoot: join(dir, 'addons', 'installed'),
      platformBaseUrl: 'https://registry.test',
      addonKeys,
      registryKeys,
      communityCatalogUrl: catalogUrl,
      appVersion: '0.10.0',
      flavor: 'commercial',
      platform: 'win32',
      now: () => NOW,
      allowUnsignedCommunity: true,
      getAccessToken: async () => null,
      fetch: fakeFetch,
      log: quietLog,
    });

    const ok = await installer.installFromCommunityRegistry('bob.store-theme');
    expect(ok.state).toBe('active');
    await expect(installer.installFromCommunityRegistry('bob.evil')).rejects.toThrow(/untrusted download URL/i);
  });

  it('loads and executes all 3 starter community add-ons from docs/addons/examples/', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-starters-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const registry = createAddonRegistry({
      flavor: 'community',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: async () => new Response('blocked', { status: 500 }),
      auth: { isEntitled: () => false, hasScope: () => false, getAccessToken: async () => null },
      openExternal: async () => {},
    });

    const examplesRoot = resolve(import.meta.dirname, '../../../docs/addons/examples');
    for (const slug of ['community.theme-pack', 'community.squeeze-momentum', 'community.idx-desk']) {
      const loaded = await loadExternalAddonDir(join(examplesRoot, slug), {
        trustedKeys: addonKeys,
        allowUnsignedCommunity: true,
        log: quietLog,
      });
      registry.register(loaded, { external: true });
    }
    await registry.activateAll();

    const contrib = registry.activeContributions();
    expect(contrib.themes.map(t => t.id)).toEqual(['tokyo-night', 'dracula', 'nord']);
    expect(contrib.indicators.map(i => i.id)).toEqual(['squeeze_momentum']);
    expect(contrib.detectors.map(d => d.id)).toEqual(['squeeze_breakout']);
    expect(contrib.screenerMetrics.map(m => m.key)).toEqual(['compression_pct', 'momentum_score']);
    expect(contrib.screenerPresets.map(p => p.id)).toEqual(['squeeze_candidates']);
    expect(contrib.panels.map(p => p.id)).toEqual(['desk-sidebar']);
    expect(contrib.commands.map(c => c.id)).toEqual(['desk-summary']);
    expect(contrib.mcpTools.map(t => t.name)).toEqual(['get_ticker_notes', 'save_ticker_note']);

    // Build synthetic OHLCV series: volatile phase -> tight squeeze -> sharp bullish release.
    const bars = [];
    for (let i = 0; i < 60; i++) {
      let c = 1000;
      let spread = 40;
      if (i < 25) {
        c = 1000 + Math.sin(i * 0.7) * 80;
        spread = 45;
      } else if (i < 55) {
        // Very tight consolidation -> BB shrinks inside Keltner Channel
        c = 1000 + Math.sin(i * 0.3) * 4;
        spread = 8;
      } else {
        // Explosive upside breakout
        c = 1040 + (i - 54) * 55;
        spread = 35;
      }
      bars.push({ t: 20260101 + i, o: c - 2, h: c + spread, l: c - spread, c, v: 500_000 });
    }

    const ind = await registry.computeIndicator('community.squeeze-momentum', 'squeeze_momentum', bars, {});
    expect(ind).not.toBeNull();
    expect(ind!.lines.length).toBe(2);
    expect(ind!.lines[0].values.length).toBe(bars.length);

    const hits = await registry.runCustomDetectors(bars);
    expect(hits.some(h => h.name.includes('Squeeze Breakout'))).toBe(true);

    const squeezeRatio = await registry.computeScreenerMetric('community.squeeze-momentum', 'compression_pct', { code: 'BBCA', bars });
    const momScore = await registry.computeScreenerMetric('community.squeeze-momentum', 'momentum_score', { code: 'BBCA', bars });
    expect(typeof squeezeRatio).toBe('number');
    expect(typeof momScore).toBe('number');

    // Exercise community.idx-desk settings, events, actions, and MCP tools.
    registry.setSetting('community.idx-desk', 'defaultRiskPct', 2.5);
    registry.setSetting('community.idx-desk', 'checklistStyle', 'breakout');
    await registry.emitEvent({ kind: 'ticker:focus', timestamp: NOW, payload: { code: 'BBCA' } });
    await registry.callMcpTool('community.idx-desk', 'save_ticker_note', { code: 'BBCA', note: 'Breakout above 9500' });
    const mcpRead = await registry.callMcpTool('community.idx-desk', 'get_ticker_notes', { code: 'BBCA' });
    expect(JSON.parse(mcpRead.text).note).toBe('Breakout above 9500');

    const inst = registry.getInstance('community.idx-desk')!;
    const deskState = await inst.actions!.getTickerState({ code: 'BBCA' }) as {
      note: string; recent: string[]; config: { defaultRiskPct: number; checklistStyle: string };
    };
    expect(deskState.note).toBe('Breakout above 9500');
    expect(deskState.recent).toEqual(['BBCA']);
    expect(deskState.config.defaultRiskPct).toBe(2.5);
    expect(deskState.config.checklistStyle).toBe('breakout');

    await registry.deactivateAll();
  });
});
