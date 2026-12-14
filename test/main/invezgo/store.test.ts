import { beforeEach, describe, expect, it } from 'vitest';
import type { BrokerRow } from '../../../src/main/arthara/client';
import {
  brokerNameMap, brokerRange, flowExactRange, getCoverage, listBrokerMetrics, openArtharaDb, replaceBrokerNames, setSkip, storeBrokerPage,
  storeFlowPage,
} from '../../../src/main/db/arthara';
import type { Db } from '../../../src/main/db/open';
import {
  doneDays, doneDaysCount, dropSession, finishSession, invezgoBrokers, invezgoDone, replaceInvezgoBrokers, stagedParts, stagePart,
} from '../../../src/main/invezgo/store';

const S = [20261109, 20261110, 20261111, 20261112, 20261113, 20261116, 20261117, 20261118, 20261119];
const D = S[8];
const UNIVERSE = ['BBCA', 'BBRI'];
const LISTED = new Set(['BBCA', 'BBRI', 'JELI']);

let ax: Db;
beforeEach(() => {
  ax = openArtharaDb(':memory:');
  replaceInvezgoBrokers(ax, [{ code: 'CC', name: 'Mandiri' }, { code: 'ZP', name: 'Maybank' }]);
});

const row = (code: string, date: number, broker: string, desk: 0 | 1, buyVal: number, sellVal = 0): BrokerRow =>
  ({ code, date, broker, desk, buyVol: buyVal / 100, buyVal, sellVol: sellVal / 100, sellVal });
const finish = (date: number, sessions = S) => finishSession(ax, { date, listed: LISTED, universe: UNIVERSE, sessions, finishedAt: 'now' });
/** Stages both desks of both brokers for `date`: CC buys BBCA on both desks, ZP sells BBRI on the foreign desk and trades a warrant. */
function stageAll(date: number): void {
  stagePart(ax, { date, broker: 'CC', desk: 1 }, [row('BBCA', date, 'CC', 1, 500)]);
  stagePart(ax, { date, broker: 'CC', desk: 0 }, [row('BBCA', date, 'CC', 0, 300), row('JELI', date, 'CC', 0, 100)]);
  stagePart(ax, { date, broker: 'ZP', desk: 1 }, [row('BBCA', date, 'ZP', 1, 200), row('BBRI', date, 'ZP', 1, 0, 700)]);
  stagePart(ax, { date, broker: 'ZP', desk: 0 }, [row('BBCA-W', date, 'ZP', 0, 900)]);
}

describe('staging a part', () => {
  it('keeps the part’s key with and without rows, and nothing of it is visible to a reader', () => {
    stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'CC', 1, 500)]);
    stagePart(ax, { date: D, broker: 'CC', desk: 0 }, []);
    expect([...stagedParts(ax, D)].sort()).toEqual(['CC:0', 'CC:1']);
    expect(brokerRange(ax, 'BBCA', 0, 99999999)).toEqual([]);
    expect(getCoverage(ax, 'brokers', 'BBCA')).toBeNull();
    expect(doneDays(ax).size).toBe(0);
  });

  it('replaces what a part staged when it is read again', () => {
    stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'CC', 1, 500), row('BBRI', D, 'CC', 1, 100)]);
    stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'CC', 1, 900)]);
    expect(ax.prepare('SELECT code, buy_val FROM invezgo_stage').all()).toEqual([{ code: 'BBCA', buy_val: 900 }]);
  });

  it('refuses a row of another part or with a figure that is not a whole number, storing nothing', () => {
    expect(() => stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'ZP', 1, 500)])).toThrow(/not of the part/);
    expect(() => stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [{ ...row('BBCA', D, 'CC', 1, 500), buyVal: 1.5 }])).toThrow(/whole number/);
    expect(stagedParts(ax, D).size).toBe(0);
  });

  it('forgets a session that was not published', () => {
    stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'CC', 1, 500)]);
    stagePart(ax, { date: S[7], broker: 'CC', desk: 1 }, []);
    dropSession(ax, D);
    expect(stagedParts(ax, D).size).toBe(0);
    expect(ax.prepare('SELECT count(*) FROM invezgo_stage').pluck().get()).toBe(0);
    expect(stagedParts(ax, S[7]).size).toBe(1);
  });
});

