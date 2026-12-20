import type { FlowSource } from '../../shared/foreign-flow';
import type { ForeignMarket } from '../../shared/markets';
import type { DbWorkerClient } from '../db-worker-client';
import type { Db } from '../db/open';
import { getSyncState, markDormant, setSyncError } from '../db/sync-state';
import type { Log } from '../log';
import { ProviderError } from '../providers/types';
import { DORMANT_AFTER_DAYS, DORMANT_RECHECK_DAYS } from './config';
import { addDaysYmd, fromYmd, wibDate } from './dates';
import type { DataProvider } from '../providers/types';

export type SyncPhase = 'symbols' | 'backfill' | 'daily' | 'catchup' | 'live' | 'foreign' | 'flow';

export type SyncProgress = {
  phase: SyncPhase;
  done: number;
  total: number;
  /** API calls charged since the run started. */
  apiCalls: number;
};

export type SyncDeps = {
  db: Db;
  /** Optional dedicated DB/Sync worker to offload heavy SQLite bar writes off the main process. */
  dbWorker?: DbWorkerClient;
  provider: DataProvider;
  /** The provider crypto (CC) codes download from when it is not `provider`: `provider` then serves everything else. */
  ccProvider?: DataProvider;
  now: () => Date;
  log: Log;
  onProgress?: (p: SyncProgress) => void;
  /** Where foreign flow comes from; without it the foreign-flow step does nothing. */
  flow?: FlowSource;
  /** Waits between two foreign-flow requests; default a timer. Tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
};

export type SyncOptions = {
  /** Limit the run to these stock codes (`JKSE.INDX` is always included). */
  codes?: readonly string[];
  /** Also store today's live bars during the session; only a manual Sync now asks for them. */
  live?: boolean;
  /** The market's rule for the day still in progress, as `PrepareOptions.provisional`. Default: the WIB rule. */
  provisional?: (now: Date) => number | null;
};

/** One run's dependencies plus what the run has done so far. */
export type SyncCtx = SyncDeps & {
  opts: SyncOptions;
  /** Codes that received new or replaced bars. */
  updated: Set<string>;
  /** Codes whose complete history was stored in this run. */
  fullyFetched: Set<string>;
  /** Codes whose fetch failed in this run; later steps leave them alone. */
  failed: Set<string>;
  /** `${code}: ${message}` per failed item, in failure order. */
  failures: string[];
  /** Codes found dormant in this run (see `handleItemError`): also in `failed`, never in `failures`. */
  dormant: string[];
  callsAtStart: number;
  /**
   * What the live update stored: how many stocks and the newest quote time (null when none was today's). Null when the run did
   * not ask for live bars, or today's final bars were already stored.
   */
  live: { count: number; asOf: number | null } | null;
  /** The foreign-flow step's part of the run message (`foreign flow: 12 days stored`), or null when it has nothing to say. */
  flowNote: string | null;
};

/** Whether `p` lists its markets' symbols and has the snapshot: what picking the US universe from it needs. */
export const listsMarkets = (p: DataProvider): boolean => p.companySnapshot !== undefined && p.listMarketSymbols !== undefined;

/** API calls charged so far across the run's providers: the main one, and the crypto one when it has a provider of its own. */
export function callsUsed(ctx: Pick<SyncDeps, 'provider' | 'ccProvider'>): number {
  return ctx.provider.callsUsed + (ctx.ccProvider?.callsUsed ?? 0);
}

/**
 * Whether `e` is a provider error from the crypto market's own provider. Nothing else downloads from it, so even an `auth`,
 * `network` or `quota` error (an ISP that blocks the exchanges) says nothing about the rest of the run, which goes on.
 */
export const isOwnCryptoError = (ctx: Pick<SyncDeps, 'ccProvider'>, market: ForeignMarket, e: unknown): e is ProviderError =>
  market === 'CC' && ctx.ccProvider !== undefined && e instanceof ProviderError;

export function createCtx(deps: SyncDeps, opts: SyncOptions = {}): SyncCtx {
  return {
    ...deps,
    opts,
    updated: new Set(),
    fullyFetched: new Set(),
    failed: new Set(),
    failures: [],
    dormant: [],
    callsAtStart: callsUsed(deps),
    live: null,
    flowNote: null,
  };
}

export function report(ctx: SyncCtx, phase: SyncPhase, done: number, total: number): void {
  ctx.onProgress?.({ phase, done, total, apiCalls: callsUsed(ctx) - ctx.callsAtStart });
}

/**
 * Records a per-item failure (an `http` or `format` ProviderError) on the code and lets the run go on. Anything else, an
 * `auth`, `network` or `quota` error included, is rethrown, because it ends the run. A stock whose newest stored bar is more
 * than `DORMANT_AFTER_DAYS` old has stopped trading: it is marked dormant and left out of the run's failures.
 */
export function handleItemError(ctx: SyncCtx, code: string, err: unknown): void {
  if (!(err instanceof ProviderError) || (err.kind !== 'http' && err.kind !== 'format')) throw err;
  const now = ctx.now();
  const lastDate = getSyncState(ctx.db, code)?.lastDate ?? null;
  if (lastDate !== null && addDaysYmd(lastDate, DORMANT_AFTER_DAYS) < wibDate(now)) {
    markDormant(ctx.db, code, err.message, now.toISOString());
    ctx.failed.add(code);
    ctx.dormant.push(code);
    ctx.log.info(`${code}: no bars since ${fromYmd(lastDate)}, dormant, checked again in ${DORMANT_RECHECK_DAYS} days: ${err.message}`);
    return;
  }
  setSyncError(ctx.db, code, err.message);
  ctx.failed.add(code);
  ctx.failures.push(`${code}: ${err.message}`);
  ctx.log.warn(`${code}: ${err.message}`);
}
