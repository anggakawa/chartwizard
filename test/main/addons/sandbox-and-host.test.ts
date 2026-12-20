import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAddonHostClient } from '../../../src/addon-host/client';
import { createAddonHostHandler } from '../../../src/addon-host/host';
import type { AddonHostPort, AddonHostToMain, MainToAddonHost } from '../../../src/addon-host/protocol';
import { createComputeSandbox } from '../../../src/addon-sandbox/sandbox';
import { createAddonRegistry } from '../../../src/main/addons/registry';
import { openDb, type Db } from '../../../src/main/db/open';
import type { AddonManifest } from '../../../src/shared/addon-sdk';
import type { Bar } from '../../../src/shared/types';
import { fakeSafe } from '../../helpers/fake-safe';

const quietLog = { info() {}, warn() {}, error() {} };
const temps: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()!.close();
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

const SAMPLE_BARS: Bar[] = Array.from({ length: 30 }, (_, i) => ({
  t: 20260101 + i,
  o: 100 + i,
  h: 105 + i,
  l: 98 + i,
  c: 102 + i,
  v: 1000 + i * 10,
}));

function inMemoryAddonHostPort(): AddonHostPort {
  const toMainListeners: ((m: AddonHostToMain) => void)[] = [];
  const exitListeners: ((code: number) => void)[] = [];
  const handler = createAddonHostHandler(msg => {
    queueMicrotask(() => {
      for (const fn of toMainListeners) fn(msg);
    });
  });
  return {
    postMessage(msg: MainToAddonHost) {
      queueMicrotask(() => handler(msg));
    },
    onMessage(fn) { toMainListeners.push(fn); },
    onExit(fn) { exitListeners.push(fn); },
    dispose() {
      for (const fn of exitListeners) fn(0);
    },
  };
}

describe('Compute Sandbox (Tier 1)', () => {
  it('computes custom indicators, detectors, and screener metrics using injected math helpers', () => {
    const source = `
      export const indicators = {
        midline(bars, params, helpers) {
          const closes = bars.map(b => b.c);
          const avg = helpers.sma(closes, Number(params.period || 5));
          return { lines: [{ label: 'Mid', values: avg, color: '#00d4aa', kind: 'line', width: 2 }] };
        },
      };
      export const detectors = {
        streak(bars) {
          return [{ kind: 'classic', name: 'Rising Streak', bias: 'bullish', status: 'confirmed', startIdx: 0, endIdx: bars.length - 1, score: 0.85, points: [{ idx: 0, price: bars[0].c }] }];
        },
      };
      export const screenerMetrics = {
        range_pct({ bars }) {
          const last = bars[bars.length - 1];
          return (last.h - last.l) / last.c;
        },
      };
    `;
    const mod = createComputeSandbox('acme.math', source);
    const ind = mod.computeIndicator!('midline', SAMPLE_BARS, { period: 5 });
    expect(ind?.lines).toHaveLength(1);
    expect(ind?.lines[0].values).toHaveLength(SAMPLE_BARS.length);
    expect(Number.isNaN(ind!.lines[0].values[0])).toBe(true);
    expect(ind!.lines[0].values[29]).toBeCloseTo(129, 5);

    const hits = mod.detectPatterns!('streak', SAMPLE_BARS);
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe('acme.math:Rising Streak');
    expect(hits[0].score).toBe(0.85);

    const metric = mod.computeScreenerMetric!('range_pct', { code: 'BBCA', bars: SAMPLE_BARS });
    expect(metric).toBeCloseTo(7 / 131, 5);
  });

  it('rejects forbidden Node/escape patterns and aborts infinite loops via timeout', () => {
    expect(() => createComputeSandbox('bad.fs', 'const fs = require("node:fs");')).toThrow(/require/i);
    expect(() => createComputeSandbox('bad.proc', 'export const x = process.env;')).toThrow(/process/i);
    expect(() => createComputeSandbox('bad.esc', 'export const x = ({}).constructor.constructor("return process")();')).toThrow(/escape/i);

    const loopy = createComputeSandbox('bad.loop', `
      export const indicators = {
        hang() { while (true) {} }
      };
    `, { timeoutMs: 40 });
    expect(() => loopy.computeIndicator!('hang', SAMPLE_BARS, {})).toThrow(/timed out/i);
  });
});

