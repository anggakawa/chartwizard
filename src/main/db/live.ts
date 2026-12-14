import { INDEX_CODE } from '../../shared/data-types';
import type { LiveInfo } from '../../shared/live';
import type { Db } from './open';

/** Today's provisional bar of one code, from a delayed quote taken at `asOf` (Unix seconds). */
export type LiveBar = {
  code: string;
  date: number;
  open: number;
  high: number;
  low: number;
  close: number;
  adjClose: number;
  volume: number;
  asOf: number;
};

/** A live row `l` shows (in `bars_all`) only while no final bar has its code and date. */
export const SHOWING = 'NOT EXISTS (SELECT 1 FROM bars_daily d WHERE d.code = l.code AND d.date = l.date)';

/** Replaces every live bar with `rows`, in one transaction, so a refresh never mixes two quote times. */
export function replaceLiveBars(db: Db, rows: readonly LiveBar[]): void {
  const insert = db.prepare(
    `INSERT INTO bars_live (code, date, open, high, low, close, adj_close, volume, as_of)
     VALUES (@code, @date, @open, @high, @low, @close, @adjClose, @volume, @asOf)`,
  );
  db.transaction(() => {
    db.prepare('DELETE FROM bars_live').run();
    for (const row of rows) insert.run(row);
  }).immediate();
}

/**
 * Deletes the live rows the final bars have caught up with (dated on or before `latest`, the newest final index date) and
 * those left from an earlier day than `today` (WIB). Returns how many it deleted.
 */
export function pruneLiveBars(db: Db, latest: number | null, today: number): number {
  return db.prepare('DELETE FROM bars_live WHERE date <= ? OR date < ?').run(latest ?? 0, today).changes;
}

/** The code's live bar, while it shows. */
export function liveFor(db: Db, code: string): { date: number; asOf: number } | null {
  const row = db.prepare(`SELECT date, as_of AS asOf FROM bars_live l WHERE code = ? AND ${SHOWING}`).get(code) as
    | { date: number; asOf: number }
    | undefined;
  return row ?? null;
}

/** The quote time of every live bar that shows, by code. */
export function liveAsOfByCode(db: Db): Map<string, number> {
  const rows = db.prepare(`SELECT code, as_of AS asOf FROM bars_live l WHERE ${SHOWING}`).all() as { code: string; asOf: number }[];
  return new Map(rows.map((r) => [r.code, r.asOf]));
}

/** The live bars that show: newest date, newest quote time and the number of stocks; null when no stock's live bar shows. */
export function liveInfo(db: Db): LiveInfo | null {
  const row = db
    .prepare(`SELECT MAX(date) AS date, MAX(as_of) AS asOf, SUM(code <> ?) AS count FROM bars_live l WHERE ${SHOWING}`)
    .get(INDEX_CODE) as { date: number | null; asOf: number | null; count: number | null };
  return row.count ? { date: row.date as number, asOf: row.asOf as number, count: row.count } : null;
}
