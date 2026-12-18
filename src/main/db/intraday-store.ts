// intraday.sqlite: stored 5m and 1h intraday bars, one series per stock and timeframe. A file of its own beside market.sqlite,
// and part of the daily backup: older bars may no longer be fetchable. Only main opens it.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { dayOf } from '../../shared/bar-time';
import { STORED_TFS, type StoredTf, type StoreSource } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import type { Db } from './open';

/** Schema migrations, applied in order. `PRAGMA user_version` holds how many have run. Never edit an applied entry; append a new one. */
export const INTRADAY_STORE_MIGRATIONS: readonly string[] = [
  `
CREATE TABLE bars_intraday (           -- 5m and 1h bars of one stock, unadjusted prices, volume in shares
  code TEXT, tf TEXT, t INTEGER,       -- tf: '5m' or '1h'; t: yyyymmddHHMM, WIB
  open REAL, high REAL, low REAL, close REAL, volume INTEGER,
  PRIMARY KEY (code, tf, t)
) WITHOUT ROWID;
CREATE TABLE series (                  -- what has been fetched for one stock and timeframe
  code TEXT, tf TEXT, source TEXT NOT NULL,  -- source: 'arthara' or 'yahoo'; one per series
  first_t INTEGER, last_t INTEGER,     -- earliest and latest stored t, null before any bar
  complete INTEGER NOT NULL DEFAULT 0, -- 1 once the backfill reached the end
  topped_up_at INTEGER,                -- when the series was last topped up
  PRIMARY KEY (code, tf)
) WITHOUT ROWID;
CREATE TABLE stamps (key TEXT PRIMARY KEY, value TEXT);
`,
];

