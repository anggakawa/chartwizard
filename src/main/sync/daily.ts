import { INDEX_CODE } from '../../shared/data-types';
import type { CorpAction, RawBar, StoredBar } from '../../shared/data-types';
import { lastBarBefore, upsertBars } from '../db/bars';
import { actionDates, upsertCorpActions } from '../db/corp-actions';
import { allSyncStates, clearSyncError, getSyncState, recordIncrement, requireFullFetch, setSyncError, wakeDormant } from '../db/sync-state';
import { inactiveCodes, knownCodes, universeCodes } from '../db/tickers';
import { ProviderError } from '../providers/types';
import { catchUp } from './catchup';
import { prepareRows } from './clean';
import { CALENDAR_PROBE_CODE, GAP_BULK_MAX } from './config';
import { report } from './context';
import type { SyncCtx } from './context';
import { addDaysYmd, fromYmd, weekdaysBetween } from './dates';

export type DailyResult = {
  /** `bulk`: one bulk file per missing date; `gap`: per-ticker history (also after a switch away from bulk); `none`: nothing new. */
  path: 'none' | 'bulk' | 'gap';
  /** Bulk codes that are unknown, or inactive common stocks: the symbol list needs a refresh. First-seen order, no repeats. */
  newCodes: string[];
};

const none = (): DailyResult => ({ path: 'none', newCodes: [] });
const NO_DATES: ReadonlySet<number> = new Set();

/**
 * An `http` or `format` ProviderError fails one request; anything else (an `auth`, `network` or `quota` error included) ends
 * the run.
 */
function isItemError(e: unknown): e is ProviderError {
  return e instanceof ProviderError && (e.kind === 'http' || e.kind === 'format');
}

/** The index is the run's resume cursor, so its failures are kept on `JKSE.INDX` and the next run retries from there. */
function recordIndexFailure(ctx: SyncCtx, message: string): void {
  setSyncError(ctx.db, INDEX_CODE, message);
  ctx.failures.push(`${INDEX_CODE}: ${message}`);
  ctx.log.warn(`${INDEX_CODE}: ${message}`);
}

/**
 * Whether the new index rows skip a session the stocks traded. EODHD's `JKSE.INDX` history lacks a few real sessions, and the bulk
 * path stores only index dates, so such a day would stay a hole for good. Only the weekdays from the cursor up to the newest new
 * index date are checked, and when the rows skip none (almost every run) nothing is requested. Otherwise one `CALENDAR_PROBE_CODE`
 * history from the first skipped weekday decides: a bar with volume on a skipped weekday is a session; none means holidays. A probe
 * that fails as an item is logged and the index calendar stands; a run-ending error propagates.
 */
async function indexSkipsSession(ctx: SyncCtx, cursor: number, idxRows: readonly StoredBar[]): Promise<boolean> {
  const skipped: number[] = [];
  let prev = cursor;
  for (const row of idxRows) {
    skipped.push(...weekdaysBetween(prev, row.date));
    prev = row.date;
  }
  if (skipped.length === 0) return false;
  let probe: RawBar[];
  try {
    probe = await ctx.provider.history(CALENDAR_PROBE_CODE, skipped[0]);
  } catch (e) {
    if (!isItemError(e)) throw e;
    ctx.log.warn(`calendar probe failed: ${e.message}`);
    return false;
  }
  const weekdays = new Set(skipped);
  const sessions = probe.filter((row) => weekdays.has(row.date) && row.volume > 0).map((row) => fromYmd(row.date));
  if (sessions.length === 0) return false;
  ctx.log.warn(`${INDEX_CODE} lacks ${sessions.join(', ')}, which ${CALENDAR_PROBE_CODE} traded: every ticker is caught up per ticker`);
  return true;
}

/** What stays fixed across the dates of one bulk loop, plus what the loop collects. */
type BulkScope = {
  now: Date;
  /** Active common stocks (the universe without the index). */
  stocks: ReadonlySet<string>;
  known: ReadonlySet<string>;
  inactive: ReadonlySet<string>;
  newCodes: Set<string>;
  /** Codes whose bulk row was held back because their own history is behind; they are caught up per ticker afterwards. */
  behind: Set<string>;
};

