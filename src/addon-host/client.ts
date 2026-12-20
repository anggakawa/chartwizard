// Main-process client for the isolated community add-on host `utilityProcess`.
// Routes every host RPC through a real main-process `AddonContext` so permissions (`allowedHosts`, `data:read:*`,
// `storage:own`, `browser:open-url`) are strictly enforced in Main, never trusted to the child process.
import type { AddonId, AddonManifest, AddonRuntimeStatus } from '../shared/addon-sdk';
import type { AddonContext, AddonEvent, AddonInstance } from '../main/addons/context';
import type { Log } from '../main/log';
import type { AddonHostPort, AddonHostRpcMethod, AddonHostToMain, MainToAddonHost } from './protocol';

export const ADDON_HOST_CALL_TIMEOUT_MS = 15_000;

export interface AddonHostClientDeps {
  spawn: () => AddonHostPort;
  log: Log;
  callTimeoutMs?: number;
}

type PendingCall = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface AddonHostClient {
  /** Loads an external community add-on into the isolated host process and returns a Main-side `AddonInstance` proxy. */
  loadAddon(manifest: AddonManifest, entryPath: string, cacheKey: string, ctx: AddonContext): Promise<AddonInstance>;
  /** Stops the isolated host process cleanly. */
  dispose(): void;
}

export function createAddonHostClient(d: AddonHostClientDeps): AddonHostClient {
  const timeoutMs = d.callTimeoutMs ?? ADDON_HOST_CALL_TIMEOUT_MS;
  let port: AddonHostPort | null = null;
  let nextId = 1;
  const pending = new Map<number, PendingCall>();
  const contexts = new Map<AddonId, AddonContext>();
  const statuses = new Map<AddonId, AddonRuntimeStatus>();
  let disposed = false;

  function failAll(reason: string): void {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pending.clear();
  }

  async function handleRpc(addonId: AddonId, method: AddonHostRpcMethod, args: unknown[]): Promise<unknown> {
    const ctx = contexts.get(addonId);
    if (!ctx) throw new Error(`Unknown add-on context: ${addonId}`);
    switch (method) {
      case 'dataDir': return ctx.dataDir;
      case 'setting:get': return ctx.settings.get(String(args[0]));
      case 'setting:set': ctx.settings.set(String(args[0]), String(args[1])); return true;
      case 'setting:delete': ctx.settings.delete(String(args[0])); return true;
      case 'secret:get': return ctx.secrets.get(String(args[0]));
      case 'secret:set': ctx.secrets.set(String(args[0]), String(args[1]), args[2] ? String(args[2]) : undefined); return true;
      case 'secret:clear': ctx.secrets.clear(String(args[0])); return true;
      case 'secret:mask': return ctx.secrets.mask(String(args[0]));
      case 'fetch': {
        const res = await ctx.fetch(String(args[0]), args[1] as RequestInit | undefined);
        const buf = Buffer.from(await res.arrayBuffer());
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => { headers[k] = v; });
        return { status: res.status, statusText: res.statusText, headers, bodyBase64: buf.toString('base64') };
      }
      case 'marketData:getBars':
        return ctx.marketData.getBars(String(args[0]), (args[1] === 'W' ? 'W' : 'D'), typeof args[2] === 'number' ? args[2] : undefined);
      case 'marketData:listTickers':
        return ctx.marketData.listTickers();
      case 'marketData:listScanner':
        return ctx.marketData.listScanner();
      case 'marketData:listScreener':
        return ctx.marketData.listScreener(typeof args[0] === 'string' ? args[0] : undefined);
      case 'marketData:getJournalSummary':
        return ctx.marketData.getJournalSummary();
      case 'openExternal':
        await ctx.openExternal(String(args[0]));
        return true;
    }
  }

  function ensurePort(): AddonHostPort {
    if (disposed) throw new Error('Add-on host client has been disposed');
    if (port !== null) return port;
    const p = d.spawn();
    p.onMessage((msg: AddonHostToMain) => {
      if (msg.type === 'reply') {
        const call = pending.get(msg.id);
        if (!call) return;
        pending.delete(msg.id);
        clearTimeout(call.timer);
        if (msg.ok) call.resolve(msg.value);
        else call.reject(new Error(msg.error));
      } else if (msg.type === 'rpc') {
        void handleRpc(msg.addonId, msg.method, msg.args).then(
          value => p.postMessage({ type: 'rpc:reply', rpcId: msg.rpcId, ok: true, value }),
          err => p.postMessage({ type: 'rpc:reply', rpcId: msg.rpcId, ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      } else if (msg.type === 'log') {
        d.log[msg.level](`[addon:${msg.addonId}] ${msg.msg}`);
      } else if (msg.type === 'statusChanged') {
        statuses.set(msg.addonId, msg.status);
        contexts.get(msg.addonId)?.emitStatusChange();
      }
    });
    p.onExit(code => {
      if (port === p) port = null;
      d.log.warn(`isolated add-on host exited (code ${code})`);
      for (const id of statuses.keys()) {
        statuses.set(id, { ready: false, error: `Isolated add-on host exited (${code})` });
        contexts.get(id)?.emitStatusChange();
      }
      failAll(`Isolated add-on host exited (${code})`);
    });
    port = p;
    return p;
  }

  function request<T>(build: (id: number) => MainToAddonHost): Promise<T> {
    const p = ensurePort();
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Add-on host request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      p.postMessage(build(id));
    });
  }

  return {
    async loadAddon(manifest, entryPath, cacheKey, ctx) {
      const addonId = manifest.id;
      contexts.set(addonId, ctx);
      const initialStatus = await request<AddonRuntimeStatus>(id => ({
        type: 'load',
        id,
        addonId,
        manifest,
        entryPath,
        cacheKey,
        appVersion: ctx.appVersion,
        isHeadless: ctx.isHeadless,
      }));
      statuses.set(addonId, initialStatus);

      const actionNames = new Set<string>([
        ...(manifest.contributions?.commands?.map(c => c.action) ?? []),
      ]);
      // Proxy actions via a JS Proxy so any named action from a panel or command works transparently!
      const actionsProxy = new Proxy<Record<string, (args: unknown) => Promise<unknown>>>({}, {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined;
          return (args: unknown) => request(id => ({ type: 'action', id, addonId, action: prop, args }));
        },
        has(_target, prop) {
          return typeof prop === 'string' && (actionNames.size === 0 || actionNames.has(prop));
        },
      });

      return {
        async deactivate() {
          contexts.delete(addonId);
          statuses.delete(addonId);
          if (port !== null) {
            await request(id => ({ type: 'unload', id, addonId })).catch(() => {});
          }
        },
        getStatus() {
          return statuses.get(addonId) ?? { ready: false };
        },
        actions: actionsProxy,
        async callMcpTool(toolName: string, args: unknown) {
          return request<{ text: string; png?: string }>(id => ({ type: 'mcp:call', id, addonId, toolName, args }));
        },
        async onEvent(event: AddonEvent) {
          await request(id => ({ type: 'event', id, addonId, event }));
        },
      };
    },

    dispose() {
      disposed = true;
      failAll('Add-on host disposed');
      port?.dispose();
      port = null;
      contexts.clear();
      statuses.clear();
    },
  };
}
