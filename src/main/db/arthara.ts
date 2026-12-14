// arthara.sqlite: the broker rows Arthara sent, the range of sessions each stock has been asked for, and what is computed from them.
// A file of its own, apart from market.sqlite and left out of the daily backup: the rows are large and can be downloaded again.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ArtharaDataset } from '../../shared/arthara';
import type { BrokerName, BrokerRow, FlowExactRow } from '../arthara/client';
import type { Db } from './open';

/** Schema migrations, applied in order. `PRAGMA user_version` holds how many have run. Never edit an applied entry; append a new one. */
export const ARTHARA_MIGRATIONS: readonly string[] = [
  `
CREATE TABLE coverage (
  dataset TEXT,          -- 'brokers' or 'flow'
  code TEXT,
  first INTEGER,         -- oldest session covered, yyyymmdd; null while the row only holds a skip
  through INTEGER,       -- newest session covered; null with \`first\`
  at_floor INTEGER NOT NULL DEFAULT 0,   -- 1 when Arthara cut \`first\` to the plan's depth: no older history to ask for
  skip_until INTEGER,    -- Arthara refused the code: not asked again before this date; null otherwise
  PRIMARY KEY (dataset, code)
) WITHOUT ROWID;
CREATE TABLE broker_rows (
  code TEXT, date INTEGER, broker TEXT, desk INTEGER,     -- desk: 0 local, 1 foreign
  buy_vol INTEGER, buy_val INTEGER, sell_vol INTEGER, sell_val INTEGER,
  PRIMARY KEY (code, date, broker, desk)
) WITHOUT ROWID;
CREATE TABLE broker_metrics (
  code TEXT PRIMARY KEY, date INTEGER,                    -- date: the stock's \`through\` when computed
  accum5 REAL, accum20 REAL, fdesk5 REAL, fdesk20 REAL
) WITHOUT ROWID;
CREATE TABLE brokers (code TEXT PRIMARY KEY, name TEXT, short_name TEXT, active INTEGER) WITHOUT ROWID;
CREATE TABLE stamps (key TEXT PRIMARY KEY, value TEXT);
`,
  `
CREATE TABLE flow_exact (
  code TEXT, date INTEGER, buy_val INTEGER, sell_val INTEGER,   -- whole rupiah; stored only when buy or sell is above zero
  PRIMARY KEY (code, date)
) WITHOUT ROWID;
`,
  `
CREATE TABLE classification (           -- IDX-IC of every ticker Arthara lists; English names, \`_id\` Indonesian
  code TEXT PRIMARY KEY,
  status TEXT,                          -- active | suspended | delisted
  sector_code TEXT, sector TEXT, sector_id TEXT,
  subsector_code TEXT, subsector TEXT, subsector_id TEXT,
  industry_code TEXT, industry TEXT, industry_id TEXT,
  sub_industry_code TEXT, sub_industry TEXT, sub_industry_id TEXT
) WITHOUT ROWID;
`,
  `
CREATE TABLE invezgo_days (             -- a session Invezgo stored whole
  date INTEGER PRIMARY KEY,             -- yyyymmdd
  rows INTEGER,                         -- broker rows it stored
  finished_at TEXT
);
CREATE TABLE invezgo_parts (            -- a read of a session not finished yet: one broker, one desk
  date INTEGER, broker TEXT, desk INTEGER,
  PRIMARY KEY (date, broker, desk)
) WITHOUT ROWID;
CREATE TABLE invezgo_stage (            -- the rows of those reads; no reader looks here
  code TEXT, date INTEGER, broker TEXT, desk INTEGER,
  buy_vol INTEGER, buy_val INTEGER, sell_vol INTEGER, sell_val INTEGER,
  PRIMARY KEY (date, broker, desk, code)
) WITHOUT ROWID;
CREATE TABLE invezgo_brokers (code TEXT PRIMARY KEY) WITHOUT ROWID;   -- every exchange member Invezgo lists
`,
  `
CREATE INDEX IF NOT EXISTS broker_rows_date ON broker_rows(date);
CREATE INDEX IF NOT EXISTS flow_exact_date ON flow_exact(date);
`,
];

/** The stamp (WIB yyyymmdd) of the last stored classification. */
export const CLASSIFICATION_STAMP = 'classificationAt';

