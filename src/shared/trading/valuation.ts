// Valuation helpers for the v2 trading engine. Pure: no DOM, no Electron, no SQLite, no wall clock.
import { marketOf } from '../markets';
import { calculateFeeBreakdown, currencyScale, fromMinor, notionalMinor } from './money';
import type { BookSummary, TradingBook } from './types';

/** Starting cash plus all cash entries settled on or before `asOfDate` (yyyymmdd). */
export function settledCashMinor(book: TradingBook, asOfDate: number): number {
  let sum = book.startingCashMinor;
  for (const entry of book.cashEntries) {
    if (entry.settleDate === null || entry.settleDate <= asOfDate) sum += entry.amountMinor;
  }
  return sum;
}

/** Estimated cash reserved by open buy orders. */
export function reservedCashMinor(book: TradingBook): number {
  let sum = 0;
  for (const order of book.orders) {
    if (order.status === 'open' && order.side === 'buy') sum += order.reserveMinor;
  }
  return sum;
}

/**
 * Spendable cash: under IDR cash-t2 only settled cash counts; other books may use their full ledger
 * balance (day-trade/instant). Open buy reserves are always excluded.
 */
export function availableCashMinor(book: TradingBook, asOfDate: number): number {
  const reserved = reservedCashMinor(book);
  if (book.settlementPolicy === 'cash-t2' && book.currency === 'IDR') {
    return settledCashMinor(book, asOfDate) - reserved;
  }
  return book.cashMinor - reserved;
}

/** Shares already committed to open sell orders for `code`. */
export function reservedSellQty(book: TradingBook, code: string): number {
  const upper = code.toUpperCase();
  let sum = 0;
  for (const order of book.orders) {
    if (order.status === 'open' && order.side === 'sell' && order.code === upper) sum += order.qty;
  }
  return sum;
}

/**
 * Shares that may be sold now without shorting: under IDX cash-t2 only settled lots count;
 * otherwise the whole open position (flat => 0). Open sell reservations are always excluded.
 */
export function sellableQty(book: TradingBook, code: string, asOfDate: number): number {
  const upper = code.toUpperCase();
  const pos = book.positions.find(p => p.code === upper);
  if (!pos) return 0;
  const reserved = reservedSellQty(book, upper);
  if (marketOf(upper) === 'IDX' && book.settlementPolicy === 'cash-t2') {
    let settled = 0;
    for (const lot of pos.lots) {
      if (lot.settleDate <= asOfDate) settled += lot.qty;
    }
    return Math.max(0, settled - reserved);
  }
  return Math.max(0, Math.max(0, pos.qty) - reserved);
}

function lookupMark(
  markPrices: ReadonlyMap<string, number> | Record<string, number>,
  code: string,
): number | undefined {
  if (markPrices instanceof Map) {
    const direct = markPrices.get(code);
    if (direct !== undefined) return direct;
    return markPrices.get(code.toUpperCase());
  }
  const rec = markPrices as Record<string, number>;
  const direct = rec[code];
  if (direct !== undefined) return direct;
  return rec[code.toUpperCase()];
}

