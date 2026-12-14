import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredBar } from '../../../src/shared/data-types';
import type { CompanySnapshot } from '../../../src/shared/screener';
import { newestCloses, upsertBars } from '../../../src/main/db/bars';
import { listSnapshot, mergeSnapshot, replaceSnapshot } from '../../../src/main/db/companies';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';

const snap = (code: string, eps: number | null): CompanySnapshot =>
  ({ code, name: code, sector: null, industry: null, marketCap: null, eps, dividendYield: null });
const bar = (code: string, date: number, close: number, adjClose: number): StoredBar =>
  ({ code, date, open: close, high: close, low: close, close, adjClose, volume: 1000, suspect: false });

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('mergeSnapshot', () => {
  it('merges rows and keeps the others', () => {
    replaceSnapshot(db, [snap('AAAA', 1), snap('BBBB', 2)]);
    mergeSnapshot(db, [snap('BBBB', 20), snap('CCCC', 3)]);
    expect(listSnapshot(db)).toEqual([snap('AAAA', 1), snap('BBBB', 20), snap('CCCC', 3)]);
  });

  it('keeps a stored sector, industry and name when the new row has none', () => {
    replaceSnapshot(db, [{ ...snap('AAAA', 1), name: 'Alpha Tbk', sector: 'Finance', industry: 'Banks' }]);
    mergeSnapshot(db, [{ ...snap('AAAA', 5), name: '' }]);
    expect(listSnapshot(db)).toEqual([{ ...snap('AAAA', 5), name: 'Alpha Tbk', sector: 'Finance', industry: 'Banks' }]);
  });

  it('overwrites a stored sector, industry and name with new ones', () => {
    replaceSnapshot(db, [{ ...snap('AAAA', 1), name: 'Alpha Tbk', sector: 'Finance', industry: 'Banks' }]);
    mergeSnapshot(db, [{ ...snap('AAAA', 5), name: 'Alpha', sector: 'Energy', industry: 'Oil' }]);
    expect(listSnapshot(db)).toEqual([{ ...snap('AAAA', 5), name: 'Alpha', sector: 'Energy', industry: 'Oil' }]);
  });

  it('writes null figures over stored ones', () => {
    replaceSnapshot(db, [{ ...snap('AAAA', 1), marketCap: 9, dividendYield: 0.1 }]);
    mergeSnapshot(db, [snap('AAAA', null)]);
    expect(listSnapshot(db)).toEqual([snap('AAAA', null)]);
  });
});

describe('newestCloses', () => {
  it('reads the newest traded close of each code', () => {
    upsertBars(db, [bar('AAAA', 20261120, 100, 90), bar('AAAA', 20261121, 110, 99), bar('BBBB', 20261119, 50, 45), bar('BBBB', 20261118, 40, 36)]);
    expect(newestCloses(db, ['AAAA', 'BBBB', 'NOBAR'])).toEqual(new Map([['AAAA', 110], ['BBBB', 50]]));
  });
});
