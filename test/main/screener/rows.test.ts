import { afterEach, beforeEach, expect, it } from 'vitest';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { openArtharaDb, replaceClassification, storeFlowPage, type ClassificationRow } from '../../../src/main/db/arthara';
import { replaceSnapshot } from '../../../src/main/db/companies';
import { newestIndexDates, storeFlowDay } from '../../../src/main/db/foreign-flow';
import { openDb, type Db } from '../../../src/main/db/open';
import { enableFlow } from '../../../src/main/flow/settings';
import { screenerRows } from '../../../src/main/screener/rows';
import { seedTickers } from '../../helpers/app-db';
import { synth } from '../../helpers/synth';

let db: Db;
let ax: Db;
beforeEach(() => {
  db = openDb(':memory:');
  ax = openArtharaDb(':memory:');
  seedTickers(db, { BBCA: synth([100, 130, 100, 112, 99, 115]), TLKM: synth([100, 130, 100, 112, 99, 115]) });
});
afterEach(() => { db.close(); ax.close(); });

const row = (code: string, rows = screenerRows(db, 'IDX', ax)) => rows.find(r => r.code === code)!;
/** Exact flow for BBCA over `dates`: +10 a session (buy 15, sell 5), with coverage of them. */
const coverBbca = (dates: readonly number[], net = true) => storeFlowPage(
  ax, net ? dates.map(date => ({ code: 'BBCA', date, buyVal: 15, sellVal: 5 })) : [], [{ code: 'BBCA', first: dates[0], through: dates.at(-1)! }],
);

it('the rows are unchanged without an Arthara database and with the flow mode off', () => {
  enableFlow(db);
  const sessions = newestIndexDates(db, 20);
  for (const date of sessions.slice(-5)) storeFlowDay(db, date, [{ code: 'BBCA', buy: 3, sell: 1, avgPrice: 100 }], '2026-10-12T11:00:00.000Z');
  coverBbca(sessions);
  const plain = screenerRows(db);
  expect(row('BBCA', plain).metrics.foreignNet1d).toBe(200);
  expect(screenerRows(db, 'IDX', null)).toEqual(plain);
  writeArtharaSettings(db, { flowMode: 'off' });
  expect(screenerRows(db, 'IDX', ax)).toEqual(plain);
});

it('a stock with exact coverage gets its flow metrics from Arthara', () => {
  writeArtharaSettings(db, { flowMode: 'weekly' });
  coverBbca(newestIndexDates(db, 20));
  expect(row('BBCA').metrics).toMatchObject({ foreignNet1d: 10, foreignNet5d: 50, foreignNet20d: 200, foreignStreak: 20 });
  expect(row('TLKM').metrics.foreignNet1d).toBeNull();   // no coverage, no idx day
});

it('a covered session without a row is a zero, not the idx.co.id estimate', () => {
  enableFlow(db);
  const [newest] = newestIndexDates(db, 1);
  storeFlowDay(db, newest, [{ code: 'BBCA', buy: 1, sell: 0, avgPrice: 100 }, { code: 'TLKM', buy: 1, sell: 0, avgPrice: 100 }], '2026-10-12T11:00:00.000Z');
  coverBbca([newest], false);
  expect(row('BBCA').metrics.foreignNet1d).toBe(0);
  expect(row('TLKM').metrics.foreignNet1d).toBe(100);    // outside any coverage: the estimate
});

it('an idx.co.id estimate fills the sessions before the coverage', () => {
  enableFlow(db);
  const sessions = newestIndexDates(db, 5);
  for (const date of sessions) storeFlowDay(db, date, [{ code: 'BBCA', buy: 1, sell: 0, avgPrice: 100 }], '2026-10-12T11:00:00.000Z');
  coverBbca(sessions.slice(-2));
  expect(row('BBCA').metrics).toMatchObject({ foreignNet1d: 10, foreignNet5d: 320, foreignStreak: 5 });
});
