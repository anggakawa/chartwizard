import { INDEX_CODE } from '../../shared/data-types';
import type { SymbolInfo } from '../../shared/data-types';
import { BENCHMARK } from '../../shared/markets';
import type { ForeignMarket, Market } from '../../shared/markets';
import type { Db } from './open';

/** Only EODHD `Common Stock` tickers are synced and scanned; warrants, rights and funds are stored but left alone. */
export const UNIVERSE_TYPE = 'Common Stock';

/** A refreshed symbol list shorter than this share of the active tickers is treated as truncated and never deactivates anything. */
export const MIN_SYMBOL_LIST_RATIO = 0.5;

export type TickerRow = {
  code: string;
  name: string;
  type: string;
  isin: string | null;
  active: boolean;
  market: Market;
  /** `sync_state.last_date`, or null before the first sync. */
  lastDate: number | null;
};

export type SymbolUpsertResult = {
  added: string[];
  deactivated: string[];
  reactivated: string[];
  deactivationSkipped: boolean;
};

/**
 * Stores the provider's symbol list for one market. Every listed symbol becomes (or stays) active. Active non-index tickers of
 * that market the list leaves out (other markets are never touched) are deactivated, unless the list is shorter than
 * `MIN_SYMBOL_LIST_RATIO` of them: an empty or truncated response must not switch off the universe.
 */
export function upsertSymbols(db: Db, symbols: readonly SymbolInfo[], atIso: string, market: Market = 'IDX'): SymbolUpsertResult {
  return db.transaction((): SymbolUpsertResult => {
    const before = new Map<string, boolean>();
    let activeBefore = 0;
    for (const row of db.prepare('SELECT code, active, market FROM tickers').all() as { code: string; active: number; market: string }[]) {
      before.set(row.code, row.active === 1);
      if (row.active === 1 && row.market === market && row.code !== INDEX_CODE) activeBefore++;
    }

    const upsert = db.prepare(
      `INSERT INTO tickers (code, name, type, isin, active, updated_at, market) VALUES (@code, @name, @type, @isin, 1, @atIso, @market)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, type = excluded.type, isin = excluded.isin, market = excluded.market,
         active = 1, updated_at = excluded.updated_at`,
    );
    const listed = new Set<string>();
    const added: string[] = [];
    const reactivated: string[] = [];
    for (const s of symbols) {
      if (listed.has(s.code)) continue;
      listed.add(s.code);
      const wasActive = before.get(s.code);
      if (wasActive === undefined) added.push(s.code);
      else if (!wasActive) reactivated.push(s.code);
      upsert.run({ code: s.code, name: s.name, type: s.type, isin: s.isin, atIso, market });
    }

    if (symbols.length < MIN_SYMBOL_LIST_RATIO * activeBefore) {
      return { added, deactivated: [], reactivated, deactivationSkipped: true };
    }
    const deactivated: string[] = [];
    const deactivate = db.prepare('UPDATE tickers SET active = 0, updated_at = ? WHERE code = ?');
    const stale = db.prepare('SELECT code FROM tickers WHERE active = 1 AND market = ? AND code <> ? ORDER BY code').pluck().all(market, INDEX_CODE);
    for (const code of stale as string[]) {
      if (listed.has(code)) continue;
      deactivate.run(atIso, code);
      deactivated.push(code);
    }
    return { added, deactivated, reactivated, deactivationSkipped: false };
  }).immediate();
}

/** Makes sure the IHSG row exists and is active. */
export function ensureIndexTicker(db: Db, atIso: string): void {
  db.prepare(
    `INSERT INTO tickers (code, name, type, isin, active, updated_at) VALUES (?, 'IHSG (Jakarta Composite Index)', 'INDEX', NULL, 1, ?)
     ON CONFLICT(code) DO UPDATE SET name = excluded.name, type = excluded.type, isin = NULL, active = 1, updated_at = excluded.updated_at`,
  ).run(INDEX_CODE, atIso);
}

export function listTickers(db: Db): TickerRow[] {
  const rows = db
    .prepare(
      `SELECT t.code, t.name, t.type, t.isin, t.active, s.last_date AS lastDate, t.market
       FROM tickers t LEFT JOIN sync_state s ON s.code = t.code ORDER BY t.code`,
    )
    .all() as (Omit<TickerRow, 'active'> & { active: number })[];
  return rows.map((r) => ({ ...r, active: r.active === 1 }));
}

