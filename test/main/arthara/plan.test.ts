import { describe, expect, it } from 'vitest';
import {
  dueGroups, historyTarget, historyWindow, monthlyEstimate, seenAsOf, sessionsBehind, sweepNeed, weekdaysLeft,
} from '../../../src/main/arthara/plan';
import type { Coverage } from '../../../src/main/db/arthara';

const S = [20261102, 20261103, 20261104, 20261105, 20261106, 20261109, 20261110, 20261111, 20261112, 20261113];
const cov = (through: number, first = 20261001): Coverage => ({ first, through, atFloor: false, skipUntil: null });
const covered = (codes: string[], through: number): Map<string, Coverage> => new Map(codes.map(c => [c, cov(through)]));
const base = {
  mode: 'daily' as const, codes: ['A', 'B', 'C', 'D'], liquid: new Set<string>(), coverage: covered(['A', 'B', 'C', 'D'], 20261112),
  sessions: S, asOf: 20261113, today: 20261114, batch: 3,
};

describe('sessionsBehind', () => {
  it('counts the sessions a stock is behind', () => {
    expect(sessionsBehind(S, 20261113, 20261113)).toBe(0);
    expect(sessionsBehind(S, 20261112, 20261113)).toBe(1);
    expect(sessionsBehind(S, 20261106, 20261113)).toBe(5);
    expect(sessionsBehind(S, 20261113, 20261112)).toBe(0);
  });
});

describe('dueGroups', () => {
  it('off and open are never due', () => {
    expect(dueGroups({ ...base, mode: 'off' })).toEqual([]);
    expect(dueGroups({ ...base, mode: 'open' })).toEqual([]);
  });

  it('daily: every stock behind by one session, in threes, in value order', () => {
    expect(dueGroups(base)).toEqual([{ codes: ['A', 'B', 'C'], through: 20261112 }, { codes: ['D'], through: 20261112 }]);
  });

  it('daily: a stock that is up to date is not due', () => {
    const coverage = covered(['A', 'B', 'C'], 20261112).set('D', cov(20261113));
    expect(dueGroups({ ...base, coverage })).toEqual([{ codes: ['A', 'B', 'C'], through: 20261112 }]);
  });

  it('weekly: due at 5 sessions behind, not at 4', () => {
    const coverage = new Map([['A', cov(20261106)], ['B', cov(20261109)]]);
    expect(dueGroups({ ...base, mode: 'weekly', codes: ['A', 'B'], coverage })).toEqual([{ codes: ['A'], through: 20261106 }]);
  });

  it('liquidDaily: liquid stocks first and daily, the rest weekly', () => {
    const coverage = new Map([['A', cov(20261112)], ['B', cov(20261106)], ['C', cov(20261112)], ['D', cov(20261112)]]);
    const g = dueGroups({ ...base, mode: 'liquidDaily', liquid: new Set(['A', 'C']), coverage });
    expect(g).toEqual([{ codes: ['A', 'C'], through: 20261112 }, { codes: ['B'], through: 20261106 }]);
  });

  it('groups share one through, newest through first, stocks without coverage last', () => {
    const coverage = new Map([['A', cov(20261110)], ['C', cov(20261112)], ['D', cov(20261110)], ['E', cov(20261112)]]);
    const g = dueGroups({ ...base, codes: ['A', 'B', 'C', 'D', 'E'], coverage });
    expect(g).toEqual([{ codes: ['C', 'E'], through: 20261112 }, { codes: ['A', 'D'], through: 20261110 }, { codes: ['B'], through: null }]);
  });

  it('a stock without coverage is always due, in its part', () => {
    const g = dueGroups({ ...base, mode: 'liquidDaily', codes: ['A', 'B'], liquid: new Set(['B']), coverage: new Map() });
    expect(g).toEqual([{ codes: ['B'], through: null }, { codes: ['A'], through: null }]);
  });

  it('leaves a skipped stock out until its date', () => {
    const coverage = covered(['A', 'B', 'C', 'D'], 20261112).set('B', { ...cov(20261112), skipUntil: 20261120 });
    expect(dueGroups({ ...base, coverage })).toEqual([{ codes: ['A', 'C', 'D'], through: 20261112 }]);
    expect(dueGroups({ ...base, coverage, today: 20261120 })).toEqual([
      { codes: ['A', 'B', 'C'], through: 20261112 }, { codes: ['D'], through: 20261112 },
    ]);
  });

  it('a skip without coverage also leaves the stock out', () => {
    const coverage = new Map<string, Coverage>([['A', { first: null, through: null, atFloor: false, skipUntil: 20261120 }]]);
    expect(dueGroups({ ...base, codes: ['A', 'B'], coverage })).toEqual([{ codes: ['B'], through: null }]);
  });

  it('a batch of 1 gives groups of one', () => {
    expect(dueGroups({ ...base, codes: ['A', 'B'], batch: 1 })).toEqual([
      { codes: ['A'], through: 20261112 }, { codes: ['B'], through: 20261112 },
    ]);
  });

  it('gives no group without sessions', () => {
    expect(dueGroups({ ...base, sessions: [], asOf: 20261113 })).toEqual([]);
  });
});

