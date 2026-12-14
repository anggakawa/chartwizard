import { describe, expect, it } from 'vitest';
import {
  defaultOrderAmount, fmtPaperMoney, fmtPaperQty, fmtPaperQtyLong, fmtPillPnl, resolveOrderSize, unitOptionsForMarket,
} from '../../src/shared/paper-sizing';

describe('paper sizing', () => {
  it('rounds IDX notional orders down to whole 100-share lots', () => {
    // Price Rp 9,500 -> 1 lot = Rp 950,000; Rp 10,000,000 buys 10 lots (1,000 shares = Rp 9,500,000).
    const r = resolveOrderSize('BBCA', 10_000_000, 'notional', 9500);
    expect(r).toEqual({ ok: true, qty: 1000, notional: 9_500_000 });
  });

  it('rejects IDX notional smaller than 1 lot', () => {
    const r = resolveOrderSize('BBCA', 500_000, 'notional', 9500);
    expect(r.ok).toBe(false);
  });

  it('converts IDX lots to 100-share multiples', () => {
    const r = resolveOrderSize('BBCA', 5, 'lots', 9500);
    expect(r).toEqual({ ok: true, qty: 500, notional: 4_750_000 });
  });

  it('computes fractional units for Crypto USD notional (matching screenshot 30 USD @ 0.2542)', () => {
    const r = resolveOrderSize('SOL-USD.CC', 30, 'notional', 0.2542);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.qty).toBeCloseTo(118.01730921, 5);
      expect(r.notional).toBeCloseTo(30, 2);
    }
  });

  it('computes US shares from USD notional', () => {
    const r = resolveOrderSize('AAPL.US', 1000, 'notional', 200);
    expect(r).toEqual({ ok: true, qty: 5, notional: 1000 });
  });

  it('rejects non-positive amounts and prices', () => {
    expect(resolveOrderSize('BBCA', 0, 'lots', 9000).ok).toBe(false);
    expect(resolveOrderSize('AAPL.US', -100, 'notional', 200).ok).toBe(false);
    expect(resolveOrderSize('AAPL.US', 100, 'notional', 0).ok).toBe(false);
  });

  it('formats quantities and money cleanly per market', () => {
    expect(fmtPaperQty(1000, 'BBCA')).toBe('10L');
    expect(fmtPaperQtyLong(1000, 'BBCA')).toBe('10 lots');
    expect(fmtPaperQtyLong(100, 'BBCA')).toBe('1 lot');
    expect(fmtPaperMoney(100_000_000, 'IDR')).toBe('Rp100,000,000');
    expect(fmtPaperMoney(-7400, 'IDR', true)).toBe('−Rp7,400');
    expect(fmtPaperMoney(-0.74, 'USD', true)).toBe('−$0.74');
    expect(fmtPillPnl(2_500_000, 'IDR')).toBe('+Rp2.50M');
    expect(fmtPillPnl(-0.74, 'USD')).toBe('−$0.74');
    expect(unitOptionsForMarket('IDX').map(u => u.label)).toEqual(['IDR', 'Lots']);
    expect(defaultOrderAmount('IDX', 'lots')).toBe(10);
  });
});
