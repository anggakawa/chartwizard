import { describe, expect, it } from 'vitest';
import {
  cancelPendingOrder, closePosition, createEmptyPaperState, modifyPendingOrder, placeOrder, resetAccount,
  unrealizedPnl, updateAccountFee, updateBrackets,
} from '../../src/shared/paper-engine';

let seq = 0;
const idGen = () => `id-${++seq}`;

describe('paper engine', () => {
  it('opens a Long, scales in with weighted average entry, partially closes, and closes completely', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
    }, { idGen, nowMs: 1000 });
    expect(s.positions).toHaveLength(1);
    expect(s.positions[0]).toMatchObject({ code: 'BBCA', side: 'long', qty: 1000, avgEntry: 9000, currency: 'IDR' });

    // Scale in: another 1,000 shares @ 9,400 -> avgEntry = 9,200
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9400, currentPrice: 9400, barTime: 20261102,
    }, { idGen, nowMs: 2000 });
    expect(s.positions[0].qty).toBe(2000);
    expect(s.positions[0].avgEntry).toBeCloseTo(9200, 6);

    // Partial close 500 shares @ 9,600 -> +200,000 realized
    s = closePosition(s, { code: 'BBCA', price: 9600, barTime: 20261103, qty: 500 }, { idGen, nowMs: 3000 });
    expect(s.positions[0].qty).toBe(1500);
    expect(s.trades).toHaveLength(1);
    expect(s.trades[0].netPnl).toBeCloseTo(200_000, 4);
    expect(s.accounts.IDR.balance).toBeCloseTo(100_200_000, 4);

    // Close remainder @ 9,000 -> -300,000 realized
    s = closePosition(s, { code: 'BBCA', price: 9000, barTime: 20261104 }, { idGen, nowMs: 4000 });
    expect(s.positions).toHaveLength(0);
    expect(s.trades).toHaveLength(2);
    expect(s.trades[0].netPnl).toBeCloseTo(-300_000, 4);
    expect(s.accounts.IDR.balance).toBeCloseTo(99_900_000, 4);
  });

  it('reverses a Long into a Short when selling more than the open quantity', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 200, currentPrice: 200, barTime: 20261101,
    }, { idGen });
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'sell', orderType: 'market', qty: 15, price: 210, currentPrice: 210, barTime: 20261102,
    }, { idGen });

    expect(s.trades).toHaveLength(1);
    expect(s.trades[0]).toMatchObject({ side: 'long', qty: 10, grossPnl: 100, exitReason: 'reverse' });
    expect(s.positions).toHaveLength(1);
    expect(s.positions[0]).toMatchObject({ side: 'short', qty: 5, avgEntry: 210, currency: 'USD' });
    expect(unrealizedPnl(s.positions[0], 200)).toEqual({ pnl: 50, pct: expect.closeTo(4.7619, 3) });
  });

  it('deducts round-trip commission consistently from cash balance and trade netPnl', () => {
    let s = createEmptyPaperState(1000);
    s = updateAccountFee(s, 'USD', 10); // 0.10% per side
    // Buy 10 @ $100 = $1,000 notional -> entry fee $1.00
    s = placeOrder(s, {
      code: 'BTC-USD.CC', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101,
    }, { idGen });
    expect(s.accounts.USD.balance).toBeCloseTo(9_999, 6);

    // Close 10 @ $110 = $1,100 notional -> gross +$100, exit fee $1.10 -> balance = 10,000 + 100 - 2.10 = 10,097.90
    s = closePosition(s, { code: 'BTC-USD.CC', price: 110, barTime: 20261102 }, { idGen });
    expect(s.trades[0].fees).toBeCloseTo(2.1, 6);
    expect(s.trades[0].netPnl).toBeCloseTo(97.9, 6);
    expect(s.accounts.USD.balance).toBeCloseTo(10_097.9, 6);
  });

  it('validates SL/TP direction for both Long and Short positions', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
    }, { idGen });
    expect(() => updateBrackets(s, { code: 'BBCA', sl: 9100, tp: null }, 9000)).toThrow(/below/i);
    expect(() => updateBrackets(s, { code: 'BBCA', sl: null, tp: 8900 }, 9000)).toThrow(/above/i);
    s = updateBrackets(s, { code: 'BBCA', sl: 8700, tp: 9600 }, 9000);
    expect(s.positions[0]).toMatchObject({ sl: 8700, tp: 9600 });
  });

  it('validates, modifies and cancels pending Limit and Stop orders', () => {
    let s = createEmptyPaperState(1000);
    // Buy Limit must be below currentPrice
    expect(() => placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'limit', qty: 5, price: 210, currentPrice: 200, barTime: 20261101,
    }, { idGen })).toThrow(/below/i);
    // Buy Stop must be above currentPrice
    expect(() => placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'stop', qty: 5, price: 195, currentPrice: 200, barTime: 20261101,
    }, { idGen })).toThrow(/above/i);

    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'limit', qty: 5, price: 190, currentPrice: 200, barTime: 20261101, sl: 180, tp: 220,
    }, { idGen });
    expect(s.orders).toHaveLength(1);
    const id = s.orders[0].id;

    s = modifyPendingOrder(s, { id, price: 192 }, 200);
    expect(s.orders[0].price).toBe(192);

    s = cancelPendingOrder(s, id);
    expect(s.orders).toHaveLength(0);
  });

  it('resets only the selected currency wallet without touching the other currency', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, { code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101 }, { idGen });
    s = placeOrder(s, { code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 5, price: 200, currentPrice: 200, barTime: 20261101 }, { idGen });
    s = resetAccount(s, { currency: 'IDR', startingBalance: 50_000_000, feeBps: 15 }, 2000);
    expect(s.accounts.IDR).toMatchObject({ startingBalance: 50_000_000, balance: 50_000_000, feeBps: 15 });
    expect(s.positions.map(p => p.code)).toEqual(['AAPL.US']);
  });
});
