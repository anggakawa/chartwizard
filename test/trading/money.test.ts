import { describe, expect, it } from 'vitest';
import {
  calculateFeeBreakdown,
  currencyScale,
  feeAmount,
  feeQuote,
  formatMinor,
  fromMinor,
  IDX_STATUTORY_BPS,
  notionalMinor,
  toMinor,
} from '../../src/shared/trading/money';
import type { FeeSchedule } from '../../src/shared/trading/types';

// Local schedule fixtures keep the money tests independent of the preset data.
const standard: FeeSchedule = {
  id: 'idx-online-standard',
  label: 'IDX Online Standard',
  buyBps: 15,
  sellBps: 25,
  statutory: false,
  brokerBuyBps: 15,
  brokerSellBps: 25,
  effectiveFrom: 20250101,
  source: 'test-fixture',
  verifiedAt: '2026-12-17',
};

const component: FeeSchedule = {
  id: 'idx-component',
  label: 'IDX Component',
  buyBps: 19.33,
  sellBps: 39.33,
  statutory: true,
  brokerBuyBps: 15,
  brokerSellBps: 25,
  effectiveFrom: 20250101,
  source: 'test-fixture',
  verifiedAt: '2026-12-17',
};

describe('currency minor-unit conversion', () => {
  it('uses scale 0 for IDR and 2 for USD', () => {
    expect(currencyScale('IDR')).toBe(0);
    expect(currencyScale('USD')).toBe(2);
  });

  it('round-trips toMinor / fromMinor', () => {
    expect(toMinor(1234, 'IDR')).toBe(1234);
    expect(toMinor(1234.4, 'IDR')).toBe(1234);
    expect(toMinor(1234.5, 'IDR')).toBe(1235);
    expect(fromMinor(1234, 'IDR')).toBe(1234);

    expect(toMinor(12.34, 'USD')).toBe(1234);
    expect(toMinor(0.5, 'USD')).toBe(50);
    expect(toMinor(-3.5, 'USD')).toBe(-350);
    expect(fromMinor(1234, 'USD')).toBeCloseTo(12.34, 10);
    expect(fromMinor(5, 'USD')).toBe(0.05);
  });

  it('computes notional in rounded minor units', () => {
    // 1,000 shares x Rp10,000 = Rp10,000,000 = 10,000,000 minor units (IDR has no sub-unit).
    expect(notionalMinor(1000, 10000, 'IDR')).toBe(10_000_000);
    expect(notionalMinor(100, 10000, 'IDR')).toBe(1_000_000);
    // 100 shares x $123.45 = $12,345.00 = 1,234,500 cents.
    expect(notionalMinor(100, 123.45, 'USD')).toBe(1_234_500);
    // 3 x $33.33 = $99.99 = 9,999 cents.
    expect(notionalMinor(3, 33.33, 'USD')).toBe(9_999);
  });
});

describe('feeAmount', () => {
  it('applies basis points to minor units with rounding', () => {
    // Rp10,000,000 notional: 15 bps = 0.15% = Rp15,000; 25 bps = 0.25% = Rp25,000.
    expect(feeAmount(10_000_000, 15)).toBe(15_000);
    expect(feeAmount(10_000_000, 25)).toBe(25_000);
    // 1,000,000,000 minor units at the standard 0.15% / 0.25% rates.
    expect(feeAmount(1_000_000_000, 15)).toBe(1_500_000);
    expect(feeAmount(1_000_000_000, 25)).toBe(2_500_000);
    // Rounds to nearest whole minor unit.
    expect(feeAmount(5000, 1)).toBe(1); // 0.5 -> 1
    expect(feeAmount(1000, 1)).toBe(0); // 0.1 -> 0
    expect(feeAmount(100, 33)).toBe(0); // 0.33 -> 0
    expect(feeAmount(1_234_500, 15)).toBe(1852); // 1851.75 -> 1852
  });
});

