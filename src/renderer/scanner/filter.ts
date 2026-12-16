// The scanner tab's filtering, sorting and CSV export. Pure: no DOM, no window.idx. The filter itself lives in
// shared/scanner-filter.ts, which the main process's free preview uses too.
import { barLabel } from '../../shared/bar-time';
import { FEW_SIGNALS, type BacktestSummary } from '../../shared/backtest';
import { INTRADAY_SCAN_DEFAULT_VALUE } from '../../shared/intraday';
import type { ScannerRow, ScannerTf } from '../../shared/ipc';
import type { Market } from '../../shared/markets';
import {
  DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, SCANNER_BIASES, SCANNER_STATUSES, SCANNER_TREND_DIRS, setupRiskReward, type ScannerFilter,
} from '../../shared/scanner-filter';
import type { ScreenFilter, ScreenerRow } from '../../shared/screener';
import { recordFor } from '../backtest/record';
import { moneyScale } from '../format';
import { passesAll } from '../screener/rules';

export {
  DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, SCANNER_BIASES, SCANNER_CHANNEL_ZONES, SCANNER_KINDS, SCANNER_STATUSES, SCANNER_TREND_DIRS,
  SCANNER_TREND_STRUCTURES, filterScanner, setupRiskReward, type ChannelZone, type RiskReward, type ScannerFilter, type TrendDir, type TrendStructure,
} from '../../shared/scanner-filter';

/** Rupiah in one billion: the IDX traded-value box is in Rp bn. */
export const RP_BN = moneyScale('IDX');

/** What each market's traded-value box holds, as typed. */
export type AvgTexts = Readonly<Record<Market, string>>;

/** The box text at a market's default floor: `'1'` (Rp bn) for IDX, `'10'` ($ M) for US and crypto. */
export const defaultAvgText = (market: Market): string => String(DEFAULT_MIN_AVG_VALUE[market] / moneyScale(market));

/** Every market's box text at its default floor. */
export const defaultAvgTexts = (): AvgTexts => ({ IDX: defaultAvgText('IDX'), US: defaultAvgText('US'), CC: defaultAvgText('CC') });

/** `texts` with the box text of `market` replaced; the other markets keep theirs, so switching back finds what was typed. */
export const withAvgText = (texts: AvgTexts, market: Market, text: string): AvgTexts => ({ ...texts, [market]: text });

/**
 * Each market's technical rules. A rule's money value is in its market's money and its metrics are that market's, so a
 * switch of market shows that market's own rules and never reads another market's.
 */
export type MarketRules = Readonly<Record<Market, readonly ScreenFilter[]>>;

/** No rules in any market. */
export const noMarketRules = (): MarketRules => ({ IDX: [], US: [], CC: [] });

/** `all` with the rules of `market` replaced; the other markets keep theirs, so switching back finds them. */
export const withMarketRules = (all: MarketRules, market: Market, rules: readonly ScreenFilter[]): MarketRules => ({ ...all, [market]: rules });

/**
 * The hits whose stock passes every technical rule on its latest daily data. `byCode` is the screener's rows by code, null
 * while they load (nothing passes then); a stock without a row has stopped trading and fails. No rules keeps `rows` as is.
 */
export function filterByRules(rows: readonly ScannerRow[], rules: readonly ScreenFilter[], byCode: ReadonlyMap<string, ScreenerRow> | null): readonly ScannerRow[] {
  if (rules.length === 0) return rows;
  if (byCode === null) return [];
  return rows.filter(r => {
    const stock = byCode.get(r.code);
    return stock !== undefined && passesAll(stock, rules);
  });
}

/**
 * Filters Scanner rows by a ticker/company search query (case-insensitive substring) and/or watchlist membership.
 * Returns `rows` unchanged when neither filter is active.
 */
