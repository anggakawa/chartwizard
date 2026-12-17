import { describe, expect, it } from 'vitest';
import {
  calcSideFee, cancelPendingOrder, closePosition, createEmptyPaperState, effectiveSellFeeBps, modifyPendingOrder, placeOrder, resetAccount,
  unrealizedPnl, updateAccountFee, updateBrackets, updateTradeJournal,
} from '../../src/shared/paper-engine';
import { DEFAULT_PAPER_FEE_BPS } from '../../src/shared/paper';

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

  it('deducts asymmetric IDX buy/sell fees and exposes the standard preset', () => {
    expect(DEFAULT_PAPER_FEE_BPS).toEqual({ IDR: { buy: 15, sell: 25 }, USD: { buy: 0, sell: 0 } });
    let s = createEmptyPaperState(1000);
    s = { ...s, accounts: { ...s.accounts, IDR: { ...s.accounts.IDR, feeBps: 15, sellFeeBps: 25 } } };
    const acc = s.accounts.IDR;
    expect(effectiveSellFeeBps(acc)).toBe(25);
    expect(calcSideFee(1_000_000, acc, 'buy')).toBe(1500);
    expect(calcSideFee(1_000_000, acc, 'sell')).toBe(2500);
    expect(effectiveSellFeeBps({ feeBps: 10 })).toBe(10);

    // Buy 1,000 BBCA @ 9,000 = 9,000,000 notional -> buy fee 13,500 (15 bps).
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
    }, { idGen, nowMs: 1000 });
    expect(s.accounts.IDR.balance).toBeCloseTo(100_000_000 - 13_500, 6);

    // Close @ 9,300 = 9,300,000 exit notional -> sell fee 23,250 (25 bps).
    s = closePosition(s, { code: 'BBCA', price: 9300, barTime: 20261102 }, { idGen, nowMs: 2000 });
    const gross = 300_000;
    const exitFee = 23_250;
    expect(s.trades[0].fees).toBeCloseTo(13_500 + exitFee, 6);
    expect(s.trades[0].grossPnl).toBeCloseTo(gross, 6);
    expect(s.trades[0].netPnl).toBeCloseTo(gross - 13_500 - exitFee, 6);
    expect(s.accounts.IDR.balance).toBeCloseTo(100_000_000 - 13_500 + gross - exitFee, 6);
  });

  it('defaults legacy accounts without sellFeeBps to feeBps on both sides', () => {
    let s = createEmptyPaperState(1000);
    s = updateAccountFee(s, 'USD', 10);
    expect(effectiveSellFeeBps(s.accounts.USD)).toBe(10);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101,
    }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 100, barTime: 20261102 }, { idGen });
    expect(s.trades[0].fees).toBeCloseTo(2, 6); // $1.00 entry + $1.00 exit
    expect(s.trades[0].netPnl).toBeCloseTo(-2, 6);
  });

  it('enforces IDX long-only from flat, rejects overselling, and leaves non-IDX shorting untouched', () => {
    let s = createEmptyPaperState(1000);
    expect(s.accounts.IDR.idxLongOnly).toBe(true);
    expect(s.accounts.IDR.respectLimits).toBe(true);
    const msg = 'IDX long-only mode is enabled (no short selling)';
    expect(() => placeOrder(s, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
    }, { idGen })).toThrow(msg);
    expect(() => placeOrder(s, {
      code: 'BBCA', side: 'sell', orderType: 'limit', qty: 100, price: 9200, currentPrice: 9000, barTime: 20261101,
    }, { idGen })).toThrow(msg);
    expect(() => placeOrder(s, {
      code: 'BBCA', side: 'sell', orderType: 'stop', qty: 100, price: 8800, currentPrice: 9000, barTime: 20261101,
    }, { idGen })).toThrow(msg);

    // Non-IDX markets still open shorts freely.
    s = placeOrder(s, { code: 'AAPL.US', side: 'sell', orderType: 'market', qty: 5, price: 200, currentPrice: 200, barTime: 20261101 }, { idGen });
    expect(s.positions.find(p => p.code === 'AAPL.US')).toMatchObject({ side: 'short', qty: 5 });
    s = placeOrder(s, { code: 'BTC-USD.CC', side: 'sell', orderType: 'market', qty: 1, price: 100, currentPrice: 100, barTime: 20261101 }, { idGen });
    expect(s.positions.find(p => p.code === 'BTC-USD.CC')).toMatchObject({ side: 'short', qty: 1 });

    // Selling up to the held long quantity reduces/closes; selling more is rejected.
    s = placeOrder(s, { code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101 }, { idGen });
    s = placeOrder(s, { code: 'BBCA', side: 'sell', orderType: 'market', qty: 400, price: 9100, currentPrice: 9100, barTime: 20261102 }, { idGen });
    expect(s.positions.find(p => p.code === 'BBCA')).toMatchObject({ side: 'long', qty: 600 });
    expect(() => placeOrder(s, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 700, price: 9100, currentPrice: 9100, barTime: 20261103,
    }, { idGen })).toThrow(msg);
    expect(s.positions.find(p => p.code === 'BBCA')).toMatchObject({ side: 'long', qty: 600 });
    s = placeOrder(s, { code: 'BBCA', side: 'sell', orderType: 'market', qty: 600, price: 9100, currentPrice: 9100, barTime: 20261103 }, { idGen });
    expect(s.positions.find(p => p.code === 'BBCA')).toBeUndefined();

    // Toggling the guard off allows IDX shorts for users who explicitly opt in.
    const open = { ...s, accounts: { ...s.accounts, IDR: { ...s.accounts.IDR, idxLongOnly: false } } };
    const shorted = placeOrder(open, {
      code: 'BBCA', side: 'sell', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261104,
    }, { idGen });
    expect(shorted.positions.find(p => p.code === 'BBCA')).toMatchObject({ side: 'short', qty: 100 });
  });

  it('carries entry tags and note onto the closed trade, and updates the trade journal immutably', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
      tags: ['Breakout', 'Pullback'], note: 'gap up on volume',
    }, { idGen });
    expect(s.positions[0]).toMatchObject({ entryTags: ['Breakout', 'Pullback'], entryNote: 'gap up on volume' });
    s = closePosition(s, { code: 'BBCA', price: 9300, barTime: 20261102 }, { idGen });
    expect(s.trades[0]).toMatchObject({ tags: ['Breakout', 'Pullback'], note: 'gap up on volume' });
    expect(s.trades[0].tags).not.toBe(s.positions[0]?.entryTags);

    const tradeId = s.trades[0].id;
    const edited = updateTradeJournal(s, tradeId, { tags: ['FOMO'], note: 'chased' });
    expect(edited.trades[0]).toMatchObject({ tags: ['FOMO'], note: 'chased' });
    expect(s.trades[0]).toMatchObject({ tags: ['Breakout', 'Pullback'], note: 'gap up on volume' });
    expect(edited.accounts).toBe(s.accounts);
    expect(() => updateTradeJournal(s, 'missing', { note: 'x' })).toThrow(/not found/i);
  });
});
