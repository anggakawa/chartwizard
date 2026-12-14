import { INDEX_CODE } from '../../shared/data-types';
import type { StoredBar } from '../../shared/data-types';
import { BENCHMARK, INDEX_BENCHMARKS, marketOf } from '../../shared/markets';
import type { Market } from '../../shared/markets';
import type { Bar } from '../../shared/types';
import { SHOWING } from './live';
import type { Db } from './open';
import { universeCodes } from './tickers';

/** How many of a stock's latest bars the liquidity average covers. */
const LIQUIDITY_BARS = 20;
/** The liquidity window only counts bars from the last this-many index trading dates. */
const LIQUIDITY_WINDOW_DATES = 60;

type BarRow = Omit<StoredBar, 'suspect'> & { suspect: number };

const SELECT_BAR = 'SELECT code, date, open, high, low, close, adj_close AS adjClose, volume, suspect FROM bars_daily';

function toStored(row: BarRow): StoredBar {
  return { ...row, suspect: row.suspect === 1 };
}

function insertAll(db: Db, rows: readonly StoredBar[]): void {
  const upsert = db.prepare(
    `INSERT INTO bars_daily (code, date, open, high, low, close, adj_close, volume, suspect)
     VALUES (@code, @date, @open, @high, @low, @close, @adjClose, @volume, @suspect)
     ON CONFLICT(code, date) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low,
       close = excluded.close, adj_close = excluded.adj_close, volume = excluded.volume, suspect = excluded.suspect`,
  );
  for (const r of rows) upsert.run({ ...r, suspect: r.suspect ? 1 : 0 });
}

/** Inserts or overwrites bars by `(code, date)`, all or nothing. */
export function upsertBars(db: Db, rows: readonly StoredBar[]): void {
  db.transaction(() => insertAll(db, rows)).immediate();
}

/** Replaces one code's whole stored history, all or nothing: bars the new history lacks are dropped. */
export function replaceHistory(db: Db, code: string, rows: readonly StoredBar[]): void {
  db.transaction(() => {
    db.prepare('DELETE FROM bars_daily WHERE code = ?').run(code);
    insertAll(db, rows);
  }).immediate();
}

export function barAt(db: Db, code: string, date: number): StoredBar | null {
  const row = db.prepare(`${SELECT_BAR} WHERE code = ? AND date = ?`).get(code, date) as BarRow | undefined;
  return row ? toStored(row) : null;
}

/** Each code's traded `close` (not `adj_close`) on its newest final daily bar; a code without a bar is absent. */
export function newestCloses(db: Db, codes: readonly string[]): Map<string, number> {
  const newest = db.prepare('SELECT close FROM bars_daily WHERE code = ? ORDER BY date DESC LIMIT 1').pluck();
  const closes = new Map<string, number>();
  for (const code of codes) {
    const close = newest.get(code) as number | undefined;
    if (close !== undefined) closes.set(code, close);
  }
  return closes;
}

/** The latest stored bar of `code` dated strictly before `date`. */
export function lastBarBefore(db: Db, code: string, date: number): StoredBar | null {
  const row = db.prepare(`${SELECT_BAR} WHERE code = ? AND date < ? ORDER BY date DESC LIMIT 1`).get(code, date) as BarRow | undefined;
  return row ? toStored(row) : null;
}

/**
 * One code's bars as `bars_all` shows them (final bars, plus a live bar where no final bar has its date), for the named
 * parameter `@code`. The union is written out rather than read from the view: SQLite then merges the two primary-key ranges
 * in date order, so `ORDER BY date DESC LIMIT` stops early, where the view sorts the whole history first. `columns` are
 * `bars_daily` column expressions and must include `date`; a live bar's `suspect` is 0. `range` adds `@from`..`@to` on the
 * date; `limit` adds `LIMIT @limit`.
 */
export function codeBarsSql(columns: readonly string[], opts: { order: 'ASC' | 'DESC'; range?: boolean; limit?: boolean }): string {
  const live = columns.map((c) => (c === 'suspect' ? '0 AS suspect' : c));
  const range = opts.range ? ' AND date BETWEEN @from AND @to' : '';
  return `SELECT ${columns.join(', ')} FROM bars_daily WHERE code = @code${range}
    UNION ALL SELECT ${live.join(', ')} FROM bars_live l WHERE code = @code${range} AND ${SHOWING}
    ORDER BY date ${opts.order}${opts.limit ? ' LIMIT @limit' : ''}`;
}