export function filterBySearchAndWatchlist(
  rows: readonly ScannerRow[],
  query: string,
  watchlistOnly: boolean,
  watchlist: ReadonlySet<string>,
): readonly ScannerRow[] {
  const q = query.trim().toLowerCase();
  if (q === '' && !watchlistOnly) return rows;
  return rows.filter(r => {
    if (watchlistOnly && !watchlist.has(r.code)) return false;
    if (q !== '' && !r.code.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** A Scanner row optionally carrying the count and names of additional matching setups collapsed for the same stock. */
export type DisplayScannerRow = {
  row: ScannerRow;
  extraCount: number;
  otherNames: readonly string[];
};

const NO_NAMES: readonly string[] = [];

/**
 * Collapses multiple matching hits on the same stock into its first (highest-ranked under the active sort) row,
 * preserving order and recording how many extra setups were hidden under it.
 */
export function groupRowsByStock(rows: readonly ScannerRow[], group: boolean): DisplayScannerRow[] {
  if (!group) return rows.map(row => ({ row, extraCount: 0, otherNames: NO_NAMES }));
  const byCode = new Map<string, { row: ScannerRow; otherNames: string[] }>();
  const out: { row: ScannerRow; otherNames: string[] }[] = [];
  for (const r of rows) {
    const existing = byCode.get(r.code);
    if (existing) {
      existing.otherNames.push(r.hit.name);
    } else {
      const entry = { row: r, otherNames: [] as string[] };
      byCode.set(r.code, entry);
      out.push(entry);
    }
  }
  return out.map(({ row, otherNames }) => ({ row, extraCount: otherNames.length, otherNames }));
}

/**
 * The minimum average traded value the box's text asks for, in the market's money (rupiah for IDX, the default; dollars
 * otherwise): an empty box is no floor (0), a number at least 0 in the box's unit (billions of rupiah, millions of dollars)
 * is that many, and anything else is null (the caller keeps the previous value and shows a hint).
 */
export function parseMinAvgValue(text: string, market: Market = 'IDX'): number | null {
  const t = text.trim();
  if (t === '') return 0;
  const units = Number(t);
  return Number.isFinite(units) && units >= 0 ? Math.round(units * moneyScale(market)) : null;
}

/**
 * The volume-spike floor the box's text asks for, as a multiple of the 20-day average: an empty box is no floor (0), a number
 * at least 0 is that multiple, and anything else is null (the caller keeps the previous value and shows a hint).
 */
export function parseMinVolRatio(text: string): number | null {
  const t = text.trim();
  if (t === '') return 0;
  const x = Number(t);
  return Number.isFinite(x) && x >= 0 ? x : null;
}

/** The minimum Risk:Reward ratio the box's text asks for: empty is no floor (0), a non-negative number is that multiple, else null. */
export function parseMinRR(text: string): number | null {
  return parseMinVolRatio(text);
}

/**
 * Whether `f` asks for nothing beyond the defaults on `tf` in `market` (IDX unless given; the pattern names may be listed in
 * any order): the traded-value floor is the default of that timeframe and market.
 */
export function isDefaultFilter(f: ScannerFilter, tf: ScannerTf, market: Market = 'IDX'): boolean {
  const d = DEFAULT_SCANNER_FILTER;
  const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every(x => b.includes(x));
  const defaultDirs = f.trendDirs === undefined || same(f.trendDirs, SCANNER_TREND_DIRS);
  const defaultStructure = f.trendStructure === undefined || f.trendStructure === 'any';
  const defaultZone = f.channelZone === undefined || f.channelZone === 'any';
  const defaultRR = f.minRR === undefined || f.minRR === 0;
  return same(f.kinds, d.kinds) && same(f.names, d.names) && same(f.biases, d.biases) && same(f.statuses, d.statuses)
    && f.minScore === d.minScore && f.confluence === d.confluence && f.minAvgValue === defaultMinAvg(tf, market) && f.minVolRatio === d.minVolRatio
    && defaultDirs && defaultStructure && f.withTrend !== true && defaultZone && defaultRR;
}

export type SortKey = 'code' | 'pattern' | 'bias' | 'status' | 'trend' | 'score' | 'rr' | 'record' | 'target' | 'invalidation' | 'volRatio' | 'avgValue' | 'endDate';
export type ScannerSort = { key: SortKey; dir: 'asc' | 'desc' };
/** `filterScanner`'s own order. */
export const DEFAULT_SORT: ScannerSort = { key: 'score', dir: 'desc' };

/**
 * The value a row sorts by; undefined when it has none. Bias and status sort in the order their chips are listed; the record sorts by
 * win rate, and a record of fewer than FEW_SIGNALS signals has none (its cell reads `few`).
 */
function sortValue(r: ScannerRow, key: SortKey, summary: BacktestSummary | null): number | string | undefined {
  switch (key) {
    case 'code': return r.code;
    case 'pattern': return r.hit.name;
    case 'bias': return SCANNER_BIASES.indexOf(r.hit.bias);
    case 'status': return SCANNER_STATUSES.indexOf(r.hit.status);
    case 'trend': return r.trend?.pct;
    case 'score': return r.hit.score;
    case 'rr': return setupRiskReward(r.hit, r.lastClose)?.rr;
    case 'record': {
      const rec = recordFor(summary, r.hit, r.code, r.tf);
      return rec === null || rec.signals < FEW_SIGNALS ? undefined : rec.winRate;
    }
    case 'target': return r.hit.target;
    case 'invalidation': return r.hit.invalidation;
    case 'volRatio': return r.volRatio20 ?? undefined;
    case 'avgValue': return r.avgValue20;
    case 'endDate': return r.endDate;
  }
}

/**
 * `rows` (in `filterScanner`'s order) sorted by `sort`. Rows without a value come last in either direction, and ties keep
 * the order they came in, so they stay best score then newest first. `summary` is the backtest's records, which the `record`
 * key reads; without one no row has a value.
 */
export function sortScanner(rows: readonly ScannerRow[], sort: ScannerSort, summary: BacktestSummary | null = null): readonly ScannerRow[] {
  if (sort.key === DEFAULT_SORT.key && sort.dir === DEFAULT_SORT.dir) return rows;
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key, summary), y = sortValue(b, sort.key, summary);
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
    return x < y ? -sign : x > y ? sign : 0;
  });
}

export const CSV_HEADER = 'code,name,timeframe,pattern,kind,bias,status,score,start_date,end_date,target,invalidation,confluence,avg_value_20d,vol_ratio_20d';

/** A field with a comma, quote or line break in it is quoted, with its quotes doubled. */
function field(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const optional = (x: number | undefined) => (x === undefined ? '' : String(x));

/**
 * The rows in `CSV_HEADER` order, one CRLF-terminated line each (the last too); the volume ratio to two decimals, empty
 * where there is none. The caller adds any byte-order mark.
 */
export function toCsv(rows: readonly ScannerRow[]): string {
  const lines = rows.map(({ code, name, tf, startDate, endDate, avgValue20, volRatio20, hit }) => [
    code, name, tf, hit.name, hit.kind, hit.bias, hit.status, hit.score.toFixed(2), barLabel(startDate), barLabel(endDate),
    optional(hit.target), optional(hit.invalidation), (hit.confluence ?? []).map(c => c.name).join('; '), String(Math.round(avgValue20)),
    volRatio20 === null ? '' : volRatio20.toFixed(2),
  ].map(field).join(','));
  return [CSV_HEADER, ...lines].map(line => `${line}\r\n`).join('');
}

/** The traded-value floor the box starts at on the intraday timeframes, in rupiah: the one a scan after a sync starts with too. */
export const DEFAULT_INTRADAY_MIN_AVG = INTRADAY_SCAN_DEFAULT_VALUE;

/**
 * The traded-value floor the box starts at for `tf` in `market` (IDX unless given), in that market's money: the market's daily
 * and weekly default, or on IDX the higher intraday one (intraday scans cover IDX stocks only).
 */
export function defaultMinAvg(tf: ScannerTf, market: Market = 'IDX'): number {
  return market === 'IDX' && (tf === '1h' || tf === '4h') ? DEFAULT_INTRADAY_MIN_AVG : DEFAULT_MIN_AVG_VALUE[market];
}
