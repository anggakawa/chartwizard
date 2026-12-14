import { INDEX_CODE } from '../../shared/data-types';
import type { StoredBar } from '../../shared/data-types';
import { barAt, upsertBars } from '../db/bars';
import { actionDates } from '../db/corp-actions';
import { clearSyncError, getSyncState, recordIncrement, requireFullFetch, restingCodes } from '../db/sync-state';
import { fullFetch } from './backfill';
import { prepareRows, rowKind } from './clean';
import { ADJ_FACTOR_TOLERANCE, CONCURRENCY } from './config';
import { handleItemError, report } from './context';
import type { SyncCtx } from './context';
import { runPool } from './pool';

const adjFactor = (bar: StoredBar): number => bar.adjClose / bar.close;

/**
 * Brings one ticker up to date from its own last stored date. The request starts at that date, so its first row overlaps the
 * last stored bar: if that bar's adjustment factor changed, a dividend or split happened in the gap and the history is
 * refetched in full; otherwise the rows after it are appended.
 */
export async function catchUpOne(ctx: SyncCtx, code: string): Promise<void> {
  const { db } = ctx;
  const state = getSyncState(db, code);
  // A code without a complete history belongs to backfillPending.
  if (state === null || state.lastFullFetch === null) return;
  const lastDate = state.lastDate;
  if (lastDate === null) return fullFetch(ctx, code);

  const stored = barAt(db, code, lastDate);
  // Read before the request: a row dated today is only final if the request went out after the close.
  const now = ctx.now();
  // The reply starts with the overlap bar, so the first new row is checked against it; the stored overlap bar is the previous
  // adjusted close for that bar itself.
  const rows = prepareRows(await ctx.provider.history(code, lastDate), rowKind(code), {
    now,
    provisional: ctx.opts.provisional,
    prevAdjClose: stored?.adjClose ?? null,
    actionDates: actionDates(db, code),
  });
  const overlap = rows.find((row) => row.date === lastDate);
  if (overlap === undefined || stored === null || Math.abs(adjFactor(overlap) / adjFactor(stored) - 1) > ADJ_FACTOR_TOLERANCE) {
    // Queue it first: if the refetch fails, the ticker stays queued for backfillPending instead of keeping mixed adjustment bases.
    requireFullFetch(db, code);
    return fullFetch(ctx, code);
  }

  const fresh = rows.filter((row) => row.date > lastDate);
  if (fresh.length === 0 && state.error === null && state.dormantSince === null) return;
  db.transaction(() => {
    if (fresh.length > 0) {
      upsertBars(db, fresh);
      const last = fresh.at(-1);
      if (last !== undefined) recordIncrement(db, code, last.date);
    }
    if (state.error !== null || state.dormantSince !== null) clearSyncError(db, code);
  }).immediate();
  if (fresh.length > 0) ctx.updated.add(code);
}

/**
 * Catches `codes` up from their own last stored dates. It skips `JKSE.INDX` (the daily update owns it), codes already fully
 * fetched or failed in this run, dormant codes still resting, and codes that still need a complete history. A per-code `http` or `format` failure is recorded
 * and the rest continue; an `auth`, `network` or `quota` error ends the catch-up.
 */
export async function catchUp(ctx: SyncCtx, codes: readonly string[]): Promise<void> {
  const resting = restingCodes(ctx.db, ctx.now());
  const todo = codes.filter((code) => code !== INDEX_CODE && !ctx.fullyFetched.has(code) && !ctx.failed.has(code) && !resting.has(code));
  let done = 0;
  await runPool(todo, ctx.provider.concurrency ?? CONCURRENCY, async (code) => {
    try {
      await catchUpOne(ctx, code);
    } catch (e) {
      handleItemError(ctx, code, e);
    }
    report(ctx, 'catchup', ++done, todo.length);
  });
}