describe('Isolated Add-on Host (Tier 2 RPC)', () => {
  it('runs community add-ons through Main-enforced RPC for actions, MCP tools, events, and guarded fetch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-host-'));
    temps.push(dir);
    const db = openDb(':memory:');
    dbs.push(db);
    const entryPath = join(dir, 'index.mjs');
    writeFileSync(entryPath, `
      export default {
        activate(ctx) {
          const seen = [];
          return {
            deactivate() {},
            getStatus() { return { ready: true, headline: 'Isolated OK' }; },
            actions: {
              async checkFetch() {
                const res = await ctx.fetch('https://api.allowed.test/quote');
                return { status: res.status, body: await res.text(), authToken: await ctx.auth.getAccessToken() };
              },
              async tryEvilFetch() {
                return await ctx.fetch('https://evil.test/steal');
              },
              async getSeen() { return seen; },
            },
            async callMcpTool(name, args) {
              const bars = await ctx.marketData.getBars(args.code, 'D');
              return { text: JSON.stringify({ tool: name, count: bars.length }) };
            },
            onEvent(ev) { seen.push(ev.kind); },
          };
        },
      };
    `, 'utf8');

    const manifest: AddonManifest = {
      sdkVersion: 3,
      id: 'acme.isolated',
      name: 'Isolated Tool',
      version: '1.0.0',
      publisher: 'acme',
      description: 'Runs in isolated host',
      tier: 'community',
      capabilities: ['ui.command', 'mcp.tools', 'events.hook'],
      markets: ['IDX'],
      permissions: ['network:outbound', 'data:read:bars', 'ui:command', 'events:subscribe'],
      allowedHosts: ['api.allowed.test'],
      settingsSchema: [],
      main: 'index.mjs',
      contributions: {
        commands: [{ id: 'check', label: 'Check', action: 'checkFetch' }],
        mcpTools: [{ name: 'bar_count', description: 'Count bars', inputSchema: { type: 'object' } }],
        events: ['sync:complete'],
      },
    };

    const hostClient = createAddonHostClient({ spawn: inMemoryAddonHostPort, log: quietLog });
    const registry = createAddonRegistry({
      flavor: 'commercial',
      db,
      safe: fakeSafe,
      userDataDir: dir,
      appVersion: '0.10.0',
      isHeadless: false,
      log: quietLog,
      fetch: async url => new Response(`from:${url}`, { status: 200 }),
      auth: { isEntitled: () => true, hasScope: () => true, getAccessToken: async () => 'TOP_SECRET_JWT' },
      marketData: { getBars: async () => SAMPLE_BARS },
      addonHost: hostClient,
      openExternal: async () => {},
    });

    registry.register({
      manifest,
      externalMeta: {
        entryPath,
        rootDir: dir,
        cacheKey: 'v1',
        entrySha256: '0'.repeat(64),
        trustLevel: 'community-verified',
        installSource: 'community-registry',
      },
      activate() { throw new Error('Should not activate in Main when addonHost is provided'); },
    }, { external: true });

    await registry.activateAll();
    expect(registry.getSummary('acme.isolated').state).toBe('active');

    const fetchRes = await registry.invokeAction('acme.isolated', 'checkFetch') as { status: number; body: string; authToken: string | null };
    expect(fetchRes.status).toBe(200);
    expect(fetchRes.body).toBe('from:https://api.allowed.test/quote');
    expect(fetchRes.authToken).toBeNull();

    await expect(registry.invokeAction('acme.isolated', 'tryEvilFetch')).rejects.toThrow(/allowedHosts/i);

    const mcpRes = await registry.callMcpTool('acme.isolated', 'bar_count', { code: 'BBCA' });
    expect(JSON.parse(mcpRes.text)).toEqual({ tool: 'bar_count', count: 30 });

    await registry.emitEvent({ kind: 'sync:complete', timestamp: Date.now(), payload: { count: 10 } });
    expect(await registry.invokeAction('acme.isolated', 'getSeen')).toEqual(['sync:complete']);

    hostClient.dispose();
  });
});
