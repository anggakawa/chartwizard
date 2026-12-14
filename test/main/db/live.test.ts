import { afterEach, beforeEach, expect, it } from 'vitest';
import type { StoredBar } from '../../../src/shared/data-types';
import { wibHhMm } from '../../../src/shared/live';
import { upsertBars } from '../../../src/main/db/bars';
import type { LiveBar } from '../../../src/main/db/live';
import { liveAsOfByCode, liveFor, liveInfo, pruneLiveBars, replaceLiveBars } from '../../../src/main/db/live';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';

const T = Date.parse('2026-10-12T06:27:00Z') / 1000;
const bar = (code: string, date: number, asOf = T): LiveBar =>
  ({ code, date, open: 100, high: 110, low: 90, close: 105, adjClose: 105, volume: 1000, asOf });
const final = (code: string, date: number): StoredBar =>
  ({ code, date, open: 100, high: 110, low: 90, close: 100, adjClose: 100, volume: 1000, suspect: false });
const liveCodes = () => db.prepare('SELECT code FROM bars_live ORDER BY code').pluck().all();

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  upsertBars(db, [final('BBCA', 20261012)]);
});
afterEach(() => {
  db.close();
});

it('wibHhMm reads Unix seconds as Jakarta time', () => {
  expect(wibHhMm(T)).toBe('13:27');
  expect(wibHhMm(Date.parse('2026-10-12T17:05:00Z') / 1000)).toBe('00:05');
});

it('bars_all shows a live row only where no final bar has its code and date', () => {
  replaceLiveBars(db, [bar('BBCA', 20261012), bar('TLKM', 20261012)]);
  expect(db.prepare('SELECT code, live FROM bars_all WHERE date = 20261012 ORDER BY code').all())
    .toEqual([{ code: 'BBCA', live: 0 }, { code: 'TLKM', live: 1 }]);
  expect(liveFor(db, 'BBCA')).toBeNull();
  expect(liveFor(db, 'TLKM')).toEqual({ date: 20261012, asOf: T });
  expect([...liveAsOfByCode(db).entries()]).toEqual([['TLKM', T]]);
});

it('replaceLiveBars replaces the whole table', () => {
  replaceLiveBars(db, [bar('BBCA', 20261012), bar('TLKM', 20261012)]);
  replaceLiveBars(db, [bar('ASII', 20261012)]);
  expect(liveCodes()).toEqual(['ASII']);
});

it('pruneLiveBars drops finalised and earlier-day rows and counts them', () => {
  replaceLiveBars(db, [bar('BBCA', 20261009), bar('TLKM', 20261012), bar('ASII', 20261013)]);
  expect(pruneLiveBars(db, 20261012, 20261013)).toBe(2);
  expect(liveCodes()).toEqual(['ASII']);
  expect(pruneLiveBars(db, null, 20261013)).toBe(0);
});

it('liveInfo counts stocks only and takes the newest quote time', () => {
  replaceLiveBars(db, [bar('JKSE.INDX', 20261012, 1000), bar('TLKM', 20261012, 900), bar('ASII', 20261012, 800)]);
  expect(liveInfo(db)).toEqual({ date: 20261012, asOf: 1000, count: 2 });
  replaceLiveBars(db, [bar('JKSE.INDX', 20261012)]);
  expect(liveInfo(db)).toBeNull();
});
