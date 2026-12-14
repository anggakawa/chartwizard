import { describe, expect, it } from 'vitest';
import type { BrokerMetricsRow } from '../../../src/main/db/arthara';
import { screenerBrokers, withBrokerMetrics } from '../../../src/main/screener/broker-metrics';
import { emptyHistory, METRIC_KEYS, type Metrics, type ScreenerRow } from '../../../src/shared/screener';

/** Ten sessions, oldest first, ending 20261113. */
const S = [20261102, 20261103, 20261104, 20261105, 20261106, 20261109, 20261110, 20261111, 20261112, 20261113];
const empty = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
const row = (code: string): ScreenerRow => ({ code, name: `${code} Tbk`, sector: null, industry: null, metrics: { ...empty, price: 100 }, history: emptyHistory() });
const m = (date: number): BrokerMetricsRow => ({ date, accum5: 1, accum20: 2, fdesk5: 3, fdesk20: 4 });
const BROKER_KEYS = ['brokerAccum5d', 'brokerAccum20d', 'foreignDeskNet5d', 'foreignDeskNet20d'] as const;

describe('withBrokerMetrics', () => {
  it('fills the four metrics for a stock with a fresh row', () => {
    const out = withBrokerMetrics([row('BBCA')], new Map([['BBCA', { date: 20261113, accum5: 4.5, accum20: -2, fdesk5: 1e9, fdesk20: -3e9 }]]), S);
    expect(out[0].metrics).toMatchObject({ brokerAccum5d: 4.5, brokerAccum20d: -2, foreignDeskNet5d: 1e9, foreignDeskNet20d: -3e9, price: 100 });
  });

  it('leaves them null for a stock without a row', () => {
    const out = withBrokerMetrics([row('BBCA'), row('TLKM')], new Map([['BBCA', m(20261113)]]), S);
    expect(BROKER_KEYS.map(k => out[1].metrics[k])).toEqual([null, null, null, null]);
    expect(out[0].metrics.brokerAccum5d).toBe(1);
  });

  it('leaves them null when the row is more than 6 sessions old', () => {
    const at = (date: number) => withBrokerMetrics([row('A')], new Map([['A', m(date)]]), S)[0].metrics.brokerAccum5d;
    expect(at(S[3])).toBe(1);      // 6 sessions after it
    expect(at(S[2])).toBeNull();   // 7 sessions after it
  });

  it('counts the sessions after a date that is not one of them', () => {
    expect(withBrokerMetrics([row('A')], new Map([['A', m(20261104)]]), S)[0].metrics.brokerAccum5d).toBeNull();
    expect(withBrokerMetrics([row('A')], new Map([['A', m(20261105)]]), S)[0].metrics.brokerAccum5d).toBe(1);
    expect(withBrokerMetrics([row('A')], new Map([['A', m(20261001)]]), S)[0].metrics.brokerAccum5d).toBeNull();
  });

  it('fills nothing without sessions', () => {
    expect(withBrokerMetrics([row('A')], new Map([['A', m(20261113)]]), [])[0].metrics.brokerAccum5d).toBeNull();
  });

  it('does not change the rows it was given', () => {
    const input = [row('BBCA')];
    const out = withBrokerMetrics(input, new Map([['BBCA', m(20261113)]]), S);
    expect(input[0].metrics.brokerAccum5d).toBeNull();
    expect(out[0]).not.toBe(input[0]);
    expect(out[0].metrics).not.toBe(input[0].metrics);
  });
});

describe('screenerBrokers', () => {
  it('counts the stale stocks and the newest date', () => {
    expect(screenerBrokers(true, [row('A'), row('B'), row('C')], new Map([['A', m(20261113)], ['B', m(20261001)]]), S))
      .toEqual({ enabled: true, through: 20261113, stale: 2 });
  });

  it('has no date without a metrics row of a listed stock, and counts every stock stale', () => {
    expect(screenerBrokers(false, [row('A'), row('B')], new Map([['Z', m(20261113)]]), S)).toEqual({ enabled: false, through: null, stale: 2 });
  });
});