describe('calculateFeeBreakdown', () => {
  it('charges only broker commission when statutory is false', () => {
    expect(calculateFeeBreakdown(10_000_000, 'buy', standard)).toEqual({
      broker: 15_000,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: 15_000,
    });
    expect(calculateFeeBreakdown(10_000_000, 'sell', standard)).toEqual({
      broker: 25_000,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: 25_000,
    });
    // The prompt's 1,500,000 / 2,500,000 example at notional 1,000,000,000 minor units.
    expect(calculateFeeBreakdown(1_000_000_000, 'buy', standard).total).toBe(1_500_000);
    expect(calculateFeeBreakdown(1_000_000_000, 'sell', standard).total).toBe(2_500_000);
  });

  it('ignores brokerBuyBps/brokerSellBps when statutory is false', () => {
    const misleading: FeeSchedule = {
      ...standard,
      buyBps: 12,
      sellBps: 22,
      brokerBuyBps: 99,
      brokerSellBps: 88,
    };
    expect(calculateFeeBreakdown(10_000_000, 'buy', misleading).total).toBe(12_000);
    expect(calculateFeeBreakdown(10_000_000, 'sell', misleading).total).toBe(22_000);
  });

  it('adds itemised statutory components on top of broker 15/25 bps on Rp10,000,000', () => {
    // 10,000,000 minor @ 1.8/0.9/0.3/1.0/0.33/10 bps = 1800/900/300/1000/330/10000.
    expect(calculateFeeBreakdown(10_000_000, 'buy', component)).toEqual({
      broker: 15_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 0,
      total: 19_330,
    });
    expect(calculateFeeBreakdown(10_000_000, 'sell', component)).toEqual({
      broker: 25_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 10_000,
      total: 39_330,
    });
  });

  it('rounds every component individually and totals the rounded components', () => {
    // 123,457 minor:
    //   broker buy 15 bps  = 185.1855 -> 185
    //   exchange 1.8 bps   = 22.22226 -> 22
    //   clearing 0.9 bps   = 11.11113 -> 11
    //   ksei 0.3 bps       = 3.70371  -> 4
    //   guarantee 1.0 bps  = 12.3457  -> 12
    //   vat 0.33 bps       = 4.074081 -> 4
    const buy = calculateFeeBreakdown(123_457, 'buy', component);
    expect(buy).toEqual({
      broker: 185,
      exchange: 22,
      clearing: 11,
      ksei: 4,
      guarantee: 12,
      vat: 4,
      salesTax: 0,
      total: 238,
    });
    // Sum is exactly the rounded components, even though the all-in 19.33 bps rounds to 239.
    expect(buy.total).toBe(buy.broker + buy.exchange + buy.clearing + buy.ksei + buy.guarantee + buy.vat + buy.salesTax);
    expect(feeAmount(123_457, 19.33)).toBe(239);

    //   broker sell 25 bps = 308.6425 -> 309
    //   salesTax 10 bps    = 123.457  -> 123
    //   other statutory components as above -> 22 + 11 + 4 + 12 + 4 = 53
    const sell = calculateFeeBreakdown(123_457, 'sell', component);
    expect(sell).toEqual({
      broker: 309,
      exchange: 22,
      clearing: 11,
      ksei: 4,
      guarantee: 12,
      vat: 4,
      salesTax: 123,
      total: 485,
    });
    expect(sell.total).toBe(
      sell.broker + sell.exchange + sell.clearing + sell.ksei + sell.guarantee + sell.vat + sell.salesTax,
    );
  });

  it('falls back to buyBps/sellBps for broker when broker bps are absent', () => {
    const statutoryNoBroker: FeeSchedule = {
      id: 'custom-bps',
      label: 'Statutory with headline bps as broker',
      buyBps: 10,
      sellBps: 20,
      statutory: true,
      effectiveFrom: 20250101,
      source: 'test-fixture',
      verifiedAt: '2026-12-17',
    };
    const buy = calculateFeeBreakdown(10_000_000, 'buy', statutoryNoBroker);
    expect(buy.broker).toBe(10_000);
    expect(buy.total).toBe(10_000 + 1_800 + 900 + 300 + 1_000 + 330);
    const sell = calculateFeeBreakdown(10_000_000, 'sell', statutoryNoBroker);
    expect(sell.broker).toBe(20_000);
    expect(sell.salesTax).toBe(10_000);
    expect(sell.total).toBe(20_000 + 1_800 + 900 + 300 + 1_000 + 330 + 10_000);
  });

  it('exports the statutory rate table used for the breakdown', () => {
    expect(IDX_STATUTORY_BPS).toEqual({
      exchange: 1.8,
      clearing: 0.9,
      ksei: 0.3,
      guarantee: 1.0,
      vat: 0.33,
      salesTax: 10,
    });
  });

  it('never mutates inputs and returns a fresh breakdown each call', () => {
    const snapshot = structuredClone(component);
    const frozen = Object.freeze({ ...component });
    const a = calculateFeeBreakdown(10_000_000, 'buy', frozen);
    const b = calculateFeeBreakdown(10_000_000, 'buy', frozen);
    expect(component).toEqual(snapshot);
    expect(frozen).toEqual(snapshot);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
    a.total = -1;
    expect(b.total).toBe(19_330);
  });
});

