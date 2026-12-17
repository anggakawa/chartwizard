import { describe, expect, it } from 'vitest';
import { createBook, evaluateBars, modifyOrder, placeOrder, TradingError, updateBrackets } from '../../src/shared/trading/engine';
import { getFeeSchedule } from '../../src/shared/trading/rulebook';
import type { TradingBook } from '../../src/shared/trading/types';
import { availableCashMinor } from '../../src/shared/trading/valuation';

let seq = 0;
const idGen = () => `id-${++seq}`;

function book(startingCashMinor = 100_000_000, fee = 'none' as const): TradingBook {
  return createBook({
    id: 'b', name: 'Paper IDR', currency: 'IDR', startingCashMinor,
    settlementPolicy: 'day-trade', allowShort: false, feeSchedule: getFeeSchedule(fee), createdAt: 1,
  }, { nowMs: 1 });
}

describe('pending-order fill guards', () => {
  it('rejects a pending sell limit after a stop has already closed the long earlier on the same bar', () => {
    let b = book();
    b = placeOrder(b, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000,
      barTime: 20261102, sl: 8800, tp: null,
    }, { idGen, nowMs: 1 }).book;
    b = placeOrder(b, {
      code: 'BBCA', side: 'sell', orderType: 'limit', qty: 1000, price: 9500, currentPrice: 9000, barTime: 20261102,
    }, { idGen, nowMs: 2 }).book;
    expect(b.orders.filter(o => o.status === 'open')).toHaveLength(1);

    const res = evaluateBars(b, 'BBCA', [{ t: 20261103, o: 9000, h: 9600, l: 8600, c: 9000 }], { idGen, nowMs: 3 });
    expect(res.book.positions).toEqual([]);
    const sell = res.book.orders.find(o => o.orderType === 'limit')!;
    expect(sell.status).toBe('rejected');
    expect(sell.rejectReason).toBe('INSUFFICIENT_POSITION');
    // Only the stop-loss exit filled; no fresh short was opened.
    expect(res.fills).toHaveLength(1);
    expect(res.fills[0]).toMatchObject({ kind: 'exit-sl', qty: 1000, price: 8800 });
    expect(res.book.positions.some(p => p.side === 'short')).toBe(false);
    expect(res.events.some(e => e.type === 'order.rejected')).toBe(true);
  });

  it('rejects a buy stop whose gap price costs more than the cash left after the reserve', () => {
    let b = book(1_000_000);
    b = placeOrder(b, {
      code: 'BBCA', side: 'buy', orderType: 'stop', qty: 100, price: 9000, currentPrice: 8500, barTime: 20261102,
    }, { idGen, nowMs: 1 }).book;
    // Spend the unreserved cash on another stock: 100 TLKM @ 900 = 90,000, leaving 10,000 free.
    b = placeOrder(b, {
      code: 'TLKM', side: 'buy', orderType: 'market', qty: 100, price: 900, currentPrice: 900, barTime: 20261102,
    }, { idGen, nowMs: 2 }).book;
    expect(b.cashMinor).toBe(910_000);
    expect(availableCashMinor(b, 20261102)).toBe(10_000);
    const res = evaluateBars(b, 'BBCA', [{ t: 20261103, o: 9500, h: 9600, l: 9450, c: 9500 }], { idGen, nowMs: 3 });
    const stop = res.book.orders.find(o => o.orderType === 'stop')!;
    expect(stop.status).toBe('rejected');
    expect(stop.rejectReason).toBe('INSUFFICIENT_CASH');
    expect(res.book.positions.map(p => p.code)).toEqual(['TLKM']);
    expect(res.book.cashMinor).toBe(910_000);
    expect(res.fills).toEqual([]);
  });

  it('requires IDX stop-loss and take-profit levels to be on a valid tick and above the minimum price', () => {
    const bad = (fn: () => unknown): string | null => {
      try { fn(); return null; } catch (e) { return e instanceof TradingError ? e.code : String(e); }
    };
    // BBCA at 9,000 has a 25-rupiah tick: 8,970 is not tradable, 8,950 is.
    expect(bad(() => placeOrder(book(), {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000,
      barTime: 20261102, sl: 8970, tp: null,
    }, { idGen, nowMs: 1 }))).toBe('TICK_SIZE');
    const ok = placeOrder(book(), {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000,
      barTime: 20261102, sl: 8950, tp: 9600,
    }, { idGen, nowMs: 1 }).book;
    expect(ok.positions[0]).toMatchObject({ sl: 8950, tp: 9600 });
    expect(bad(() => updateBrackets(ok, { code: 'BBCA', sl: 8960, tp: null, tradeDate: 20261102 }, 9000, { nowMs: Date.UTC(2026, 10, 2, 5) }))).toBe('TICK_SIZE');
    // A take-profit may sit beyond one day's ARA, but still has to be a valid tick.
    expect(bad(() => updateBrackets(ok, { code: 'BBCA', sl:8950, tp: 12010, tradeDate: 20261102 }, 9000))).toBe('TICK_SIZE');
  });

  it('revalidates modified orders against the current trade date and current ARA/ARB band', () => {
    let b = placeOrder(book(), {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 100, price: 9000, currentPrice: 9500, barTime: 20261019,
    }, { idGen, nowMs: Date.UTC(2026, 9, 19, 5) }).book;
    const orderId = b.orders[0].id;
    // On 2026-10-21 with previous close 10,000 the transitional ARB is 7% (lower 9,300): 9,200 is out of band.
    let caught: unknown;
    try {
      modifyOrder(b, { id: orderId, price: 9200, previousClose: 10000 }, 9500, { idGen, nowMs: Date.UTC(2026, 9, 21, 5) });
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(TradingError);
    expect((caught as TradingError).code).toBe('PRICE_LIMIT');
    const moved = modifyOrder(b, { id: orderId, price: 9300, previousClose: 10000 }, 9500, { idGen, nowMs: Date.UTC(2026, 9, 21, 5) });
    expect(moved.book.orders[0].price).toBe(9300);
  });

  it('still fills a buy limit whose gap is cheaper and within available cash', () => {
    let b = book(1_000_000);
    b = placeOrder(b, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 100, price: 9000, currentPrice: 9500, barTime: 20261102,
    }, { idGen, nowMs: 1 }).book;
    const res = evaluateBars(b, 'BBCA', [{ t: 20261103, o: 8800, h: 8900, l: 8700, c: 8850 }], { idGen, nowMs: 2 });
    const limit = res.book.orders.find(o => o.orderType === 'limit')!;
    expect(limit.status).toBe('filled');
    expect(res.fills).toHaveLength(1);
    expect(res.fills[0]).toMatchObject({ qty: 100, price: 8800 });
    expect(res.book.positions[0]).toMatchObject({ code: 'BBCA', qty: 100, avgEntry: 8800 });
  });
});