/** Opens (creating) `intraday.sqlite` in WAL mode and applies INTRADAY_STORE_MIGRATIONS by `user_version`. */
export function openIntradayStoreDb(file: string): Db {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    if (!inMemory) {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
    }
    const version = (): number => db.pragma('user_version', { simple: true }) as number;
    while (version() < INTRADAY_STORE_MIGRATIONS.length) {
      db.transaction(() => {
        const applied = version();
        if (applied >= INTRADAY_STORE_MIGRATIONS.length) return;
        db.exec(INTRADAY_STORE_MIGRATIONS[applied]);
        db.pragma(`user_version = ${applied + 1}`);
      }).immediate();
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** What is stored for one stock and timeframe. */
export type SeriesInfo = {
  code: string; tf: StoredTf; source: StoreSource;
  firstT: number | null; lastT: number | null; complete: boolean; toppedUpAt: number | null;
};

type SeriesRow = { code: string; tf: StoredTf; source: StoreSource; firstT: number | null; lastT: number | null; complete: number; toppedUpAt: number | null };

const toSeriesInfo = (r: SeriesRow): SeriesInfo => ({ ...r, complete: r.complete === 1 });

/** The series of one stock and timeframe, or null when none is stored. */
export function seriesInfo(db: Db, code: string, tf: StoredTf): SeriesInfo | null {
  const r = db.prepare(
    'SELECT code, tf, source, first_t AS firstT, last_t AS lastT, complete, topped_up_at AS toppedUpAt FROM series WHERE code = ? AND tf = ?',
  ).get(code, tf) as SeriesRow | undefined;
  return r === undefined ? null : toSeriesInfo(r);
}

/** Every stored series, by stock code and timeframe. */
export function allSeries(db: Db): SeriesInfo[] {
  return (db.prepare(
    'SELECT code, tf, source, first_t AS firstT, last_t AS lastT, complete, topped_up_at AS toppedUpAt FROM series ORDER BY code, tf',
  ).all() as SeriesRow[]).map(toSeriesInfo);
}

/**
 * Stores bars of one series in one transaction, replacing any bar at the same `t`, and creates the series row when missing.
 * An empty list still records the series (with no bars). Updates `first_t`/`last_t` to the min/max stored.
 * Throws, storing nothing, when the series exists with another source.
 */
export function upsertBars(db: Db, code: string, tf: StoredTf, source: StoreSource, bars: readonly Bar[]): void {
  db.transaction(() => {
    const have = seriesInfo(db, code, tf);
    if (have !== null) {
      if (have.source !== source) throw new Error(`Intraday series ${code} ${tf} has source ${have.source}; refusing ${source}`);
    } else {
      db.prepare('INSERT INTO series (code, tf, source) VALUES (?, ?, ?)').run(code, tf, source);
    }
    if (bars.length > 0) {
      const put = db.prepare(
        `INSERT INTO bars_intraday (code, tf, t, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (code, tf, t) DO UPDATE SET
           open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close, volume = excluded.volume`,
      );
      for (const b of bars) put.run(code, tf, b.t, b.o, b.h, b.l, b.c, b.v);
      db.prepare(
        `UPDATE series SET
           first_t = (SELECT min(t) FROM bars_intraday WHERE code = ? AND tf = ?),
           last_t = (SELECT max(t) FROM bars_intraday WHERE code = ? AND tf = ?)
         WHERE code = ? AND tf = ?`,
      ).run(code, tf, code, tf, code, tf);
    }
  }).immediate();
}

/** Deletes a series' bars and its row, ready for a re-backfill from another source. */
export function replaceSeries(db: Db, code: string, tf: StoredTf, source: StoreSource): void {
  // The new source is recorded by the first upsertBars of the refill; the old row is gone first.
  void source;
  db.transaction(() => {
    db.prepare('DELETE FROM bars_intraday WHERE code = ? AND tf = ?').run(code, tf);
    db.prepare('DELETE FROM series WHERE code = ? AND tf = ?').run(code, tf);
  }).immediate();
}

/** Updates the completion flags of a series; does nothing when the series does not exist. */
export function markSeries(db: Db, code: string, tf: StoredTf, patch: { complete?: boolean; toppedUpAt?: number }): void {
  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (patch.complete !== undefined) { sets.push('complete = ?'); args.push(patch.complete ? 1 : 0); }
  if (patch.toppedUpAt !== undefined) { sets.push('topped_up_at = ?'); args.push(patch.toppedUpAt); }
  if (sets.length === 0) return;
  db.prepare(`UPDATE series SET ${sets.join(', ')} WHERE code = ? AND tf = ?`).run(...args, code, tf);
}

/** The stored bars of one series, oldest first. `from` and `to` are minute keys, inclusive. */
export function readStoredBars(db: Db, code: string, tf: StoredTf, range: { from?: number; to?: number } = {}): Bar[] {
  const where = ['code = ?', 'tf = ?'];
  const args: (string | number)[] = [code, tf];
  if (range.from !== undefined) { where.push('t >= ?'); args.push(range.from); }
  if (range.to !== undefined) { where.push('t <= ?'); args.push(range.to); }
  return db.prepare(
    `SELECT t, open AS o, high AS h, low AS l, close AS c, volume AS v FROM bars_intraday WHERE ${where.join(' AND ')} ORDER BY t`,
  ).all(...args) as Bar[];
}

/** How much is stored: distinct stocks, the earliest stored day, the median first day per timeframe, and series per source. */
export function storeSummary(db: Db): {
  stocks: number; firstDay: number | null; firstDays: Record<StoredTf, number | null>; sources: Record<StoreSource, number>;
} {
  const totals = db.prepare('SELECT count(DISTINCT code) AS stocks, min(first_t) AS first FROM series')
    .get() as { stocks: number; first: number | null };
  const sources: Record<StoreSource, number> = { arthara: 0, yahoo: 0 };
  for (const r of db.prepare('SELECT source, count(*) AS n FROM series GROUP BY source').all() as { source: StoreSource; n: number }[]) {
    if (r.source === 'arthara' || r.source === 'yahoo') sources[r.source] = r.n;
  }
  const firstDays: Record<StoredTf, number | null> = { '5m': null, '1h': null };
  const firstOf = db.prepare('SELECT first_t AS t FROM series WHERE tf = ? AND first_t IS NOT NULL');
  for (const tf of STORED_TFS) {
    const days = (firstOf.all(tf) as { t: number }[]).map(r => dayOf(r.t)).sort((a, b) => a - b);
    if (days.length > 0) firstDays[tf] = days[Math.floor((days.length - 1) / 2)];
  }
  return { stocks: totals.stocks, firstDay: totals.first === null ? null : dayOf(totals.first), firstDays, sources };
}

/** A stamp stored for the last run's outcome, or null when unset. */
export function getStoreStamp(db: Db, key: string): string | null {
  const r = db.prepare('SELECT value FROM stamps WHERE key = ?').get(key) as { value: string } | undefined;
  return r === undefined ? null : r.value;
}

/** Stores a stamp for the last run's outcome. */
export function setStoreStamp(db: Db, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO stamps (key, value) VALUES (?, ?)').run(key, value);
}
