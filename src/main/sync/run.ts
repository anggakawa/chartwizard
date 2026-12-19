import { INDEX_CODE } from '../../shared/data-types';
import { wibHhMm } from '../../shared/live';
import { latestDate } from '../db/bars';
import { pruneLiveBars } from '../db/live';
import type { Db } from '../db/open';
import { finishRun, markInterruptedRuns, startRun } from '../db/sync-runs';
import type { SyncStatus } from '../db/sync-runs';
import { erroredCodes, getSyncState } from '../db/sync-state';
import { ensureIndexTicker, knownCodes, universeCodes } from '../db/tickers';
import type { Log } from '../log';
import { isAbortError, ProviderError } from '../providers/types';
import { backfillPending } from './backfill';
import { catchUp } from './catchup';
import { callsUsed, createCtx, listsMarkets } from './context';
import type { SyncCtx, SyncDeps, SyncOptions } from './context';
import { dailyUpdate } from './daily';
import { DORMANT_RECHECK_DAYS } from './config';
import { fromYmd, wibDate } from './dates';

/** How many dormant codes the run message names. */
const DORMANT_SHOWN = 3;
import { flowUpdate } from './flow';
import { syncForeignUniverses } from './foreign';
import { liveUpdate } from './live';
import { refreshMarketSymbols, refreshSymbols } from './symbols';
import { refreshUniverses } from './universes';

/**
 * What a run did first: a (resumed) `backfill`, the `daily` bulk update, a per-ticker `gap` catch-up, only today's `live` bars,
 * or nothing new.
 */
export type SyncKind = 'backfill' | 'daily' | 'gap' | 'live' | 'noop';

export type SyncResult = {
  /** The run's `sync_runs` id; 0 when the run could not be opened, so nothing was recorded. */
  runId: number;
  status: SyncStatus;
  kind: SyncKind;
  apiCalls: number;
  latestDate: number | null;
  /** Codes that received new or replaced bars, sorted. */
  updatedCodes: string[];
  /** `${code}: ${message}` per failed item, in failure order. */
  failures: string[];
  message: string;
};

let inFlight: Promise<SyncResult> | null = null;

/**
 * Runs one sync (spec §4.3) and records it in `sync_runs`. It never rejects: every error, a failing `sync_runs` write included,
 * ends the run with a status and a message. While a run is in flight, every further call returns that run's promise.
 */
