import { marketOf } from '../../shared/markets';
import type { CompanySnapshot, SnapshotInfo } from '../../shared/screener';
import type { Db } from './open';
import { getJson, setJson } from './settings';

/** The markets that have a company snapshot. */
export type SnapshotMarket = 'IDX' | 'US';

/** The settings key of the last IDX snapshot attempt (a `SnapshotInfo`); the US one is this plus `.US`. */
export const SNAPSHOT_INFO_KEY = 'screener.snapshot';

const infoKey = (market: SnapshotMarket): string => (market === 'US' ? `${SNAPSHOT_INFO_KEY}.US` : SNAPSHOT_INFO_KEY);

/** The insert of one snapshot row, after `INSERT` or `INSERT OR REPLACE`. */
const INSERT_ROW = `INTO company_snapshot (code, name, sector, industry, market_cap, eps, dividend_yield)
  VALUES (@code, @name, @sector, @industry, @marketCap, @eps, @dividendYield)`;

/** Replaces the whole company snapshot of one market in one transaction, so a reader never sees half of two days. The other market's rows stay. */
export function replaceSnapshot(db: Db, rows: readonly CompanySnapshot[], market: SnapshotMarket = 'IDX'): void {
  db.transaction(() => {
    // A market is told apart by its code's suffix, which SQL cannot see: `.US` codes are the US rows, bare ones IDX.
    const stored = db.prepare('SELECT code FROM company_snapshot').pluck().all() as string[];
    const remove = db.prepare('DELETE FROM company_snapshot WHERE code = ?');
    for (const code of stored) if (marketOf(code) === market) remove.run(code);
    const insert = db.prepare(`INSERT OR REPLACE ${INSERT_ROW}`);
    for (const r of rows) insert.run(r);
  }).immediate();
}

/**
 * Stores `rows` in one transaction, each over the stored row of its code; every other stored row stays. The figures are the new
 * row's, but a null sector or industry, or an empty name, keeps the stored one: a source that has no classification blanks none.
 */
export function mergeSnapshot(db: Db, rows: readonly CompanySnapshot[]): void {
  db.transaction(() => {
    const upsert = db.prepare(
      `INSERT ${INSERT_ROW}
       ON CONFLICT(code) DO UPDATE SET
         name = CASE WHEN excluded.name = '' AND company_snapshot.name IS NOT NULL THEN company_snapshot.name ELSE excluded.name END,
         sector = COALESCE(excluded.sector, company_snapshot.sector),
         industry = COALESCE(excluded.industry, company_snapshot.industry),
         market_cap = excluded.market_cap, eps = excluded.eps, dividend_yield = excluded.dividend_yield`,
    );
    for (const r of rows) upsert.run(r);
  }).immediate();
}

/** The stored snapshot rows of one market, or of every market without `market`. */
export function listSnapshot(db: Db, market?: SnapshotMarket): CompanySnapshot[] {
  const rows = db
    .prepare(
      `SELECT code, name, sector, industry, market_cap AS marketCap, eps, dividend_yield AS dividendYield
       FROM company_snapshot ORDER BY code`,
    )
    .all() as CompanySnapshot[];
  return market === undefined ? rows : rows.filter(r => marketOf(r.code) === market);
}

/** The last snapshot attempt of a market, or null before the first. A malformed row (hand-edited) reads as none. */
export function getSnapshotInfo(db: Db, market: SnapshotMarket = 'IDX'): SnapshotInfo | null {
  try {
    const v = getJson<SnapshotInfo>(db, infoKey(market));
    return v !== null && typeof v.date === 'number' && typeof v.count === 'number' ? v : null;
  } catch {
    return null;
  }
}

export function setSnapshotInfo(db: Db, info: SnapshotInfo, market: SnapshotMarket = 'IDX'): void {
  setJson(db, infoKey(market), info);
}
