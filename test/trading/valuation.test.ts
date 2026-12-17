import { describe, expect, it } from 'vitest';
import { closePosition, createBook, placeOrder } from '../../src/shared/trading/engine';
import {
  accountSummary,
  availableCashMinor,
  reservedCashMinor,
  reservedSellQty,
  sellableQty,
  settledCashMinor,
} from '../../src/shared/trading/valuation';
import type { CreateBookInput, FeeSchedule, TradingBook } from '../../src/shared/trading/types';

function makeIds(prefix = 'v'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

function idxBook(overrides: Partial<CreateBookInput> = {}): TradingBook {
  return createBook({
    id: 'val-book',
    name: 'Valuation IDX',
    currency: 'IDR',
    startingCashMinor: 100_000_000,
    settlementPolicy: 'day-trade',
    ...overrides,
  }, { nowMs: 1_000 });
}

const FEE_10_BPS: FeeSchedule = {
  id: 'custom-bps',
  label: '10 bps both sides',
  buyBps: 10,
  sellBps: 10,
  statutory: false,
  effectiveFrom: 20250101,
  source: 'test',
  verifiedAt: 'test',
};

describe('v2 trading valuation', () => {
  it('cash-t2 settled/available/reserved cash and sellable quantity', () => {
    const ids = makeIds('vc');
    let book = createBook({
      id: 'strict',
      name: 'Strict',
      currency: 'IDR',
      startingCashMinor: 100_000_000,
    }, { nowMs: 1 });
    expect(book.settlementPolicy).toBe('cash-t2');

    book = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 2 }).book;
    expect(book.cashMinor).toBe(90_986_500);
    expect(settledCashMinor(book, 20261102)).toBe(90_986_500);
    expect(availableCashMinor(book, 20261102)).toBe(90_986_500);
    expect(sellableQty(book, 'BBCA', 20261102)).toBe(0);
    expect(sellableQty(book, 'BBCA', 20261103)).toBe(0);
    expect(sellableQty(book, 'BBCA', 20261104)).toBe(1_000);
    expect(reservedSellQty(book, 'BBCA')).toBe(0);
    expect(reservedCashMinor(book)).toBe(0);

    // Pending sell reserves shares; pending buy reserves cash.
    const sellOrder = placeOrder(book, {
      code: 'BBCA', side: 'sell', orderType: 'limit', qty: 400, price: 9_300, currentPrice: 9_000,
      barTime: 20261104, tradeDate: 20261104,
    }, { idGen: ids, nowMs: 3 });
    book = sellOrder.book;
    expect(sellOrder.value.order.status).toBe('open');
    expect(reservedSellQty(book, 'BBCA')).toBe(400);
    expect(sellableQty(book, 'BBCA', 20261104)).toBe(600);

    const buyOrder = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 500, price: 8_900, currentPrice: 9_000,
      barTime: 20261104, tradeDate: 20261104,
    }, { idGen: ids, nowMs: 4 });
    book = buyOrder.book;
    expect(buyOrder.value.order.reserveMinor).toBe(4_456_675); // 4,450,000 + 6,675 fee
    expect(reservedCashMinor(book)).toBe(4_456_675);
    expect(settledCashMinor(book, 20261104)).toBe(90_986_500);
    expect(availableCashMinor(book, 20261104)).toBe(86_529_825);

    // Selling after settlement puts proceeds on the ledger but leaves them unsettled until T+2.
    let settled = createBook({
      id: 'strict-2',
      name: 'Strict 2',
      currency: 'IDR',
      startingCashMinor: 100_000_000,
    }, { nowMs: 10 });
    settled = placeOrder(settled, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 11 }).book;
    const sell = placeOrder(settled, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 1_000, price: 9_100, currentPrice: 9_100,
      barTime: 20261104, tradeDate: 20261104,
    }, { idGen: ids, nowMs: 12 });
    settled = sell.book;
    expect(settled.cashMinor).toBe(100_063_750);
    expect(settled.cashEntries[1].settleDate).toBe(20261106);
    expect(settledCashMinor(settled, 20261104)).toBe(90_986_500);
    expect(settledCashMinor(settled, 20261106)).toBe(100_063_750);
    expect(availableCashMinor(settled, 20261104)).toBe(90_986_500);
    expect(availableCashMinor(settled, 20261106)).toBe(100_063_750);

    const pre = accountSummary(settled, {}, 20261104);
    expect(pre.balance).toBe(100_063_750);
    expect(pre.settledBalance).toBe(90_986_500);
    expect(pre.unsettledBalance).toBe(9_077_250);
    expect(pre.reservedCash).toBe(0);
    expect(pre.availableCash).toBe(90_986_500);
    expect(pre.equity).toBe(100_063_750);
    expect(pre.realizedPnl).toBe(63_750); // 100,000 gross - 36,250 fees
    expect(pre.tradeCount).toBe(1);

    const post = accountSummary(settled, {}, 20261106);
    expect(post.settledBalance).toBe(100_063_750);
    expect(post.unsettledBalance).toBe(0);
    expect(post.availableCash).toBe(100_063_750);
  });

  it('accountSummary: equity, unrealized net, win rate, profit factor, expectancy, drawdown and fees', () => {
    const ids = makeIds('vs');
    let book = idxBook({ feeSchedule: FEE_10_BPS });

    // Trade 1: win. 1000 @ 9000 with SL 8800 -> risk 200,000; exit 9300.
    book = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_600,
    }, { idGen: ids, nowMs: 1 }).book;
    expect(book.cashMinor).toBe(90_991_000);
    book = closePosition(book, { code: 'BBCA', price: 9_300, barTime: 20261103 }, { idGen: ids, nowMs: 2 }).book;
    expect(book.cashMinor).toBe(100_281_700);
    const trade1 = book.trades[0];
    expect(trade1.netPnlMinor).toBe(281_700);
    expect(trade1.rMultiple).toBeCloseTo(1.4085, 9);

    // Trade 2: loss. 500 @ 9200 with SL 9000 -> risk 100,000; exit 9100.
    book = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 500, price: 9_200, currentPrice: 9_200,
      barTime: 20261104, sl: 9_000, tp: 9_500,
    }, { idGen: ids, nowMs: 3 }).book;
    expect(book.cashMinor).toBe(95_677_100);
    book = closePosition(book, { code: 'BBCA', price: 9_100, barTime: 20261105 }, { idGen: ids, nowMs: 4 }).book;
    expect(book.cashMinor).toBe(100_222_550);
    const trade2 = book.trades[1];
    expect(trade2.netPnlMinor).toBe(-59_150);
    expect(trade2.rMultiple).toBeCloseTo(-0.5915, 9);

    // Open position TLKM: 1000 @ 4000, entry fee 4,000.
    book = placeOrder(book, {
      code: 'TLKM', side: 'buy', orderType: 'market', qty: 1_000, price: 4_000, currentPrice: 4_000,
      barTime: 20261106,
    }, { idGen: ids, nowMs: 5 }).book;
    expect(book.cashMinor).toBe(96_218_550);
    expect(book.positions).toHaveLength(1);

    // Pending buy limit reserves cash without moving the ledger.
    const pending = placeOrder(book, {
      code: 'TLKM', side: 'buy', orderType: 'limit', qty: 500, price: 3_900, currentPrice: 4_100,
      barTime: 20261106,
    }, { idGen: ids, nowMs: 6 });
    book = pending.book;
    expect(pending.value.order.reserveMinor).toBe(1_951_950); // 1,950,000 + 1,950 fee
    expect(book.cashMinor).toBe(96_218_550);

    const sum = accountSummary(book, new Map<string, number>([['TLKM', 4_200]]), 20261106);
    expect(sum.currency).toBe('IDR');
    expect(sum.startingBalance).toBe(100_000_000);
    expect(sum.balance).toBe(96_218_550);
    expect(sum.settledBalance).toBe(96_218_550);
    expect(sum.unsettledBalance).toBe(0);
    expect(sum.reservedCash).toBe(1_951_950);
    expect(sum.availableCash).toBe(94_266_600);
    expect(sum.unrealizedPnl).toBe(200_000);
    expect(sum.unrealizedPnlNet).toBe(191_800); // 200,000 - 4,000 entry - 4,200 exit estimate
    // Cash 96,218,550 + market value of the open long (1,000 x 4,200 = 4,200,000).
    expect(sum.equity).toBe(100_418_550);
    expect(sum.realizedPnl).toBe(222_550);
    expect(sum.totalReturnPct).toBeCloseTo((418_550 / 100_000_000) * 100, 9);
    expect(sum.openCount).toBe(1);
    expect(sum.pendingCount).toBe(1);
    expect(sum.tradeCount).toBe(2);
    expect(sum.winRate).toBe(50);
    expect(sum.profitFactor).toBeCloseTo(281_700 / 59_150, 9);
    expect(sum.avgWin).toBe(281_700);
    expect(sum.avgLoss).toBe(-59_150);
    expect(sum.expectancy).toBe(111_275);
    expect(sum.expectancyR).toBeCloseTo(0.4085, 9);
    expect(sum.feesTotal).toBe(27_450); // closed trades only: 18,300 + 9,150
    // Peak after trade 1 is 100,281,700; trade 2 troughs at 100,222,550; current equity (100,418,550) is above that peak.
    const expectedDd = ((100_281_700 - 100_222_550) / 100_281_700) * 100;
    expect(sum.maxDrawdownPct).toBeCloseTo(expectedDd, 9);

    // Record marks are accepted too, and a missing mark defaults to avgEntry.
    const recordSum = accountSummary(book, { TLKM: 4_200 }, 20261106);
    expect(recordSum.equity).toBe(sum.equity);
    expect(recordSum.unrealizedPnl).toBe(sum.unrealizedPnl);

    const noMark = accountSummary(book, {}, 20261106);
    expect(noMark.unrealizedPnl).toBe(0);
    expect(noMark.unrealizedPnlNet).toBe(-8_000); // -4,000 entry - 4,000 estimated exit at avgEntry
    expect(noMark.equity).toBe(100_218_550); // cash 96,218,550 + position at avgEntry (4,000,000)
  });
});
