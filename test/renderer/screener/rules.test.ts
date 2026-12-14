import { describe, expect, it } from 'vitest';
import {
  newBasicRule, newRatioRule, opsFor, otherChoices, parseDays, parseFactor, passesAll, passesRule, ruleSummary, withMetric, withOp, withOther,
} from '../../../src/renderer/screener/rules';
import { fmtMetric, fromInput, toInput } from '../../../src/renderer/screener/metrics-meta';
import { emptyHistory, METRIC_KEYS, type History, type Metrics, type ScreenerRow } from '../../../src/shared/screener';

const empty = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
const row = (m: Partial<Metrics> = {}, h: Partial<History> = {}): ScreenerRow =>
  ({ code: 'TEST', name: 'Test Tbk', sector: null, industry: null, metrics: { ...empty, ...m }, history: { ...emptyHistory(), ...h } });

it('comparisons read the latest values; a missing value fails', () => {
  const r = row({ price: 100, sma20: 100 });
  expect(passesRule(r, { metric: 'price', op: 'gt', factor: 1, other: 'sma20' })).toBe(false);
  expect(passesRule(r, { metric: 'price', op: 'gte', factor: 1, other: 'sma20' })).toBe(true);
  expect(passesRule(r, { metric: 'price', op: 'lt', factor: 1.1, other: 'sma20' })).toBe(true);
  expect(passesRule(r, { metric: 'price', op: 'lte', value: 99 })).toBe(false);
  expect(passesRule(r, { metric: 'price', op: 'gt', factor: 1, other: 'sma50' })).toBe(false);   // sma50 is missing
  expect(passesRule(r, { metric: 'pe', op: 'lte', value: 10 })).toBe(false);
});