/**
 * Stores one bulk date D (`index.date`) in one transaction: its corp actions, the stock rows, the refetch queue and the index bar.
 * A stock row is written only when the ticker has a complete history (`last_full_fetch` set), no error, and its own `last_date`
 * at or after `predecessor`, the trading date before D. A ticker further behind has a hole that the bulk row would skip for good,
 * so the row is held back and the ticker goes to `catchUp`. Errored and queued tickers are left to `catchUp(erroredCodes)` and
 * `backfillPending`.
 */
async function storeBulkDay(
  ctx: SyncCtx,
  scope: BulkScope,
  index: StoredBar,
  predecessor: number,
  rows: readonly RawBar[],
  actions: readonly CorpAction[],
): Promise<void> {
  const { db } = ctx;
  const day = index.date;
  for (const row of rows) if (!scope.known.has(row.code) || scope.inactive.has(row.code)) scope.newCodes.add(row.code);
  const withAction = new Set(actions.map((a) => a.code));
  const written: string[] = [];
  const wakeCodes: string[] = [];
  const toInsert: StoredBar[] = [];
  const states = allSyncStates(db);
  const prevAdjStmt = db.prepare('SELECT adj_close FROM bars_daily WHERE code = ? AND date < ? ORDER BY date DESC LIMIT 1').pluck();
  for (const row of rows) {
    const code = row.code;
    if (!scope.stocks.has(code)) continue;
    const state = states.get(code) ?? null;
    // A traded row after the stock's last bar: a dormant stock trades again, and the next catch-up or backfill fetches it.
    if (state?.dormantSince != null && row.volume > 0 && row.date > (state.lastDate ?? 0)) wakeCodes.push(code);
    if (state === null || state.lastFullFetch === null || state.error !== null) continue;
    const prevAdj = prevAdjStmt.get(code, day) as number | undefined;
    const kept = prepareRows([row], 'stock', {
      now: scope.now,
      prevAdjClose: prevAdj ?? null,
      actionDates: withAction.has(code) ? new Set([day]) : NO_DATES,
    });
    // A zero-volume row is filler: nothing is written and the ticker's last_date stays.
    if (kept.length === 0) continue;
    if (state.lastDate === null || state.lastDate < predecessor) {
      scope.behind.add(code);
      continue;
    }
    for (const b of kept) toInsert.push(b);
    written.push(code);
  }
  toInsert.push(index);
  const knownActions = actions.filter((a) => scope.known.has(a.code));
  const refetchCodes = [...withAction].filter((code) => scope.stocks.has(code));

  if (ctx.dbWorker) {
    await ctx.dbWorker.syncBulkDay({
      day, actions: knownActions, wakeCodes, bars: toInsert, writtenCodes: written, refetchCodes,
    });
  } else {
    db.transaction(() => {
      upsertCorpActions(db, knownActions);
      for (const code of wakeCodes) wakeDormant(db, code);
      upsertBars(db, toInsert);
      const incStmt = db.prepare(
        `INSERT INTO sync_state (code, first_date, last_date) VALUES (@code, @lastDate, @lastDate)
         ON CONFLICT(code) DO UPDATE SET first_date = COALESCE(first_date, excluded.first_date),
           last_date = MAX(COALESCE(last_date, excluded.last_date), excluded.last_date)`,
      );
      for (const code of written) incStmt.run({ code, lastDate: day });
      incStmt.run({ code: INDEX_CODE, lastDate: day });
      // After the rows, so the ticker's bar for D is stored before its whole history is queued for the new adjustment.
      for (const code of refetchCodes) requireFullFetch(db, code);
    }).immediate();
  }
  for (const code of written) ctx.updated.add(code);
  ctx.updated.add(INDEX_CODE);
}

type BulkOutcome = {
  /** Position of the first date the per-ticker path must cover, or null when it is not needed. */
  gapFrom: number | null;
  indexFailed: boolean;
};

