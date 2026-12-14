import { describe, expect, it } from 'vitest';
import type { Coverage } from '../../../src/main/db/arthara';
import { coveredSessions, doneRun, sessionOrder, widen } from '../../../src/main/invezgo/plan';

const S = [1, 2, 3, 4, 5, 6, 7, 8];
const cov = (first: number | null, through: number | null, atFloor = false): Coverage => ({ first, through, atFloor, skipUntil: null });
const map = (o: Record<string, Coverage>): Map<string, Coverage> => new Map(Object.entries(o));

describe('coveredSessions', () => {
  it('holds the sessions inside every stock’s coverage of every dataset', () => {
    const brokers = map({ A: cov(2, 7), B: cov(3, 8) });
    const flow = map({ A: cov(1, 6), B: cov(1, 8) });
    expect([...coveredSessions(S, ['A', 'B'], [brokers, flow])]).toEqual([3, 4, 5, 6]);
  });

  it('holds none when a stock has no coverage, only a skip, or there are no stocks', () => {
    expect(coveredSessions(S, ['A', 'B'], [map({ A: cov(1, 8) })]).size).toBe(0);
    expect(coveredSessions(S, ['A'], [map({ A: cov(null, null) })]).size).toBe(0);
    expect(coveredSessions(S, [], [map({})]).size).toBe(0);
  });
});

describe('doneRun', () => {
  it('is null with no done session', () => {
    expect(doneRun(S, new Set())).toBeNull();
  });

  it('is the newest done session and the consecutive done sessions before it', () => {
    expect(doneRun(S, new Set([1, 2, 5, 6, 7]))).toEqual({ first: 5, last: 7 });
    expect(doneRun(S, new Set([8]))).toEqual({ first: 8, last: 8 });
    expect(doneRun(S, new Set(S))).toEqual({ first: 1, last: 8 });
  });
});

describe('sessionOrder', () => {
  it('starts at the newest session and goes down when nothing is done', () => {
    expect(sessionOrder([5, 6, 7, 8], null, new Set())).toEqual({ up: [], down: [8, 7, 6, 5] });
  });

  it('goes up from the run, oldest first, then down from it, newest first', () => {
    const done = new Set([5, 6]);
    expect(sessionOrder([2, 3, 4, 5, 6, 7, 8], doneRun(S, done), done)).toEqual({ up: [7, 8], down: [4, 3, 2] });
  });

  it('leaves out a done session below the run', () => {
    const done = new Set([2, 5, 6]);
    expect(sessionOrder([1, 2, 3, 4, 5, 6], doneRun(S, done), done)).toEqual({ up: [], down: [4, 3, 1] });
  });
});

describe('widen', () => {
  const run = { first: 5, last: 7 };

  it('gives a stock without coverage, or with only a skip, the run', () => {
    expect(widen(null, run, S)).toEqual({ first: 5, through: 7, clearFloor: false });
    expect(widen(cov(null, null), run, S)).toEqual({ first: 5, through: 7, clearFloor: false });
  });

  it('joins coverage that overlaps the run', () => {
    expect(widen(cov(2, 6, true), run, S)).toEqual({ first: 2, through: 7, clearFloor: false });
    expect(widen(cov(6, 8), run, S)).toEqual({ first: 5, through: 8, clearFloor: false });
  });

  it('joins coverage that touches the run on either side', () => {
    expect(widen(cov(2, 4), run, S)).toEqual({ first: 2, through: 7, clearFloor: false });
    expect(widen(cov(8, 8), run, S)).toEqual({ first: 5, through: 8, clearFloor: false });
  });

  it('touches across a weekend: no session lies between', () => {
    expect(widen(cov(20261110, 20261113), { first: 20261116, last: 20261117 }, [20261112, 20261113, 20261116, 20261117]))
      .toEqual({ first: 20261110, through: 20261117, clearFloor: false });
  });

  it('replaces coverage that ends before the run with a session between, and clears its floor', () => {
    expect(widen(cov(1, 3, true), run, S)).toEqual({ first: 5, through: 7, clearFloor: true });
  });

  it('leaves coverage that starts after the run with a session between', () => {
    expect(widen(cov(8, 8), { first: 5, last: 6 }, S)).toBeNull();
  });

  it('leaves coverage that already holds the run', () => {
    expect(widen(cov(2, 8), run, S)).toBeNull();
  });
});