/**
 * One code's bars in ascending date order. Adjusted bars carry `adj_close` as the close and scale open, high and low by the
 * same `adj_close / close` factor; raw bars are the stored prices.
 */
export function getBars(db: Db, code: string, opts: { adjusted: boolean }): Bar[] {
  const rows = db
    .prepare(codeBarsSql(['date', 'open', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume'], { order: 'ASC' }))
    .all({ code }) as PriceRow[];
  if (!opts.adjusted) {
    return rows.map((r) => ({ t: r.date, o: r.open, h: r.high, l: r.low, c: r.close, v: r.volume }));
  }
  return rows.map(adjustedBar);
}

/**
 * Each requested code's newest `limit` bars on the adjusted basis, in ascending date order, including any live bar showing.
 * Uses a primary-key range per code with `ORDER BY date DESC LIMIT`, so it never scans the full history.
 */
export function recentAdjustedBars(db: Db, codes: readonly string[], limit: number): Map<string, Bar[]> {
  const out = new Map<string, Bar[]>();
  if (codes.length === 0 || limit <= 0) return out;
  const stmt = db.prepare(
    codeBarsSql(['date', 'open', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume'], { order: 'DESC', limit: true }),
  );
  for (const code of codes) {
    const rows = stmt.all({ code, limit }) as PriceRow[];
    if (rows.length > 0) out.set(code, rows.reverse().map(adjustedBar));
  }
  return out;
}

type PriceRow = { date: number; open: number; high: number; low: number; close: number; adjClose: number; volume: number };

/** A stored row on the adjusted basis: `adj_close` as the close, open, high and low scaled by `adj_close / close`. */
function adjustedBar(r: PriceRow): Bar {
  const f = r.close > 0 ? r.adjClose / r.close : 1;
  return { t: r.date, o: r.open * f, h: r.high * f, l: r.low * f, c: r.adjClose, v: r.volume };
}

/** One code's final daily bars, adjusted, ascending: `getBars(db, code, { adjusted: true })` without the live bar. */
export function getFinalBars(db: Db, code: string): Bar[] {
  return getFinalHistory(db, code).bars;
}

/**
 * One code's final daily bars as `getFinalBars` gives them, from one query, with `tradedValue[i]` the raw close × volume of `bars[i]`.
 * The volume is stored as traded, so only the raw close gives an old bar's traded value; the adjusted one understates it.
 */
export function getFinalHistory(db: Db, code: string): { bars: Bar[]; tradedValue: number[] } {
  const rows = db.prepare('SELECT date, open, high, low, close, adj_close AS adjClose, volume FROM bars_daily WHERE code = ? ORDER BY date').all(code) as PriceRow[];
  return { bars: rows.map(adjustedBar), tradedValue: rows.map(r => r.close * r.volume) };
}

/**
 * The newest final `JKSE.INDX` date, which is the market's last synced trading day (another `market`'s benchmark gives that
 * market's). Live bars never count: sync decisions read it.
 */
export function latestDate(db: Db, market: Market = 'IDX'): number | null {
  const date = db.prepare('SELECT MAX(date) FROM bars_daily WHERE code = ?').pluck().get(BENCHMARK[market]) as number | null;
  return date ?? null;
}

/** The newest `JKSE.INDX` date the charts and tables show (`market`'s benchmark otherwise): today's while a live bar shows, else `latestDate`. */
export function displayDate(db: Db, market: Market = 'IDX'): number | null {
  const date = db
    .prepare(
      `SELECT MAX(date) FROM (
         SELECT MAX(date) AS date FROM bars_daily WHERE code = @code
         UNION ALL
         SELECT date FROM bars_live l WHERE code = @code AND ${SHOWING}
       )`,
    )
    .pluck()
    .get({ code: BENCHMARK[market] }) as number | null | undefined;
  return date ?? null;
}

/** Just the `(through, cutoff)` bounds of the liquidity window for `market`, without listing every code. */
function liquidityBounds(db: Db, asOf: number | undefined, market: Market): { through: number; cutoff: number } | null {
  const through = asOf ?? displayDate(db, market);
  if (through === null) return null;
  const dates = db
    .prepare(
      `SELECT date FROM bars_daily WHERE code = @code AND date <= @asOf
       UNION ALL
       SELECT date FROM bars_live l WHERE code = @code AND date <= @asOf AND ${SHOWING}
       ORDER BY date DESC LIMIT @limit`,
    )
    .pluck()
    .all({ code: BENCHMARK[market], asOf: through, limit: LIQUIDITY_WINDOW_DATES }) as number[];
  if (dates.length === 0) return null;
  return { through, cutoff: dates[dates.length - 1] };
}

/**
 * What the liquidity measures read: the as-of date (default: the displayed benchmark date), the 60th most recent benchmark date
 * on or before it (the earliest when there are fewer), and the market's codes; null without benchmark bars. IDX lists every
 * stored IDX code but the index; US and crypto list their universe members, the indices left out (BTC-USD.CC stays: it is a member).
 * The IDX codes come from one seek per code along the `(code, date)` primary key, never a scan of `bars_daily`; every code with a
 * live bar also has final bars, so `bars_daily` lists them all.
 */
function liquidityWindow(db: Db, asOf: number | undefined, market: Market): { through: number; cutoff: number; codes: string[] } | null {
  const bounds = liquidityBounds(db, asOf, market);
  if (bounds === null) return null;
  const { through, cutoff } = bounds;
  if (market !== 'IDX') return { through, cutoff, codes: universeCodes(db, market).filter((code) => !INDEX_BENCHMARKS.includes(code)) };
  const codes = db
    .prepare(
      `WITH RECURSIVE c(code) AS (
         SELECT MIN(code) FROM bars_daily
         UNION ALL
         SELECT (SELECT MIN(code) FROM bars_daily WHERE code > c.code) FROM c WHERE c.code IS NOT NULL
       )
       SELECT code FROM c WHERE code IS NOT NULL AND code <> ?`,
    )
    .pluck()
    .all(INDEX_CODE) as string[];
  return { through, cutoff, codes: codes.filter((code) => marketOf(code) === 'IDX') };
}

/**
 * Average traded value of a single stock's last 20 bars in the liquidity window (same definition as `avgTradedValue20`,
 * without scanning the rest of the market). Returns `null` when the stock or benchmark has no bars in the window.
 */
export function avgTradedValue20For(db: Db, code: string, asOf?: number, market: Market = 'IDX'): number | null {
  const bounds = liquidityBounds(db, asOf, market);
  if (bounds === null) return null;
  const avg = db
    .prepare(
      `SELECT AVG(value) FROM (
         ${codeBarsSql(['date', market === 'CC' ? 'volume AS value' : 'close * volume AS value'], { order: 'DESC', range: true, limit: true })}
       )`,
    )
    .pluck()
    .get({ code, from: bounds.cutoff, to: bounds.through, limit: LIQUIDITY_BARS }) as number | null | undefined;
  return avg ?? null;
}

/**
 * Computes both `avgTradedValue20` and `volumeRatio20` in one pass per stock (21 bars fetched once instead of 2 queries per stock).
 */
export function liquidityStats20(db: Db, asOf?: number, market: Market = 'IDX'): { avgValue: Map<string, number>; volumeRatio: Map<string, number> } {
  const w = liquidityWindow(db, asOf, market);
  const avgValue = new Map<string, number>();
  const volumeRatio = new Map<string, number>();
  if (w === null) return { avgValue, volumeRatio };
  const { through, cutoff, codes } = w;
  const isCrypto = market === 'CC';
  const stmt = db.prepare(
    codeBarsSql(isCrypto ? ['date', 'volume'] : ['date', 'close', 'volume'], { order: 'DESC', range: true, limit: true }),
  );
  for (const code of codes) {
    const rows = stmt.all({ code, from: cutoff, to: through, limit: LIQUIDITY_BARS + 1 }) as { date: number; close?: number; volume: number }[];
    if (rows.length === 0) continue;
    const avgCount = Math.min(rows.length, LIQUIDITY_BARS);
    let valSum = 0;
    for (let i = 0; i < avgCount; i++) {
      valSum += isCrypto ? rows[i].volume : (rows[i].close as number) * rows[i].volume;
    }
    avgValue.set(code, valSum / avgCount);
    if (rows.length > LIQUIDITY_BARS && rows[0].date === through) {
      let volSum = 0;
      for (let i = 1; i <= LIQUIDITY_BARS; i++) volSum += rows[i].volume;
      const before = volSum / LIQUIDITY_BARS;
      if (before > 0) volumeRatio.set(code, rows[0].volume / before);
    }
  }
  return { avgValue, volumeRatio };
}

/**
 * Average traded value (raw close x volume; for crypto the volume itself, which EODHD gives in dollars) of each stock's last 20 bars
 * dated on or before `asOf` (default: the displayed benchmark date).
 * Only bars on or after the 60th most recent benchmark date (`JKSE.INDX` for IDX, `GSPC.INDX` for US, `BTC-USD.CC` for crypto; the
 * earliest benchmark date when there are fewer) count, so a stock that stopped trading long ago drops out instead of keeping its
 * old liquidity. An index itself is never listed, and IDX lists no US or crypto code.
 * It runs on the main thread, so it never scans: each code's window is one primary-key range of each bars table.
 */
export function avgTradedValue20(db: Db, asOf?: number, market: Market = 'IDX'): Map<string, number> {
  const w = liquidityWindow(db, asOf, market);
  const averages = new Map<string, number>();
  if (w === null) return averages;
  const { through, cutoff, codes } = w;
  const average = db
    .prepare(
      `SELECT AVG(value) FROM (
         ${codeBarsSql(['date', market === 'CC' ? 'volume AS value' : 'close * volume AS value'], { order: 'DESC', range: true, limit: true })}
       )`,
    )
    .pluck();
  for (const code of codes) {
    const avg = average.get({ code, from: cutoff, to: through, limit: LIQUIDITY_BARS }) as number | null;
    if (avg !== null) averages.set(code, avg);
  }
  return averages;
}

/**
 * Each stock's volume on the as-of date (default: the displayed benchmark date) over the average volume of its 20 bars before it:
 * a fresh volume spike reads 2.5 or more. The same measure as the chart's unusual-volume dots, so the bar itself is left
 * out of its average. A stock is listed only with a bar on the as-of date itself (one that did not trade has no fresh spike)
 * and 20 earlier bars inside the same 60-benchmark-date window `avgTradedValue20` uses, whose volumes are not all zero.
 */
export function volumeRatio20(db: Db, asOf?: number, market: Market = 'IDX'): Map<string, number> {
  const w = liquidityWindow(db, asOf, market);
  const ratios = new Map<string, number>();
  if (w === null) return ratios;
  const { through, cutoff, codes } = w;
  const latest = db
    .prepare(codeBarsSql(['date', 'volume'], { order: 'DESC', range: true, limit: true }));
  for (const code of codes) {
    const rows = latest.all({ code, from: cutoff, to: through, limit: LIQUIDITY_BARS + 1 }) as { date: number; volume: number }[];
    if (rows.length <= LIQUIDITY_BARS || rows[0].date !== through) continue;
    const before = rows.slice(1).reduce((sum, r) => sum + r.volume, 0) / LIQUIDITY_BARS;
    if (before > 0) ratios.set(code, rows[0].volume / before);
  }
  return ratios;
}

/** What one stored day multiplies a price by to reach the adjusted basis. */
export type DayFactor = { date: number; factor: number };

/** `adj_close / close` of each stored daily bar of `code` dated `from` or later, ascending; a zero close or a missing adj_close has no factor. */
export function dayFactors(db: Db, code: string, from: number): DayFactor[] {
  return db.prepare('SELECT date, adj_close / close AS factor FROM bars_daily WHERE code = ? AND date >= ? AND close > 0 AND adj_close IS NOT NULL ORDER BY date').all(code, from) as DayFactor[];
}