it('passesAll needs every rule', () => {
  const r = row({ price: 100, sma20: 90 });
  expect(passesAll(r, [])).toBe(true);
  expect(passesAll(r, [{ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, { metric: 'price', op: 'gte', value: 100 }])).toBe(true);
  expect(passesAll(r, [{ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, { metric: 'price', op: 'gt', value: 100 }])).toBe(false);
});

describe('crossAbove', () => {
  const rule = (days: number) => ({ metric: 'sma50', op: 'crossAbove', factor: 1, other: 'sma200', days }) as const;
  const h = (a: (number | null)[], b: (number | null)[]) => row({}, { sma50: a, sma200: b });
  const flat = Array(11).fill(10);
  it('a cross on the latest bar passes with days 1', () =>
    expect(passesRule(h([...Array(10).fill(9), 11], flat), rule(1))).toBe(true));
  it('a cross on the oldest bar of the window passes; one bar earlier does not', () => {
    const at = (i: number) => flat.map((_, j) => (j >= i ? 11 : 9));
    expect(passesRule(h(at(6), flat), rule(5))).toBe(true);    // bars 6..10 are the last 5
    expect(passesRule(h(at(5), flat), rule(5))).toBe(false);
  });
  it('a cross that has since reversed fails', () =>
    expect(passesRule(h([9, 9, 9, 9, 9, 9, 9, 11, 11, 9, 9], flat), rule(5))).toBe(false));
  it('touch then rise counts', () =>
    expect(passesRule(h([9, 9, 9, 9, 9, 9, 9, 9, 10, 10, 11], flat), rule(3))).toBe(true));
  it('pairs with a missing value are skipped', () =>
    expect(passesRule(h([9, 9, 9, 9, 9, 9, 9, 9, null, 11, 11], flat), rule(3))).toBe(false));
  it('days defaults to 1', () =>
    expect(passesRule(h([...Array(9).fill(9), 11, 11], flat), { metric: 'sma50', op: 'crossAbove', factor: 1, other: 'sma200' })).toBe(false));
  it('basic rule: RSI crossed above 30', () =>
    expect(passesRule(row({}, { rsi14: [...Array(9).fill(25), 28, 33] }), { metric: 'rsi14', op: 'crossAbove', value: 30, days: 1 })).toBe(true));
  it('the factor scales the right side', () =>
    expect(passesRule(row({}, { volume: [...Array(10).fill(100), 300], volMa20: Array(11).fill(100) }),
      { metric: 'volume', op: 'crossAbove', factor: 2, other: 'volMa20', days: 1 })).toBe(true));
});

describe('crossBelow', () => {
  const rule = { metric: 'price', op: 'crossBelow', factor: 1, other: 'sma20', days: 3 } as const;
  const flat = Array(11).fill(10);
  it('a fall through the level that holds passes', () =>
    expect(passesRule(row({}, { price: [...Array(9).fill(11), 9, 9], sma20: flat }), rule)).toBe(true));
  it('a fall that has since recovered fails', () =>
    expect(passesRule(row({}, { price: [...Array(8).fill(11), 9, 9, 11], sma20: flat }), rule)).toBe(false));
});

describe('editing', () => {
  it('a metric without history drops the cross op', () =>
    expect(withMetric({ metric: 'price', op: 'crossAbove', value: 1, days: 3 }, 'pe')).toEqual({ metric: 'pe', op: 'gt', value: 0 }));
  it("a ratio rule's other resets when the unit changes", () =>
    expect(withMetric({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, 'volume')).toEqual({ metric: 'volume', op: 'gt', factor: 1, other: 'volMa5' }));
  it('keeps other when the unit matches', () =>
    expect(withMetric({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, 'sma5')).toMatchObject({ other: 'sma20' }));
  it('a metric with no partner turns a ratio rule into a basic one', () =>
    expect(withMetric({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, 'volRatio20')).toEqual({ metric: 'volRatio20', op: 'gt', value: 0 }));
  it('another right-hand metric keeps the op and its days', () =>
    expect(withOther({ metric: 'price', op: 'crossBelow', factor: 1, other: 'sma20', days: 2 }, 'sma200'))
      .toEqual({ metric: 'price', op: 'crossBelow', factor: 1, other: 'sma200', days: 2 }));
  it('entering and leaving a cross op adds and drops days', () => {
    expect(withOp(newBasicRule(), 'crossBelow')).toEqual({ metric: 'price', op: 'crossBelow', value: 0, days: 1 });
    expect(withOp({ metric: 'price', op: 'crossBelow', value: 0, days: 4 }, 'lte')).toEqual({ metric: 'price', op: 'lte', value: 0 });
    expect(withOp({ metric: 'price', op: 'crossBelow', value: 0, days: 4 }, 'crossAbove')).toEqual({ metric: 'price', op: 'crossAbove', value: 0, days: 4 });
  });
  it('new rules', () => {
    expect(newBasicRule()).toEqual({ metric: 'price', op: 'gt', value: 0 });
    expect(newRatioRule()).toEqual({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' });
  });
  it('otherChoices keeps the unit; cross ops need history on both sides', () => {
    expect(otherChoices('price')).toEqual(['sma5', 'sma10', 'sma20', 'sma50', 'sma100', 'sma200']);
    expect(otherChoices('volume')).toEqual(['volMa5', 'volMa20', 'volMa50']);
    expect(opsFor({ metric: 'pe', op: 'gt', value: 1 })).toEqual(['gt', 'gte', 'lt', 'lte']);
    expect(opsFor({ metric: 'price', op: 'gt', value: 1 })).toEqual(['gt', 'gte', 'lt', 'lte', 'crossAbove', 'crossBelow']);
    expect(opsFor({ metric: 'change1d', op: 'gt', factor: 1, other: 'change1m' })).toEqual(['gt', 'gte', 'lt', 'lte']);
  });
  it('parses factor and days strictly', () => {
    expect(['', '1.', '-', 'x', '0.5', ' 2 '].map(parseFactor)).toEqual([null, 1, null, null, 0.5, 2]);
    expect(['0', '11', '2.5', '', '10', '1', 'x'].map(parseDays)).toEqual([null, null, null, null, 10, 1, null]);
  });
});

describe('ruleSummary', () => {
  it('reads like the rule row, with units and the window of a crossover', () => {
    expect(ruleSummary({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' })).toBe('Price > SMA 20');
    expect(ruleSummary({ metric: 'volume', op: 'gte', factor: 2, other: 'volMa20' })).toBe('Volume ≥ 2× Volume MA20');
    expect(ruleSummary({ metric: 'sma50', op: 'crossAbove', factor: 1, other: 'sma200', days: 5 })).toBe('SMA 50 crossed above SMA 200 · 5d');
    expect(ruleSummary({ metric: 'rsi14', op: 'crossBelow', value: 70 })).toBe('RSI 14 crossed below 70 · 1d');
    expect(ruleSummary({ metric: 'change1d', op: 'lte', value: -3 })).toBe('Change 1D ≤ -3%');
    expect(ruleSummary({ metric: 'avgValue20', op: 'gte', value: 2e9 })).toBe('Avg value 20D ≥ Rp2 bn');
    expect(ruleSummary({ metric: 'volRatio20', op: 'gt', value: 2.5 })).toBe('Vol vs 20D > 2.5×');
  });
});

describe('foreign flow metrics', () => {
  it('a net-foreign filter typed as -5 Rp bn is stored as -5,000,000,000 and matches net sellers', () => {
    const value = fromInput('foreignNet5d', '-5')!;
    expect(value).toBe(-5_000_000_000);
    expect(toInput('foreignNet5d', value)).toBe('-5');
    expect(passesRule(row({ foreignNet5d: -6e9 }), { metric: 'foreignNet5d', op: 'lt', value })).toBe(true);
    expect(passesRule(row({ foreignNet5d: null }), { metric: 'foreignNet5d', op: 'lt', value })).toBe(false);
  });
  it('a negative rupiah rule chip leads with the minus sign, like the cell', () => {
    expect(ruleSummary({ metric: 'foreignNet5d', op: 'lt', value: -5e9 })).toBe('Net foreign 5D < −Rp5 bn');
    expect(ruleSummary({ metric: 'foreignNet5d', op: 'gt', value: 5e9 })).toBe('Net foreign 5D > Rp5 bn');
  });
  it('a streak is a whole number of days', () => expect([fmtMetric('foreignStreak', 3), fmtMetric('foreignStreak', -12)]).toEqual(['3', '−12']));
});
