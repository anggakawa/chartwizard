// The strategy backtest's shared vocabulary: the request (a backtest filter without a horizon, plus exit rules), the per-trade
// result it answers, and the validators that guard a request coming over IPC or MCP. Fractions everywhere (0.05 is 5%). Pure.
import { DEFAULT_BACKTEST_FILTER, parseBacktestFilter } from './backtest';
import type { BacktestCoverage, BacktestFilter, BacktestGroup } from './backtest';

/** Where a trade is cut: a fraction below the entry, or a close past the pattern's invalidation level. */
export type StopRule = null | { type: 'percent'; pct: number } | { type: 'invalidation' };
/** Where a trade is taken: a fraction above the entry, or the pattern's own target. */
export type TargetRule = null | { type: 'percent'; pct: number } | { type: 'pattern' };
/**
 * `trailPct` trails the best price since entry; `maxHold` is in bars after the signal day; `costPct` is the legacy round trip's
 * cost. The IDX realism fields are optional so legacy callers keep exact Part 1 behaviour: when `buyCostPct` or `sellCostPct` is
 * present, fees are applied multiplicatively per side; `longOnly` skips bearish signals; `respectLimits` blocks fills on
 * zero-volume and ARA/ARB limit-locked bars.
 */
export type ExitRules = {
  stop: StopRule; target: TargetRule; trailPct: number | null; maxHold: number; costPct: number;
  buyCostPct?: number; sellCostPct?: number; longOnly?: boolean; respectLimits?: boolean;
};

export type StrategyFilter = Omit<BacktestFilter, 'horizon'>;
export type StrategyRequest = { filter: StrategyFilter; exit: ExitRules };

export const PCT_MIN = 0.001, PCT_MAX = 0.5, MAX_HOLD = 250, MAX_COST = 0.05;

export const DEFAULT_EXIT_RULES: ExitRules = { stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0 };

/** The Backtest tab's IDX-realistic defaults: 0.15% buy / 0.25% sell, long-only, and ARA/ARB + zero-volume guards. */
export const IDX_DEFAULT_EXIT_RULES: ExitRules = {
  stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0.004,
  buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true,
};

const withoutHorizon = ({ horizon: _horizon, ...filter }: BacktestFilter): StrategyFilter => filter;

export const DEFAULT_STRATEGY_REQUEST: StrategyRequest = { filter: withoutHorizon(DEFAULT_BACKTEST_FILTER), exit: DEFAULT_EXIT_RULES };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPct = (v: unknown): v is number => typeof v === 'number' && v >= PCT_MIN && v <= PCT_MAX;

/** A stop or target rule: null, a percent in range, or the one pattern level named by `level`. `undefined` when it is none of them. */
function parseRule<L extends 'invalidation' | 'pattern'>(v: unknown, level: L): null | { type: 'percent'; pct: number } | { type: L } | undefined {
  if (v === null) return null;
  if (!isObject(v)) return undefined;
  if (v.type === level) return { type: level };
  if (v.type === 'percent' && isPct(v.pct)) return { type: 'percent', pct: v.pct };
  return undefined;
}

/** True for a cost fraction from 0 to MAX_COST (0 and MAX_COST included). */
const isCost = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= MAX_COST;

/**
 * Validates exit rules and returns a copy with only their own keys, or null when any field is out of range. Legacy callers that
 * omit the optional IDX realism fields get the exact legacy shape back; present fields are validated and kept.
 */
export function parseExitRules(v: unknown): ExitRules | null {
  if (!isObject(v)) return null;
  const { trailPct, maxHold, costPct, buyCostPct, sellCostPct, longOnly, respectLimits } = v;
  const stop = parseRule(v.stop, 'invalidation'), target = parseRule(v.target, 'pattern');
  if (stop === undefined || target === undefined) return null;
  if (trailPct !== null && !isPct(trailPct)) return null;
  if (typeof maxHold !== 'number' || !Number.isInteger(maxHold) || maxHold < 1 || maxHold > MAX_HOLD) return null;
  if (!isCost(costPct)) return null;
  if (buyCostPct !== undefined && !isCost(buyCostPct)) return null;
  if (sellCostPct !== undefined && !isCost(sellCostPct)) return null;
  if (longOnly !== undefined && typeof longOnly !== 'boolean') return null;
  if (respectLimits !== undefined && typeof respectLimits !== 'boolean') return null;
  const rules: ExitRules = { stop, target, trailPct, maxHold, costPct };
  if (buyCostPct !== undefined) rules.buyCostPct = buyCostPct;
  if (sellCostPct !== undefined) rules.sellCostPct = sellCostPct;
  if (longOnly !== undefined) rules.longOnly = longOnly;
  if (respectLimits !== undefined) rules.respectLimits = respectLimits;
  return rules;
}

/** Validates a request and returns a copy with only its own keys (a horizon on the filter is dropped), or null. */
export function parseStrategyRequest(v: unknown): StrategyRequest | null {
  if (!isObject(v) || !isObject(v.filter)) return null;
  const filter = parseBacktestFilter({ ...v.filter, horizon: 20 }), exit = parseExitRules(v.exit);
  if (!filter || !exit) return null;
  return { filter: withoutHorizon(filter), exit };
}

/** Why a closed trade ended. */
export type ExitReason = 'stop' | 'target' | 'trail' | 'time';
export const EXIT_REASONS: readonly ExitReason[] = ['stop', 'target', 'trail', 'time'];

/**
 * The signals a run did not trade: `open` (the hold's last bar does not exist yet), `pending` (no entry bar yet), `skipped` (opened
 * at or past a named pattern level), `noLevel` (the rules name a pattern level the signal lacks) and `dropped` (unusable bars).
 */
export type LeftOut = {
  open: number; pending: number; skipped: number; noLevel: number; dropped: number;
  /** Present when longOnly excluded bearish signals. */
  shortSkipped?: number;
  /** Present when respectLimits blocked entry on a zero-volume or ARA/ARB locked bar. */
  locked?: number;
};

/**
 * The numbers of a set of closed trades. Rates, returns and exit shares are fractions; `mean` is the expectancy per trade.
 * `avgWin`/`avgLoss` are null without a winner / without a non-winner, `profitFactor` when nothing was lost, `excess` (the
 * median return over the index) when no trade has one.
 */
export type StrategyNumbers = {
  trades: number; winRate: number; avgWin: number | null; avgLoss: number | null; profitFactor: number | null;
  mean: number; median: number; excess: number | null; avgBars: number; exits: Record<ExitReason, number>;
};
export type StrategyStat = BacktestGroup & StrategyNumbers;

/** The answer to a run: the coverage, the numbers over every trade (null when there are none), one row per group, and the sectors. */
export type StrategyResult = { coverage: BacktestCoverage; total: StrategyNumbers | null; rows: StrategyStat[]; leftOut: LeftOut; sectors: string[] };

export type TradeOutcome = ExitReason | 'open' | 'pending' | 'skipped' | 'locked';

/** One trade of a group. `entryDate` is null while pending; `exitDate`, `ret`, `excess` and `bars` are set only for a closed trade. */
export type StrategyTrade = {
  code: string; company: string; signalDate: number; startDate: number; endDate: number;
  entryDate: number | null; exitDate: number | null; score: number;
  ret: number | null; excess: number | null; bars: number | null; outcome: TradeOutcome;
};

/** The newest trades of a group (at most MAX_OCCURRENCES) and how many there are in all. */
export type StrategyTrades = { total: number; rows: StrategyTrade[] };
