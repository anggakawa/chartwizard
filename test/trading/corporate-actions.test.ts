import { describe, expect, it } from 'vitest';
import { applyCorporateAction } from '../../src/shared/trading/corporate-actions';
import { createBook, placeOrder } from '../../src/shared/trading/engine';
import { getFeeSchedule } from '../../src/shared/trading/rulebook';
import type { TradingBook } from '../../src/shared/trading/types';

let seq = 0;
const idGen = () => `id-${++seq}`;

function book(): TradingBook {
  return createBook({
    id: 'b', name: 'Paper IDR', currency: 'IDR', startingCashMinor: 100_000_000,
    settlementPolicy: 'day-trade', allowShort: false, feeSchedule: getFeeSchedule('none'), createdAt: 1,
  }, { nowMs: 1 });
}

function buy(b: TradingBook, date: number, qty: number, price: number): TradingBook {
  const sl = price - 1000; // tick-aligned across the test prices (25-rupiah band)
  const tp = price + 2000;
  return placeOrder(b, {
    code: 'BBCA', side: 'buy', orderType: 'market', qty, price, currentPrice: price,
    barTime: date, sl, tp,
  }, { idGen, nowMs: date }).book;
}

describe('corporate actions', () => {
  it('a split adjusts open quantity, lots, average cost and brackets without rewriting fills or history', () => {
    const b = buy(book(), 20261102, 1000, 9000);
    const before = structuredClone(b);
    const res = applyCorporateAction(b, { id: 'BBCA:20261105:split:2/1', code: 'BBCA', type: 'split', ratio: 2, exDate: 20261105 }, { nowMs: 5000, idGen });
    expect(res.value.applied).toBe(true);
    const pos = res.book.positions[0];
    expect(pos.qty).toBe(2000);
    expect(pos.avgEntry).toBe(4500);
    expect(pos.costMinor).toBe(9_000_000);
    expect(pos.sl).toBe(4000);
    expect(pos.tp).toBe(5500);
    expect(pos.initialStop).toBe(4000);
    expect(pos.lots[0]).toMatchObject({ qty: 2000, price: 4500 });
    const trade = res.book.trades[0];
    expect(trade.qty).toBe(2000);
    expect(trade.avgEntry).toBe(4500);
    expect(trade.initialStop).toBe(4000);
    // Fills and cash are untouched; a split is not a trade or a taxable sale.
    expect(res.book.fills).toEqual(before.fills);
    expect(res.book.cashEntries).toEqual(before.cashEntries);
    expect(res.book.cashMinor).toBe(before.cashMinor);
    // Applying the same action again is a pure no-op.
    const again = applyCorporateAction(res.book, { id: 'BBCA:20261105:split:2/1', code: 'BBCA', type: 'split', ratio: 2, exDate: 20261105 }, { nowMs: 6000, idGen });
    expect(again.value.applied).toBe(false);
    expect(again.book).toBe(res.book);
  });

  it('a cash dividend pays only pre-ex-date lots, posts a separate cash entry and leaves trade P&L untouched', () => {
    let b = buy(book(), 20261102, 1000, 9000);
    b = buy(b, 20261105, 500, 9050); // acquired on the ex-date: not entitled
    const before = structuredClone(b);
    const res = applyCorporateAction(b, {
      id: 'BBCA:20261105:dividend:50', code: 'BBCA', type: 'dividend', amountPerShare: 50,
      exDate: 20261105, payDate: 20261120, withholdingRate: 0.1,
    }, { nowMs: 7000, idGen });
    expect(res.value.applied).toBe(true);
    // 1,000 eligible shares x Rp50 = Rp50,000 gross; 10% withholding = Rp5,000; net Rp45,000.
    expect(res.book.cashMinor).toBe(before.cashMinor + 45_000);
    const div = res.book.cashEntries.at(-1)!;
    expect(div).toMatchObject({ kind: 'dividend', amountMinor: 45_000, tradeDate: 20261105, settleDate: 20261120 });
    expect(res.book.trades[0].netPnlMinor).toBe(before.trades[0].netPnlMinor);
    expect(res.book.fills).toEqual(before.fills);
    expect(res.book.appliedActions).toContain('BBCA:20261105:dividend:50');
    const again = applyCorporateAction(res.book, {
      id: 'BBCA:20261105:dividend:50', code: 'BBCA', type: 'dividend', amountPerShare: 50, exDate: 20261105,
    }, { nowMs: 8000, idGen });
    expect(again.value.applied).toBe(false);
    expect(again.book.cashMinor).toBe(res.book.cashMinor);
  });

  it('a split adjusts only eligible pre-ex-date lots and keeps total cost', () => {
    let b = buy(book(), 20261102, 1000, 9000);
    b = buy(b, 20261105, 500, 4500); // post-split-like lot bought on ex-date
    const res = applyCorporateAction(b, { id: 'BBCA:20261105:split:2/1', code: 'BBCA', type: 'split', ratio: 2, exDate: 20261105 }, { nowMs: 7000, idGen });
    expect(res.value.applied).toBe(true);
    const pos = res.book.positions[0];
    // Old 1,000 -> 2,000 at half cost; new 500 stays 500 at its own price. Total 2,500 shares, same cost 11,250,000.
    expect(pos.qty).toBe(2500);
    expect(pos.lots.map(l => l.qty)).toEqual([2000, 500]);
    expect(pos.lots.map(l => l.price)).toEqual([4500, 4500]);
    expect(pos.costMinor).toBe(11_250_000);
    expect(pos.avgEntry).toBe(4500);
  });

  it('adjusts open orders placed before the ex-date and leaves post-ex-date orders alone', () => {
    let b = buy(book(), 20261102, 1000, 9000);
    b = placeOrder(b, {
      code: 'BBCA', side: 'sell', orderType: 'stop', qty: 1000, price: 8500, currentPrice: 9000, barTime: 20261103,
    }, { idGen, nowMs: 3 }).book;
    b = placeOrder(b, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 100, price: 4500, currentPrice: 4550, barTime: 20261105,
    }, { idGen, nowMs: 4 }).book; // placed on ex-date: already post-split
    expect(b.orders.filter(o => o.status === 'open')).toHaveLength(2);
    const res = applyCorporateAction(b, { id: 'split', code: 'BBCA', type: 'split', ratio: 2, exDate: 20261105 }, { nowMs: 5000, idGen });
    expect(res.value.applied).toBe(true);
    const stop = res.book.orders.find(o => o.status === 'open' && o.orderType === 'stop')!;
    expect(stop).toMatchObject({ qty: 2000, price: 4250 });
    const postSplitLimit = res.book.orders.find(o => o.status === 'open' && o.orderType === 'limit')!;
    expect(postSplitLimit).toMatchObject({ qty: 100, price: 4500 });
  });

  it('ignores unknown codes and positions with no eligible lots', () => {
    const b = buy(book(), 20261105, 1000, 9000);
    const noCode = applyCorporateAction(b, { id: 'x', code: 'TLKM', type: 'dividend', amountPerShare: 10, exDate: 20261105 });
    expect(noCode.book).toBe(b);
    const sameDay = applyCorporateAction(b, { id: 'y', code: 'BBCA', type: 'dividend', amountPerShare: 10, exDate: 20261105 });
    expect(sameDay.book).toBe(b);
  });
});
