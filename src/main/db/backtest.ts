// The pattern backtest's store: `backtest.sqlite`, derived data kept apart from the market database. Never migrated; recreated when stale.
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BacktestGroup, BacktestKind, Horizon, OccurrenceOutcome, Outcome, Race, SignalStatus, StatInput } from '../../shared/backtest';
import type { Bias } from '../../shared/types';
import type { Db } from './open';

/** The schema version kept in `PRAGMA user_version`. Bump it whenever the SQL below changes. */
export const BACKTEST_SCHEMA = 2;

const SCHEMA_SQL = `
CREATE TABLE signals (
  code TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, bias TEXT NOT NULL, status TEXT NOT NULL,
  signal_date INTEGER NOT NULL, start_date INTEGER NOT NULL, end_date INTEGER NOT NULL,
  score REAL NOT NULL, avg_value20 REAL NOT NULL,
  target_ratio REAL, invalidation_ratio REAL,
  entry_date INTEGER,
  ret5 REAL, ret10 REAL, ret20 REAL, xs5 REAL, xs10 REAL, xs20 REAL,
  race TEXT, race_bars INTEGER, race_full INTEGER NOT NULL DEFAULT 0,
  final INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX signals_kind_date ON signals (kind, signal_date);
CREATE INDEX signals_code ON signals (code);

CREATE TABLE progress (
  code TEXT PRIMARY KEY, version TEXT NOT NULL, through_date INTEGER NOT NULL, last_full_fetch TEXT
);
`;

/** Whether an error says the file is not a database or is damaged (as opposed to, say, locked). */
function isCorruption(e: unknown): boolean {
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' && (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT'));
}

/** Whether an existing file can be used as it is: right schema version and a clean `quick_check`. Other errors (a locked file) are thrown. */
function isCurrent(file: string): boolean {
  let db: Db | undefined;
  try {
    db = new Database(file, { fileMustExist: true });
    return db.pragma('user_version', { simple: true }) === BACKTEST_SCHEMA && db.pragma('quick_check(1)', { simple: true }) === 'ok';
  } catch (e) {
    if (isCorruption(e)) return false;
    throw e;
  } finally {
    db?.close();
  }
}

/**
 * Opens `backtest.sqlite` in WAL mode, creating it. A file whose `user_version` is not BACKTEST_SCHEMA, or that is not a
 * database or fails `quick_check`, is deleted with its `-wal` and `-shm` and created again (skipped when `readonly` is true,
 * e.g. for an interactive reader sharing the file with a background builder). Any other error is thrown.
 */
