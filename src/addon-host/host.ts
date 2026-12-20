// Isolated community add-on host handler. Runs inside an Electron `utilityProcess` (or an in-memory port in Vitest)
// so third-party JS never shares memory, SQLite handles, Electron APIs, or user auth tokens with Main.
// Every privileged capability (`fetch`, `settings`, `secrets`, `marketData`, `openExternal`) is proxied back to Main
// over typed RPC where Main enforces manifest permissions and `allowedHosts`.
import { pathToFileURL } from 'node:url';
import type { AddonId, AddonManifest, AddonRuntimeStatus } from '../shared/addon-sdk';
import type { AddonContext, AddonInstance, ChartwizardAddon } from '../main/addons/context';
import type { AddonHostRpcMethod, AddonHostToMain, MainToAddonHost } from './protocol';

type LoadedAddon = {
  manifest: AddonManifest;
  instance: AddonInstance;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createAddonHostHandler(post: (msg: AddonHostToMain) => void): (msg: MainToAddonHost) => void {
  const loaded = new Map<AddonId, LoadedAddon>();
  let nextRpcId = 1;
  const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  function rpc(addonId: AddonId, method: AddonHostRpcMethod, args: unknown[] = []): Promise<unknown> {
    const rpcId = nextRpcId++;
    return new Promise((resolve, reject) => {
      pendingRpc.set(rpcId, { resolve, reject });
      post({ type: 'rpc', rpcId, addonId, method, args });
    });
  }

  function buildProxyContext(addonId: AddonId, appVersion: string, isHeadless: boolean, cachedDataDir: string | null): AddonContext {
    let settingsCache = new Map<string, string | null>();
    const log = {
      info: (msg: string) => post({ type: 'log', addonId, level: 'info', msg }),
      warn: (msg: string) => post({ type: 'log', addonId, level: 'warn', msg }),
      error: (msg: string) => post({ type: 'log', addonId, level: 'error', msg }),
    };

    const lockedAuth = {
      isEntitled: () => false,
      hasScope: () => false,
      getAccessToken: async () => null,
    };

    return {
      addonId,
      appVersion,
      isHeadless,
      log,
      get dataDir() {
        if (cachedDataDir === null) {
          throw new Error(`Add-on "${addonId}" denied (storage:own): Local storage permission is not declared`);
        }
        return cachedDataDir;
      },
      settings: {
        get: key => settingsCache.get(key) ?? null,
        set: (key, value) => {
          settingsCache.set(key, value);
          void rpc(addonId, 'setting:set', [key, value]).catch(() => {});
        },
        delete: key => {
          settingsCache.delete(key);
          void rpc(addonId, 'setting:delete', [key]).catch(() => {});
        },
      },
      secrets: {
        get: () => { throw new Error('Use async action/RPC or main-side secret injection for secrets in isolated host'); },
        set: (key, value, label) => { void rpc(addonId, 'secret:set', [key, value, label]).catch(() => {}); },
        clear: key => { void rpc(addonId, 'secret:clear', [key]).catch(() => {}); },
        mask: () => null,
      },
      fetch: async (url, init) => {
        const serializedInit = init
          ? {
            method: init.method,
            headers: init.headers instanceof Headers
              ? Object.fromEntries(init.headers.entries())
              : init.headers,
            body: typeof init.body === 'string' ? init.body : undefined,
          }
          : undefined;
        const res = (await rpc(addonId, 'fetch', [url, serializedInit])) as {
          status: number;
          statusText: string;
          headers: Record<string, string>;
          bodyBase64: string;
        };
        const bytes = Buffer.from(res.bodyBase64, 'base64');
        return new Response(bytes, { status: res.status, statusText: res.statusText, headers: res.headers });
      },
      auth: lockedAuth,
      marketData: {
        getBars: (code, tf, limit) => rpc(addonId, 'marketData:getBars', [code, tf, limit]) as Promise<never>,
        listTickers: () => rpc(addonId, 'marketData:listTickers') as Promise<never>,
        listScanner: () => rpc(addonId, 'marketData:listScanner') as Promise<never>,
        listScreener: market => rpc(addonId, 'marketData:listScreener', [market]) as Promise<never>,
        getJournalSummary: () => rpc(addonId, 'marketData:getJournalSummary'),
      },
      sinks: {},
      emitStatusChange() {
        const entry = loaded.get(addonId);
        if (entry) {
          try {
            post({ type: 'statusChanged', addonId, status: entry.instance.getStatus() });
          } catch {
            // ignore
          }
        }
      },
      openExternal: async url => {
        await rpc(addonId, 'openExternal', [url]);
      },
    };
  }

  async function handleRequest(msg: Exclude<MainToAddonHost, { type: 'rpc:reply' }>): Promise<unknown> {
    switch (msg.type) {
      case 'load': {
        const existing = loaded.get(msg.addonId);
        if (existing) {
          loaded.delete(msg.addonId);
          try { await existing.instance.deactivate(); } catch { /* ignore */ }
        }
        let cachedDataDir: string | null = null;
        if (msg.manifest.permissions.includes('storage:own')) {
          try {
            cachedDataDir = (await rpc(msg.addonId, 'dataDir')) as string;
          } catch {
            cachedDataDir = null;
          }
        }
        const ctx = buildProxyContext(msg.addonId, msg.appVersion, msg.isHeadless, cachedDataDir);
        const modUrl = `${pathToFileURL(msg.entryPath).href}?h=${encodeURIComponent(msg.cacheKey)}`;
        const mod = (await import(modUrl)) as { default?: ChartwizardAddon; addon?: ChartwizardAddon };
        const factory = mod.default ?? mod.addon;
        if (!factory || typeof factory.activate !== 'function') {
          throw new Error(`Add-on "${msg.addonId}" module does not export an activate() function`);
        }
        const instance = await factory.activate(ctx);
        loaded.set(msg.addonId, { manifest: msg.manifest, instance });
        return instance.getStatus();
      }
      case 'unload': {
        const entry = loaded.get(msg.addonId);
        if (!entry) return true;
        loaded.delete(msg.addonId);
        await entry.instance.deactivate();
        return true;
      }
      case 'status': {
        const entry = loaded.get(msg.addonId);
        if (!entry) return { ready: false, error: 'Not loaded' } satisfies AddonRuntimeStatus;
        return entry.instance.getStatus();
      }
      case 'action': {
        const entry = loaded.get(msg.addonId);
        const fn = entry?.instance.actions?.[msg.action];
        if (!fn) throw new Error(`Add-on "${msg.addonId}" has no active action "${msg.action}"`);
        return fn(msg.args);
      }
      case 'mcp:call': {
        const entry = loaded.get(msg.addonId);
        if (!entry?.instance.callMcpTool) {
          throw new Error(`Add-on "${msg.addonId}" does not implement callMcpTool()`);
        }
        return entry.instance.callMcpTool(msg.toolName, msg.args);
      }
      case 'event': {
        const entry = loaded.get(msg.addonId);
        if (entry?.instance.onEvent) {
          await entry.instance.onEvent(msg.event);
        }
        return true;
      }
    }
  }

  return function onMessage(msg: MainToAddonHost): void {
    if (msg.type === 'rpc:reply') {
      const pending = pendingRpc.get(msg.rpcId);
      if (!pending) return;
      pendingRpc.delete(msg.rpcId);
      if (msg.ok) pending.resolve(msg.value);
      else pending.reject(new Error(msg.error));
      return;
    }
    void handleRequest(msg).then(
      value => post({ type: 'reply', id: msg.id, ok: true, value }),
      err => post({ type: 'reply', id: msg.id, ok: false, error: messageOf(err) }),
    );
  };
}