describe('the broker list', () => {
  it('adds a missing name to Arthara’s table and never changes one that is there', () => {
    replaceBrokerNames(ax, [{ code: 'CC', name: 'Mandiri Sekuritas', shortName: 'Mandiri Sek', active: true }]);
    replaceInvezgoBrokers(ax, [{ code: 'CC', name: 'MANDIRI' }, { code: 'XX', name: 'NEW MEMBER' }]);
    expect(brokerNameMap(ax)).toEqual(new Map([['CC', 'Mandiri Sek'], ['XX', 'NEW MEMBER']]));
    expect(invezgoBrokers(ax, null)).toEqual(['CC', 'XX']);
  });

  it('orders the members by the value they traded in a session, then by code', () => {
    replaceInvezgoBrokers(ax, [{ code: 'AA', name: 'a' }, { code: 'CC', name: 'c' }, { code: 'ZP', name: 'z' }, { code: 'BB', name: 'b' }]);
    storeBrokerPage(ax, [row('BBCA', D, 'ZP', 0, 900), row('BBCA', D, 'CC', 0, 100, 200)], []);
    expect(invezgoBrokers(ax, D)).toEqual(['ZP', 'CC', 'AA', 'BB']);
  });
});

describe('finishing a session', () => {
  it('throws while a part is missing and stores nothing', () => {
    stagePart(ax, { date: D, broker: 'CC', desk: 1 }, [row('BBCA', D, 'CC', 1, 500)]);
    stagePart(ax, { date: D, broker: 'CC', desk: 0 }, []);
    stagePart(ax, { date: D, broker: 'ZP', desk: 1 }, []);
    expect(() => finish(D)).toThrow(/misses 1 brokers/);
    expect(brokerRange(ax, 'BBCA', 0, 99999999)).toEqual([]);
    expect(stagedParts(ax, D).size).toBe(3);
  });

  it('moves the listed rows into broker_rows, drops the rest, and empties the staging', () => {
    stageAll(D);
    expect(finish(D).rows).toBe(5);
    expect(brokerRange(ax, 'BBCA', D, D).map((r) => [r.broker, r.desk, r.buyVal])).toEqual([['CC', 0, 300], ['CC', 1, 500], ['ZP', 1, 200]]);
    expect(brokerRange(ax, 'JELI', D, D)).toHaveLength(1);
    expect(brokerRange(ax, 'BBCA-W', D, D)).toEqual([]);
    expect(stagedParts(ax, D).size).toBe(0);
    expect(ax.prepare('SELECT count(*) FROM invezgo_stage').pluck().get()).toBe(0);
    expect(doneDaysCount(ax)).toEqual({ sessions: 1, through: D });
    expect(ax.prepare('SELECT rows, finished_at FROM invezgo_days WHERE date = ?').get(D)).toEqual({ rows: 5, finished_at: 'now' });
  });

  it('replaces the rows the session already had', () => {
    storeBrokerPage(ax, [row('BBCA', D, 'OLD', 0, 1), row('BBCA', S[7], 'OLD', 0, 1)], []);
    stageAll(D);
    finish(D);
    expect(brokerRange(ax, 'BBCA', S[7], D).map((r) => `${r.date}:${r.broker}`)).toEqual([`${S[7]}:OLD`, `${D}:CC`, `${D}:CC`, `${D}:ZP`]);
  });

  it('writes exact foreign flow: each stock’s foreign buy and sell over every broker', () => {
    storeFlowPage(ax, [{ code: 'BBCA', date: D, buyVal: 1, sellVal: 1 }, { code: 'GONE', date: D, buyVal: 9, sellVal: 9 }], []);
    stageAll(D);
    finish(D);
    expect(flowExactRange(ax, 'BBCA', D)).toEqual([{ date: D, buyVal: 700, sellVal: 0 }]);
    expect(flowExactRange(ax, 'BBRI', D)).toEqual([{ date: D, buyVal: 0, sellVal: 700 }]);
    expect(flowExactRange(ax, 'GONE', D)).toEqual([]);
    expect(flowExactRange(ax, 'JELI', D)).toEqual([]);
  });
});