export function openBacktestDb(file: string, opts: { readonly?: boolean } = {}): Db {
  const inMemory = file === ':memory:';
  if (!inMemory) {
    mkdirSync(dirname(file), { recursive: true });
    if (!opts.readonly && existsSync(file) && !isCurrent(file)) {
      for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
    }
  }
  const db = new Database(file);
  try {
    if (!inMemory) {
      db.pragma('busy_timeout = 5000');
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
    }
    if (db.pragma('user_version', { simple: true }) !== BACKTEST_SCHEMA) {
      db.transaction(() => {
        if (db.pragma('user_version', { simple: true }) === BACKTEST_SCHEMA) return;
        db.exec(SCHEMA_SQL);
        db.pragma(`user_version = ${BACKTEST_SCHEMA}`);
      }).immediate();
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** How far a stock's build has got: the rules it was built under, the newest bar date it covers and when its history was last fully fetched. */
export type Progress = { code: string; version: string; throughDate: number; lastFullFetch: string | null };

/** A signal to store, with its measured outcome. */
export type NewSignal = {
  kind: BacktestKind; name: string; bias: Bias; status: SignalStatus; signalDate: number; startDate: number; endDate: number;
  score: number; avgValue20: number; targetRatio: number | null; invalidationRatio: number | null; outcome: Outcome;
};

/** A stored signal without its outcome, with the id that `saveStock` updates it by. */
export type StoredSignal = Omit<NewSignal, 'outcome'> & { id: number };

/** The stock's progress row, or null when it has none. */
export function getProgress(store: Db, code: string): Progress | null {
  const row = store.prepare('SELECT code, version, through_date AS throughDate, last_full_fetch AS lastFullFetch FROM progress WHERE code = ?').get(code);
  return (row as Progress | undefined) ?? null;
}

/** Every stock's progress row, in one query, as a build reads them instead of one row per stock. */
export function allProgress(store: Db): Progress[] {
  return store.prepare('SELECT code, version, through_date AS throughDate, last_full_fetch AS lastFullFetch FROM progress').all() as Progress[];
}

/**
 * Monotonic write stamp combining cross-process `PRAGMA data_version` and in-connection `total_changes()`.
 * Cached reads key on this so both same-process writes (tests) and separate background-worker writes invalidate immediately.
 */
export function storeChanges(store: Db): number {
  const dataVersion = (store.pragma('data_version', { simple: true }) as number) ?? 1;
  const localChanges = store.prepare('SELECT total_changes()').pluck().get() as number;
  return Math.max(0, dataVersion - 1) * 1_000_000_000 + localChanges;
}

/** The stock's classic and divergence signals, for the overlap test. */
export function signalSpans(store: Db, code: string): { name: string; status: SignalStatus; startDate: number; endDate: number }[] {
  return store.prepare(`SELECT name, status, start_date AS startDate, end_date AS endDate FROM signals
    WHERE code = ? AND kind IN ('classic', 'divergence') ORDER BY rowid`).all(code) as { name: string; status: SignalStatus; startDate: number; endDate: number }[];
}

/** The stock's signals that are not final. */
export function openSignals(store: Db, code: string): StoredSignal[] {
  return store.prepare(`SELECT rowid AS id, kind, name, bias, status, signal_date AS signalDate, start_date AS startDate, end_date AS endDate,
      score, avg_value20 AS avgValue20, target_ratio AS targetRatio, invalidation_ratio AS invalidationRatio
    FROM signals WHERE code = ? AND final = 0 ORDER BY rowid`).all(code) as StoredSignal[];
}

/** One transaction: with `reset`, the stock's signals are deleted first; then inserts, outcome updates, deletions, and the progress row. */
export function saveStock(store: Db, a: {
  code: string; version: string; throughDate: number; lastFullFetch: string | null; reset: boolean;
  added: readonly NewSignal[]; measured: readonly { id: number; outcome: Outcome }[]; dropped: readonly number[];
}): void {
  const del = store.prepare('DELETE FROM signals WHERE code = ?');
  const insert = store.prepare(`INSERT INTO signals (code, kind, name, bias, status, signal_date, start_date, end_date, score, avg_value20,
      target_ratio, invalidation_ratio, entry_date, ret5, ret10, ret20, xs5, xs10, xs20, race, race_bars, race_full, final)
    VALUES (@code, @kind, @name, @bias, @status, @signalDate, @startDate, @endDate, @score, @avgValue20,
      @targetRatio, @invalidationRatio, @entryDate, @ret5, @ret10, @ret20, @xs5, @xs10, @xs20, @race, @raceBars, @raceFull, @final)`);
  const update = store.prepare(`UPDATE signals SET entry_date = @entryDate, ret5 = @ret5, ret10 = @ret10, ret20 = @ret20, xs5 = @xs5, xs10 = @xs10, xs20 = @xs20,
      race = @race, race_bars = @raceBars, race_full = @raceFull, final = @final WHERE rowid = @id`);
  const drop = store.prepare('DELETE FROM signals WHERE rowid = ?');
  const progress = store.prepare(`INSERT INTO progress (code, version, through_date, last_full_fetch) VALUES (@code, @version, @throughDate, @lastFullFetch)
    ON CONFLICT(code) DO UPDATE SET version = excluded.version, through_date = excluded.through_date, last_full_fetch = excluded.last_full_fetch`);
  const outcomeParams = (o: Outcome) => ({
    entryDate: o.entryDate, ret5: o.ret5, ret10: o.ret10, ret20: o.ret20, xs5: o.xs5, xs10: o.xs10, xs20: o.xs20,
    race: o.race, raceBars: o.raceBars, raceFull: o.raceFull ? 1 : 0, final: o.final ? 1 : 0,
  });
  store.transaction(() => {
    if (a.reset) del.run(a.code);
    for (const s of a.added) {
      insert.run({
        code: a.code, kind: s.kind, name: s.name, bias: s.bias, status: s.status, signalDate: s.signalDate, startDate: s.startDate, endDate: s.endDate,
        score: s.score, avgValue20: s.avgValue20, targetRatio: s.targetRatio, invalidationRatio: s.invalidationRatio, ...outcomeParams(s.outcome),
      });
    }
    for (const m of a.measured) update.run({ id: m.id, ...outcomeParams(m.outcome) });
    for (const id of a.dropped) drop.run(id);
    progress.run({ code: a.code, version: a.version, throughDate: a.throughDate, lastFullFetch: a.lastFullFetch });
  }).immediate();
}

/**
 * What a read selects: signals of one kind dated `from` or later, in stocks built under `version`. `codes` null means every stock and
 * an empty list none; `minAvgValue` and `minScore` are floors. `bias` 'all' keeps every bias.
 */
export type StatQuery = { version: string; kind: BacktestKind; horizon: Horizon; from: number; bias: 'all' | 'bullish' | 'bearish'; minAvgValue: number; minScore: number; codes: readonly string[] | null };

/** A query that reads no horizon column: which signals, not what was measured of them. */
export type SignalQuery = Omit<StatQuery, 'horizon'>;

/** The WHERE clause and bound values shared by the reads. Codes go through `json_each`, so their number is not limited by bound variables. */
function filterSql(q: SignalQuery): { where: string; params: Record<string, unknown> } {
  const params: Record<string, unknown> = {
    version: q.version, kind: q.kind, from: q.from, bias: q.bias, minAvgValue: q.minAvgValue, minScore: q.minScore,
    codes: q.codes === null ? null : JSON.stringify(q.codes),
  };
  const where = `p.version = @version AND s.kind = @kind AND s.signal_date >= @from AND (@bias = 'all' OR s.bias = @bias)
    AND s.avg_value20 >= @minAvgValue AND s.score >= @minScore AND (@codes IS NULL OR s.code IN (SELECT value FROM json_each(@codes)))`;
  return { where, params };
}

/** The columns of a horizon: 5, 10 and 20 are the only values, so they are safe to put in the SQL text. */
function horizonColumns(h: Horizon): { ret: string; xs: string } {
  if (h !== 5 && h !== 10 && h !== 20) throw new Error(`Invalid horizon ${String(h)}`);
  return { ret: `ret${h}`, xs: `xs${h}` };
}

/**
 * Every signal matching the query, as the aggregation takes it; `ret` is null for a signal not measured at the horizon yet, and `race`
 * is null unless the race's whole window exists (`race_full`), so an early target or invalidation is not counted before a `neither` could be.
 */
export function selectStatInputs(store: Db, q: StatQuery): StatInput[] {
  const { ret, xs } = horizonColumns(q.horizon);
  const { where, params } = filterSql(q);
  return store.prepare(`SELECT s.name AS name, s.status AS status, s.bias AS bias, s.${ret} AS ret, s.${xs} AS xs,
      CASE WHEN s.race_full = 1 THEN s.race END AS race
    FROM signals s JOIN progress p ON p.code = s.code WHERE ${where}`).all(params) as StatInput[];
}

/** One listed occurrence; `ret` and `excess` are at the query's horizon. */
export type OccurrenceRow = { code: string; signalDate: number; startDate: number; endDate: number; score: number; ret: number | null; excess: number | null; outcome: OccurrenceOutcome };

/**
 * The newest `limit` signals of a group under the query, and how many match in all. The outcome is `pending` before the entry bar
 * exists, else the stored race, else `open` for a directional signal with levels, else `none`.
 */
export function selectOccurrences(store: Db, q: StatQuery, g: BacktestGroup, limit: number): { total: number; rows: OccurrenceRow[] } {
  const { ret, xs } = horizonColumns(q.horizon);
  const { where, params } = filterSql(q);
  const from = `FROM signals s JOIN progress p ON p.code = s.code WHERE ${where} AND s.name = @name AND s.status = @status AND s.bias = @groupBias`;
  const all = { ...params, name: g.name, status: g.status, groupBias: g.bias };
  const total = (store.prepare(`SELECT COUNT(*) AS n ${from}`).get(all) as { n: number }).n;
  const raw = store.prepare(`SELECT s.code AS code, s.signal_date AS signalDate, s.start_date AS startDate, s.end_date AS endDate, s.score AS score,
      s.${ret} AS ret, s.${xs} AS excess, s.entry_date AS entryDate, s.race AS race, s.target_ratio AS targetRatio, s.invalidation_ratio AS invalidationRatio
    ${from} ORDER BY s.signal_date DESC, s.code LIMIT @limit`).all({ ...all, limit }) as
    (Omit<OccurrenceRow, 'outcome'> & { entryDate: number | null; race: Race | null; targetRatio: number | null; invalidationRatio: number | null })[];
  const rows = raw.map(r => {
    const outcome: OccurrenceOutcome = r.entryDate === null ? 'pending'
      : r.race !== null ? r.race
      : r.targetRatio !== null && r.invalidationRatio !== null && g.bias !== 'neutral' ? 'open' : 'none';
    return { code: r.code, signalDate: r.signalDate, startDate: r.startDate, endDate: r.endDate, score: r.score, ret: r.ret, excess: r.excess, outcome };
  });
  return { total, rows };
}

/**
 * Stocks whose progress row has `version`, and the newest replayed day among them (null when there are none). Reads the progress rows
 * only, never the signals, so it stays cheap however many signals there are.
 */
export function storeCoverage(store: Db, version: string): { built: number; through: number | null } {
  return store.prepare('SELECT COUNT(*) AS built, MAX(through_date) AS through FROM progress WHERE version = ?').get(version) as { built: number; through: number | null };
}

/** The stocks built under `version`, ascending. */
export function builtCodes(store: Db, version: string): string[] {
  return store.prepare('SELECT code FROM progress WHERE version = ? ORDER BY code').pluck().all(version) as string[];
}

/** A stored signal as a strategy run takes it: its group, its dates, its score and its levels as ratios to the signal day's close. */
export type StrategySignal = {
  name: string; status: SignalStatus; bias: Bias; signalDate: number; startDate: number; endDate: number;
  score: number; targetRatio: number | null; invalidationRatio: number | null;
};

/**
 * One stock's signals under the query (its `codes` still applies), of one group when `g` is given; oldest first. The read is pinned to
 * the index on the code: left to choose, SQLite takes the one on kind and date and walks every signal of the kind for each stock,
 * which made a candle run over 162 stocks take 36 s instead of 0.4 s.
 */
export function selectStockSignals(store: Db, q: SignalQuery, code: string, g?: BacktestGroup): StrategySignal[] {
  const { where, params } = filterSql(q);
  const group = g ? ' AND s.name = @name AND s.status = @status AND s.bias = @groupBias' : '';
  return store.prepare(`SELECT s.name AS name, s.status AS status, s.bias AS bias, s.signal_date AS signalDate, s.start_date AS startDate, s.end_date AS endDate,
      s.score AS score, s.target_ratio AS targetRatio, s.invalidation_ratio AS invalidationRatio
    FROM signals s INDEXED BY signals_code JOIN progress p ON p.code = s.code WHERE ${where} AND s.code = @code${group} ORDER BY s.signal_date, s.rowid`)
    .all({ ...params, code, ...(g ? { name: g.name, status: g.status, groupBias: g.bias } : {}) }) as StrategySignal[];
}
