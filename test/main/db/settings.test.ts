import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import { deleteSetting, getJson, getSetting, setJson, setSetting } from '../../../src/main/db/settings';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('settings', () => {
  it('stores strings and JSON by key', () => {
    expect(getSetting(db, 'watchlist')).toBeNull();
    setSetting(db, 'a', '1');
    setSetting(db, 'a', '2');
    expect(getSetting(db, 'a')).toBe('2');
    setJson(db, 'watchlist', ['BBCA', 'TLKM']);
    expect(getJson<string[]>(db, 'watchlist')).toEqual(['BBCA', 'TLKM']);
    deleteSetting(db, 'a');
    expect(getSetting(db, 'a')).toBeNull();
  });

  it('keeps keys apart and deleting one leaves the others', () => {
    setSetting(db, 'a', '1');
    setSetting(db, 'b', '2');
    deleteSetting(db, 'a');
    expect(getSetting(db, 'b')).toBe('2');
    deleteSetting(db, 'missing');
  });

  it('getJson is null for a missing key and round-trips objects and falsy values', () => {
    expect(getJson(db, 'nope')).toBeNull();
    setJson(db, 'o', { a: 1, b: [true, null] });
    expect(getJson(db, 'o')).toEqual({ a: 1, b: [true, null] });
    setJson(db, 'zero', 0);
    expect(getJson<number>(db, 'zero')).toBe(0);
    setJson(db, 'empty', []);
    expect(getJson<string[]>(db, 'empty')).toEqual([]);
  });

  it('setJson stores plain JSON text, readable through getSetting', () => {
    setJson(db, 'watchlist', ['BBCA']);
    expect(getSetting(db, 'watchlist')).toBe('["BBCA"]');
  });
});
