// Pure Journal v1 analytics for one trading book. No DOM, no Electron, no SQLite, no wall clock.
// All money returned here is in major units (rupiah/dollars), converted from integer minor units.
// Definitions are documented on each helper and in the header comments of the main builders.
import { dayOf } from '../bar-time';
import { DEFAULT_TRADE_METADATA } from './journal-meta';
import { fromMinor } from './money';
import type {
  JournalBookAnalytics,
  JournalBookSummary,
  JournalBreakdownRow,
  JournalCalendarDay,
  JournalEquityPoint,
  JournalKpi,
  JournalOpenPosition,
  JournalTimeframe,
  JournalTradeRow,
  TradeMetadata,
} from './journal-types';
import type { TradingBook, TradingExitReason, TradingTrade } from './types';

function addDaysToDateKey(dateKey: number, deltaDays: number): number {
  const year = Math.floor(dateKey / 10000);
  const month = Math.floor((dateKey % 10000) / 100);
  const day = dateKey % 100;
  // Date.UTC performs calendar arithmetic in UTC only, so it is independent of the machine timezone
  // and handles month/year/leap-year rollovers without touching the wall clock.
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return (
    shifted.getUTCFullYear() * 10000 +
    (shifted.getUTCMonth() + 1) * 100 +
    shifted.getUTCDate()
  );
}

/**
 * Inclusive WIB date-key range for a timeframe, ending at `asOfDate` (yyyymmdd).
 *
 * - `all`: no lower bound (`fromDate = null`); trades after `asOfDate` are still excluded.
 * - `today`: only trades whose exit WIB date is `asOfDate` (`fromDate = toDate = asOfDate`).
 * - `30d`: exit date strictly after `asOfDate - 30 calendar days`, expressed as the inclusive lower
 *   bound `fromDate = asOfDate - 29 days` (i.e. today plus the previous 29 days).
 * - `90d`: same rule over 90 calendar days (`asOfDate - 89 days` inclusive).
 * - `ytd`: Jan 1 of the as-of year through `asOfDate` inclusive.
 */
export function journalTimeframeRange(
  timeframe: JournalTimeframe,
  asOfDate: number,
): { fromDate: number | null; toDate: number } {
  const toDate = asOfDate;
  switch (timeframe) {
    case 'all':
      return { fromDate: null, toDate };
    case 'today':
      return { fromDate: asOfDate, toDate };
    case '30d':
      return { fromDate: addDaysToDateKey(asOfDate, -29), toDate };
    case '90d':
      return { fromDate: addDaysToDateKey(asOfDate, -89), toDate };
    case 'ytd':
      return { fromDate: Math.floor(asOfDate / 10000) * 10000 + 101, toDate };
    default:
      throw new Error(`Invalid journal timeframe: ${String(timeframe)}`);
  }
}

/** Convenience index of metadata rows by trade id. */
export function buildTradeMetadataMap(metas: readonly TradeMetadata[]): Map<string, TradeMetadata> {
  const map = new Map<string, TradeMetadata>();
  for (const meta of metas) map.set(meta.tradeId, meta);
  return map;
}

function compareLabels(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare two bar-time keys chronologically: first by WIB day, then by raw key (a minute key wins
 * over a day key on the same day). A missing exitTime sorts before every dated trade.
 */
function compareExitTime(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const dayDiff = dayOf(a) - dayOf(b);
  if (dayDiff !== 0) return dayDiff;
  return a - b;
}

/** Stable newest-first order for trade rows: exitTime descending, then id ascending. */
function compareNewestFirst(a: JournalTradeRow, b: JournalTradeRow): number {
  const diff = compareExitTime(b.exitTime, a.exitTime);
  if (diff !== 0) return diff;
  return compareLabels(a.id, b.id);
}

/** Stable chronological order: exitTime ascending, then id ascending. */
function compareOldestFirst(a: JournalTradeRow, b: JournalTradeRow): number {
  const diff = compareExitTime(a.exitTime, b.exitTime);
  if (diff !== 0) return diff;
  return compareLabels(a.id, b.id);
}

function lookupMark(marks: Readonly<Record<string, number>> | undefined, code: string): number | undefined {
  if (!marks) return undefined;
  const direct = marks[code];
  const candidate = direct !== undefined ? direct : marks[code.toUpperCase()];
  if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) return undefined;
  return candidate;
}

