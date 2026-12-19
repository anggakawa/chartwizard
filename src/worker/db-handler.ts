// Dedicated DB & Sync I/O worker message handler: executes heavy SQLite writes, backups, quick_checks,
// batched pattern commits, and intraday-store I/O off the Electron main process.
import Database from 'better-sqlite3';
import { backupTo, dailyBackup } from '../main/db/backup';
import { replaceHistory, upsertBars } from '../main/db/bars';
import { upsertCorpActions } from '../main/db/corp-actions';
import {
  markSeries, openIntradayStoreDb, readStoredBars, replaceSeries, storeSummary, upsertBars as upsertIntradayBars,
} from '../main/db/intraday-store';
import { liveFor, replaceLiveBars } from '../main/db/live';
import { checkDbFile, type Db } from '../main/db/open';
import { invalidateScans, replaceTickerPatterns } from '../main/db/patterns';
import { getSyncState, recordFullFetch, requireFullFetch, wakeDormant } from '../main/db/sync-state';
import { INDEX_CODE } from '../shared/data-types';
import type { BulkDayCommit, FromDbWorker, RescanBatchItem, ToDbWorker } from './db-protocol';

export type DbWorkerHandlerDeps = {
  db: Db;
  /** Path to `intraday.sqlite`, opened lazily on first intraday store message; null when intraday storage is unavailable. */
  intradayFile?: string | null;
  /** Optional injected intraday Db for tests. */
  intradayDb?: Db | null;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Commits a batch of pattern-rescan results in a single `BEGIN IMMEDIATE` transaction, verifying each stock's
 * sync state and live bar timestamp before replacing its cached patterns (identical safety invariant to per-job commits,
 * with ~16x fewer write locks and zero cross-process contention).
 */
export function commitRescanBatch(db: Db, items: readonly RescanBatchItem[]): number {
  if (items.length === 0) return 0;
  return db.transaction(() => {
    let stored = 0;
    for (const item of items) {
      const now = getSyncState(db, item.code);
      if ((now?.lastDate ?? null) !== item.expectedLastDate || (now?.lastFullFetch ?? null) !== item.expectedLastFullFetch) {
        continue;
      }
      if ((liveFor(db, item.code)?.asOf ?? null) !== item.expectedLiveAsOf) continue;
      replaceTickerPatterns(db, {
        code: item.code,
        tf: item.tf,
        engineVersion: item.engineVersion,
        computedThrough: item.computedThrough,
        barDates: item.barDates,
        hits: item.hits,
        liveAsOf: item.expectedLiveAsOf,
      });
      stored++;
    }
    return stored;
  }).immediate();
}

/** Commits one bulk trading day atomically inside the dedicated DB/Sync worker. */
export function commitBulkDay(db: Db, c: BulkDayCommit): void {
  db.transaction(() => {
    upsertCorpActions(db, c.actions);
    for (const code of c.wakeCodes) wakeDormant(db, code);
    upsertBars(db, c.bars);
    const incStmt = db.prepare(
      `INSERT INTO sync_state (code, first_date, last_date) VALUES (@code, @lastDate, @lastDate)
       ON CONFLICT(code) DO UPDATE SET first_date = COALESCE(first_date, excluded.first_date),
         last_date = MAX(COALESCE(last_date, excluded.last_date), excluded.last_date)`,
    );
    for (const code of c.writtenCodes) incStmt.run({ code, lastDate: c.day });
    incStmt.run({ code: INDEX_CODE, lastDate: c.day });
    for (const code of c.refetchCodes) requireFullFetch(db, code);
  }).immediate();
}

/** Opens a short-lived read connection for backing up sibling databases (`orderflow`, `journal`, `intraday`) off main. */
function withBackupDb<T>(mainDb: Db, dbFile: string, fn: (conn: Db) => Promise<T>): Promise<T> {
  if (mainDb.name === dbFile) return fn(mainDb);
  const conn = new Database(dbFile, { fileMustExist: true });
  conn.pragma('busy_timeout = 5000');
  return fn(conn).finally(() => {
    try { conn.close(); } catch { /* ignore */ }
  });
}

export function createDbWorkerHandler(d: DbWorkerHandlerDeps, post: (m: FromDbWorker) => void): (m: ToDbWorker) => void {
  let intraday: Db | null = d.intradayDb ?? null;
  const ensureIntraday = (): Db => {
    if (intraday !== null && intraday.open) return intraday;
    if (!d.intradayFile) throw new Error('Intraday store is not available in DB worker');
    intraday = openIntradayStoreDb(d.intradayFile);
    return intraday;
  };

  // Serialize async messages (backups) cleanly behind a promise queue so two operations never interleave on `.tmp` files.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (id: number, run: () => Promise<FromDbWorker> | FromDbWorker): void => {
    queue = queue.then(async () => {
      try {
        post(await run());
      } catch (e) {
        post({ type: 'failed', id, message: messageOf(e) });
      }
    });
  };

  return m => {
    switch (m.type) {
      case 'backup:daily':
        enqueue(m.id, async () => {
          const file = await withBackupDb(d.db, m.dbFile, conn => dailyBackup(conn, m.dir, new Date(m.nowMs), m.kind));
          return { type: 'backup:daily:done', id: m.id, file };
        });
        return;
      case 'backup:to':
        enqueue(m.id, async () => {
          await withBackupDb(d.db, m.dbFile, conn => backupTo(conn, m.destFile));
          return { type: 'backup:to:done', id: m.id };
        });
        return;
      case 'db:check':
        enqueue(m.id, () => ({ type: 'db:check:done', id: m.id, state: checkDbFile(m.file) }));
        return;
      case 'rescan:commit':
        enqueue(m.id, () => ({ type: 'rescan:commit:done', id: m.id, stored: commitRescanBatch(d.db, m.items) }));
        return;
      case 'sync:bulk-day':
        enqueue(m.id, () => {
          commitBulkDay(d.db, m.commit);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'sync:upsert-bars':
        enqueue(m.id, () => {
          upsertBars(d.db, m.rows);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'sync:replace-history':
        enqueue(m.id, () => {
          d.db.transaction(() => {
            replaceHistory(d.db, m.code, m.rows);
            recordFullFetch(d.db, m.code, { firstDate: m.firstDate, lastDate: m.lastDate, atIso: m.atIso });
            invalidateScans(d.db, m.code);
          }).immediate();
          return { type: 'ok', id: m.id };
        });
        return;
      case 'sync:replace-live':
        enqueue(m.id, () => {
          replaceLiveBars(d.db, m.rows);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'intraday:upsert':
        enqueue(m.id, () => {
          upsertIntradayBars(ensureIntraday(), m.code, m.tf, m.source, m.bars);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'intraday:replace-series':
        enqueue(m.id, () => {
          replaceSeries(ensureIntraday(), m.code, m.tf, m.source);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'intraday:mark-series':
        enqueue(m.id, () => {
          markSeries(ensureIntraday(), m.code, m.tf, m.patch);
          return { type: 'ok', id: m.id };
        });
        return;
      case 'intraday:read-bars':
        enqueue(m.id, () => {
          const bars = readStoredBars(ensureIntraday(), m.code, m.tf, { from: m.from, to: m.to });
          return { type: 'intraday:read-bars:done', id: m.id, bars };
        });
        return;
      case 'intraday:summary':
        enqueue(m.id, () => ({ type: 'intraday:summary:done', id: m.id, summary: storeSummary(ensureIntraday()) }));
        return;
    }
  };
}