describe('estimates', () => {
  it('estimates a month', () => {
    expect(monthlyEstimate('off', 843, 359)).toBe(0);
    expect(monthlyEstimate('open', 843, 359)).toBe(0);
    expect(monthlyEstimate('weekly', 843, 359)).toBe(1208); // 281 × 4.3
    expect(monthlyEstimate('liquidDaily', 843, 359)).toBe(3217); // 120 × 21 + 162 × 4.3
    expect(monthlyEstimate('daily', 843, 359)).toBe(5901); // 281 × 21
    expect(monthlyEstimate('daily', 0, 0)).toBe(0);
  });

  it('counts what the sweeps still need', () => {
    expect(sweepNeed('liquidDaily', 843, 359, 10)).toBe(120 * 10 + 162 * 2);
    expect(sweepNeed('weekly', 843, 359, 3)).toBe(281); // ceil(3 / 5) = 1 week
    expect(sweepNeed('open', 843, 359, 10)).toBe(0);
    expect(sweepNeed('daily', 843, 359, 0)).toBe(0);
  });
});

describe('weekdaysLeft', () => {
  it('counts weekdays to the reset in WIB', () => {
    expect(weekdaysLeft(20261116, '2026-12-16T08:58:32Z')).toBe(22); // Tue 17 Nov … Wed 16 Dec
    expect(weekdaysLeft(20261216, '2026-12-16T08:58:32Z')).toBe(0);
    expect(weekdaysLeft(20261116, '2026-11-16T18:00:00Z')).toBe(1); // 01:00 WIB on Tue 17 Nov
  });
});

describe('seenAsOf', () => {
  it('the seen as-of is the oldest among the swept datasets', () => {
    expect(seenAsOf({ brokers: 20261116, flow: 20261113 }, { brokers: 'daily', flow: 'weekly' })).toBe(20261113);
    expect(seenAsOf({ brokers: 20261116, flow: 20261113 }, { brokers: 'daily', flow: 'open' })).toBe(20261116);
    expect(seenAsOf({ brokers: 20261116, flow: null }, { brokers: 'daily', flow: 'daily' })).toBeNull();
    expect(seenAsOf({ brokers: 20261116, flow: 20261116 }, { brokers: 'open', flow: 'off' })).toBeNull();
  });
});

describe('history', () => {
  it('finds the history target', () => {
    expect(historyTarget(S, 3)).toBe(20261110);
    expect(historyTarget(S, 60)).toBe(20261102);
    expect(historyTarget([], 60)).toBeNull();
  });

  it("sizes a history window by the stock's rows a session", () => {
    expect(historyWindow(S, 20261113, 20261102, 1000)).toEqual({ from: 20261106, to: 20261112 }); // floor(4000 / 1000) = 4 → at least 5
    expect(historyWindow(S, 20261113, 20261110, 1000)).toEqual({ from: 20261110, to: 20261112 }); // not before the target
    expect(historyWindow(S, 20261102, 20261102, 50)).toBeNull();
  });

  it('takes more sessions when a session has few rows', () => {
    expect(historyWindow(S, 20261113, 20261102, 100)).toEqual({ from: 20261102, to: 20261112 });
  });
});