/** One ticker's IDX-IC at four levels: code, English name and Indonesian name (`*Id`, null when unknown) at each. */
export type ClassificationRow = {
  code: string; status: string | null;
  sectorCode: string | null; sector: string | null; sectorId: string | null;
  subsectorCode: string | null; subsector: string | null; subsectorId: string | null;
  industryCode: string | null; industry: string | null; industryId: string | null;
  subIndustryCode: string | null; subIndustry: string | null; subIndustryId: string | null;
};

const CLASSIFICATION_COLUMNS = `code, status, sector_code AS sectorCode, sector, sector_id AS sectorId, subsector_code AS subsectorCode, subsector,
  subsector_id AS subsectorId, industry_code AS industryCode, industry, industry_id AS industryId, sub_industry_code AS subIndustryCode,
  sub_industry AS subIndustry, sub_industry_id AS subIndustryId`;

/** Replaces the whole classification in one transaction. */
export function replaceClassification(ax: Db, rows: readonly ClassificationRow[]): void {
  ax.transaction(() => {
    ax.exec('DELETE FROM classification');
    const put = ax.prepare(
      `INSERT OR REPLACE INTO classification VALUES (@code, @status, @sectorCode, @sector, @sectorId, @subsectorCode, @subsector, @subsectorId,
       @industryCode, @industry, @industryId, @subIndustryCode, @subIndustry, @subIndustryId)`,
    );
    for (const r of rows) put.run(r);
  }).immediate();
}

/** Every stored row, by code. */
export function listClassification(ax: Db): ClassificationRow[] {
  return ax.prepare(`SELECT ${CLASSIFICATION_COLUMNS} FROM classification ORDER BY code`).all() as ClassificationRow[];
}

