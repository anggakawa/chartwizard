import { fromYmd, wibDate } from '../sync/dates';
import type { Db } from './open';

export type SyncStatus = 'running' | 'ok' | 'partial' | 'failed' | 'auth_error' | 'network_error' | 'interrupted';

export type SyncRunRow = {
  id: number;
  kind: string;
  started: string;
  finished: string | null;
  apiCalls: number;
  status: SyncStatus;
  message: string | null;
};

const DAY_MS = 24 * 3_600_000;

/** Opens a run row (status `running`, no calls yet) and returns its id. */
export function startRun(db: Db, startedIso: string): number {
  const info = db
    .prepare(`INSERT INTO sync_runs (kind, started, finished, api_calls, status, message) VALUES ('sync', ?, NULL, 0, 'running', NULL)`)
    .run(startedIso);
  return Number(info.lastInsertRowid);
}

export function finishRun(
  db: Db,
  id: number,
  r: { kind: string; finishedIso: string; apiCalls: number; status: SyncStatus; message: string },
): void {
  db.prepare('UPDATE sync_runs SET kind = ?, finished = ?, api_calls = ?, status = ?, message = ? WHERE id = ?').run(
    r.kind,
    r.finishedIso,
    r.apiCalls,
    r.status,
    r.message,
    id,
  );
}

/** Charges a finished run with calls made after it (the company snapshot), so the day's call count stays true. */
export function addRunCalls(db: Db, id: number, calls: number): void {
  db.prepare('UPDATE sync_runs SET api_calls = api_calls + ? WHERE id = ?').run(calls, id);
}

/** Closes runs that were still `running` when the app last stopped; returns how many it closed. */
export function markInterruptedRuns(db: Db, atIso: string): number {
  return db.prepare(`UPDATE sync_runs SET status = 'interrupted', finished = ? WHERE status = 'running'`).run(atIso).changes;
}

export function lastRun(db: Db): SyncRunRow | null {
  const row = db
    .prepare(
      `SELECT id, kind, started, finished, api_calls AS apiCalls, status, message
       FROM sync_runs ORDER BY id DESC LIMIT 1`,
    )
    .get() as SyncRunRow | undefined;
  return row ?? null;
}

/** API calls spent by runs that started on `now`'s WIB calendar date (the daily quota resets at 00:00 WIB). */
export function callsUsedToday(db: Db, now: Date): number {
  const dayStart = new Date(`${fromYmd(wibDate(now))}T00:00:00+07:00`);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  return db
    .prepare('SELECT COALESCE(SUM(api_calls), 0) FROM sync_runs WHERE started >= ? AND started < ?')
    .pluck()
    .get(dayStart.toISOString(), dayEnd.toISOString()) as number;
}