function buildOpenPositions(
  book: TradingBook,
  marks: Readonly<Record<string, number>> | undefined,
): JournalOpenPosition[] {
  return book.positions.map(pos => {
    // Missing/invalid marks fall back to avgEntry so unrealized P&L is 0 rather than NaN.
    const mark = lookupMark(marks, pos.code) ?? pos.avgEntry;
    const dir = pos.side === 'long' ? 1 : -1;
    const unrealizedPnl = dir * (mark - pos.avgEntry) * pos.qty;
    const unrealizedPct = pos.avgEntry > 0 ? (dir * (mark - pos.avgEntry) * 100) / pos.avgEntry : 0;
    return {
      tradeId: pos.tradeId,
      code: pos.code,
      side: pos.side,
      qty: pos.qty,
      avgEntry: pos.avgEntry,
      mark,
      unrealizedPnl,
      unrealizedPct,
      sl: pos.sl,
      tp: pos.tp,
      openedAt: pos.openedAt,
    };
  });
}

function sumUnrealized(openPositions: readonly JournalOpenPosition[]): number {
  let sum = 0;
  for (const pos of openPositions) sum += pos.unrealizedPnl;
  return sum;
}

function buildTradeRow(
  book: TradingBook,
  trade: TradingTrade,
  currency: TradingBook['currency'],
  metadata: ReadonlyMap<string, TradeMetadata> | undefined,
): JournalTradeRow {
  const currencyCode = currency;
  const holdingDays =
    trade.exitTime !== null ? Math.max(0, dayOf(trade.exitTime) - dayOf(trade.entryTime)) : null;
  const supplied = metadata?.get(trade.id);
  const baseMeta = supplied ?? DEFAULT_TRADE_METADATA(book.id, trade.id);
  // Always align identity fields with the row so stale/mis-keyed rows can never leak across books.
  const meta: TradeMetadata = {
    ...baseMeta,
    tradeId: trade.id,
    bookId: book.id,
  };
  return {
    id: trade.id,
    bookId: book.id,
    currency: currencyCode,
    code: trade.code,
    side: trade.side,
    qty: trade.qty,
    closedQty: trade.closedQty,
    avgEntry: trade.avgEntry,
    avgExit: trade.avgExit,
    entryTime: trade.entryTime,
    exitTime: trade.exitTime,
    holdingDays,
    grossPnl: fromMinor(trade.grossPnlMinor, currencyCode),
    fees: fromMinor(trade.feesMinor, currencyCode),
    netPnl: fromMinor(trade.netPnlMinor, currencyCode),
    returnPct: trade.returnPct,
    rMultiple: trade.rMultiple,
    mae: trade.maeMinor !== null ? fromMinor(trade.maeMinor, currencyCode) : null,
    mfe: trade.mfeMinor !== null ? fromMinor(trade.mfeMinor, currencyCode) : null,
    exitReason: trade.exitReason,
    meta,
  };
}

type GroupAccumulator = {
  key: string;
  label: string;
  trades: number;
  netPnl: number;
  wins: number;
  rSum: number;
  rCount: number;
};

function addToGroup(map: Map<string, GroupAccumulator>, key: string, label: string, row: JournalTradeRow): void {
  let group = map.get(key);
  if (!group) {
    group = { key, label, trades: 0, netPnl: 0, wins: 0, rSum: 0, rCount: 0 };
    map.set(key, group);
  }
  group.trades += 1;
  group.netPnl += row.netPnl;
  if (row.netPnl > 0) group.wins += 1;
  if (row.rMultiple !== null && Number.isFinite(row.rMultiple)) {
    group.rSum += row.rMultiple;
    group.rCount += 1;
  }
}

function finalizeGroups(map: Map<string, GroupAccumulator>): JournalBreakdownRow[] {
  const rows: JournalBreakdownRow[] = [];
  for (const g of map.values()) {
    rows.push({
      key: g.key,
      label: g.label,
      trades: g.trades,
      netPnl: g.netPnl,
      winRate: g.trades > 0 ? (g.wins / g.trades) * 100 : null,
      expectancy: g.trades > 0 ? g.netPnl / g.trades : null,
      avgR: g.rCount > 0 ? g.rSum / g.rCount : null,
    });
  }
  // Every breakdown is sorted by net P&L descending, ties broken alphabetically by label.
  rows.sort((a, b) => {
    if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
    return compareLabels(a.label, b.label);
  });
  return rows;
}