/** Opens (creating) `arthara.sqlite` in WAL mode and applies ARTHARA_MIGRATIONS by `user_version`, as `migrate` does for the market database. */
export function openArtharaDb(file: string): Db {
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
    while (version() < ARTHARA_MIGRATIONS.length) {
      db.transaction(() => {
        const applied = version();
        if (applied >= ARTHARA_MIGRATIONS.length) return;
        db.exec(ARTHARA_MIGRATIONS[applied]);
        db.pragma(`user_version = ${applied + 1}`);
      }).immediate();
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/**
 * The worker's read-only connection to `arthara.sqlite`, which main opened and migrated. Null for no file name, a missing file, a
 * file that is not a database, or one behind the current schema version: it never creates, migrates or sets a journal mode.
 * A file a newer build migrated further opens, as it does in main: migrations only append, so this build's tables are all there.
 */
export function openArtharaReadonly(file: string | undefined): Db | null {
  if (file === undefined) return null;
  let db: Db | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    if ((db.pragma('user_version', { simple: true }) as number) >= ARTHARA_MIGRATIONS.length) {
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
      return db;
    }
  } catch {
    // Not openable or not a database: the caller logs and goes on without it.
  }
  try {
    db?.close();
  } catch {
    // Closing a connection that failed to read is best effort.
  }
  return null;
}

/** `first`/`through` are null while the row only holds a skip. */
export type Coverage = { first: number | null; through: number | null; atFloor: boolean; skipUntil: number | null };

type CoverageRow = { code: string; first: number | null; through: number | null; at_floor: number; skip_until: number | null };
const toCoverage = (r: CoverageRow): Coverage => ({ first: r.first, through: r.through, atFloor: r.at_floor === 1, skipUntil: r.skip_until });

export function allCoverage(ax: Db, dataset: ArtharaDataset): Map<string, Coverage> {
  const rows = ax.prepare('SELECT code, first, through, at_floor, skip_until FROM coverage WHERE dataset = ?').all(dataset) as CoverageRow[];
  return new Map(rows.map((r) => [r.code, toCoverage(r)]));
}

/** Whether any stock has coverage of `dataset` with a `through` (a row that only holds a skip does not count): one indexed read. */
export function hasCoverage(ax: Db, dataset: ArtharaDataset): boolean {
  return ax.prepare('SELECT 1 FROM coverage WHERE dataset = ? AND through IS NOT NULL LIMIT 1').get(dataset) !== undefined;
}

/**
 * A value that changes whenever a stock's `dataset` coverage widens either way (a new session stored, older history filled in):
 * what a result computed from every stock's rows is cached under. One read of the coverage table.
 */
export function coverageStamp(ax: Db, dataset: ArtharaDataset): string {
  const r = ax.prepare('SELECT count(*) AS n, total(first) AS first, total(through) AS through FROM coverage WHERE dataset = ? AND through IS NOT NULL')
    .get(dataset) as { n: number; first: number; through: number };
  return `${r.n}:${r.first}:${r.through}`;
}

export function getCoverage(ax: Db, dataset: ArtharaDataset, code: string): Coverage | null {
  const r = ax.prepare('SELECT code, first, through, at_floor, skip_until FROM coverage WHERE dataset = ? AND code = ?').get(dataset, code) as
    | CoverageRow
    | undefined;
  return r ? toCoverage(r) : null;
}

/** Throws unless every figure of the row is a finite number, so a bad page is refused whole rather than stored in part. */
function assertRow(r: BrokerRow): void {
  for (const v of [r.date, r.desk, r.buyVol, r.buyVal, r.sellVol, r.sellVal]) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Broker row ${r.code} ${r.date} ${r.broker} has a figure that is not a finite number`);
  }
}

function putRows(ax: Db, rows: readonly BrokerRow[]): void {
  for (const r of rows) assertRow(r);
  const put = ax.prepare(
    'INSERT OR REPLACE INTO broker_rows (code, date, broker, desk, buy_vol, buy_val, sell_vol, sell_val) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const r of rows) put.run(r.code, r.date, r.broker, r.desk, r.buyVol, r.buyVal, r.sellVol, r.sellVal);
}

/**
 * Stores `rows` and widens each code's `brokers` coverage to hold `[first, through]`, in one transaction. A code with coverage
 * keeps the smaller `first` and the larger `through`. `atFloor`, when given, is set for those codes.
 */
export function storeBrokerPage(
  ax: Db,
  rows: readonly BrokerRow[],
  cover: readonly { code: string; first: number; through: number }[],
  atFloor?: boolean,
): void {
  storePage(ax, 'brokers', () => putRows(ax, rows), cover, atFloor);
}

type CoverSpan = { code: string; first: number; through: number };

/** One transaction: `put` writes (and validates) the rows, then each code's coverage in `dataset` widens to hold its span. */
function storePage(ax: Db, dataset: ArtharaDataset, put: () => void, cover: readonly CoverSpan[], atFloor?: boolean): void {
  ax.transaction(() => {
    put();
    const widen = ax.prepare(`
      INSERT INTO coverage (dataset, code, first, through, at_floor) VALUES (@dataset, @code, @first, @through, @floor)
      ON CONFLICT (dataset, code) DO UPDATE SET
        first = CASE WHEN first IS NULL THEN excluded.first ELSE min(first, excluded.first) END,
        through = CASE WHEN through IS NULL THEN excluded.through ELSE max(through, excluded.through) END,
        at_floor = max(at_floor, excluded.at_floor)`);
    for (const c of cover) widen.run({ dataset, code: c.code, first: c.first, through: c.through, floor: atFloor ? 1 : 0 });
  }).immediate();
}

/** Throws unless every figure of the row is a finite number. */
function assertFlowRow(r: FlowExactRow): void {
  for (const v of [r.date, r.buyVal, r.sellVal]) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Flow row ${r.code} ${r.date} has a figure that is not a finite number`);
  }
}

/** Writes the rows with a figure above zero; a zero row is only a covered session, which coverage says. */
function putFlowRows(ax: Db, rows: readonly FlowExactRow[]): void {
  for (const r of rows) assertFlowRow(r);
  const put = ax.prepare('INSERT OR REPLACE INTO flow_exact (code, date, buy_val, sell_val) VALUES (?, ?, ?, ?)');
  for (const r of rows) if (r.buyVal > 0 || r.sellVal > 0) put.run(r.code, r.date, r.buyVal, r.sellVal);
}

/** Stores the rows whose buy or sell is above zero and widens each code's `flow` coverage to hold `[first, through]`, in one transaction (the rules of `storeBrokerPage`). */
export function storeFlowPage(ax: Db, rows: readonly FlowExactRow[], cover: readonly CoverSpan[], atFloor?: boolean): void {
  storePage(ax, 'flow', () => putFlowRows(ax, rows), cover, atFloor);
}

/** Stores rows (above zero only) without touching coverage. */
export function storeFlowRows(ax: Db, rows: readonly FlowExactRow[]): void {
  ax.transaction(() => putFlowRows(ax, rows)).immediate();
}

