// Pure Journal v2 insights: leak ledger, rule lab simulation and weekly review.
// No DOM, no Electron, no SQLite, no wall clock: all dates are explicit params.
import { dayOf } from '../bar-time';
import type { JournalTradeRow } from './journal-types';
import type {
  LeakLedgerRow,
  RuleLabResult,
  RuleLabRules,
  RuleLabSkipped,
  RuleLabSkipReason,
  RuleLabStats,
  WeeklyReview,
} from './journal-v2-types';

export const DEFAULT_RULE_LAB_RULES: RuleLabRules = {
  maxTradesPerDay: null,
  dailyLossLimitR: null,
  skipMistakes: [],
};

function compareLabels(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

type LeakAccumulator = {
  key: string;
  label: string;
  trades: number;
  netPnl: number;
  wins: number;
  rSum: number;
  rCount: number;
};

/**
 * Aggregate closed trades by tagged mistake.
 *
 * Each trade's `meta.mistakes` are trimmed and deduped case-insensitively within that trade, so a
 * repeated mistake never counts the trade's P&L twice. Groups are keyed by trimmed lowercase label
 * and keep the first-seen spelling as their display label. `impact = -netPnl` (positive = loss).
 * Rows are sorted worst net P&L first, then alphabetically by label. Trades without mistakes are
 * omitted.
 */
export function buildLeakLedger(trades: readonly JournalTradeRow[]): LeakLedgerRow[] {
  const groups = new Map<string, LeakAccumulator>();

  for (const trade of trades) {
    const seenInTrade = new Set<string>();
    const mistakes = trade.meta?.mistakes ?? [];
    for (const raw of mistakes) {
      if (typeof raw !== 'string') continue;
      const label = raw.trim();
      if (label.length === 0) continue;
      const key = label.toLowerCase();
      if (seenInTrade.has(key)) continue;
      seenInTrade.add(key);

      let group = groups.get(key);
      if (!group) {
        group = { key, label, trades: 0, netPnl: 0, wins: 0, rSum: 0, rCount: 0 };
        groups.set(key, group);
      }
      group.trades += 1;
      group.netPnl += trade.netPnl;
      if (trade.netPnl > 0) group.wins += 1;
      if (trade.rMultiple !== null && Number.isFinite(trade.rMultiple)) {
        group.rSum += trade.rMultiple;
        group.rCount += 1;
      }
    }
  }

  const rows: LeakLedgerRow[] = [];
  for (const g of groups.values()) {
    rows.push({
      key: g.key,
      label: g.label,
      trades: g.trades,
      netPnl: g.netPnl,
      winRate: g.trades > 0 ? (g.wins / g.trades) * 100 : null,
      avgR: g.rCount > 0 ? g.rSum / g.rCount : null,
      impact: g.netPnl === 0 ? 0 : -g.netPnl,
    });
  }

  // Worst leaks first (most negative net P&L, largest positive impact), ties alphabetically.
  rows.sort((a, b) => {
    if (a.netPnl !== b.netPnl) return a.netPnl - b.netPnl;
    return compareLabels(a.label, b.label);
  });
  return rows;
}

function compareExitTime(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const dayDiff = dayOf(a) - dayOf(b);
  if (dayDiff !== 0) return dayDiff;
  return a - b;
}

/** Chronological order: exitTime ascending (by WIB day then raw key), then id ascending. */
function compareChronological(a: JournalTradeRow, b: JournalTradeRow): number {
  const diff = compareExitTime(a.exitTime, b.exitTime);
  if (diff !== 0) return diff;
  return compareLabels(a.id, b.id);
}

function computeRuleLabStats(
  rows: readonly JournalTradeRow[],
  startingBalance: number,
): RuleLabStats {
  let trades = 0;
  let netPnl = 0;
  let wins = 0;
  let rSum = 0;
  let rCount = 0;
  let peak = startingBalance;
  let running = startingBalance;
  let maxDrawdownPct = 0;

  for (const row of rows) {
    trades += 1;
    netPnl += row.netPnl;
    if (row.netPnl > 0) wins += 1;
    if (row.rMultiple !== null && Number.isFinite(row.rMultiple)) {
      rSum += row.rMultiple;
      rCount += 1;
    }
    running += row.netPnl;
    if (running > peak) peak = running;
    if (peak > 0) {
      const dd = ((peak - running) / peak) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }

  return {
    trades,
    netPnl,
    winRate: trades > 0 ? (wins / trades) * 100 : null,
    avgR: rCount > 0 ? rSum / rCount : null,
    maxDrawdownPct,
  };
}

/**
 * Replay closed trades chronologically under a set of hypothetical rules.
 *
 * - Day buckets use `dayOf(entryTime)` when present (entryTime > 0), otherwise `dayOf(exitTime)`.
 * - Skip rules are applied in order: mistake -> max-trades -> daily-loss-limit.
 * - `maxTradesPerDay` is active only when it is an integer > 0.
 * - `dailyLossLimitR` is active only when it is > 0; a trade is skipped once the kept cumulative R
 *   for that WIB day is <= -limit.
 * - `skipMistakes` matches trimmed, lowercased mistake tags; an empty list is off.
 * - Day counters (kept trade count and cumulative R) reset when the WIB day changes and only
 *   advance for kept trades. A missing rMultiple contributes 0 to the day's R total.
 * - Baseline stats include every trade. Max drawdown walks startingBalance plus the chronological
 *   kept net P&L sequence (same peak/running formula as journal analytics; no final equity check).
 *
 * Inputs are never mutated.
 */
export function simulateRuleLab(
  trades: readonly JournalTradeRow[],
  rules: RuleLabRules,
  startingBalance: number,
): RuleLabResult {
  const sorted = [...trades].sort(compareChronological);
  const baseline = computeRuleLabStats(sorted, startingBalance);

  const skipMistakes = rules.skipMistakes ?? [];
  const mistakeFilter = new Map<string, string>();
  for (const raw of skipMistakes) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (!mistakeFilter.has(key)) mistakeFilter.set(key, trimmed);
  }

  const rawMax = rules.maxTradesPerDay;
  const maxTradesPerDay =
    rawMax !== null && Number.isFinite(rawMax) && Number.isInteger(rawMax) && rawMax > 0
      ? rawMax
      : null;

  const rawLimit = rules.dailyLossLimitR;
  const dailyLossLimitR =
    rawLimit !== null && Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : null;

  const kept: JournalTradeRow[] = [];
  const skipped: RuleLabSkipped[] = [];

  let currentDay: number | null = null;
  let dayTrades = 0;
  let dayR = 0;

  for (const trade of sorted) {
    const day =
      trade.entryTime > 0
        ? dayOf(trade.entryTime)
        : trade.exitTime !== null
          ? dayOf(trade.exitTime)
          : 0;
    if (day !== currentDay) {
      currentDay = day;
      dayTrades = 0;
      dayR = 0;
    }

    let reason: RuleLabSkipReason | null = null;
    let detail = '';

    // 1. Mistake-tag filter.
    if (mistakeFilter.size > 0) {
      for (const raw of trade.meta?.mistakes ?? []) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (trimmed.length === 0) continue;
        const configured = mistakeFilter.get(trimmed.toLowerCase());
        if (configured !== undefined) {
          reason = 'mistake';
          detail = `Mistake tag "${configured}"`;
          break;
        }
      }
    }

    // 2. Daily trade cap.
    if (reason === null && maxTradesPerDay !== null && dayTrades >= maxTradesPerDay) {
      reason = 'max-trades';
      detail = `Daily max of ${maxTradesPerDay} trades reached`;
    }

    // 3. Daily loss limit in R.
    if (reason === null && dailyLossLimitR !== null && dayR <= -dailyLossLimitR) {
      reason = 'daily-loss-limit';
      detail = `Daily loss limit ${dailyLossLimitR}R reached`;
    }

    if (reason !== null) {
      skipped.push({ tradeId: trade.id, code: trade.code, reason, detail });
      continue;
    }

    kept.push(trade);
    dayTrades += 1;
    dayR += trade.rMultiple ?? 0;
  }

  const simulatedStats = computeRuleLabStats(kept, startingBalance);

  return {
    rules: { ...rules, skipMistakes: [...skipMistakes] },
    baseline,
    simulated: {
      ...simulatedStats,
      kept: kept.length,
      skipped: skipped.length,
      deltaNetPnl: simulatedStats.netPnl - baseline.netPnl,
      deltaTrades: baseline.trades - simulatedStats.trades,
    },
    skipped,
  };
}

