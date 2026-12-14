import { beforeEach, describe, expect, it } from 'vitest';
import { brokerAccumulation, foreignDeskNet, metricWindow, refreshBrokerMetrics } from '../../../src/main/arthara/metrics';
import { listBrokerMetrics, openArtharaDb, storeBrokerPage, type StoredBrokerRow } from '../../../src/main/db/arthara';
import type { Db } from '../../../src/main/db/open';

const S = [20261102, 20261103, 20261104, 20261105, 20261106, 20261109, 20261110, 20261111, 20261112, 20261113];
const d = S[9];

const r = (date: number, broker: string, desk: 0 | 1, buyVal: number, sellVal: number, buyVol = buyVal / 100, sellVol = sellVal / 100): StoredBrokerRow => ({
  date, broker, desk, buyVal, sellVal, buyVol, sellVol,
});

/** `n` session dates in ascending order; not real calendar days, only ordered integers. */
const sessionsOf = (n: number): number[] => Array.from({ length: n }, (_, i) => 20261001 + i);

describe('brokerAccumulation', () => {
  it('the three largest net buyers against the three largest net sellers, over total buy value', () => {
    const rows = [r(d, 'A', 0, 500, 100), r(d, 'B', 0, 300, 0), r(d, 'C', 0, 200, 50), r(d, 'D', 0, 100, 90),
      r(d, 'W', 0, 0, 400), r(d, 'X', 0, 0, 300), r(d, 'Y', 0, 0, 100), r(d, 'Z', 0, 0, 60)];
    expect(brokerAccumulation(rows)).toBeCloseTo(((400 + 300 + 150 - 400 - 300 - 100) / 1100) * 100, 10);
  });

  it("adds a broker's two desks and its days before ranking", () => {
    // A: local +100 on one day, foreign -100 on the next: net 0, so on neither side. B is the only buyer, W the only seller.
    const rows = [r(S[8], 'A', 0, 100, 0), r(S[9], 'A', 1, 0, 100), r(d, 'B', 0, 50, 0), r(d, 'W', 0, 0, 20)];
    expect(brokerAccumulation(rows)).toBeCloseTo(((50 - 20) / 150) * 100, 10);
  });

  it('with fewer than three on a side uses those there are', () => {
    const rows = [r(d, 'A', 0, 200, 0), r(d, 'B', 0, 100, 0), r(d, 'W', 0, 0, 50)];
    expect(brokerAccumulation(rows)).toBeCloseTo(((200 + 100 - 50) / 300) * 100, 10);
  });

  it('is null when nothing was bought', () => {
    expect(brokerAccumulation([])).toBeNull();
    expect(brokerAccumulation([r(d, 'A', 0, 0, 100)])).toBeNull();
  });
});

describe('foreignDeskNet', () => {
  it('counts desk 1 only', () => {
    expect(foreignDeskNet([r(d, 'A', 1, 500, 100), r(d, 'A', 0, 900, 0)])).toBe(400);
  });
});

describe('metricWindow', () => {
  it('is null when the window reaches before the coverage', () => {
    expect(metricWindow(S, 20261102, 20261113, 5)).toEqual([20261109, 20261110, 20261111, 20261112, 20261113]);
    expect(metricWindow(S, 20261110, 20261113, 5)).toBeNull();
    expect(metricWindow(S, 20261102, 20261106, 5)).toEqual([20261102, 20261103, 20261104, 20261105, 20261106]);
  });
});

describe('refreshBrokerMetrics', () => {
  let ax: Db;
  beforeEach(() => {
    ax = openArtharaDb(':memory:');
  });

  it("writes the metrics row with the stock's through", () => {
    const sessions = sessionsOf(20);
    const rows = sessions.flatMap((s) => [{ code: 'BBCA', ...r(s, 'A', 0, 500, 0) }, { code: 'BBCA', ...r(s, 'W', 1, 0, 300) }]);
    storeBrokerPage(ax, rows, [{ code: 'BBCA', first: sessions[0], through: sessions[19] }]);
    refreshBrokerMetrics(ax, 'BBCA', sessions);
    const m = listBrokerMetrics(ax).get('BBCA')!;
    expect(m.date).toBe(sessions[19]);
    expect(m.accum5).toBeCloseTo(((500 - 300) / 500) * 100, 10);
    expect(m.accum20).toBeCloseTo(((500 - 300) / 500) * 100, 10);
    expect(m.fdesk5).toBe(-300 * 5);
    expect(m.fdesk20).toBe(-300 * 20);
  });

  it('writes nulls for a window the coverage is too short for', () => {
    const sessions = sessionsOf(20);
    const covered = sessions.slice(15);
    const rows = covered.map((s) => ({ code: 'BBCA', ...r(s, 'A', 1, 500, 100) }));
    storeBrokerPage(ax, rows, [{ code: 'BBCA', first: covered[0], through: covered[4] }]);
    refreshBrokerMetrics(ax, 'BBCA', sessions);
    const m = listBrokerMetrics(ax).get('BBCA')!;
    expect(m.date).toBe(covered[4]);
    expect(typeof m.accum5).toBe('number');
    expect(m.fdesk5).toBe(400 * 5);
    expect(m.accum20).toBeNull();
    expect(m.fdesk20).toBeNull();
  });

  it('does nothing for a stock without coverage', () => {
    refreshBrokerMetrics(ax, 'BBCA', S);
    expect(listBrokerMetrics(ax).size).toBe(0);
  });
});