export type StoredFlowExact = { date: number; buyVal: number; sellVal: number };

/** The code's rows with `date >= from`, oldest first. */
export function flowExactRange(ax: Db, code: string, from: number): StoredFlowExact[] {
  return ax.prepare('SELECT date, buy_val AS buyVal, sell_val AS sellVal FROM flow_exact WHERE code = ? AND date >= ? ORDER BY date').all(
    code, from,
  ) as StoredFlowExact[];
}

/** Stores rows without touching coverage: the pages of a history request before its last. */
export function storeBrokerRows(ax: Db, rows: readonly BrokerRow[]): void {
  ax.transaction(() => putRows(ax, rows)).immediate();
}

export function setSkip(ax: Db, dataset: ArtharaDataset, code: string, until: number): void {
  ax.prepare(
    `INSERT INTO coverage (dataset, code, skip_until) VALUES (?, ?, ?)
     ON CONFLICT (dataset, code) DO UPDATE SET skip_until = excluded.skip_until`,
  ).run(dataset, code, until);
}

/** Marks the code's coverage as at the plan's depth: no older history is asked for. `first`, `through` and `skip_until` stay. */
export function setAtFloor(ax: Db, dataset: ArtharaDataset, code: string): void {
  ax.prepare('UPDATE coverage SET at_floor = 1 WHERE dataset = ? AND code = ?').run(dataset, code);
}

export type StoredBrokerRow = Omit<BrokerRow, 'code'>;

/** The code's rows with `from <= date <= to`, by date, broker and desk. */
export function brokerRange(ax: Db, code: string, from: number, to: number): StoredBrokerRow[] {
  return ax
    .prepare(
      `SELECT date, broker, desk, buy_vol AS buyVol, buy_val AS buyVal, sell_vol AS sellVol, sell_val AS sellVal
       FROM broker_rows WHERE code = ? AND date >= ? AND date <= ? ORDER BY date, broker, desk`,
    )
    .all(code, from, to) as StoredBrokerRow[];
}

/** Stored rows divided by stored sessions for the code; null with none. */
export function brokerRowsPerSession(ax: Db, code: string): number | null {
  const r = ax.prepare('SELECT count(*) AS n, count(DISTINCT date) AS d FROM broker_rows WHERE code = ?').get(code) as { n: number; d: number };
  return r.d > 0 ? r.n / r.d : null;
}

export function replaceBrokerNames(ax: Db, names: readonly BrokerName[]): void {
  ax.transaction(() => {
    ax.exec('DELETE FROM brokers');
    const put = ax.prepare('INSERT OR REPLACE INTO brokers (code, name, short_name, active) VALUES (?, ?, ?, ?)');
    for (const n of names) put.run(n.code, n.name, n.shortName, n.active ? 1 : 0);
  }).immediate();
}

/** Broker code to `short_name`, or `name` when it has none. */
export function brokerNameMap(ax: Db): Map<string, string> {
  const rows = ax.prepare('SELECT code, name, short_name FROM brokers').all() as { code: string; name: string; short_name: string | null }[];
  return new Map(rows.map((r) => [r.code, r.short_name || r.name]));
}

export type BrokerMetricsRow = { date: number; accum5: number | null; accum20: number | null; fdesk5: number | null; fdesk20: number | null };

export function setBrokerMetrics(ax: Db, code: string, row: BrokerMetricsRow): void {
  ax.prepare('INSERT OR REPLACE INTO broker_metrics (code, date, accum5, accum20, fdesk5, fdesk20) VALUES (?, ?, ?, ?, ?, ?)').run(
    code, row.date, row.accum5, row.accum20, row.fdesk5, row.fdesk20,
  );
}

export function listBrokerMetrics(ax: Db): Map<string, BrokerMetricsRow> {
  const rows = ax.prepare('SELECT code, date, accum5, accum20, fdesk5, fdesk20 FROM broker_metrics').all() as (BrokerMetricsRow & { code: string })[];
  return new Map(rows.map(({ code, ...m }) => [code, m]));
}

export function getStamp<T>(ax: Db, key: string): T | null {
  const r = ax.prepare('SELECT value FROM stamps WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : null;
}

export function setStamp(ax: Db, key: string, value: unknown): void {
  ax.prepare('INSERT OR REPLACE INTO stamps (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}
