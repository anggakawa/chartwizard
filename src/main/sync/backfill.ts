import { replaceHistory } from '../db/bars';
import { actionDates } from '../db/corp-actions';
import { invalidateScans } from '../db/patterns';
import { getSyncState, pendingFullFetch, recordFullFetch } from '../db/sync-state';
import { universeCodes } from '../db/tickers';
import { ProviderError } from '../providers/types';
import { prepareRows, rowKind } from './clean';
import { BACKFILL_FROM, CONCURRENCY } from './config';
import { handleItemError, report } from './context';
import type { SyncCtx } from './context';
import { fromYmd } from './dates';
import { runPool } from './pool';

/**
 * Fetches `code`'s history from `BACKFILL_FROM` and replaces everything stored for it, then marks its scans stale. A reply that
 * would lose stored bars at the start, because it is empty or begins after the stored first bar, is refused as a `format` error
 * and the stored bars stay.
 */
export async function fullFetch(ctx: SyncCtx, code: string): Promise<void> {
  const { db } = ctx;
  // Read before the request: a row dated today is only final if the request went out after the close.
  const now = ctx.now();
  const rows = await ctx.provider.history(code, BACKFILL_FROM);
  // The whole history is replaced, so nothing stored comes before these rows.
  const bars = prepareRows(rows, rowKind(code), {
    now,
    provisional: ctx.opts.provisional,
    prevClose: null,
    prevAdjClose: null,
    actionDates: actionDates(db, code),
  });
  const first = bars[0];
  const last = bars.at(-1);
  const stored = getSyncState(db, code);
  const storedFirst = stored?.firstDate ?? null;
  if (first === undefined && (stored?.lastDate ?? null) !== null) {
    throw new ProviderError('format', `EODHD returned no rows for ${code}`);
  }
  if (first !== undefined && storedFirst !== null && first.date > storedFirst) {
    throw new ProviderError(
      'format',
      `EODHD history for ${code} starts at ${fromYmd(first.date)}, after the stored first bar ${fromYmd(storedFirst)}`,
    );
  }
  if (ctx.dbWorker) {
    await ctx.dbWorker.syncReplaceHistory(code, bars, { firstDate: first?.date ?? null, lastDate: last?.date ?? null, atIso: now.toISOString() });
  } else {
    db.transaction(() => {
      replaceHistory(db, code, bars);
      recordFullFetch(db, code, { firstDate: first?.date ?? null, lastDate: last?.date ?? null, atIso: now.toISOString() });
      invalidateScans(db, code);
    }).immediate();
  }
  ctx.fullyFetched.add(code);
  if (bars.length > 0) ctx.updated.add(code);
}

/**
 * Fully fetches every universe code that still needs it (`JKSE.INDX` first), except dormant codes still resting, and returns how
 * many succeeded. A per-item failure is
 * recorded and the rest continue; an `auth`, `network` or `quota` error stops the backfill, and the next call resumes with what is
 * left.
 */
export async function backfillPending(ctx: SyncCtx): Promise<number> {
  const codes = pendingFullFetch(ctx.db, universeCodes(ctx.db, 'IDX', ctx.opts.codes), ctx.now()).filter((code) => !ctx.failed.has(code));
  let done = 0;
  let fetched = 0;
  await runPool(codes, ctx.provider.concurrency ?? CONCURRENCY, async (code) => {
    try {
      await fullFetch(ctx, code);
      fetched++;
    } catch (e) {
      handleItemError(ctx, code, e);
    }
    report(ctx, 'backfill', ++done, codes.length);
  });
  return fetched;
}