export function runSync(deps: SyncDeps, opts: SyncOptions = {}): Promise<SyncResult> {
  // Deliberately not `async`: an async function hands every caller a new promise.
  if (inFlight) return inFlight;
  inFlight = body(deps, opts).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export function isSyncRunning(): boolean {
  return inFlight !== null;
}

/** The run's logger. A log write that fails (a locked or full disk) is dropped, so it can never replace the sync's own outcome. */
function quietLog(log: Log): Log {
  const quiet =
    (level: keyof Log) =>
    (msg: string, err?: unknown): void => {
      try {
        log[level](msg, err);
      } catch {
        // There is nowhere left to report it.
      }
    };
  return { info: quiet('info'), warn: quiet('warn'), error: quiet('error') };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A used-up daily quota (`quota`) is `failed` too: there is no status of its own, so the message says what happened. */
function statusOf(e: unknown): SyncStatus {
  if (e instanceof ProviderError && e.kind === 'auth') return 'auth_error';
  if (e instanceof ProviderError && e.kind === 'network') return 'network_error';
  return 'failed';
}

function failureMessage(e: unknown): string {
  const message = messageOf(e);
  return e instanceof ProviderError && e.kind === 'quota' ? `${message}; the sync will resume after the quota resets` : message;
}

function latestOrNull(db: Db): number | null {
  try {
    return latestDate(db);
  } catch {
    return null;
  }
}

/**
 * The bulk rows named codes the symbol list lacks. Their bars are stored by now, so a symbol list that fails with an `http` or
 * `format` error is one failed item and the run goes on; an `auth`, `network` or `quota` error still ends it.
 */
async function refreshForNewCodes(ctx: SyncCtx): Promise<void> {
  try {
    await refreshSymbols(ctx);
  } catch (e) {
    if (!(e instanceof ProviderError) || isAbortError(e)) throw e;
    ctx.failures.push(`symbols: ${e.message}`);
    ctx.log.warn(`symbols: ${e.message}`);
  }
}

/** The sync steps, in order. `run.kind` is updated as they go, so a run that fails part-way still records what it did. */
async function syncSteps(ctx: SyncCtx, run: { kind: SyncKind }): Promise<void> {
  const { db, opts } = ctx;
  ensureIndexTicker(db, ctx.now().toISOString());
  const known = knownCodes(db);
  const listed = [...known].some((code) => code !== INDEX_CODE);
  if (!listed || opts.codes?.some((code) => !known.has(code))) await refreshSymbols(ctx);
  if ((await backfillPending(ctx)) > 0) run.kind = 'backfill';
  // Repair what earlier runs left broken: the bulk path skips errored tickers. A ticker whose complete refetch failed has no
  // `last_full_fetch`, so erroredCodes leaves it to backfillPending.
  await catchUp(ctx, erroredCodes(db, universeCodes(db, 'IDX', opts.codes), ctx.now()));
  const daily = await dailyUpdate(ctx);
  if (run.kind === 'noop' && daily.path !== 'none') run.kind = daily.path === 'bulk' ? 'daily' : 'gap';
  if (daily.newCodes.length > 0) await refreshForNewCodes(ctx);
  // New listings, and the refetches that corp actions queued.
  await backfillPending(ctx);
  // Last, so every final bar this run stores is in place and the eligible codes are known.
  await liveUpdate(ctx);
  if (run.kind === 'noop' && (ctx.live?.count ?? 0) > 0) run.kind = 'live';
  // After the IDX work, so a failing list never delays it; a run limited to some codes leaves the lists and the universes alone.
  if (!opts.codes) {
    await refreshMarketSymbols(ctx);
    // A provider without market lists (Yahoo) has no US data to pick members from; crypto still runs when it has a provider of
    // its own (`ccProvider`), or the provider lists markets too.
    if (listsMarkets(ctx.provider) || ctx.ccProvider !== undefined) {
      await refreshUniverses(ctx);
      await syncForeignUniverses(ctx);
    }
  }
  // Last of all: it never throws and never touches the run's outcome, only leaves a note for the message.
  await flowUpdate(ctx);
}

/** The run message's live part: `live: 905 codes at 13:42 WIB`, `no live session`, or null when the run stored no live bars. */
function liveText(live: SyncCtx['live']): string | null {
  if (live === null) return null;
  return live.count > 0 && live.asOf !== null ? `live: ${live.count} codes at ${wibHhMm(live.asOf)} WIB` : 'no live session';
}

/** The run message's dormant part: `2 dormant, checked again in 30 days: ETWA (no bars since 2024-01-31), BOSS (…)`. */
function dormantText(ctx: SyncCtx): string {
  const shown = ctx.dormant.slice(0, DORMANT_SHOWN).map((code) => {
    const last = getSyncState(ctx.db, code)?.lastDate ?? null;
    return last === null ? code : `${code} (no bars since ${fromYmd(last)})`;
  });
  const more = ctx.dormant.length > DORMANT_SHOWN ? `, and ${ctx.dormant.length - DORMANT_SHOWN} more` : '';
  return `${ctx.dormant.length} dormant, checked again in ${DORMANT_RECHECK_DAYS} days: ${shown.join(', ')}${more}`;
}

/** Drops the live bars the final bars have caught up with, and those of an earlier day. It never fails the run. */
function pruneLive(ctx: SyncCtx): void {
  try {
    pruneLiveBars(ctx.db, latestDate(ctx.db), wibDate(ctx.now()));
  } catch (e) {
    ctx.log.warn(`could not prune live bars: ${messageOf(e)}`);
  }
}

async function body(deps: SyncDeps, opts: SyncOptions): Promise<SyncResult> {
  const ctx = createCtx({ ...deps, log: quietLog(deps.log) }, opts);
  const { db, log } = ctx;
  const iso = () => ctx.now().toISOString();
  const run: { kind: SyncKind } = { kind: 'noop' };
  let runId: number | null = null;
  let status: SyncStatus;
  let message: string;
  let latest: number | null;
  log.info(`sync started${opts.codes ? ` for ${opts.codes.join(', ')}` : ''}`);
  try {
    // Before opening this run, so only runs a crash left behind are closed.
    markInterruptedRuns(db, iso());
    runId = startRun(db, iso());
    await syncSteps(ctx, run);
    pruneLive(ctx);
    latest = latestDate(db);
    status = ctx.failures.length > 0 ? 'partial' : 'ok';
    const live = liveText(ctx.live);
    message = run.kind === 'live'
      ? `${live}, data through ${latest ?? 'none'}`
      : `${run.kind}: ${ctx.updated.size} codes updated, data through ${latest ?? 'none'}${live === null ? '' : `; ${live}`}`;
    if (ctx.failures.length > 0) message += `; ${ctx.failures.length} failed, first: ${ctx.failures[0]}`;
    if (ctx.dormant.length > 0) message += `; ${dormantText(ctx)}`;
    if (ctx.flowNote !== null) message += `; ${ctx.flowNote}`;
  } catch (e) {
    status = statusOf(e);
    message = failureMessage(e);
    pruneLive(ctx);
    latest = latestOrNull(db);
    log.error('sync failed', e);
  }

  const apiCalls = callsUsed(ctx) - ctx.callsAtStart;
  if (runId !== null) {
    try {
      finishRun(db, runId, { kind: run.kind, finishedIso: iso(), apiCalls, status, message });
    } catch (e) {
      // The row stays `running` and the next run marks it interrupted. An earlier error keeps its own status.
      log.error('could not record the sync run', e);
      if (status === 'ok' || status === 'partial') status = 'failed';
      message += `; could not record the run: ${messageOf(e)}`;
    }
  }
  log.info(`sync ${status} after ${apiCalls} API calls: ${message}`);
  return {
    runId: runId ?? 0,
    status,
    kind: run.kind,
    apiCalls,
    latestDate: latest,
    updatedCodes: [...ctx.updated].sort(),
    failures: ctx.failures,
    message,
  };
}