/** The active rows of `market` by code, only those of `type` when one is given; one indexed query, no sync-state join. */
export function activeCodes(db: Db, market: Market, type?: string): string[] {
  return (type === undefined
    ? db.prepare('SELECT code FROM tickers WHERE active = 1 AND market = ? ORDER BY code').pluck().all(market)
    : db.prepare('SELECT code FROM tickers WHERE active = 1 AND market = ? AND type = ? ORDER BY code').pluck().all(market, type)) as string[];
}

/** One ticker's stored name, or null when the code has no row. */
export function tickerName(db: Db, code: string): string | null {
  return (db.prepare('SELECT name FROM tickers WHERE code = ?').pluck().get(code) as string | undefined) ?? null;
}

/** The stored name of each of `codes` that has a row. */
export function tickerNames(db: Db, codes: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  if (codes.length === 0) return names;
  const stmt = db.prepare('SELECT name FROM tickers WHERE code = ?').pluck();
  for (const code of codes) {
    const name = stmt.get(code) as string | undefined;
    if (name !== undefined && name !== null) names.set(code, name);
  }
  return names;
}

export function knownCodes(db: Db): Set<string> {
  return new Set(db.prepare('SELECT code FROM tickers').pluck().all() as string[]);
}

/** Inactive IDX `Common Stock` codes: tickers the symbol list dropped, which a bulk row can bring back. */
export function inactiveCodes(db: Db): Set<string> {
  return new Set(db.prepare("SELECT code FROM tickers WHERE type = ? AND active = 0 AND market = 'IDX'").pluck().all(UNIVERSE_TYPE) as string[]);
}

/**
 * What gets synced and scanned for one market, optionally limited to `only` (the benchmark is always kept). IDX: `JKSE.INDX` first
 * (if it has a row), then active common stocks by code. US and crypto: the market's benchmark first (if it has a row), then its
 * active members, the rows `setUniverse` flagged; the benchmark is listed once even when it is a member too (`BTC-USD.CC`).
 */
export function universeCodes(db: Db, market: Market = 'IDX', only?: readonly string[]): string[] {
  const benchmark = BENCHMARK[market];
  const codes = (market === 'IDX'
    ? db.prepare('SELECT code FROM tickers WHERE code = @benchmark OR (type = @type AND active = 1 AND market = @market) ORDER BY code = @benchmark DESC, code')
      .pluck().all({ benchmark, type: UNIVERSE_TYPE, market })
    : db.prepare('SELECT code FROM tickers WHERE code = @benchmark OR (universe = 1 AND active = 1 AND market = @market) ORDER BY code = @benchmark DESC, code')
      .pluck().all({ benchmark, market })) as string[];
  if (!only) return codes;
  const wanted = new Set(only);
  return codes.filter((code) => code === benchmark || wanted.has(code));
}

/** The IDX, US and crypto universes in that order, each led by its benchmark. */
export function allUniverseCodes(db: Db): string[] {
  return [...universeCodes(db, 'IDX'), ...universeCodes(db, 'US'), ...universeCodes(db, 'CC')];
}

/**
 * Makes `codes` the members of a foreign market: listed rows of that market get `universe = 1`, its other rows 0, in one
 * transaction. Unknown codes are ignored. It does not touch scans (`patterns.ts` imports this file); the caller invalidates `left`.
 */
export function setUniverse(db: Db, market: ForeignMarket, codes: readonly string[], atIso: string): { joined: string[]; left: string[] } {
  return db.transaction((): { joined: string[]; left: string[] } => {
    const wanted = new Set(codes);
    const rows = db.prepare('SELECT code, universe FROM tickers WHERE market = ? ORDER BY code').all(market) as { code: string; universe: number }[];
    const set = db.prepare('UPDATE tickers SET universe = ?, updated_at = ? WHERE code = ?');
    const joined: string[] = [];
    const left: string[] = [];
    for (const { code, universe } of rows) {
      const member = wanted.has(code);
      if (member === (universe === 1)) continue;
      set.run(member ? 1 : 0, atIso, code);
      (member ? joined : left).push(code);
    }
    return { joined, left };
  }).immediate();
}

/** Upserts an active row for a code the symbol list may not carry (`GSPC.INDX`, a crypto pair); its universe flag is left as is. */
export function ensureTicker(db: Db, row: { code: string; name: string; type: string; market: Market }, atIso: string): void {
  db.prepare(
    `INSERT INTO tickers (code, name, type, isin, active, updated_at, market) VALUES (@code, @name, @type, NULL, 1, @atIso, @market)
     ON CONFLICT(code) DO UPDATE SET name = excluded.name, type = excluded.type, market = excluded.market, active = 1, updated_at = excluded.updated_at`,
  ).run({ ...row, atIso });
}
