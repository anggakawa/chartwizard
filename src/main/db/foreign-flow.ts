// Foreign flow storage: one row per stock and day, and one status row per downloaded day.
import { INDEX_CODE } from '../../shared/data-types';
import type { FlowRow } from '../../shared/foreign-flow';
import type { Db } from './open';

export type FlowDayStatus = 'ok' | 'empty';
export type StoredFlow = { date: number; buy: number; sell: number; avgPrice: number };

/** One transaction: replaces the day's rows and its status (`ok` with rows, `empty` with none). */
export function storeFlowDay(db: Db, date: number, rows: readonly FlowRow[], fetchedIso: string): void {
  const del = db.prepare('DELETE FROM foreign_flow WHERE date = ?');
  const ins = db.prepare('INSERT OR REPLACE INTO foreign_flow (code, date, buy, sell, avg_price) VALUES (?, ?, ?, ?, ?)');
  const status = db.prepare('INSERT OR REPLACE INTO foreign_flow_days (date, status, rows, fetched_at) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    del.run(date);
    const seen = new Set<string>();
    for (const r of rows) {
      ins.run(r.code, date, r.buy, r.sell, r.avgPrice);
      seen.add(r.code);
    }
    const stored = seen.size;
    status.run(date, stored > 0 ? 'ok' : 'empty', stored, fetchedIso);
  }).immediate();
}

/** Status of every flow day dated `from` or later. */
export function flowDayStatuses(db: Db, from: number): Map<number, FlowDayStatus> {
  const found = db.prepare('SELECT date, status FROM foreign_flow_days WHERE date >= ?').all(from) as { date: number; status: FlowDayStatus }[];
  return new Map(found.map(r => [r.date, r.status]));
}

/** One stock's rows dated `from` or later, oldest first (one primary-key range). */
export function flowRange(db: Db, code: string, from: number): StoredFlow[] {
  return db.prepare(
    'SELECT date, buy, sell, avg_price AS avgPrice FROM foreign_flow WHERE code = ? AND date >= ? ORDER BY date',
  ).all(code, from) as StoredFlow[];
}

/** Final index dates at or after `from`, oldest first. */
export function indexDatesFrom(db: Db, from: number): number[] {
  return db.prepare('SELECT date FROM bars_daily WHERE code = ? AND date >= ? ORDER BY date').pluck().all(INDEX_CODE, from) as number[];
}

/** The newest `n` final index dates, oldest first. */
export function newestIndexDates(db: Db, n: number): number[] {
  const newest = db.prepare('SELECT date FROM bars_daily WHERE code = ? ORDER BY date DESC LIMIT ?').pluck().all(INDEX_CODE, n) as number[];
  return newest.reverse();
}
