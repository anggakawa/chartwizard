import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { flowDayStatuses, flowRange, indexDatesFrom, newestIndexDates, storeFlowDay } from '../../../src/main/db/foreign-flow';
import { openDb, type Db } from '../../../src/main/db/open';
import { INDEX_CODE } from '../../../src/shared/data-types';
import { seedTickers } from '../../helpers/app-db';

const ISO = '2026-10-16T11:00:00.000Z';
const rows = [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }, { code: 'TLKM', buy: 0, sell: 7, avgPrice: 3000 }];
const bar = (code: string, date: number) => ({ code, date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 0, suspect: false });

let db: Db;
beforeEach(() => { db = openDb(':memory:'); });
afterEach(() => { db.close(); });

describe('foreign flow storage', () => {
  it('stores a day and its status together, and reads one stock back', () => {
    storeFlowDay(db, 20261016, rows, ISO);
    expect(flowDayStatuses(db, 20261001)).toEqual(new Map([[20261016, 'ok']]));
    expect(flowRange(db, 'BBCA', 20261001)).toEqual([{ date: 20261016, buy: 10, sell: 4, avgPrice: 5000 }]);
  });

  it('storing a day twice leaves one copy, and drops rows the second answer lacks', () => {
    storeFlowDay(db, 20261016, rows, ISO);
    storeFlowDay(db, 20261016, [rows[0]], ISO);
    expect(db.prepare('SELECT COUNT(*) FROM foreign_flow').pluck().get()).toBe(1);
  });

  it('does not fail on a stock listed twice', () => {
    expect(() => storeFlowDay(db, 20261016, [rows[0], { ...rows[0], buy: 99 }], ISO)).not.toThrow();
    expect(flowRange(db, 'BBCA', 0)[0].buy).toBe(99);
  });

  it('a day stored with no rows is empty', () => {
    storeFlowDay(db, 20261002, [], ISO);
    expect(flowDayStatuses(db, 0).get(20261002)).toBe('empty');
  });

  it('reads one stock oldest first, from the given date on', () => {
    storeFlowDay(db, 20261016, rows, ISO);
    storeFlowDay(db, 20261014, rows, ISO);
    storeFlowDay(db, 20261001, rows, ISO);
    expect(flowRange(db, 'BBCA', 20261010).map(r => r.date)).toEqual([20261014, 20261016]);
    expect(flowDayStatuses(db, 20261010).size).toBe(2);
  });

  it('reads final index dates only', () => {
    seedTickers(db, {});
    upsertBars(db, [20261001, 20261002, 20261005].map(d => bar(INDEX_CODE, d)));
    db.prepare('INSERT INTO bars_live (code, date, open, high, low, close, adj_close, volume, as_of) VALUES (?, 20261006, 1, 1, 1, 1, 1, 0, 0)').run(INDEX_CODE);
    expect(indexDatesFrom(db, 20261002)).toEqual([20261002, 20261005]);
    expect(newestIndexDates(db, 2)).toEqual([20261002, 20261005]);
  });
});