/** The bulk path over the discovered index bars, oldest first. It stops at the first date it cannot store. */
async function bulkDates(ctx: SyncCtx, scope: BulkScope, idxRows: readonly StoredBar[], cursor: number): Promise<BulkOutcome> {
  for (const [i, index] of idxRows.entries()) {
    const day = fromYmd(index.date);
    let rows: RawBar[] | null;
    let actions: CorpAction[];
    try {
      rows = await ctx.provider.bulkDay(index.date);
      if (rows === null) return { gapFrom: i, indexFailed: false };
      if (rows.length === 0) {
        // EODHD answers an unpublished day with the previous day's rows (dropped as off-date). With later dates discovered, D
        // cannot still be pending, so per-ticker history covers it; as the newest date, it is retried by the next run.
        if (i < idxRows.length - 1) return { gapFrom: i, indexFailed: false };
        recordIndexFailure(ctx, `bulk ${day}: not yet available`);
        return { gapFrom: null, indexFailed: true };
      }
      actions = await ctx.provider.corpActions(index.date);
    } catch (e) {
      if (!isItemError(e)) throw e;
      // Skipping the date would lose it for good, because the index cursor is the only record of what is still missing.
      recordIndexFailure(ctx, `bulk ${day}: ${e.message}`);
      return { gapFrom: null, indexFailed: true };
    }
    await storeBulkDay(ctx, scope, index, idxRows[i - 1]?.date ?? cursor, rows, actions);
    report(ctx, 'daily', i + 1, idxRows.length);
  }
  return { gapFrom: null, indexFailed: false };
}

/**
 * The daily update (spec §4.3 rules 2-4). One `JKSE.INDX` history request discovers the trading dates after the stored cursor.
 * Up to `GAP_BULK_MAX` of them are stored from the bulk endpoint, date by date, with that day's splits and dividends (a corp action
 * queues the ticker for a full refetch). More dates, a skipped weekday that the stocks traded (see `indexSkipsSession`), a provider
 * without bulk, or an empty bulk day followed by later dates switch to per-ticker `catchUp` from each ticker's own last date. A date
 * that fails, or that is the newest and not yet published, stops the loop with the failure on `JKSE.INDX`, whose cursor stays at the
 * last stored date. With `opts.codes`, only those codes are caught up.
 */
export async function dailyUpdate(ctx: SyncCtx): Promise<DailyResult> {
  const { db } = ctx;
  if (ctx.opts.codes) {
    await catchUp(ctx, universeCodes(db, 'IDX', ctx.opts.codes));
    return { path: 'gap', newCodes: [] };
  }

  const idx = getSyncState(db, INDEX_CODE);
  if (idx === null || idx.lastFullFetch === null || idx.lastDate === null) return none();
  const cursor = idx.lastDate;

  // Read before any request: a row dated today is only final if the request went out after the close.
  const now = ctx.now();
  const from = addDaysYmd(cursor, 1);
  let fetched: RawBar[];
  try {
    fetched = await ctx.provider.history(INDEX_CODE, from);
  } catch (e) {
    if (!isItemError(e)) throw e;
    recordIndexFailure(ctx, `discovery: ${e.message}`);
    return none();
  }
  // The stored bar at the cursor is the one just before the first new row.
  const stored = lastBarBefore(db, INDEX_CODE, from);
  const idxRows = prepareRows(fetched.filter((row) => row.date > cursor), 'index', {
    now,
    prevClose: stored?.close ?? null,
    prevAdjClose: stored?.adjClose ?? null,
    actionDates: actionDates(db, INDEX_CODE),
  });
  if (idxRows.length === 0) {
    clearSyncError(db, INDEX_CODE);
    return none();
  }

  const scope: BulkScope = {
    now,
    stocks: new Set(universeCodes(db).filter((code) => code !== INDEX_CODE)),
    known: knownCodes(db),
    inactive: inactiveCodes(db),
    newCodes: new Set(),
    behind: new Set(),
  };
  // Past GAP_BULK_MAX the per-ticker path is taken anyway, so the calendar probe would be a wasted request.
  const perTicker = idxRows.length > GAP_BULK_MAX || (await indexSkipsSession(ctx, cursor, idxRows));
  const { gapFrom, indexFailed } = perTicker ? { gapFrom: 0, indexFailed: false } : await bulkDates(ctx, scope, idxRows, cursor);

  if (gapFrom !== null) {
    // Every stock from its own last date, which also covers any held-back ticker; then the index bars the bulk loop left.
    await catchUp(ctx, universeCodes(db));
    const rest = idxRows.slice(gapFrom);
    db.transaction(() => {
      upsertBars(db, rest);
      recordIncrement(db, INDEX_CODE, (rest.at(-1) as StoredBar).date);
    }).immediate();
    ctx.updated.add(INDEX_CODE);
  } else if (scope.behind.size > 0) {
    await catchUp(ctx, universeCodes(db).filter((code) => scope.behind.has(code)));
  }

  if (!indexFailed) clearSyncError(db, INDEX_CODE);
  return { path: gapFrom === null ? 'bulk' : 'gap', newCodes: [...scope.newCodes] };
}