const EXIT_REASON_META: Record<'manual' | 'sl' | 'tp' | 'reverse' | 'none', { key: string; label: string }> = {
  manual: { key: 'manual', label: 'Manual' },
  sl: { key: 'sl', label: 'Stop loss' },
  tp: { key: 'tp', label: 'Take profit' },
  reverse: { key: 'reverse', label: 'Reverse' },
  none: { key: 'none', label: 'Unspecified' },
};

const WEEKDAY_META: readonly { key: string; label: string }[] = [
  { key: 'sun', label: 'Sun' }, // getUTCDay() === 0
  { key: 'mon', label: 'Mon' },
  { key: 'tue', label: 'Tue' },
  { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' },
  { key: 'fri', label: 'Fri' },
  { key: 'sat', label: 'Sat' },
];

function weekdayOfDateKey(dateKey: number): { key: string; label: string } {
  const year = Math.floor(dateKey / 10000);
  const month = Math.floor((dateKey % 10000) / 100);
  const day = dateKey % 100;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return WEEKDAY_META[weekday];
}

function exitReasonGroup(reason: TradingExitReason | null): { key: string; label: string } {
  if (reason === null) return EXIT_REASON_META.none;
  return EXIT_REASON_META[reason] ?? EXIT_REASON_META.none;
}

function uniqueTrimmedList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Build the full Journal analytics payload for one book.
 *
 * Rules:
 * - Only `status === 'closed'` trades contribute to rows, tradeCount, winRate, profitFactor, equity
 *   curve, calendar and breakdowns. Realized P&L/fees already booked on still-open trades with partial
 *   exits are added to realizedPnl/grossPnl/fees totals. Open positions are always current.
 * - Timeframe filtering uses WIB day keys: `dayOf(exitTime) >= fromDate && <= toDate`.
 * - All money values are major units via `fromMinor`; a single book has a single currency.
 * - equity = cash + signed market value of open positions (long mark*qty, short -mark*qty); netPnl =
 *   realizedPnl + openPnl.
 * - Win = netPnl > 0, loss = netPnl < 0; breakeven counts in tradeCount/expectancy but not either.
 * - profitFactor = sum(winning net) / abs(sum(losing net)); Infinity when there are wins and no
 *   losses; null with no trades (or only breakeven trades).
 * - maxDrawdownPct walks filtered closed trades chronologically from starting balance; current equity
 *   is compared to the peak only for the `all` timeframe so filtered windows never inherit outside losses.
 */
export function buildJournalBookAnalytics(
  book: TradingBook,
  opts: {
    marks?: Readonly<Record<string, number>>;
    asOfDate: number;
    timeframe?: JournalTimeframe;
    metadata?: ReadonlyMap<string, TradeMetadata>;
  },
): JournalBookAnalytics {
  const timeframe: JournalTimeframe = opts.timeframe ?? 'all';
  const { fromDate, toDate } = journalTimeframeRange(timeframe, opts.asOfDate);
  const currency = book.currency;

  const openPositions = buildOpenPositions(book, opts.marks);
  const openPnl = sumUnrealized(openPositions);
  // Cash already paid for long positions (or received for shorts), so equity adds each position's signed market
  // value, not just its unrealized P&L: long mark*qty, short -mark*qty.
  const marketValue = openPositions.reduce(
    (sum, pos) => sum + (pos.side === 'long' ? 1 : -1) * pos.mark * pos.qty,
    0,
  );
  const equity = fromMinor(book.cashMinor, currency) + marketValue;

  // Filter closed trades by WIB exit date within [fromDate, toDate] (toDate is always applied).
  const filteredRows: JournalTradeRow[] = [];
  for (const trade of book.trades) {
    if (trade.status !== 'closed') continue;
    if (trade.exitTime === null) {
      if (fromDate !== null) continue;
    } else {
      const exitDay = dayOf(trade.exitTime);
      if (fromDate !== null && exitDay < fromDate) continue;
      if (exitDay > toDate) continue;
    }
    filteredRows.push(buildTradeRow(book, trade, currency, opts.metadata));
  }

  const chronological = [...filteredRows].sort(compareOldestFirst);
  const trades = [...filteredRows].sort(compareNewestFirst);

  // Partial exits on still-open trades are realized cash already; include their realized P&L/fees in the totals so
  // cash and KPI net reconcile. They are not closed trades and do not enter tradeCount/winRate/rows.
  let partialRealizedPnl = 0;
  let partialGrossPnl = 0;
  let partialFees = 0;
  for (const trade of book.trades) {
    if (trade.status === 'closed' || trade.closedQty <= 0) continue;
    partialRealizedPnl += fromMinor(trade.netPnlMinor, currency);
    partialGrossPnl += fromMinor(trade.grossPnlMinor, currency);
    partialFees += fromMinor(trade.feesMinor, currency);
  }
  let realizedPnl = partialRealizedPnl;
  let grossPnl = partialGrossPnl;
  let fees = partialFees;
  let closedNetPnl = 0;
  let winCount = 0;
  let lossCount = 0;
  let winSum = 0;
  let lossAbsSum = 0;
  let winCountForSizing = 0;
  let lossCountForSizing = 0;
  let rSum = 0;
  let rCount = 0;
  let holdingSum = 0;
  let holdingCount = 0;

  for (const row of chronological) {
    realizedPnl += row.netPnl;
    closedNetPnl += row.netPnl;
    grossPnl += row.grossPnl;
    fees += row.fees;
    if (row.netPnl > 0) {
      winCount += 1;
      winCountForSizing += 1;
      winSum += row.netPnl;
    } else if (row.netPnl < 0) {
      lossCount += 1;
      lossCountForSizing += 1;
      lossAbsSum += Math.abs(row.netPnl);
    }
    if (row.rMultiple !== null && Number.isFinite(row.rMultiple)) {
      rSum += row.rMultiple;
      rCount += 1;
    }
    if (row.holdingDays !== null) {
      holdingSum += row.holdingDays;
      holdingCount += 1;
    }
  }

  const tradeCount = filteredRows.length;
  const avgR = rCount > 0 ? rSum / rCount : null;
  const profitFactor =
    tradeCount === 0
      ? null
      : lossCountForSizing > 0
        ? winSum / lossAbsSum
        : winCountForSizing > 0
          ? Infinity
          : null;

  // Drawdown: starting balance plus the filtered closed-trade sequence. Current equity is only comparable to an
  // all-time peak when the timeframe is `all`; a filtered 30D view must not inherit losses from outside its window.
  const startingBalance = fromMinor(book.startingCashMinor, currency);
  let peak = startingBalance;
  let running = startingBalance;
  let maxDrawdownPct = 0;
  for (const row of chronological) {
    running += row.netPnl;
    if (running > peak) peak = running;
    if (peak > 0) {
      const dd = ((peak - running) / peak) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }
  if (fromDate === null && equity < peak && peak > 0) {
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }

  const kpi: JournalKpi = {
    realizedPnl,
    openPnl,
    netPnl: realizedPnl + openPnl,
    equity,
    grossPnl,
    fees,
    tradeCount,
    winCount,
    lossCount,
    winRate: tradeCount > 0 ? (winCount / tradeCount) * 100 : null,
    profitFactor,
    avgWin: winCountForSizing > 0 ? winSum / winCountForSizing : null,
    avgLoss: lossCountForSizing > 0 ? -(lossAbsSum / lossCountForSizing) : null,
    expectancy: tradeCount > 0 ? closedNetPnl / tradeCount : null,
    avgR,
    expectancyR: avgR,
    maxDrawdownPct,
    avgHoldingDays: holdingCount > 0 ? holdingSum / holdingCount : null,
  };

  // Equity curve: starting point plus one point per chronological filtered closed trade.
  const equityCurve: JournalEquityPoint[] = [];
  if (chronological.length > 0) {
    equityCurve.push({ tradeId: null, t: null, cumulativeNet: 0 });
    let cumulative = 0;
    for (const row of chronological) {
      cumulative += row.netPnl;
      equityCurve.push({ tradeId: row.id, t: row.exitTime, cumulativeNet: cumulative });
    }
  }

  // Calendar: group filtered closed trades by WIB exit date, ascending.
  const calendarMap = new Map<number, JournalCalendarDay>();
  for (const row of chronological) {
    if (row.exitTime === null) continue;
    const date = dayOf(row.exitTime);
    let day = calendarMap.get(date);
    if (!day) {
      day = { date, netPnl: 0, tradeCount: 0 };
      calendarMap.set(date, day);
    }
    day.netPnl += row.netPnl;
    day.tradeCount += 1;
  }
  const calendar = [...calendarMap.values()].sort((a, b) => a.date - b.date);

  // Breakdowns (expanded per tag where noted).
  const symbolMap = new Map<string, GroupAccumulator>();
  const sideMap = new Map<string, GroupAccumulator>();
  const exitReasonMap = new Map<string, GroupAccumulator>();
  const setupMap = new Map<string, GroupAccumulator>();
  const mistakeMap = new Map<string, GroupAccumulator>();
  const emotionMap = new Map<string, GroupAccumulator>();
  const weekdayMap = new Map<string, GroupAccumulator>();

  for (const row of chronological) {
    addToGroup(symbolMap, row.code, row.code, row);

    const sideLabel = row.side === 'long' ? 'Long' : 'Short';
    addToGroup(sideMap, row.side, sideLabel, row);

    const reason = exitReasonGroup(row.exitReason);
    addToGroup(exitReasonMap, reason.key, reason.label, row);

    const setupLabel = row.meta.setup?.trim() || 'Unlabelled';
    const setupKey = setupLabel === 'Unlabelled' ? '__unlabelled__' : setupLabel;
    addToGroup(setupMap, setupKey, setupLabel, row);

    // A trade with multiple mistakes/emotions appears in each matching group; trades without tags are omitted.
    for (const mistake of uniqueTrimmedList(row.meta.mistakes)) {
      addToGroup(mistakeMap, mistake, mistake, row);
    }
    for (const emotion of uniqueTrimmedList(row.meta.emotions)) {
      addToGroup(emotionMap, emotion, emotion, row);
    }

    if (row.exitTime !== null) {
      const weekday = weekdayOfDateKey(dayOf(row.exitTime));
      addToGroup(weekdayMap, weekday.key, weekday.label, row);
    }
  }

  return {
    timeframe,
    fromDate,
    toDate,
    kpi,
    trades,
    openPositions,
    equityCurve,
    calendar,
    bySymbol: finalizeGroups(symbolMap),
    bySide: finalizeGroups(sideMap),
    byExitReason: finalizeGroups(exitReasonMap),
    bySetup: finalizeGroups(setupMap),
    byMistake: finalizeGroups(mistakeMap),
    byEmotion: finalizeGroups(emotionMap),
    byWeekday: finalizeGroups(weekdayMap),
  };
}

/**
 * All-time summary of one book for selectors and headers.
 * realizedPnl is all-time closed net; openPnl is current open gross; returnPct is
 * (realizedPnl + openPnl) / starting balance * 100 (0 when starting balance <= 0).
 */
export function buildJournalBookSummary(
  book: TradingBook,
  opts: {
    marks?: Readonly<Record<string, number>>;
    asOfDate: number;
    metadata?: ReadonlyMap<string, TradeMetadata>;
  },
): JournalBookSummary {
  const currency = book.currency;
  const openPositions = buildOpenPositions(book, opts.marks);
  const openPnl = sumUnrealized(openPositions);

  let realizedPnl = 0;
  let tradeCount = 0;
  for (const trade of book.trades) {
    if (trade.status === 'closed') {
      realizedPnl += fromMinor(trade.netPnlMinor, currency);
      tradeCount += 1;
    } else if (trade.closedQty > 0) {
      // Partial exits of an open episode are already realized cash.
      realizedPnl += fromMinor(trade.netPnlMinor, currency);
    }
  }

  const startingBalance = fromMinor(book.startingCashMinor, currency);
  const returnPct =
    startingBalance > 0 ? ((realizedPnl + openPnl) / startingBalance) * 100 : 0;

  return {
    id: book.id,
    name: book.name,
    currency,
    kind: book.kind,
    status: book.status,
    archivedAt: book.archivedAt,
    createdAt: book.createdAt,
    startingBalance,
    tradeCount,
    openCount: book.positions.length,
    realizedPnl,
    openPnl,
    returnPct,
    feeScheduleLabel: book.feeSchedule.label,
    rulebookVersion: book.rulebookVersion,
    board: book.board,
    settlementPolicy: book.settlementPolicy,
  };
}
