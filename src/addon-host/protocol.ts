// Wire protocol between Electron main process (`AddonHostClient`) and the isolated community add-on host
// `utilityProcess` (`src/addon-host/host.ts`). Pure types: zero Node or Electron imports.
import type { AddonId, AddonManifest, AddonRuntimeStatus } from '../shared/addon-sdk';
import type { AddonEvent } from '../main/addons/context';

/** Requests sent from Main -> Add-on Host process. */
export type MainToAddonHost =
  | { type: 'load'; id: number; addonId: AddonId; manifest: AddonManifest; entryPath: string; cacheKey: string; appVersion: string; isHeadless: boolean }
  | { type: 'unload'; id: number; addonId: AddonId }
  | { type: 'status'; id: number; addonId: AddonId }
  | { type: 'action'; id: number; addonId: AddonId; action: string; args: unknown }
  | { type: 'mcp:call'; id: number; addonId: AddonId; toolName: string; args: unknown }
  | { type: 'event'; id: number; addonId: AddonId; event: AddonEvent }
  | { type: 'rpc:reply'; rpcId: number; ok: true; value: unknown }
  | { type: 'rpc:reply'; rpcId: number; ok: false; error: string };

/** Capability RPC methods the Add-on Host may request from Main (always enforced by Main against manifest permissions). */
export type AddonHostRpcMethod =
  | 'setting:get' | 'setting:set' | 'setting:delete'
  | 'secret:get' | 'secret:set' | 'secret:clear' | 'secret:mask'
  | 'dataDir'
  | 'fetch'
  | 'marketData:getBars' | 'marketData:listTickers' | 'marketData:listScanner' | 'marketData:listScreener' | 'marketData:getJournalSummary'
  | 'openExternal';

/** Messages sent from Add-on Host process -> Main. */
export type AddonHostToMain =
  | { type: 'reply'; id: number; ok: true; value: unknown }
  | { type: 'reply'; id: number; ok: false; error: string }
  | { type: 'rpc'; rpcId: number; addonId: AddonId; method: AddonHostRpcMethod; args: unknown[] }
  | { type: 'log'; addonId: AddonId; level: 'info' | 'warn' | 'error'; msg: string }
  | { type: 'statusChanged'; addonId: AddonId; status: AddonRuntimeStatus };

/** Minimal message port abstraction (matches Electron utilityProcess and in-memory test pipes). */
export interface AddonHostPort {
  postMessage(msg: MainToAddonHost): void;
  onMessage(fn: (msg: AddonHostToMain) => void): void;
  onExit(fn: (code: number) => void): void;
  dispose(): void;
}
