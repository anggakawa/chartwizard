// The broker rotation read from the two databases: which session it ends at, which sessions and stocks it reads, and what it returns.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrokerRow } from '../../../src/main/arthara/client';
import { newestSessions } from '../../../src/main/arthara/universe';
import { brokerRotation, coveredSessions, rotationAsOf } from '../../../src/main/broker-rotation/rows';
import { openArtharaDb, storeBrokerPage } from '../../../src/main/db/arthara';
import { upsertBars } from '../../../src/main/db/bars';
import { openDb, type Db } from '../../../src/main/db/open';
import { seedTickers } from '../../helpers/app-db';
import { barsFromCloses } from '../../helpers/synth';

const BN = 1e9;
const span = (code: string, first: number, through: number) => ({ code, first, through });

describe('rotationAsOf', () => {
  it('is the newest session at least half of the covered stocks reach', () => {
    expect(rotationAsOf([])).toBeNull();
    expect(rotationAsOf([span('A', 1, 9)])).toBe(9);
    expect(rotationAsOf([span('A', 1, 9), span('B', 1, 8)])).toBe(9);
    expect(rotationAsOf([span('A', 1, 9), span('B', 1, 8), span('C', 1, 8)])).toBe(8);
    expect(rotationAsOf([span('A', 1, 9), span('B', 1, 9), span('C', 1, 8), span('D', 1, 7)])).toBe(9);
  });
});

describe('coveredSessions', () => {
  it('drops the old sessions only a minority of the stocks have rows from', () => {
    const current = [span('A', 1, 9), span('B', 5, 9), span('C', 5, 9)];
    expect(coveredSessions([3, 4, 5, 6, 7, 8, 9], current)).toEqual([5, 6, 7, 8, 9]);
    expect(coveredSessions([3, 4, 5], [span('A', 1, 9), span('B', 5, 9)])).toEqual([3, 4, 5]);
    expect(coveredSessions([3, 4], [span('B', 5, 9)])).toEqual([]);
  });
});