/** Live equity, P&L, cash settlement view and closed-trade statistics for one book. */
export function accountSummary(
  book: TradingBook,
  markPrices: ReadonlyMap<string, number> | Record<string, number>,
  asOfDate?: number,
): BookSummary {
  const currency = book.currency;
  const scale = 10 ** currencyScale(currency);
  const asOf = asOfDate ?? Number.MAX_SAFE_INTEGER;

  const settledMinor = settledCashMinor(book, asOf);
  const reservedMinor = reservedCashMinor(book);
  const balance = fromMinor(book.cashMinor, currency);
  const settledBalance = fromMinor(settledMinor, currency);
  const unsettledBalance = fromMinor(book.cashMinor - settledMinor, currency);
  const reservedCash = fromMinor(reservedMinor, currency);
  const availableCash = fromMinor(availableCashMinor(book, asOf), currency);

  let unrealizedMajor = 0;
  let marketValueMajor = 0;
  let remainingEntryFeesMinor = 0;
  let estimatedExitFeesMinor = 0;
  for (const pos of book.positions) {
    const rawMark = lookupMark(markPrices, pos.code);
    const mark = rawMark !== undefined && Number.isFinite(rawMark) && rawMark > 0 ? rawMark : pos.avgEntry;
    const dir = pos.side === 'long' ? 1 : -1;
    unrealizedMajor += dir * (mark - pos.avgEntry) * pos.qty;
    // Cash already paid for longs / received for shorts, so equity adds signed market value (long +, short -).
    marketValueMajor += dir * mark * pos.qty;
    remainingEntryFeesMinor += pos.entryFeesMinor;
    const exitSide = pos.side === 'long' ? 'sell' : 'buy';
    const exitNotional = notionalMinor(Math.abs(pos.qty), mark, currency);
    estimatedExitFeesMinor += calculateFeeBreakdown(exitNotional, exitSide, book.feeSchedule).total;
  }

  const unrealizedPnl = unrealizedMajor;
  const unrealizedPnlNet = unrealizedPnl
    - fromMinor(remainingEntryFeesMinor, currency)
    - fromMinor(estimatedExitFeesMinor, currency);
  const equity = fromMinor(book.cashMinor, currency) + marketValueMajor;

  // Walk closed trades in exit-time order for drawdown; a migrated/imported book may store them in any order.
  const closed = book.trades
    .filter(t => t.status === 'closed')
    .sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  let netSumMinor = 0;
  let feesSumMinor = 0;
  let wins = 0;
  let losses = 0;
  let winSumMinor = 0;
  let lossSumMinor = 0;
  let rSum = 0;
  let rCount = 0;
  for (const trade of closed) {
    netSumMinor += trade.netPnlMinor;
    feesSumMinor += trade.feesMinor;
    if (trade.netPnlMinor > 0) {
      wins += 1;
      winSumMinor += trade.netPnlMinor;
    } else if (trade.netPnlMinor < 0) {
      losses += 1;
      lossSumMinor += Math.abs(trade.netPnlMinor);
    }
    if (trade.rMultiple !== null && Number.isFinite(trade.rMultiple)) {
      rSum += trade.rMultiple;
      rCount += 1;
    }
  }

  const startingBalance = fromMinor(book.startingCashMinor, currency);
  const realizedPnl = fromMinor(netSumMinor, currency);
  const totalReturnPct = startingBalance > 0
    ? ((equity - startingBalance) / startingBalance) * 100
    : 0;
  const tradeCount = closed.length;
  const winRate = tradeCount > 0 ? (wins / tradeCount) * 100 : null;
  const profitFactor = losses > 0
    ? fromMinor(winSumMinor, currency) / fromMinor(lossSumMinor, currency)
    : wins > 0 ? Infinity : null;
  const avgWin = wins > 0 ? fromMinor(winSumMinor, currency) / wins : null;
  const avgLoss = losses > 0 ? -(fromMinor(lossSumMinor, currency) / losses) : null;
  const expectancy = tradeCount > 0 ? fromMinor(netSumMinor, currency) / tradeCount : null;
  const expectancyR = rCount > 0 ? rSum / rCount : null;

  let peak = startingBalance;
  let running = startingBalance;
  let maxDrawdownPct = 0;
  for (const trade of closed) {
    running += fromMinor(trade.netPnlMinor, currency);
    if (running > peak) peak = running;
    if (peak > 0) {
      const dd = ((peak - running) / peak) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }
  if (equity < peak && peak > 0) {
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }

  return {
    currency,
    startingBalance,
    balance,
    settledBalance,
    unsettledBalance,
    reservedCash,
    availableCash,
    unrealizedPnl,
    unrealizedPnlNet,
    equity,
    realizedPnl,
    totalReturnPct,
    openCount: book.positions.length,
    pendingCount: book.orders.filter(o => o.status === 'open').length,
    tradeCount,
    winRate,
    profitFactor,
    avgWin,
    avgLoss,
    expectancy,
    expectancyR,
    maxDrawdownPct,
    feesTotal: fromMinor(feesSumMinor, currency),
  };
}