/** Calendar arithmetic on yyyymmdd keys in UTC, independent of the machine timezone. */
function addDaysToDateKey(dateKey: number, deltaDays: number): number {
  const year = Math.floor(dateKey / 10000);
  const month = Math.floor((dateKey % 10000) / 100);
  const day = dateKey % 100;
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return (
    shifted.getUTCFullYear() * 10000 +
    (shifted.getUTCMonth() + 1) * 100 +
    shifted.getUTCDate()
  );
}

function summarizeWindow(rows: readonly JournalTradeRow[]): {
  trades: number;
  netPnl: number;
  winRate: number | null;
  avgR: number | null;
} {
  let trades = 0;
  let netPnl = 0;
  let wins = 0;
  let rSum = 0;
  let rCount = 0;
  for (const row of rows) {
    trades += 1;
    netPnl += row.netPnl;
    if (row.netPnl > 0) wins += 1;
    if (row.rMultiple !== null && Number.isFinite(row.rMultiple)) {
      rSum += row.rMultiple;
      rCount += 1;
    }
  }
  return {
    trades,
    netPnl,
    winRate: trades > 0 ? (wins / trades) * 100 : null,
    avgR: rCount > 0 ? rSum / rCount : null,
  };
}

function pluralTrades(count: number): string {
  return count === 1 ? 'trade' : 'trades';
}

