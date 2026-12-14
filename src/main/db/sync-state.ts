import { INDEX_CODE } from '../../shared/data-types';
import { DORMANT_RECHECK_DAYS } from '../sync/config';
import type { Db } from './open';

export type SyncStateRow = {
  code: string;
  firstDate: number | null;
  lastDate: number | null;
  /** UTC ISO timestamp of the last complete history fetch; null while the code still needs one. */
  lastFullFetch: string | null;
  error: string | null;
  /** UTC ISO timestamp of the failed check that found the stock no longer trading; null while it is not dormant. */
  dormantSince: string | null;
};

export function getSyncState(db: Db, code: string): SyncStateRow | null {
  const row = db
    .prepare(
      `SELECT code, first_date AS firstDate, last_date AS lastDate, last_full_fetch AS lastFullFetch, error, dormant_since AS dormantSince
       FROM sync_state WHERE code = ?`,
    )
    .get(code) as SyncStateRow | undefined;
  return row ?? null;
}

/** Reads every row of `sync_state` in a single query, indexed by ticker code. */
export function allSyncStates(db: Db): Map<string, SyncStateRow> {
  const rows = db
    .prepare(
      `SELECT code, first_date AS firstDate, last_date AS lastDate, last_full_fetch AS lastFullFetch, error, dormant_since AS dormantSince
       FROM sync_state`,
    )
    .all() as SyncStateRow[];
  return new Map(rows.map((r) => [r.code, r]));
}

/** A complete history was stored: records its extent and when, and clears any earlier error and dormancy. */
export function recordFullFetch(db: Db, code: string, r: { firstDate: number | null; lastDate: number | null; atIso: string }): void {
  db.prepare(
    `INSERT INTO sync_state (code, first_date, last_date, last_full_fetch, error) VALUES (@code, @firstDate, @lastDate, @atIso, NULL)
     ON CONFLICT(code) DO UPDATE SET first_date = excluded.first_date, last_date = excluded.last_date,
       last_full_fetch = excluded.last_full_fetch, error = NULL, dormant_since = NULL`,
  ).run({ code, ...r });
}

/** Records the failed check of a stock that no longer trades: its error, and when it was found dormant. */
export function markDormant(db: Db, code: string, message: string, atIso: string): void {
  db.prepare('UPDATE sync_state SET error = ?, dormant_since = ? WHERE code = ?').run(message, atIso, code);
}

/** A dormant stock traded again: it is checked on the next run. Its error stays, so the catch-up or backfill still owns it. */
export function wakeDormant(db: Db, code: string): void {
  db.prepare('UPDATE sync_state SET dormant_since = NULL WHERE code = ?').run(code);
}

/** Dormant codes checked less than `DORMANT_RECHECK_DAYS` before `now`: no request goes out for them. */
export function restingCodes(db: Db, now: Date): Set<string> {
  const since = new Date(now.getTime() - DORMANT_RECHECK_DAYS * 86_400_000).toISOString();
  return new Set(db.prepare('SELECT code FROM sync_state WHERE dormant_since > ?').pluck().all(since) as string[]);
}

/** New bars were appended: `last_date` only moves forward, and an existing error stays until a fetch clears it. */
export function recordIncrement(db: Db, code: string, lastDate: number): void {
  // SQLite's two-argument MAX() is NULL when either side is NULL, so a row holding only an error needs the COALESCE.
  db.prepare(
    `INSERT INTO sync_state (code, first_date, last_date) VALUES (@code, @lastDate, @lastDate)
     ON CONFLICT(code) DO UPDATE SET first_date = COALESCE(first_date, excluded.first_date),
       last_date = MAX(COALESCE(last_date, excluded.last_date), excluded.last_date)`,
  ).run({ code, lastDate });
}

/** Queues a code for a complete history re-fetch (its stored bars are no longer trusted). */
export function requireFullFetch(db: Db, code: string): void {
  db.prepare(
    `INSERT INTO sync_state (code, last_full_fetch) VALUES (?, NULL)
     ON CONFLICT(code) DO UPDATE SET last_full_fetch = NULL`,
  ).run(code);
}

/** Records why a code's last fetch failed. Creates the row, because a first backfill can fail before one exists. */
export function setSyncError(db: Db, code: string, message: string): void {
  db.prepare(
    `INSERT INTO sync_state (code, error) VALUES (?, ?)
     ON CONFLICT(code) DO UPDATE SET error = excluded.error`,
  ).run(code, message);
}

/** A successful fetch: clears the error, and the dormancy with it. */
export function clearSyncError(db: Db, code: string): void {
  db.prepare('UPDATE sync_state SET error = NULL, dormant_since = NULL WHERE code = ?').run(code);
}

/**
 * Universe codes that still need a complete history fetch (no row counts), in universe order. With `now`, dormant codes still
 * resting (see `restingCodes`) are left out.
 */
export function pendingFullFetch(db: Db, universe: readonly string[], now?: Date): string[] {
  const fetched = new Set(db.prepare('SELECT code FROM sync_state WHERE last_full_fetch IS NOT NULL').pluck().all() as string[]);
  const resting = now === undefined ? new Set<string>() : restingCodes(db, now);
  return universe.filter((code) => !fetched.has(code) && !resting.has(code));
}

/**
 * Universe codes with a complete history whose latest fetch failed, in universe order. They are caught up from their own
 * `last_date`. `JKSE.INDX` is left out because it is always synced on its own path. With `now`, dormant codes still resting are
 * left out too.
 */
export function erroredCodes(db: Db, universe: readonly string[], now?: Date): string[] {
  const errored = new Set(
    db.prepare('SELECT code FROM sync_state WHERE error IS NOT NULL AND last_full_fetch IS NOT NULL').pluck().all() as string[],
  );
  const resting = now === undefined ? new Set<string>() : restingCodes(db, now);
  return universe.filter((code) => code !== INDEX_CODE && errored.has(code) && !resting.has(code));
}