describe('brokerRotation', () => {
  let db: Db, ax: Db;
  let sessions: number[];
  const row = (code: string, date: number, broker: string, buy: number, sell: number): BrokerRow =>
    ({ code, date, broker, desk: 0, buyVol: 0, buyVal: buy * BN, sellVol: 0, sellVal: sell * BN });
  /** One row a broker on each of `dates`, stored with coverage over them. */
  const store = (code: string, dates: readonly number[], brokers: Record<string, [buy: number, sell: number]>): void => {
    const rows = dates.flatMap(d => Object.entries(brokers).map(([b, [buy, sell]]) => row(code, d, b, buy, sell)));
    storeBrokerPage(ax, rows, [{ code, first: dates[0], through: dates[dates.length - 1] }]);
  };

  beforeEach(() => {
    db = openDb(':memory:');
    ax = openArtharaDb(':memory:');
    const closes = (n: number): number[] => Array.from({ length: n }, (_, i) => 1000 + (i % 5));
    seedTickers(db, {
      AAAA: barsFromCloses(closes(60), { start: 20260105, vol: 1e6 }), LATE: barsFromCloses(closes(60), { start: 20260105, vol: 1e6 }),
      THIN: barsFromCloses(closes(60), { start: 20260105, vol: 1e6 }), HALF: barsFromCloses(closes(60), { start: 20260105, vol: 1e6 }),
    });
    sessions = newestSessions(db, 20);
  });
  afterEach(() => { db.close(); ax.close(); });

  it('is empty while no stock has broker rows', () => {
    expect(brokerRotation(db, ax)).toEqual({ asOf: null, windows: { recent: [], base: [], timing: [] }, stocks: [], reports: [], skipped: 0 });
  });

  it('reads the stocks covered over the whole window and counts the rest as skipped', () => {
    store('AAAA', sessions, { YP: [1, 0], ZP: [0.2, 1], XL: [0, 0.2] });
    store('LATE', sessions.slice(0, 19), { YP: [1, 0], ZP: [0, 1] });       // stops a session short
    store('HALF', sessions.slice(10), { YP: [1, 0], ZP: [0, 1] });          // starts inside the windows
    store('THIN', sessions, { YP: [0.1, 0], ZP: [0, 0.1] });                // trades under the minimum turnover
    const r = brokerRotation(db, ax);
    expect(r.asOf).toBe(sessions[19]);
    expect(r.windows).toEqual({ recent: sessions.slice(15), base: sessions.slice(0, 15), timing: sessions.slice(10) });
    expect(r.stocks.map(s => s.code)).toEqual(['AAAA']);
    expect(r.skipped).toBe(3);
  });

  it('gives a stock its price state, its sides and its brokers largest first', () => {
    store('AAAA', sessions, { YP: [1, 0], ZP: [0.2, 1], XL: [0, 0.2] });
    const [s] = brokerRotation(db, ax).stocks;
    expect(s).toMatchObject({
      code: 'AAAA', name: 'AAAA Tbk', turnover5: 6 * BN, nBuy: 1, nSell: 2,
      buyers: [{ broker: 'YP', net: 5 * BN }], sellers: [{ broker: 'ZP', net: -4 * BN }, { broker: 'XL', net: -1 * BN }],
    });
    expect(s.state.close).toBe(1004);
    expect(s.state.returns).toHaveLength(10);
    expect(s.buy).toEqual([{ broker: 'YP', net5: 5 * BN, net15: 15 * BN, delta: 0, conviction: 1, footprint: 5 / 6, daily: Array(10).fill(BN) }]);
    expect(s.sell.map(f => [f.broker, f.net5])).toEqual([['ZP', -4 * BN], ['XL', -1 * BN]]);
    expect(s.sell[0].conviction).toBeCloseTo(-0.8 / 1.2);
  });

  it('reports every broker with rows, largest gross first', () => {
    store('AAAA', sessions, { YP: [1, 0], ZP: [0.2, 1], XL: [0, 0.2] });
    const r = brokerRotation(db, ax);
    expect(r.reports.map(x => [x.broker, x.gross5, x.net5])).toEqual([['ZP', 6 * BN, -4 * BN], ['YP', 5 * BN, 5 * BN], ['XL', 1 * BN, -1 * BN]]);
    expect(r.reports[1].entries.map(e => [e.code, e.tag])).toEqual([['AAAA', 'adding']]);
    expect(r.reports[1].topBuys).toEqual([{ code: 'AAAA', net: 5 * BN }]);
  });

  it('ends at the session most stocks reach, not the one a few have got to', () => {
    store('AAAA', sessions.slice(0, 19), { YP: [1, 0], ZP: [0, 1] });
    store('LATE', sessions.slice(0, 19), { YP: [1, 0], ZP: [0, 1] });
    store('HALF', sessions, { YP: [1, 0], ZP: [0, 1] });
    const r = brokerRotation(db, ax);
    expect(r.asOf).toBe(sessions[18]);
    expect(r.windows.recent).toEqual(sessions.slice(14, 19));
    expect(r.stocks.map(s => s.code).sort()).toEqual(['AAAA', 'HALF', 'LATE']);
    // HALF's row on the newest session is past the as-of and is not counted.
    expect(r.stocks.find(s => s.code === 'HALF')!.turnover5).toBe(5 * BN);
  });

  it('shortens the windows to the sessions most stocks have rows from', () => {
    for (const code of ['AAAA', 'LATE', 'HALF']) store(code, sessions.slice(12), { YP: [1, 0], ZP: [0, 1] });
    const r = brokerRotation(db, ax);
    expect(r.windows).toEqual({ recent: sessions.slice(15), base: sessions.slice(12, 15), timing: sessions.slice(12) });
    expect(r.stocks).toHaveLength(3);
    // Eight sessions are under the ten the timing needs.
    expect(r.reports.find(x => x.broker === 'YP')!.entries[0].timing).toBeNull();
  });

  it('skips a stock without a bar on the as-of, and one whose only bar there is suspect', () => {
    store('AAAA', sessions, { YP: [1, 0], ZP: [0, 1] });
    store('LATE', sessions, { YP: [1, 0], ZP: [0, 1] });
    upsertBars(db, [{ code: 'LATE', date: sessions[19], open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, suspect: true }]);
    store('GONE', sessions, { YP: [1, 0], ZP: [0, 1] });                    // no ticker and no bars
    const r = brokerRotation(db, ax);
    expect(r.stocks.map(s => s.code)).toEqual(['AAAA']);
    expect(r.skipped).toBe(2);
  });
});