/**
 * 7-day review window ending at `asOfDate` (inclusive): `fromDate = asOfDate - 6 calendar days`.
 * Trades are filtered by the WIB day of `exitTime` within `[fromDate, toDate]`; trades without an
 * exitTime are excluded. `bestTrade`/`worstTrade` tie-break to the first seen in input order.
 */
export function buildWeeklyReview(
  trades: readonly JournalTradeRow[],
  asOfDate: number,
): WeeklyReview {
  const fromDate = addDaysToDateKey(asOfDate, -6);
  const toDate = asOfDate;

  const windowTrades: JournalTradeRow[] = [];
  for (const trade of trades) {
    if (trade.exitTime === null) continue;
    const exitDay = dayOf(trade.exitTime);
    if (exitDay < fromDate || exitDay > toDate) continue;
    windowTrades.push(trade);
  }

  const stats = summarizeWindow(windowTrades);

  let bestTrade: JournalTradeRow | null = null;
  let worstTrade: JournalTradeRow | null = null;
  for (const trade of windowTrades) {
    if (bestTrade === null || trade.netPnl > bestTrade.netPnl) bestTrade = trade;
    if (worstTrade === null || trade.netPnl < worstTrade.netPnl) worstTrade = trade;
  }

  const leaks = buildLeakLedger(windowTrades);
  const topLeak = leaks.length > 0 ? leaks[0] : null;
  const unreviewedCount = windowTrades.filter(t => t.meta.reviewStatus !== 'reviewed').length;

  let suggestion: string;
  if (stats.trades === 0) {
    suggestion = 'No closed trades in this 7-day window. Use the time to plan the next session.';
  } else if (topLeak !== null) {
    const currency = windowTrades[0]?.currency ?? 'IDR';
    const count = topLeak.trades;
    suggestion =
      `Top leak "${topLeak.label}" cost ${currency} ${topLeak.impact.toFixed(0)} across ` +
      `${count} ${pluralTrades(count)}. Consider sizing down or skipping trades tagged ` +
      `"${topLeak.label}".`;
  } else if (unreviewedCount > 0) {
    suggestion =
      `Review ${unreviewedCount} unreviewed ${pluralTrades(unreviewedCount)} and tag mistakes ` +
      'and setups so patterns are easier to spot.';
  } else {
    const count = stats.trades;
    suggestion =
      count === 1
        ? 'All 1 trade is reviewed. Keep following your process.'
        : `All ${count} trades are reviewed. Keep following your process.`;
  }

  return {
    fromDate,
    toDate,
    trades: stats.trades,
    netPnl: stats.netPnl,
    winRate: stats.winRate,
    avgR: stats.avgR,
    bestTrade,
    worstTrade,
    topLeak,
    unreviewedCount,
    suggestion,
  };
}