describe('coverage after a session', () => {
  const coverage = (code: string, dataset: 'brokers' | 'flow' = 'brokers') => {
    const c = getCoverage(ax, dataset, code);
    return c && [c.first, c.through, c.atFloor];
  };

  it('gives a stock without coverage, or with only a skip, the done run, in both datasets', () => {
    setSkip(ax, 'brokers', 'BBRI', 20270101);
    stageAll(D);
    expect(finish(D).moved.sort()).toEqual(['BBCA', 'BBRI']);
    for (const code of UNIVERSE) {
      expect(coverage(code)).toEqual([D, D, false]);
      expect(coverage(code, 'flow')).toEqual([D, D, false]);
    }
    expect(getCoverage(ax, 'brokers', 'BBRI')?.skipUntil).toBe(20270101);
    expect(getCoverage(ax, 'brokers', 'JELI')).toBeNull(); // outside the universe
  });

  it('grows with the run, down and up', () => {
    for (const date of [S[7], S[6], S[8]]) {
      stageAll(date);
      finish(date);
    }
    expect(coverage('BBCA')).toEqual([S[6], S[8], false]);
  });

  it('joins coverage that touches the run and keeps its floor', () => {
    storeBrokerPage(ax, [], [{ code: 'BBCA', first: S[2], through: S[7] }], true);
    stageAll(D);
    finish(D);
    expect(coverage('BBCA')).toEqual([S[2], D, true]);
  });

  it('gives a stock that was left behind the run’s range: the newer range wins and the floor is cleared', () => {
    storeBrokerPage(ax, [row('BBCA', S[1], 'CC', 0, 100)], [{ code: 'BBCA', first: S[0], through: S[2] }], true);
    stageAll(D);
    finish(D);
    expect(coverage('BBCA')).toEqual([D, D, false]);
    expect(brokerRange(ax, 'BBCA', S[1], S[1])).toHaveLength(1); // the older rows stay stored
  });

  it('counts a session every stock already holds as done, so the run reaches through it', () => {
    storeBrokerPage(ax, [], UNIVERSE.map((code) => ({ code, first: S[5], through: S[7] })));
    storeFlowPage(ax, [], UNIVERSE.map((code) => ({ code, first: S[5], through: S[7] })));
    expect([...invezgoDone(ax, S, UNIVERSE)]).toEqual([S[5], S[6], S[7]]);
    stageAll(D);
    finish(D);
    expect(coverage('BBCA')).toEqual([S[5], D, false]);
  });

  it('leaves coverage alone for a session finished apart from the run', () => {
    stageAll(D);
    finish(D);
    stageAll(S[3]);
    expect(finish(S[3]).moved).toEqual([]);
    expect(coverage('BBCA')).toEqual([D, D, false]);
    expect([...invezgoDone(ax, S, UNIVERSE)]).toEqual([S[3], D]);
  });

  it('computes the broker metrics of the stocks whose coverage moved', () => {
    for (const date of [...S].reverse().slice(0, 5)) {
      stageAll(date);
      finish(date);
    }
    const m = listBrokerMetrics(ax);
    expect(m.get('BBCA')).toMatchObject({ date: D, fdesk5: 3500 });
    expect(m.get('BBRI')).toMatchObject({ date: D, fdesk5: -3500 });
  });
});