describe('feeQuote', () => {
  it('quotes the standard schedule for an IDR order (1,000 shares x Rp10,000)', () => {
    const buy = feeQuote({
      code: 'BBCA',
      side: 'buy',
      qty: 1000,
      price: 10000,
      feeSchedule: standard,
      currency: 'IDR',
    });
    expect(buy.total).toBe(15_000);
    expect(buy.broker).toBe(15_000);

    const sell = feeQuote({
      code: 'BBCA',
      side: 'sell',
      qty: 1000,
      price: 10000,
      feeSchedule: standard,
      currency: 'IDR',
    });
    expect(sell.total).toBe(25_000);
    expect(sell.broker).toBe(25_000);
  });

  it('quotes the component schedule with the full statutory breakdown', () => {
    const buy = feeQuote({
      code: 'BBCA',
      side: 'buy',
      qty: 1000,
      price: 10000,
      feeSchedule: component,
      currency: 'IDR',
    });
    expect(buy).toEqual({
      broker: 15_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 0,
      total: 19_330,
    });

    const sell = feeQuote({
      code: 'BBCA',
      side: 'sell',
      qty: 1000,
      price: 10000,
      feeSchedule: component,
      currency: 'IDR',
    });
    expect(sell).toEqual({
      broker: 25_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 10_000,
      total: 39_330,
    });
  });

  it('converts USD notional to cents before applying bps', () => {
    const buy = feeQuote({
      code: 'AAPL',
      side: 'buy',
      qty: 100,
      price: 123.45,
      feeSchedule: standard,
      currency: 'USD',
    });
    // 100 x $123.45 = $12,345.00 = 1,234,500 cents; 15 bps = 1,851.75 -> 1,852 cents.
    expect(buy.broker).toBe(1852);
    expect(buy.total).toBe(1852);
  });
});

describe('formatMinor', () => {
  it('formats IDR with dot thousands separators and no decimals', () => {
    expect(formatMinor(0, 'IDR')).toBe('Rp0');
    expect(formatMinor(1234, 'IDR')).toBe('Rp1.234');
    expect(formatMinor(1_234_567_890, 'IDR')).toBe('Rp1.234.567.890');
    expect(formatMinor(-1234, 'IDR')).toBe('\u2212Rp1.234');
  });

  it('formats USD with comma thousands separators and two decimals', () => {
    expect(formatMinor(0, 'USD')).toBe('$0.00');
    expect(formatMinor(5, 'USD')).toBe('$0.05');
    expect(formatMinor(1234, 'USD')).toBe('$12.34');
    expect(formatMinor(123456, 'USD')).toBe('$1,234.56');
    expect(formatMinor(-123456, 'USD')).toBe('\u2212$1,234.56');
  });

  it('adds + for positive amounts only when signed is true', () => {
    expect(formatMinor(1234, 'IDR', true)).toBe('+Rp1.234');
    expect(formatMinor(-1234, 'IDR', true)).toBe('\u2212Rp1.234');
    expect(formatMinor(0, 'IDR', true)).toBe('Rp0');
    expect(formatMinor(1234, 'USD', true)).toBe('+$12.34');
    expect(formatMinor(-123456, 'USD', true)).toBe('\u2212$1,234.56');
    expect(formatMinor(0, 'USD', true)).toBe('$0.00');
  });

  it('treats negative zero as zero', () => {
    expect(formatMinor(-0, 'IDR')).toBe('Rp0');
    expect(formatMinor(-0, 'IDR', true)).toBe('Rp0');
    expect(formatMinor(-0, 'USD', true)).toBe('$0.00');
  });
});
