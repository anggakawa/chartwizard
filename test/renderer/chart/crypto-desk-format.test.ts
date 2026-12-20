import { expect, it } from 'vitest';
import { bookDecimals, fmtBookPrice, fmtCoins, tapeTotals } from '../../../src/renderer/chart/crypto-desk-format';
import type { LiveTick } from '../../../src/shared/live-feed';

const tick = (over: Partial<LiveTick>): LiveTick => ({
  code: 'BTC-USD', price: 100, lot: 1, value: 100, side: 'BUY', ts: 1_700_000_000_000, ...over,
});

it('book decimals fits the widest price in the column, including exponent-shaped small numbers and whole prices', () => {
  expect(bookDecimals([])).toBe(0);
  expect(bookDecimals([46851.51, 46852])).toBe(2);
  expect(bookDecimals([100, 250, 1000])).toBe(0);
  expect(bookDecimals([0.00000326, 0.0000033])).toBe(8);
  expect(bookDecimals([0.00000001234])).toBe(10);
  expect(bookDecimals([Number.NaN, Infinity, -0.125, 1])).toBe(3);
});

it('book prices show fixed decimals with thousands separators', () => {
  expect(fmtBookPrice(46851.51, 2)).toBe('46,851.51');
  expect(fmtBookPrice(0.00000326, 8)).toBe('0.00000326');
  expect(fmtBookPrice(100, 0)).toBe('100');
  expect(fmtBookPrice(1234.5, 2)).toBe('1,234.50');
  expect(fmtBookPrice(12.3, 20)).toBe('12.3000000000');
  expect(fmtBookPrice(12.3, -1)).toBe('12');
});

it('coin amounts compact big ones, keep whole thousands and up to three decimals from one', () => {
  expect(fmtCoins(7_380_000_000)).toBe('7.38B');
  expect(fmtCoins(100_000)).toBe('100K');
  expect(fmtCoins(1000)).toBe('1,000');
  expect(fmtCoins(1234.56)).toBe('1,235');
  expect(fmtCoins(1)).toBe('1');
  expect(fmtCoins(2.5)).toBe('2.5');
  expect(fmtCoins(1.23456)).toBe('1.235');
  expect(fmtCoins(0)).toBe('0');
});

it('coin amounts below one keep up to four significant digits, never zero for a positive amount and never an exponent', () => {
  expect(fmtCoins(0.5)).toBe('0.5');
  expect(fmtCoins(0.123456)).toBe('0.1235');
  expect(fmtCoins(0.00000326)).toBe('0.00000326');
  expect(fmtCoins(0.00000001234)).toBe('0.00000001234');
  expect(fmtCoins(1e-12)).toBe('0.000000000001');
  for (const v of [0.00000326, 1e-12, 5e-324]) {
    const text = fmtCoins(v);
    expect(text).not.toBe('0');
    expect(text).not.toMatch(/e/i);
  }
});

it('tape totals sum buy and sell dollars and leave buyPct null without trades', () => {
  expect(tapeTotals([])).toEqual({ buy: 0, sell: 0, buyPct: null });
  expect(tapeTotals([tick({ side: 'UNKNOWN' }), tick({ value: 0 }), tick({ value: Number.NaN })])).toEqual({ buy: 0, sell: 0, buyPct: null });
  expect(tapeTotals([
    tick({ side: 'BUY', value: 300 }),
    tick({ side: 'SELL', value: 100 }),
    tick({ side: 'UNKNOWN', value: 50 }),
  ])).toEqual({ buy: 300, sell: 100, buyPct: 75 });
  expect(tapeTotals([tick({ side: 'BUY', value: 12.5 })])).toEqual({ buy: 12.5, sell: 0, buyPct: 100 });
  expect(tapeTotals([tick({ side: 'SELL', value: 12.5 })])).toEqual({ buy: 0, sell: 12.5, buyPct: 0 });
});

it('tape totals keep only the newest 40 trades', () => {
  const ticks: LiveTick[] = Array.from({ length: 41 }, (_, i) => tick({ side: i === 0 ? 'SELL' : 'BUY', value: 1 }));
  expect(tapeTotals(ticks)).toEqual({ buy: 40, sell: 0, buyPct: 100 });
});
