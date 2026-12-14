// The pattern backtest's shared vocabulary: the filter the tab sends, the stats, occurrences and per-pattern record the main process
// answers, and the validators that guard the filter and group coming over IPC. Pure.
import { PATTERN_NAMES } from '../engine/index';
import { DEFAULT_MIN_AVG_VALUE } from './scanner-filter';
import type { Bias } from './types';

/** The pattern kinds the backtest replays. Level patterns are never signals. */
export type BacktestKind = 'classic' | 'candle' | 'divergence';
export const BACKTEST_KINDS: readonly BacktestKind[] = ['classic', 'candle', 'divergence'];

/** How many bars after the entry a return is measured over. */
export type Horizon = 5 | 10 | 20;
export const HORIZONS: readonly Horizon[] = [5, 10, 20];

/** How far back the signals counted go: all history, or the last 5, 3 or 1 years. */
export type BacktestPeriod = 'all' | '5y' | '3y' | '1y';
export const BACKTEST_PERIODS: readonly BacktestPeriod[] = ['all', '5y', '3y', '1y'];

/** The statuses that count as a signal. A forming or failed hit is never one. */
export type SignalStatus = 'confirmed' | 'breakout';
export const isSignalStatus = (v: unknown): v is SignalStatus => v === 'confirmed' || v === 'breakout';

/** How the target race of one signal ended: target reached first, invalidated first, neither within the race, or not raced. */
export type Race = 'target' | 'invalidated' | 'neither' | 'skipped';

/** The index's open and close by date (yyyymmdd). */
export type IndexBars = ReadonlyMap<number, { o: number; c: number }>;

/**
 * One signal's measured outcome. Returns and excesses are in the signal's direction; a null is not known yet (or has no index bar).
 * `raceFull` says the race's whole window (the entry bar and the RACE_BARS − 1 after it) exists; only such a race counts in the stats.
 */
export type Outcome = {
  entryDate: number | null;
  ret5: number | null; ret10: number | null; ret20: number | null;
  xs5: number | null; xs10: number | null; xs20: number | null;
  race: Race | null; raceBars: number | null; raceFull: boolean; final: boolean;
};

/** One signal as the aggregation sees it: its group, its return and excess return at the chosen horizon, and its race result (each null when unknown). */
export type StatInput = { name: string; status: SignalStatus; bias: Bias; ret: number | null; xs: number | null; race: Race | null };

/** What the backtest tab asks for. `minAvgValue` is a floor on 20-day average traded value; `minScore` is 0..1; a null sector means all. */
export type BacktestFilter = {
  kind: BacktestKind; horizon: Horizon; period: BacktestPeriod; bias: 'all' | 'bullish' | 'bearish';
  minAvgValue: number; minScore: number; sector: string | null;
};
export const DEFAULT_BACKTEST_FILTER: BacktestFilter = {
  kind: 'classic', horizon: 20, period: 'all', bias: 'all', minAvgValue: DEFAULT_MIN_AVG_VALUE.IDX, minScore: 0, sector: null,
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates a filter from IPC and returns a copy with only the filter's own keys, or null when any field is out of range. */
export function parseBacktestFilter(v: unknown): BacktestFilter | null {
  if (!isObject(v)) return null;
  const { kind, horizon, period, bias, minAvgValue, minScore, sector } = v;
  if (!(BACKTEST_KINDS as readonly unknown[]).includes(kind)) return null;
  if (!(HORIZONS as readonly unknown[]).includes(horizon)) return null;
  if (!(BACKTEST_PERIODS as readonly unknown[]).includes(period)) return null;
  if (bias !== 'all' && bias !== 'bullish' && bias !== 'bearish') return null;
  if (typeof minAvgValue !== 'number' || !Number.isFinite(minAvgValue) || minAvgValue < 0) return null;
  if (typeof minScore !== 'number' || !Number.isFinite(minScore) || minScore < 0 || minScore > 1) return null;
  if (sector !== null && (typeof sector !== 'string' || sector.length < 1 || sector.length > 200)) return null;
  return { kind: kind as BacktestKind, horizon: horizon as Horizon, period: period as BacktestPeriod, bias, minAvgValue, minScore, sector };
}

/** One row of the backtest: a pattern name, the signal status it was entered on, and its bias. */
export type BacktestGroup = { name: string; status: SignalStatus; bias: Bias };

/** Validates a group from IPC: the name must be a classic, candle or divergence pattern, the status a signal status, the bias a known one. */
export function parseBacktestGroup(v: unknown): BacktestGroup | null {
  if (!isObject(v)) return null;
  const { name, status, bias } = v;
  if (typeof name !== 'string' || !BACKTEST_KINDS.some(k => PATTERN_NAMES[k].includes(name))) return null;
  if (!isSignalStatus(status)) return null;
  if (bias !== 'bullish' && bias !== 'bearish' && bias !== 'neutral') return null;
  return { name, status, bias };
}

/**
 * The numbers of one group at the filter's horizon. Rates and returns are fractions (0.56 is 56%); `excess` is the return over the
 * index and `targetRate`/`invalidatedRate` are shares of the `raced` signals, null when none were raced.
 */
export type BacktestStat = BacktestGroup & {
  signals: number; winRate: number; median: number; mean: number; excess: number | null;
  raced: number; targetRate: number | null; invalidatedRate: number | null;
};

/** How much of the market the backtest has covered: stocks built out of the total, and the newest date it runs through (null before any). */
export type BacktestCoverage = { built: number; total: number; through: number | null };

/** The answer to a stats request: the coverage, one row per group, `hidden` (always 0: Pro Research lists them all), and the sectors the filter can pick. */
export type BacktestStats = { coverage: BacktestCoverage; rows: BacktestStat[]; hidden?: number; sectors: string[] };

/** How a listed occurrence ended: its race result, still `open` within the horizon, `pending` for entry not yet taken, or `none` without a measure. */
export type OccurrenceOutcome = Race | 'open' | 'pending' | 'none';

/** One past signal of a group. Dates are numeric trading dates; `ret` and `excess` are fractions, null when not measurable. */
export type BacktestOccurrence = {
  code: string; company: string; signalDate: number; startDate: number; endDate: number; score: number;
  ret: number | null; excess: number | null; outcome: OccurrenceOutcome;
};

/** The newest occurrences of a group (at most MAX_OCCURRENCES) and how many there are in all. */
export type BacktestOccurrences = { total: number; rows: BacktestOccurrence[] };

/** The record of one pattern group across IDX, shown on a pattern's own card. */
export type RecordEntry = { signals: number; winRate: number; median: number; targetRate: number | null };

/** Every group's record, keyed by `recordKey`. */
export type BacktestSummary = Record<string, RecordEntry>;

/** The key of a group in a BacktestSummary: name, status and bias joined by `|`. */
export const recordKey = (name: string, status: string, bias: string): string => `${name}|${status}|${bias}`;

/** Below this many signals a group is marked "few signals". */
export const FEW_SIGNALS = 30;

/** The most occurrences one list holds. */
export const MAX_OCCURRENCES = 500;
