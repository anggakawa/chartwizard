import { describe, expect, it } from 'vitest';
import {
  TradingError,
  archiveBook,
  cancelOrder,
  closePosition,
  createBook,
  evaluateBars,
  isBarAfter,
  modifyOrder,
  placeOrder,
  updateBrackets,
  validateBrackets,
  validatePendingPrice,
} from '../../src/shared/trading/engine';
import { idxSettlementDate } from '../../src/shared/trading/calendar';
import { reservedCashMinor, sellableQty } from '../../src/shared/trading/valuation';
import type { CreateBookInput, FeeSchedule, OhlcBar, TradingBook } from '../../src/shared/trading/types';

function makeIds(prefix = 'id'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

function idxBook(overrides: Partial<CreateBookInput> = {}): TradingBook {
  return createBook({
    id: 'book-1',
    name: 'Test IDX',
    currency: 'IDR',
    startingCashMinor: 100_000_000,
    settlementPolicy: 'day-trade',
    ...overrides,
  }, { nowMs: 1_000 });
}

function expectTradingError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(TradingError);
    expect((err as TradingError).code).toBe(code);
    return;
  }
  throw new Error(`Expected TradingError ${code}`);
}

describe('v2 trading engine', () => {
  it('createBook defaults, archive idempotency, and market buy accounting', () => {
    const ids = makeIds('t1');
    const idr = createBook({
      id: 'b-idr',
      name: 'IDR paper',
      currency: 'IDR',
      startingCashMinor: 100_000_000,
    }, { nowMs: 1234 });
    expect(idr.kind).toBe('paper');
    expect(idr.status).toBe('active');
    expect(idr.version).toBe(0);
    expect(idr.allowShort).toBe(false);
    expect(idr.settlementPolicy).toBe('cash-t2');
    expect(idr.feeSchedule.id).toBe('idx-online-standard');
    expect(idr.rulebookVersion).toBe('idx-2026-12-17');
    expect(idr.board).toBe('main');
    expect(idr.createdAt).toBe(1234);
    expect(idr.updatedAt).toBe(1234);
    expect(idr.archivedAt).toBeNull();
    expect(idr.cashMinor).toBe(100_000_000);
    expect(idr.positions).toEqual([]);
    expect(idr.orders).toEqual([]);
    expect(idr.trades).toEqual([]);
    expect(idr.fills).toEqual([]);
    expect(idr.cashEntries).toEqual([]);

    const usd = createBook({
      id: 'b-usd',
      name: 'USD paper',
      currency: 'USD',
      startingCashMinor: 1_000_000,
    });
    expect(usd.allowShort).toBe(true);
    expect(usd.settlementPolicy).toBe('instant');
    expect(usd.feeSchedule.id).toBe('none');
    expect(usd.createdAt).toBe(0);

    const fromBalance = createBook({
      id: 'b-usd-2',
      name: 'USD from balance',
      currency: 'USD',
      startingCashMinor: undefined as unknown as number,
      startingBalance: 10_000,
    });
    expect(fromBalance.startingCashMinor).toBe(1_000_000);
    expect(fromBalance.cashMinor).toBe(1_000_000);

    const archived = archiveBook(idr, 2000);
    expect(archived.status).toBe('archived');
    expect(archived.archivedAt).toBe(2000);
    expect(archived.updatedAt).toBe(2000);
    expect(archived.version).toBe(1);
    expect(archiveBook(archived, 3000)).toBe(archived);
    expectTradingError(() => placeOrder(archived, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261102,
    }, { idGen: ids }), 'BOOK_ARCHIVED');

    const book = idxBook();
    const res = placeOrder(book, {
      code: 'BBCA',
      side: 'buy',
      orderType: 'market',
      qty: 1_000,
      price: 9_000,
      currentPrice: 9_000,
      barTime: 20261102,
    }, { idGen: ids, nowMs: 5_000 });

    expect(res.book.version).toBe(1);
    expect(res.book.updatedAt).toBe(5_000);
    expect(res.book.cashMinor).toBe(90_986_500);
    expect(res.value.order.status).toBe('filled');
    expect(res.value.order.filledQty).toBe(1_000);
    expect(res.value.order.avgFillPrice).toBe(9_000);
    expect(res.value.order.filledAt).toBe(20261102);
    expect(res.book.orders).toEqual([res.value.order]);

    expect(res.book.positions).toHaveLength(1);
    const pos = res.book.positions[0];
    expect(pos.code).toBe('BBCA');
    expect(pos.side).toBe('long');
    expect(pos.qty).toBe(1_000);
    expect(pos.avgEntry).toBe(9_000);
    expect(pos.costMinor).toBe(9_000_000);
    expect(pos.entryFeesMinor).toBe(13_500);
    expect(pos.lots).toEqual([
      { qty: 1_000, price: 9_000, acquiredDate: 20261102, settleDate: idxSettlementDate(20261102) },
    ]);

    expect(res.book.trades).toHaveLength(1);
    const trade = res.book.trades[0];
    expect(trade.status).toBe('open');
    expect(trade.qty).toBe(1_000);
    expect(trade.closedQty).toBe(0);
    expect(trade.avgEntry).toBe(9_000);
    expect(trade.entryNotionalMinor).toBe(9_000_000);
    expect(trade.entryFeesMinor).toBe(13_500);
    expect(trade.netPnlMinor).toBe(0);
    expect(pos.tradeId).toBe(trade.id);

    expect(res.fills).toHaveLength(1);
    const fill = res.fills[0];
    expect(fill.kind).toBe('entry');
    expect(fill.notionalMinor).toBe(9_000_000);
    expect(fill.feesMinor).toBe(13_500);
    expect(fill.fees.total).toBe(13_500);
    expect(fill.tradeId).toBe(trade.id);
    expect(fill.orderId).toBe(res.value.order.id);
    expect(fill.barTime).toBe(20261102);
    expect(res.book.fills).toEqual([fill]);

    expect(res.book.cashEntries).toHaveLength(1);
    const cash = res.book.cashEntries[0];
    expect(cash.kind).toBe('trade-buy');
    expect(cash.amountMinor).toBe(-9_013_500);
    expect(cash.settleDate).toBeNull();
    expect(cash.tradeDate).toBe(20261102);
    expect(cash.fillId).toBe(fill.id);
    expect(cash.tradeId).toBe(trade.id);

    const types = res.events.map(e => e.type);
    expect(types).toEqual(['order.placed', 'order.filled', 'fill', 'cash.entry', 'position.opened', 'trade.opened']);
  });

  it('cash-t2 strict settlement rejects same-day sells while day-trade allows partial close', () => {
    const ids = makeIds('t2');
    let strict = createBook({
      id: 'b-strict',
      name: 'Strict IDX',
      currency: 'IDR',
      startingCashMinor: 100_000_000,
    }, { nowMs: 10 });

    const buy = placeOrder(strict, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 11 });
    strict = buy.book;
    expect(strict.positions[0].lots[0].settleDate).toBe(20261104);
    expect(idxSettlementDate(20261102)).toBe(20261104);
    expect(sellableQty(strict, 'BBCA', 20261102)).toBe(0);
    expect(sellableQty(strict, 'BBCA', 20261103)).toBe(0);
    expect(sellableQty(strict, 'BBCA', 20261104)).toBe(1_000);

    // Same-day sell rejected (both order placement and manual close).
    expectTradingError(() => placeOrder(strict, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 1_000, price: 9_100, currentPrice: 9_100, barTime: 20261102,
    }, { idGen: ids, nowMs: 12 }), 'INSUFFICIENT_POSITION');
    expectTradingError(() => closePosition(strict, {
      code: 'BBCA', price: 9_100, barTime: 20261102,
    }, { idGen: ids, nowMs: 12 }), 'INSUFFICIENT_POSITION');

    // Day-trade book allows a same-day partial close.
    let day = idxBook();
    day = placeOrder(day, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 20 }).book;
    const partial = closePosition(day, {
      code: 'BBCA', qty: 400, price: 9_100, barTime: 20261102,
    }, { idGen: ids, nowMs: 21 });
    day = partial.book;
    expect(day.positions).toHaveLength(1);
    expect(day.positions[0].qty).toBe(600);
    expect(day.positions[0].costMinor).toBe(5_400_000);
    expect(day.positions[0].entryFeesMinor).toBe(8_100);
    expect(day.positions[0].lots).toEqual([
      { qty: 600, price: 9_000, acquiredDate: 20261102, settleDate: 20261104 },
    ]);
    expect(day.trades[0].status).toBe('open');
    expect(day.trades[0].closedQty).toBe(400);
    expect(partial.fills[0].kind).toBe('exit-manual');
    const sellEntry = day.cashEntries[1];
    expect(sellEntry.kind).toBe('trade-sell');
    expect(sellEntry.amountMinor).toBe(3_630_900); // 3,640,000 notional - 9,100 fee
    expect(sellEntry.settleDate).toBeNull(); // day-trade policy: instant proceeds
    expect(day.cashMinor).toBe(90_986_500 + 3_630_900);

    // After T+2 settlement, selling on the strict book is allowed and proceeds settle T+2.
    const sell = placeOrder(strict, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 1_000, price: 9_100, currentPrice: 9_100,
      barTime: 20261104, tradeDate: 20261104,
    }, { idGen: ids, nowMs: 30 });
    strict = sell.book;
    expect(strict.positions).toEqual([]);
    expect(strict.trades[0].status).toBe('closed');
    expect(strict.cashMinor).toBe(100_063_750);
    const sellCash = strict.cashEntries[1];
    expect(sellCash.amountMinor).toBe(9_077_250);
    expect(sellCash.settleDate).toBe(idxSettlementDate(20261104));
    expect(idxSettlementDate(20261104)).toBe(20261106);
    expect(sell.fills[0].feesMinor).toBe(22_750);
  });

  it('scale-in, partial close and full close reconcile one trade episode and cash', () => {
    const ids = makeIds('t3');
    let book = idxBook();
    // Open: 10 lots @ 9000 with SL 8800 -> initial risk 200,000 minor.
    book = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_600,
    }, { idGen: ids, nowMs: 100 }).book;
    const tradeId = book.trades[0].id;
    expect(book.positions[0].initialStop).toBe(8_800);
    expect(book.positions[0].initialRiskMinor).toBe(200_000);

    // Scale in: 5 lots @ 9300 -> weighted average 9100.
    const add = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 500, price: 9_300, currentPrice: 9_300, barTime: 20261103,
    }, { idGen: ids, nowMs: 101 });
    book = add.book;
    expect(book.positions[0].qty).toBe(1_500);
    expect(book.positions[0].avgEntry).toBe(9_100);
    expect(book.positions[0].costMinor).toBe(13_650_000);
    expect(book.positions[0].entryFeesMinor).toBe(20_475);
    expect(book.positions[0].lots).toHaveLength(2);
    expect(book.positions[0].initialStop).toBe(8_800);
    expect(book.positions[0].initialRiskMinor).toBe(200_000);
    expect(book.trades).toHaveLength(1);
    expect(book.trades[0].id).toBe(tradeId);
    expect(book.trades[0].qty).toBe(1_500);
    expect(book.trades[0].avgEntry).toBe(9_100);
    expect(book.trades[0].entryNotionalMinor).toBe(13_650_000);
    expect(book.trades[0].entryFeesMinor).toBe(20_475);
    expect(add.fills[0].feesMinor).toBe(6_975);
    expect(book.cashMinor).toBe(100_000_000 - 9_013_500 - 4_656_975);

    // Partial close: 500 @ 9500.
    const partial = closePosition(book, {
      code: 'BBCA', qty: 500, price: 9_500, barTime: 20261103,
    }, { idGen: ids, nowMs: 102 });
    book = partial.book;
    expect(book.trades).toHaveLength(1);
    let trade = book.trades[0];
    expect(trade.status).toBe('open');
    expect(trade.closedQty).toBe(500);
    expect(trade.qty).toBe(1_500);
    expect(trade.grossPnlMinor).toBe(200_000);
    expect(trade.exitFeesMinor).toBe(11_875);
    expect(trade.feesMinor).toBe(18_700); // 6,825 allocated entry + 11,875 exit
    expect(trade.netPnlMinor).toBe(181_300);
    expect(trade.avgExit).toBe(9_500);
    expect(trade.exitReason).toBeNull();
    expect(trade.exitTime).toBe(20261103);
    expect(trade.returnPct).toBeCloseTo((181_300 / (9_100 * 500)) * 100, 9);
    expect(trade.rMultiple).toBeCloseTo(181_300 / 200_000, 9);
    expect(trade.initialStop).toBe(8_800);
    expect(trade.initialRiskMinor).toBe(200_000);

    expect(book.positions[0].qty).toBe(1_000);
    expect(book.positions[0].costMinor).toBe(9_100_000);
    expect(book.positions[0].entryFeesMinor).toBe(13_650);
    expect(book.positions[0].avgEntry).toBe(9_100);
    expect(book.positions[0].lots).toEqual([
      { qty: 500, price: 9_000, acquiredDate: 20261102, settleDate: 20261104 },
      { qty: 500, price: 9_300, acquiredDate: 20261103, settleDate: 20261105 },
    ]);
    expect(partial.fills[0].feesMinor).toBe(11_875);

    // Full close remaining 1000 @ 9800.
    const full = closePosition(book, {
      code: 'BBCA', price: 9_800, barTime: 20261104,
    }, { idGen: ids, nowMs: 103 });
    book = full.book;
    expect(book.positions).toEqual([]);
    expect(book.trades).toHaveLength(1);
    trade = book.trades[0];
    expect(trade.status).toBe('closed');
    expect(trade.closedQty).toBe(1_500);
    expect(trade.exitReason).toBe('manual');
    expect(trade.exitTime).toBe(20261104);
    expect(trade.grossPnlMinor).toBe(900_000);
    expect(trade.exitFeesMinor).toBe(36_375);
    expect(trade.feesMinor).toBe(56_850);
    expect(trade.netPnlMinor).toBe(843_150);
    expect(trade.avgExit).toBe(9_700);
    expect(trade.returnPct).toBeCloseTo((843_150 / (9_100 * 1_500)) * 100, 9);
    expect(trade.rMultiple).toBeCloseTo(843_150 / 200_000, 9);

    // Cash ledger reconciliation.
    const entrySum = book.cashEntries.reduce((s, e) => s + e.amountMinor, 0);
    expect(entrySum).toBe(843_150);
    expect(book.cashMinor).toBe(book.startingCashMinor + entrySum);
    expect(book.cashMinor).toBe(100_843_150);
  });

  it('rejects oversell on long-only IDX and flips from long to short on USD books', () => {
    const ids = makeIds('t4');
    const idr = idxBook();
    expectTradingError(() => placeOrder(idr, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 100, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids }), 'INSUFFICIENT_POSITION');

    const usd = createBook({
      id: 'b-usd',
      name: 'USD',
      currency: 'USD',
      startingCashMinor: 1_000_000,
    }, { nowMs: 1 });
    const buy = placeOrder(usd, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261102,
    }, { idGen: ids, nowMs: 2 });
    expect(buy.book.cashMinor).toBe(900_000);
    expect(buy.book.positions[0].lots[0].settleDate).toBe(20261102);

    const flip = placeOrder(buy.book, {
      code: 'AAPL.US', side: 'sell', orderType: 'market', qty: 25, price: 110, currentPrice: 110, barTime: 20261103,
    }, { idGen: ids, nowMs: 3 });
    const book = flip.book;
    expect(book.cashMinor).toBe(1_175_000);
    // A flip is audited as two linked fills: the close for the old trade and the entry for the new short trade.
    expect(flip.fills).toHaveLength(2);
    expect(flip.fills[0]).toMatchObject({ kind: 'exit-reverse', qty: 10, notionalMinor: 110_000 });
    expect(flip.fills[1]).toMatchObject({ kind: 'entry', qty: 15, notionalMinor: 165_000 });

    expect(book.positions).toHaveLength(1);
    const short = book.positions[0];
    expect(short.side).toBe('short');
    expect(short.qty).toBe(15);
    expect(short.avgEntry).toBe(110);

    expect(book.trades).toHaveLength(2);
    const closed = book.trades[0];
    expect(closed.status).toBe('closed');
    expect(closed.side).toBe('long');
    expect(closed.closedQty).toBe(10);
    expect(closed.grossPnlMinor).toBe(10_000); // $100 * 100 cents
    expect(closed.netPnlMinor).toBe(10_000);
    expect(closed.avgExit).toBe(110);
    expect(closed.exitReason).toBe('reverse');
    expect(closed.returnPct).toBeCloseTo(10, 9);
    expect(closed.rMultiple).toBeNull();

    const openedShort = book.trades[1];
    expect(openedShort.status).toBe('open');
    expect(openedShort.side).toBe('short');
    expect(openedShort.qty).toBe(15);
    expect(openedShort.avgEntry).toBe(110);
    expect(openedShort.entryNotionalMinor).toBe(165_000);
    expect(short.tradeId).toBe(openedShort.id);
    expect(book.trades[0].id).not.toBe(openedShort.id);
    expect(flip.fills[0].tradeId).toBe(closed.id);
    expect(flip.fills[1].tradeId).toBe(openedShort.id);
    // Cash entries reconcile to the same cash balance and link to their own fill/trade.
    const entriesTotal = book.cashEntries.reduce((sum, entry) => sum + entry.amountMinor, 0);
    expect(book.startingCashMinor + entriesTotal).toBe(book.cashMinor);
    const flipFillIds = new Set(flip.fills.map(fill => fill.id));
    expect(book.cashEntries
      .filter(entry => entry.fillId !== null && flipFillIds.has(entry.fillId))
      .map(entry => [entry.fillId, entry.tradeId])).toEqual([
      [flip.fills[0].id, closed.id],
      [flip.fills[1].id, openedShort.id],
    ]);
  });

  it('pending limit/stop acceptance, modify, cancel, next-bar fill, gap fill and bracket attachment', () => {
    const ids = makeIds('t5');
    let book = idxBook();

    // Accept a buy limit with brackets.
    const placed = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 1_000, price: 8_900, currentPrice: 9_000,
      barTime: 20261102, sl: 8_700, tp: 9_400,
    }, { idGen: ids, nowMs: 100 });
    book = placed.book;
    expect(book.positions).toEqual([]);
    expect(placed.fills).toEqual([]);
    expect(placed.value.order.status).toBe('open');
    expect(placed.value.order.reserveMinor).toBe(8_913_350); // 8,900,000 + 13,350
    expect(placed.value.order.feeSchedule.id).toBe('idx-online-standard');
    expect(placed.value.order.lastEvalBarTime).toBe(20261102);
    expect(reservedCashMinor(book)).toBe(8_913_350);
    expect(placed.events.map(e => e.type)).toEqual(['order.placed']);

    // Modify price/qty/brackets with a seenAt minute key.
    const modified = modifyOrder(book, {
      id: placed.value.order.id,
      price: 8_850,
      qty: 500,
      sl: 8_600,
      tp: 9_300,
      seenAt: 202611020930,
    }, 9_000, { idGen: ids, nowMs: 101 });
    book = modified.book;
    const modOrder = modified.value.order;
    expect(modOrder.price).toBe(8_850);
    expect(modOrder.qty).toBe(500);
    expect(modOrder.sl).toBe(8_600);
    expect(modOrder.tp).toBe(9_300);
    expect(modOrder.reserveMinor).toBe(4_431_638); // 4,425,000 + round(6,637.5)
    expect(modOrder.lastEvalBarTime).toBe(202611020930);
    expect(modOrder.feeSchedule.id).toBe('idx-online-standard');
    expect(modified.events.map(e => e.type)).toEqual(['order.modified']);

    // Place and cancel a second pending order.
    const second = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 200, price: 8_800, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 102 });
    expect(reservedCashMinor(second.book)).toBe(4_431_638 + 1_762_640);
    const cancelled = cancelOrder(second.book, second.value.order.id, { nowMs: 103 });
    book = cancelled.book;
    expect(cancelled.value.order.status).toBe('cancelled');
    expect(cancelled.value.order.updatedAtMs).toBe(103);
    expect(cancelled.value.order.closedAtMs).toBe(103);
    expect(cancelled.events.map(e => e.type)).toEqual(['order.cancelled']);
    expect(reservedCashMinor(book)).toBe(4_431_638);
    expectTradingError(() => cancelOrder(book, second.value.order.id, { idGen: ids }), 'ORDER_NOT_OPEN');
    expectTradingError(() => cancelOrder(book, 'missing', { idGen: ids }), 'ORDER_NOT_FOUND');
    expectTradingError(() => modifyOrder(book, { id: second.value.order.id, price: 8_850 }), 'ORDER_NOT_OPEN');

    // Modify without currentPrice skips the pending relation check, still validates brackets vs order price.
    expectTradingError(() => modifyOrder(book, { id: modOrder.id, sl: 8_900 }), 'INVALID_BRACKETS');

    // Fill the original limit on the next bar (intrabar touch at order.price).
    const nextBar: OhlcBar = { t: 20261103, o: 9_050, h: 9_100, l: 8_800, c: 9_080 };
    const evaluated = evaluateBars(book, 'BBCA', [nextBar], { idGen: ids, nowMs: 110 });
    const afterFill = evaluated.book;
    expect(afterFill.orders.find(o => o.id === modOrder.id)?.status).toBe('filled');
    expect(afterFill.orders.find(o => o.id === modOrder.id)?.avgFillPrice).toBe(8_850);
    expect(afterFill.orders.find(o => o.id === modOrder.id)?.filledAt).toBe(20261103);
    expect(evaluated.fills).toHaveLength(1);
    expect(evaluated.fills[0].price).toBe(8_850);
    expect(evaluated.fills[0].qty).toBe(500);
    expect(evaluated.fills[0].notionalMinor).toBe(4_425_000);
    expect(evaluated.fills[0].feesMinor).toBe(6_638);
    expect(evaluated.fills[0].kind).toBe('entry');
    expect(evaluated.events[0].type).toBe('order.filled');
    expect(evaluated.events.map(e => e.type)).toContain('position.opened');
    expect(evaluated.events.map(e => e.type)).toContain('trade.opened');
    const pos = afterFill.positions[0];
    expect(pos.qty).toBe(500);
    expect(pos.avgEntry).toBe(8_850);
    expect(pos.sl).toBe(8_600);
    expect(pos.tp).toBe(9_300);
    expect(pos.initialStop).toBe(8_600);
    expect(pos.initialRiskMinor).toBe(125_000); // (8,850 - 8,600) * 500
    expect(afterFill.lastCloses.BBCA).toBe(9_080);
    expect(afterFill.cashMinor).toBe(100_000_000 - 4_431_638);

    // Gap down through a buy limit: fills at the open; invalid attached SL is dropped, not the fill.
    let gapBook = idxBook();
    gapBook = placeOrder(gapBook, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 200, price: 9_000, currentPrice: 9_100,
      barTime: 20261102, sl: 8_950, tp: 9_500,
    }, { idGen: ids, nowMs: 200 }).book;
    const gapEval = evaluateBars(gapBook, 'BBCA', [
      { t: 20261103, o: 8_900, h: 8_980, l: 8_850, c: 8_930 },
    ], { idGen: ids, nowMs: 201 });
    expect(gapEval.fills).toHaveLength(1);
    expect(gapEval.fills[0].price).toBe(8_900);
    expect(gapEval.book.positions[0].avgEntry).toBe(8_900);
    expect(gapEval.book.positions[0].sl).toBeNull();
    expect(gapEval.book.positions[0].tp).toBeNull();
    expect(gapEval.book.positions[0].initialStop).toBeNull();
    expect(gapEval.book.positions[0].initialRiskMinor).toBeNull();

    // Buy stop fills at the stop price when touched intrabar.
    let stopBook = idxBook();
    stopBook = placeOrder(stopBook, {
      code: 'BBCA', side: 'buy', orderType: 'stop', qty: 200, price: 9_200, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 300 }).book;
    const stopEval = evaluateBars(stopBook, 'BBCA', [
      { t: 20261103, o: 9_100, h: 9_250, l: 9_080, c: 9_200 },
    ], { idGen: ids, nowMs: 301 });
    expect(stopEval.fills).toHaveLength(1);
    expect(stopEval.fills[0].price).toBe(9_200);
    expect(stopEval.book.positions[0].avgEntry).toBe(9_200);

    // Bracket update helper on a position.
    const updated = updateBrackets(afterFill, { code: 'BBCA', sl: 8_650, tp: null, seenAt: 202611030955 }, 8_900, { nowMs: 111 });
    expect(updated.book.positions[0].sl).toBe(8_650);
    expect(updated.book.positions[0].tp).toBeNull();
    expect(updated.book.positions[0].initialStop).toBe(8_600);
    expect(updated.book.positions[0].initialRiskMinor).toBe(125_000);
    expect(updated.book.positions[0].lastEvalBarTime).toBe(202611030955);
    expect(updated.events.map(e => e.type)).toEqual(['brackets.updated']);
    expectTradingError(() => updateBrackets(afterFill, { code: 'NOPE', sl: null, tp: null }), 'NO_POSITION');
  });

  it('evaluateBars: SL/TP tie, gap-through, no pre-entry trigger, live seenAt quote and idempotency', () => {
    const ids = makeIds('t6');

    // SL wins ties when both SL and TP are touched in the same bar.
    let tieBook = idxBook();
    tieBook = placeOrder(tieBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_500,
    }, { idGen: ids, nowMs: 1 }).book;
    const tieEval = evaluateBars(tieBook, 'BBCA', [
      { t: 20261103, o: 9_000, h: 9_600, l: 8_700, c: 9_100 },
    ], { idGen: ids, nowMs: 2 });
    expect(tieEval.fills).toHaveLength(1);
    expect(tieEval.fills[0].kind).toBe('exit-sl');
    expect(tieEval.fills[0].price).toBe(8_800);
    expect(tieEval.book.positions).toEqual([]);
    expect(tieEval.book.trades[0].status).toBe('closed');
    expect(tieEval.book.trades[0].exitReason).toBe('sl');
    expect(tieEval.book.trades[0].exitTime).toBe(20261103);
    expect(tieEval.events.map(e => e.type)).toEqual([
      'fill', 'cash.entry', 'position.closed', 'trade.closed',
    ]);

    // Gap through SL fills at the bar open, not the SL level.
    let gapBook = idxBook();
    gapBook = placeOrder(gapBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_500,
    }, { idGen: ids, nowMs: 3 }).book;
    const gapEval = evaluateBars(gapBook, 'BBCA', [
      { t: 20261103, o: 8_500, h: 8_600, l: 8_400, c: 8_550 },
    ], { idGen: ids, nowMs: 4 });
    expect(gapEval.fills[0].price).toBe(8_500);
    expect(gapEval.fills[0].kind).toBe('exit-sl');
    expect(gapEval.book.trades[0].grossPnlMinor).toBe(-500_000);

    // Gap through TP fills at the open as a take-profit exit.
    let gapTpBook = idxBook();
    gapTpBook = placeOrder(gapTpBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_500,
    }, { idGen: ids, nowMs: 5 }).book;
    const gapTpEval = evaluateBars(gapTpBook, 'BBCA', [
      { t: 20261103, o: 9_800, h: 9_900, l: 9_700, c: 9_850 },
    ], { idGen: ids, nowMs: 6 });
    expect(gapTpEval.fills[0].price).toBe(9_800);
    expect(gapTpEval.fills[0].kind).toBe('exit-tp');
    expect(gapTpEval.book.trades[0].exitReason).toBe('tp');

    // No pre-entry trigger: a limit buy fills on a bar whose low is far below its SL; SL must wait for a later bar.
    let preBook = idxBook();
    const preOrder = placeOrder(preBook, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 1_000, price: 9_000, currentPrice: 9_100,
      barTime: 20261102, sl: 8_800, tp: 9_600,
    }, { idGen: ids, nowMs: 7 });
    preBook = preOrder.book;
    const entryBar = evaluateBars(preBook, 'BBCA', [
      { t: 20261103, o: 9_050, h: 9_100, l: 8_500, c: 8_950 },
    ], { idGen: ids, nowMs: 8 });
    expect(entryBar.fills).toHaveLength(1);
    expect(entryBar.fills[0].kind).toBe('entry');
    expect(entryBar.book.positions).toHaveLength(1);
    expect(entryBar.book.positions[0].sl).toBe(8_800);
    expect(entryBar.book.positions[0].lastEvalBarTime).toBe(20261103);
    expect(entryBar.book.trades[0].status).toBe('open');

    const stopBar = evaluateBars(entryBar.book, 'BBCA', [
      { t: 20261104, o: 8_950, h: 9_000, l: 8_700, c: 8_750 },
    ], { idGen: ids, nowMs: 9 });
    expect(stopBar.fills).toHaveLength(1);
    expect(stopBar.fills[0].kind).toBe('exit-sl');
    expect(stopBar.fills[0].price).toBe(8_800);
    expect(stopBar.book.positions).toEqual([]);

    // seenAt live quote: same-day bar alone is not after the day-key position; seenAt same-day minute evaluates close.
    let liveBook = idxBook();
    liveBook = placeOrder(liveBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_500,
    }, { idGen: ids, nowMs: 10 }).book;
    const sameDayBars: OhlcBar[] = [{ t: 20261102, o: 9_000, h: 9_050, l: 8_900, c: 8_750 }];
    const noLive = evaluateBars(liveBook, 'BBCA', sameDayBars, { idGen: ids, nowMs: 11 });
    expect(noLive.fills).toEqual([]);
    expect(noLive.book.positions).toHaveLength(1);
    expect(noLive.book.lastCloses.BBCA).toBe(8_750);

    const withLive = evaluateBars(liveBook, 'BBCA', sameDayBars, {
      seenAt: 202611021030, idGen: ids, nowMs: 12,
    });
    expect(withLive.fills).toHaveLength(1);
    expect(withLive.fills[0].price).toBe(8_750);
    expect(withLive.fills[0].kind).toBe('exit-sl');
    expect(withLive.book.positions).toEqual([]);
    const liveAgain = evaluateBars(withLive.book, 'BBCA', sameDayBars, {
      seenAt: 202611021030, idGen: ids, nowMs: 13,
    });
    expect(liveAgain.book).toBe(withLive.book);
    expect(liveAgain.events).toEqual([]);

    // Idempotency: a settled bar that does not trigger updates tracking once; replaying it is a no-op.
    let idleBook = idxBook();
    idleBook = placeOrder(idleBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000,
      barTime: 20261102, sl: 8_800, tp: 9_500,
    }, { idGen: ids, nowMs: 20 }).book;
    const idleBars: OhlcBar[] = [{ t: 20261103, o: 9_000, h: 9_100, l: 8_950, c: 9_050 }];
    const first = evaluateBars(idleBook, 'BBCA', idleBars, { settledBefore: 20261104, idGen: ids, nowMs: 21 });
    expect(first.events).toEqual([]);
    expect(first.book).not.toBe(idleBook);
    expect(first.book.positions[0].lastEvalBarTime).toBe(20261103);
    expect(first.book.lastCloses.BBCA).toBe(9_050);
    const idleTrade = first.book.trades[0];
    expect(idleTrade.lowestPrice).toBe(8_950);
    expect(idleTrade.highestPrice).toBe(9_100);
    expect(idleTrade.maeMinor).toBe(-50_000);
    expect(idleTrade.mfeMinor).toBe(100_000);
    expect(first.trades).toHaveLength(1);

    const second = evaluateBars(first.book, 'BBCA', idleBars, { settledBefore: 20261104, idGen: ids, nowMs: 22 });
    expect(second.book).toBe(first.book);
    expect(second.events).toEqual([]);
    expect(second.fills).toEqual([]);

    expect(isBarAfter(20261103, 20261102)).toBe(true);
    expect(isBarAfter(20261102, 20261102)).toBe(false);
    expect(isBarAfter(202611021031, 202611021030)).toBe(true);
    expect(isBarAfter(202611021030, 202611021030)).toBe(false);
    expect(isBarAfter(20261103, 202611021500)).toBe(true);
  });

  it('enforces IDX lot/tick/min-price/price-limit rules and skips unverified 2027 bands', () => {
    const ids = makeIds('t7');
    const book = idxBook();

    // Lot size.
    expectTradingError(() => placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 150, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids }), 'LOT_SIZE');

    // Tick size (>=5000 band uses Rp25 ticks).
    expectTradingError(() => placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_001, currentPrice: 9_001, barTime: 20261102,
    }, { idGen: ids }), 'TICK_SIZE');

    // Minimum price (Rp50 before 2026-09-28).
    expectTradingError(() => placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 25, currentPrice: 25, barTime: 20260925,
    }, { idGen: ids }), 'MIN_PRICE');

    // Price limit via explicit previousClose (main board, prev 1000 -> ARA 1250 / ARB 930).
    expectTradingError(() => placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 1_300, currentPrice: 1_300,
      barTime: 20261102, previousClose: 1_000,
    }, { idGen: ids }), 'PRICE_LIMIT');
    expectTradingError(() => placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 920, currentPrice: 920,
      barTime: 20261102, previousClose: 1_000,
    }, { idGen: ids }), 'PRICE_LIMIT');

    // previousClose falls back to book.lastCloses when not supplied.
    const withClose: TradingBook = { ...book, lastCloses: { BBCA: 1_000 } };
    expectTradingError(() => placeOrder(withClose, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 1_300, currentPrice: 1_300, barTime: 20261102,
    }, { idGen: ids }), 'PRICE_LIMIT');

    // 2027-01-04 has no verified ARA/ARB regime -> priceLimitFor returns null, band check skipped.
    const y2027 = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 1_300, currentPrice: 1_300,
      barTime: 20270104, previousClose: 1_000,
    }, { idGen: ids, nowMs: 50 });
    expect(y2027.value.order.status).toBe('filled');
    expect(y2027.book.positions[0].avgEntry).toBe(1_300);
    expect(y2027.fills[0].feesMinor).toBe(1_950);

    // Odd-lot sells are permitted only when reducing an existing long position.
    let oddBook = idxBook();
    oddBook = placeOrder(oddBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1_000, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids, nowMs: 60 }).book;
    expectTradingError(() => placeOrder(oddBook, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 50, price: 9_000, currentPrice: 9_000, barTime: 20261102,
    }, { idGen: ids }), 'LOT_SIZE');
    const oddSell = placeOrder(oddBook, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 50, price: 9_100, currentPrice: 9_100, barTime: 20261103,
    }, { idGen: ids, nowMs: 61 });
    expect(oddSell.book.positions[0].qty).toBe(950);
    expectTradingError(() => placeOrder(oddBook, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 1_050, price: 9_100, currentPrice: 9_100, barTime: 20261103,
    }, { idGen: ids }), 'LOT_SIZE');

    // Direct validators.
    expectTradingError(() => validateBrackets('long', 100, 100, null), 'INVALID_BRACKETS');
    expectTradingError(() => validateBrackets('short', 100, 90, null), 'INVALID_BRACKETS');
    expectTradingError(() => validatePendingPrice('buy', 'limit', 100, 100), 'INVALID_PRICE');
    expectTradingError(() => validatePendingPrice('buy', 'stop', 90, 100), 'INVALID_PRICE');
    expect(() => validateBrackets('long', 100, 95, 110)).not.toThrow();
    expect(() => validatePendingPrice('buy', 'limit', 90, 100)).not.toThrow();
  });

  it('pending fills use the fee schedule snapshot captured at acceptance', () => {
    const ids = makeIds('t8');
    let book = idxBook();
    const placed = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 1_000, price: 8_900, currentPrice: 9_000,
      barTime: 20261102,
    }, { idGen: ids, nowMs: 1 });
    const orderId = placed.value.order.id;
    expect(placed.value.order.feeSchedule.buyBps).toBe(15);
    expect(placed.value.order.reserveMinor).toBe(8_913_350);

    const newFee: FeeSchedule = {
      ...placed.book.feeSchedule,
      id: 'custom-bps',
      label: '100 bps',
      buyBps: 100,
      sellBps: 100,
      statutory: false,
    };
    const changed: TradingBook = { ...placed.book, feeSchedule: newFee };

    const evaluated = evaluateBars(changed, 'BBCA', [
      { t: 20261103, o: 9_000, h: 9_020, l: 8_900, c: 8_950 },
    ], { idGen: ids, nowMs: 2 });
    expect(evaluated.fills).toHaveLength(1);
    expect(evaluated.fills[0].price).toBe(8_900);
    expect(evaluated.fills[0].feesMinor).toBe(13_350); // old 15 bps on 8,900,000
    expect(evaluated.fills[0].feeScheduleId).toBe('idx-online-standard');
    const filledOrder = evaluated.book.orders.find(o => o.id === orderId);
    expect(filledOrder?.status).toBe('filled');
    expect(filledOrder?.feeSchedule.id).toBe('idx-online-standard');
    expect(evaluated.book.cashMinor).toBe(100_000_000 - 8_913_350);
    expect(evaluated.book.cashEntries[0].amountMinor).toBe(-8_913_350);

    // Manual exit uses the book's current fee schedule (new custom 100 bps sell).
    const closed = closePosition(evaluated.book, {
      code: 'BBCA', price: 9_000, barTime: 20261103,
    }, { idGen: ids, nowMs: 3 });
    expect(closed.fills[0].feeScheduleId).toBe('custom-bps');
    expect(closed.fills[0].feesMinor).toBe(90_000);
  });
});
