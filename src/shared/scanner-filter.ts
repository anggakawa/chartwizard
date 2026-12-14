// The Scanner's filter and its defaults, shared by the renderer's Scanner tab and the main process's free preview. Pure.
import { isReversal } from '../engine/index';
import type { Bias, PatternHit, PatternKind, PatternStatus } from '../engine/index';
import type { ScannerRow } from './ipc';
import type { Market } from './markets';
import { CHANNEL_ZONES, TREND_DIRS, TREND_STRUCTURES, type ChannelZone, type TrendDir, type TrendStructure } from './trend';

export const SCANNER_KINDS: readonly PatternKind[] = ['classic', 'level', 'candle', 'divergence'];
export const SCANNER_BIASES: readonly Bias[] = ['bullish', 'bearish', 'neutral'];
export const SCANNER_STATUSES: readonly PatternStatus[] = ['forming', 'confirmed', 'breakout', 'failed'];
export const SCANNER_TREND_DIRS: readonly TrendDir[] = TREND_DIRS;
export const SCANNER_TREND_STRUCTURES: readonly TrendStructure[] = TREND_STRUCTURES;
export const SCANNER_CHANNEL_ZONES: readonly ChannelZone[] = CHANNEL_ZONES;
export type { ChannelZone, TrendDir, TrendStructure };

/** Live Risk:Reward calculation for a pattern hit against the stock's latest close. */
export type RiskReward = {
  /** Positive reward-to-risk ratio (e.g. 2.5 means 2.5R). */
  rr: number;
  /** Favourable move to target from the latest close, in percent (positive). */
  upsidePct: number;
  /** Adverse move to invalidation from the latest close, in percent (positive). */
  riskPct: number;
};

/**
 * Computes live Risk:Reward from `lastClose` to `hit.target` and `hit.invalidation`.
 * Returns null if target/invalidation/close is missing, or if price has already reached target or broken invalidation.
 */
export function setupRiskReward(hit: Pick<PatternHit, 'bias' | 'target' | 'invalidation'>, lastClose: number | null | undefined): RiskReward | null {
  if (lastClose == null || !Number.isFinite(lastClose) || lastClose <= 0) return null;
  if (hit.target === undefined || hit.invalidation === undefined) return null;
  if (!Number.isFinite(hit.target) || !Number.isFinite(hit.invalidation)) return null;
  const bearish = hit.bias === 'bearish' || (hit.bias === 'neutral' && hit.target < hit.invalidation);
  const reward = bearish ? lastClose - hit.target : hit.target - lastClose;
  const risk = bearish ? hit.invalidation - lastClose : lastClose - hit.invalidation;
  if (reward <= 0 || risk <= 0) return null;
  return {
    rr: reward / risk,
    upsidePct: (reward / lastClose) * 100,
    riskPct: (risk / lastClose) * 100,
  };
}

export type ScannerFilter = {
  kinds: PatternKind[]; names: string[] /* empty = all */; biases: Bias[]; statuses: PatternStatus[];
  minScore: number; confluence: 'any' | 'with' | 'reversal'; minAvgValue: number;
  /** The least latest-day volume over its 20-day average; 0 is no floor. */
  minVolRatio: number;
  /** Recent Trend Channel directions to admit; omitted (or all three) admits every row including those without trend data. */
  trendDirs?: TrendDir[];
  /** Recent Auto Trendlines structure to admit; omitted or `'any'` admits every row. */
  trendStructure?: TrendStructure | 'any';
  /** When true, only admit setups aligned with the 60D trend (`bullish` + `up`, or `bearish` + `down`). */
  withTrend?: boolean;
  /** Position of the latest close inside the 60D Auto Trend Channel; omitted or `'any'` admits every row. */
  channelZone?: ChannelZone | 'any';
  /** Minimum live Risk:Reward multiple (e.g. 2.0); omitted or 0 disables the floor. */
  minRR?: number;
};

/** The least 20-day average traded value each market's Scanner starts with: Rp 1 billion for IDX, $10 million for US and crypto. */
export const DEFAULT_MIN_AVG_VALUE: Readonly<Record<Market, number>> = { IDX: 1e9, US: 1e7, CC: 1e7 };

/** Every pattern of tickers that trade at least Rp 1 billion a day; the score floor, confluence mode and volume floor are off. */
export const DEFAULT_SCANNER_FILTER: ScannerFilter = {
  kinds: [...SCANNER_KINDS], names: [], biases: [...SCANNER_BIASES], statuses: [...SCANNER_STATUSES],
  minScore: 0, confluence: 'any', minAvgValue: DEFAULT_MIN_AVG_VALUE.IDX, minVolRatio: 0,
};

/** The Scanner's own order: best score first, then newest, then by code. */
export function compareScannerRows(a: ScannerRow, b: ScannerRow): number {
  return b.hit.score - a.hit.score || b.endDate - a.endDate || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

/**
 * The rows `f` admits, in `compareScannerRows` order. `avgValue20` is 0 for a ticker with no recent bars,
 * so the default liquidity floor hides those. A volume floor hides the rows with no ratio (no bar on the latest day).
 * `'with'` needs a confirmation; `'reversal'` also needs a reversal pattern.
 */
export function filterScanner(rows: readonly ScannerRow[], f: ScannerFilter): ScannerRow[] {
  const kinds = new Set(f.kinds), names = new Set(f.names), biases = new Set(f.biases), statuses = new Set(f.statuses);
  const filterDirs = f.trendDirs !== undefined && !SCANNER_TREND_DIRS.every(d => f.trendDirs!.includes(d));
  const trendDirs = filterDirs ? new Set(f.trendDirs) : null;
  const wantStructure = f.trendStructure !== undefined && f.trendStructure !== 'any' ? f.trendStructure : null;
  const wantZone = f.channelZone !== undefined && f.channelZone !== 'any' ? f.channelZone : null;
  const minRR = f.minRR !== undefined && f.minRR > 0 ? f.minRR : 0;
  return rows.filter(({ hit, avgValue20, volRatio20, trend, lastClose }) => {
    if (!kinds.has(hit.kind) || !biases.has(hit.bias) || !statuses.has(hit.status)) return false;
    if (names.size > 0 && !names.has(hit.name)) return false;
    if (hit.score < f.minScore || avgValue20 < f.minAvgValue) return false;
    if (f.minVolRatio > 0 && (volRatio20 === null || volRatio20 < f.minVolRatio)) return false;
    if (trendDirs !== null && (trend == null || !trendDirs.has(trend.dir))) return false;
    if (wantStructure !== null && (trend == null || trend.structure !== wantStructure)) return false;
    if (f.withTrend === true) {
      const aligned = (hit.bias === 'bullish' && trend?.dir === 'up') || (hit.bias === 'bearish' && trend?.dir === 'down');
      if (!aligned) return false;
    }
    if (wantZone !== null && (trend == null || trend.zone !== wantZone)) return false;
    if (minRR > 0) {
      const rr = setupRiskReward(hit, lastClose);
      if (rr === null || rr.rr < minRR) return false;
    }
    if (f.confluence === 'any') return true;
    if ((hit.confluence?.length ?? 0) === 0) return false;
    return f.confluence === 'with' || isReversal(hit);
  }).sort(compareScannerRows);
}
