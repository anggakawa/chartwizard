import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import {
  clearSyncError,
  erroredCodes,
  getSyncState,
  pendingFullFetch,
  recordFullFetch,
  recordIncrement,
  requireFullFetch,
  setSyncError,
} from '../../../src/main/db/sync-state';

const ISO = '2026-10-12T11:00:00.000Z';
const LATER = '2026-10-13T11:00:00.000Z';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('getSyncState', () => {
  it('is null for a code without a row', () => {
    expect(getSyncState(db, 'BBCA')).toBeNull();
  });
});

describe('recordFullFetch', () => {
  it('sets dates and timestamp and clears the error', () => {
    setSyncError(db, 'BBCA', 'EODHD 500 on eod/BBCA.JK after 5 tries');
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20150102, lastDate: 20261009, lastFullFetch: ISO, error: null, dormantSince: null });
  });

  it('overwrites an earlier fetch, including the dates', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    recordFullFetch(db, 'BBCA', { firstDate: 20160104, lastDate: 20261012, atIso: LATER });
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20160104, lastDate: 20261012, lastFullFetch: LATER, error: null, dormantSince: null });
  });

  it('stores null dates for a code that has no bars', () => {
    recordFullFetch(db, 'NEWC', { firstDate: null, lastDate: null, atIso: ISO });
    expect(getSyncState(db, 'NEWC')).toEqual({ code: 'NEWC', firstDate: null, lastDate: null, lastFullFetch: ISO, error: null, dormantSince: null });
  });
});

describe('recordIncrement', () => {
  it('only moves last_date forward and keeps the error', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    setSyncError(db, 'BBCA', 'x');
    recordIncrement(db, 'BBCA', 20261012);
    recordIncrement(db, 'BBCA', 20261001);
    expect(getSyncState(db, 'BBCA')).toMatchObject({ firstDate: 20150102, lastDate: 20261012, lastFullFetch: ISO, error: 'x' });
  });

  it('creates the row when missing, taking the date as both first and last', () => {
    recordIncrement(db, 'BBCA', 20261012);
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20261012, lastDate: 20261012, lastFullFetch: null, error: null, dormantSince: null });
  });

  it('fills the dates of a row that only carries an error', () => {
    setSyncError(db, 'BBCA', 'x');
    recordIncrement(db, 'BBCA', 20261012);
    expect(getSyncState(db, 'BBCA')).toMatchObject({ firstDate: 20261012, lastDate: 20261012, error: 'x' });
  });
});

describe('setSyncError', () => {
  it('creates the row for a code that was never fetched', () => {
    setSyncError(db, 'NEWC', 'e');
    expect(getSyncState(db, 'NEWC')).toEqual({ code: 'NEWC', firstDate: null, lastDate: null, lastFullFetch: null, error: 'e', dormantSince: null });
  });

  it('keeps the dates and the full-fetch timestamp of an existing row and replaces an older error', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    setSyncError(db, 'BBCA', 'first');
    setSyncError(db, 'BBCA', 'second');
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20150102, lastDate: 20261009, lastFullFetch: ISO, error: 'second', dormantSince: null });
  });
});

describe('clearSyncError', () => {
  it('removes the error only', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    setSyncError(db, 'BBCA', 'e');
    clearSyncError(db, 'BBCA');
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20150102, lastDate: 20261009, lastFullFetch: ISO, error: null, dormantSince: null });
  });

  it('does not create a row for an unknown code', () => {
    clearSyncError(db, 'NEWC');
    expect(getSyncState(db, 'NEWC')).toBeNull();
  });
});

describe('requireFullFetch', () => {
  it('queues a fetched code again while keeping its dates and error', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    setSyncError(db, 'BBCA', 'e');
    requireFullFetch(db, 'BBCA');
    expect(getSyncState(db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20150102, lastDate: 20261009, lastFullFetch: null, error: 'e', dormantSince: null });
  });

  it('creates the row for a code that has none', () => {
    requireFullFetch(db, 'ASII');
    expect(getSyncState(db, 'ASII')).toEqual({ code: 'ASII', firstDate: null, lastDate: null, lastFullFetch: null, error: null, dormantSince: null });
  });
});

describe('pendingFullFetch and erroredCodes', () => {
  it('requireFullFetch queues a code; erroredCodes lists fully fetched codes with an error, never JKSE.INDX', () => {
    for (const c of ['JKSE.INDX', 'BBCA', 'TLKM']) recordFullFetch(db, c, { firstDate: 1, lastDate: 2, atIso: ISO });
    requireFullFetch(db, 'TLKM');
    requireFullFetch(db, 'ASII');
    expect(pendingFullFetch(db, ['JKSE.INDX', 'ASII', 'BBCA', 'TLKM'])).toEqual(['ASII', 'TLKM']);
    setSyncError(db, 'BBCA', 'e');
    setSyncError(db, 'TLKM', 'e');
    setSyncError(db, 'JKSE.INDX', 'e');
    expect(erroredCodes(db, ['JKSE.INDX', 'ASII', 'BBCA', 'TLKM'])).toEqual(['BBCA']);
    clearSyncError(db, 'BBCA');
    expect(erroredCodes(db, ['BBCA'])).toEqual([]);
  });

  it('pendingFullFetch includes universe codes that have no row, in universe order, and ignores codes outside the universe', () => {
    recordFullFetch(db, 'BBCA', { firstDate: 1, lastDate: 2, atIso: ISO });
    requireFullFetch(db, 'OUTSIDE');
    expect(pendingFullFetch(db, ['TLKM', 'BBCA', 'ASII'])).toEqual(['TLKM', 'ASII']);
  });

  it('an errored code that never completed a full fetch is pending, not errored', () => {
    setSyncError(db, 'NEWC', 'e');
    expect(pendingFullFetch(db, ['NEWC'])).toEqual(['NEWC']);
    expect(erroredCodes(db, ['NEWC'])).toEqual([]);
  });

  it('erroredCodes follows the universe order and ignores codes outside the universe', () => {
    for (const c of ['AAAA', 'BBBB', 'CCCC']) {
      recordFullFetch(db, c, { firstDate: 1, lastDate: 2, atIso: ISO });
      setSyncError(db, c, 'e');
    }
    expect(erroredCodes(db, ['CCCC', 'AAAA', 'ZZZZ'])).toEqual(['CCCC', 'AAAA']);
  });

  it('the two lists never overlap', () => {
    for (const c of ['AAAA', 'BBBB', 'CCCC']) recordFullFetch(db, c, { firstDate: 1, lastDate: 2, atIso: ISO });
    setSyncError(db, 'AAAA', 'e');
    requireFullFetch(db, 'BBBB');
    setSyncError(db, 'BBBB', 'e');
    const universe = ['AAAA', 'BBBB', 'CCCC', 'DDDD'];
    expect(pendingFullFetch(db, universe)).toEqual(['BBBB', 'DDDD']);
    expect(erroredCodes(db, universe)).toEqual(['AAAA']);
  });
});
