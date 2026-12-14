import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../../../src/shared/data-types';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import {
  activeCodes,
  allUniverseCodes,
  ensureIndexTicker,
  ensureTicker,
  inactiveCodes,
  knownCodes,
  listTickers,
  setUniverse,
  tickerName,
  universeCodes,
  upsertSymbols,
} from '../../../src/main/db/tickers';

const T1 = '2026-10-01T00:00:00.000Z';
const T2 = '2026-10-02T00:00:00.000Z';
const sym = (code: string, type = 'Common Stock'): SymbolInfo => ({ code, name: `${code} Tbk`, type, isin: null });
const syms = (...codes: string[]): SymbolInfo[] => codes.map((c) => sym(c));

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('upsertSymbols', () => {
  it('inserts and updates, reporting added codes', () => {
    expect(upsertSymbols(db, [sym('BBCA'), sym('TLKM')], T1).added).toEqual(['BBCA', 'TLKM']);
    const r = upsertSymbols(db, [sym('BBCA'), { ...sym('TLKM'), name: 'Telkom' }, sym('XWAR', 'Warrant')], T2);
    expect(r.added).toEqual(['XWAR']);
    expect(listTickers(db).find((t) => t.code === 'TLKM')).toEqual({
      code: 'TLKM', name: 'Telkom', type: 'Common Stock', isin: null, active: true, lastDate: null, market: 'IDX',
    });
  });

  it('stamps updated_at with the given time on every listed symbol', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB'), T1);
    upsertSymbols(db, syms('AAAA', 'BBBB'), T2);
    const stamps = db.prepare('SELECT code, updated_at FROM tickers ORDER BY code').all();
    expect(stamps).toEqual([{ code: 'AAAA', updated_at: T2 }, { code: 'BBBB', updated_at: T2 }]);
  });

  it('lists a code once even when the provider repeats it', () => {
    expect(upsertSymbols(db, syms('AAAA', 'AAAA', 'BBBB'), T1).added).toEqual(['AAAA', 'BBBB']);
  });

  it('codes missing from a refreshed list become inactive, never JKSE.INDX, and come back as reactivated', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T1);
    ensureIndexTicker(db, T1);
    expect(upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC'), T2))
      .toEqual({ added: [], deactivated: ['DDDD'], reactivated: [], deactivationSkipped: false });
    expect(universeCodes(db)).toEqual(['JKSE.INDX', 'AAAA', 'BBBB', 'CCCC']);
    expect(inactiveCodes(db)).toEqual(new Set(['DDDD']));
    expect(upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T2).reactivated).toEqual(['DDDD']);
    expect(inactiveCodes(db)).toEqual(new Set());
  });

  it('reports a code as deactivated only on the refresh that flips it', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T1);
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC'), T2);
    expect(upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC'), T2).deactivated).toEqual([]);
  });

  it('an empty or truncated symbol list never deactivates the universe', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T1);
    expect(upsertSymbols(db, [], T2)).toEqual({ added: [], deactivated: [], reactivated: [], deactivationSkipped: true });
    expect(upsertSymbols(db, [sym('AAAA')], T2).deactivationSkipped).toBe(true);
    expect(universeCodes(db)).toEqual(['AAAA', 'BBBB', 'CCCC', 'DDDD']);
  });

  it('a skipped deactivation still upserts the symbols it did receive', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T1);
    const r = upsertSymbols(db, [sym('NEWW')], T2);
    expect(r).toEqual({ added: ['NEWW'], deactivated: [], reactivated: [], deactivationSkipped: true });
    expect(universeCodes(db)).toEqual(['AAAA', 'BBBB', 'CCCC', 'DDDD', 'NEWW']);
  });

  it('a list with exactly half of the active tickers is enough to deactivate the rest', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD'), T1);
    ensureIndexTicker(db, T1);   // the index is not part of the ratio: a 2/5 count would skip
    expect(upsertSymbols(db, syms('AAAA', 'BBBB'), T2))
      .toEqual({ added: [], deactivated: ['CCCC', 'DDDD'], reactivated: [], deactivationSkipped: false });
  });

  it('the ratio is measured against active tickers only, not tickers already inactive', () => {
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC', 'DDDD', 'EEEE', 'FFFF'), T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code IN ('CCCC', 'DDDD', 'EEEE', 'FFFF')").run();
    expect(upsertSymbols(db, syms('AAAA'), T2))
      .toEqual({ added: [], deactivated: ['BBBB'], reactivated: [], deactivationSkipped: false });
  });

  it('counts non-stock active tickers in the ratio and deactivates them too', () => {
    upsertSymbols(db, [sym('AAAA'), sym('BBBB'), sym('XWAR', 'Warrant'), sym('XFND', 'Fund')], T1);
    const r = upsertSymbols(db, [sym('AAAA')], T2);
    expect(r.deactivationSkipped).toBe(true);
    expect(upsertSymbols(db, [sym('AAAA'), sym('BBBB')], T2).deactivated).toEqual(['XFND', 'XWAR']);
  });
});

describe('ensureIndexTicker', () => {
  it('stores the IHSG row, is idempotent, and revives it if it was ever flagged inactive', () => {
    ensureIndexTicker(db, T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'JKSE.INDX'").run();
    ensureIndexTicker(db, T2);
    expect(listTickers(db)).toEqual([{
      code: 'JKSE.INDX', name: 'IHSG (Jakarta Composite Index)', type: 'INDEX', isin: null, active: true, lastDate: null, market: 'IDX',
    }]);
  });
});

describe('listTickers', () => {
  it('is ordered by code and carries the sync cursor as lastDate', () => {
    upsertSymbols(db, syms('TLKM', 'BBCA'), T1);
    db.prepare('INSERT INTO sync_state (code, first_date, last_date) VALUES (?, ?, ?)').run('BBCA', 20150102, 20261009);
    expect(listTickers(db).map((t) => [t.code, t.lastDate])).toEqual([['BBCA', 20261009], ['TLKM', null]]);
  });
});

describe('universe', () => {
  it('universeCodes lists JKSE.INDX first, then active common stocks, optionally restricted', () => {
    upsertSymbols(db, [sym('TLKM'), sym('BBCA'), sym('ASII'), sym('XWAR', 'Warrant')], T1);
    ensureIndexTicker(db, T1);
    expect(universeCodes(db)).toEqual(['JKSE.INDX', 'ASII', 'BBCA', 'TLKM']);
    expect(universeCodes(db, 'IDX', ['BBCA'])).toEqual(['JKSE.INDX', 'BBCA']);
    expect(knownCodes(db)).toEqual(new Set(['JKSE.INDX', 'ASII', 'BBCA', 'TLKM', 'XWAR']));
  });

  it('a restriction never lets in warrants, inactive tickers or unknown codes', () => {
    upsertSymbols(db, [sym('AAAA'), sym('BBBB'), sym('CCCC'), sym('DDDD'), sym('XWAR', 'Warrant')], T1);
    upsertSymbols(db, syms('AAAA', 'BBBB', 'CCCC'), T2);   // DDDD and XWAR go inactive
    expect(universeCodes(db, 'IDX', ['AAAA', 'DDDD', 'XWAR', 'ZZZZ'])).toEqual(['AAAA']);
  });

  it('has no JKSE.INDX until its ticker row exists', () => {
    upsertSymbols(db, syms('BBCA'), T1);
    expect(universeCodes(db)).toEqual(['BBCA']);
    expect(universeCodes(db, 'IDX', ['BBCA'])).toEqual(['BBCA']);
  });

  it('inactiveCodes holds only inactive common stocks', () => {
    upsertSymbols(db, [sym('AAAA'), sym('BBBB'), sym('XWAR', 'Warrant')], T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code IN ('BBBB', 'XWAR')").run();
    expect(inactiveCodes(db)).toEqual(new Set(['BBBB']));
  });
});

describe('market scoping', () => {
  it('a US list never deactivates IDX tickers, and an IDX list never deactivates US ones', () => {
    upsertSymbols(db, syms('BBCA', 'TLKM'), T1);
    upsertSymbols(db, [sym('AAPL.US'), sym('MSFT.US')], T1, 'US');
    expect(upsertSymbols(db, [sym('AAPL.US')], T2, 'US').deactivated).toEqual(['MSFT.US']);
    expect(upsertSymbols(db, syms('BBCA'), T2).deactivated).toEqual(['TLKM']);
    expect(listTickers(db).filter((t) => t.active).map((t) => t.code)).toEqual(['AAPL.US', 'BBCA']);
  });
  it('the truncation guard counts one market', () => {
    upsertSymbols(db, syms('A1', 'A2', 'A3', 'A4'), T1);
    upsertSymbols(db, [sym('X.US'), sym('Y.US')], T1, 'US');
    expect(upsertSymbols(db, [sym('X.US')], T2, 'US').deactivationSkipped).toBe(false);
  });
  it('universe and inactive codes are IDX only', () => {
    upsertSymbols(db, syms('BBCA'), T1);
    upsertSymbols(db, [sym('AAPL.US')], T1, 'US');
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'AAPL.US'").run();
    expect(universeCodes(db)).toEqual(['BBCA']);
    expect([...inactiveCodes(db)]).toEqual([]);
    expect(listTickers(db).find((t) => t.code === 'AAPL.US')?.market).toBe('US');
  });
});

describe('tickerName', () => {
  it('reads one stored name, inactive or not, and null for an unknown code', () => {
    upsertSymbols(db, [{ ...sym('AAPL.US'), name: 'Apple Inc' }], T1, 'US');
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'AAPL.US'").run();
    expect(tickerName(db, 'AAPL.US')).toBe('Apple Inc');
    expect(tickerName(db, 'MSFT.US')).toBeNull();
  });
});

describe('per-market universes', () => {
  const US_SEED = (): void => {
    ensureTicker(db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, T1);
    upsertSymbols(db, [sym('AAPL.US'), sym('MSFT.US'), sym('SMALL.US')], T1, 'US');
  };

  it('a US row without universe = 1 is in no universe; setUniverse admits it', () => {
    US_SEED();
    expect(universeCodes(db, 'US')).toEqual(['GSPC.INDX']);
    expect(setUniverse(db, 'US', ['MSFT.US', 'AAPL.US'], T2)).toEqual({ joined: ['AAPL.US', 'MSFT.US'], left: [] });
    expect(universeCodes(db, 'US')).toEqual(['GSPC.INDX', 'AAPL.US', 'MSFT.US']);
  });

  it('setUniverse reports who joined and who left, ignores unknown codes and other markets', () => {
    US_SEED();
    upsertSymbols(db, syms('BBCA'), T1);
    setUniverse(db, 'US', ['AAPL.US', 'MSFT.US'], T1);
    expect(setUniverse(db, 'US', ['MSFT.US', 'SMALL.US', 'GHOST.US', 'BBCA'], T2)).toEqual({ joined: ['SMALL.US'], left: ['AAPL.US'] });
    expect(universeCodes(db, 'US')).toEqual(['GSPC.INDX', 'MSFT.US', 'SMALL.US']);
    expect(universeCodes(db)).toEqual(['BBCA']);
    expect(db.prepare("SELECT universe FROM tickers WHERE code = 'BBCA'").pluck().get()).toBe(0);   // another market's row is never flagged
    expect(knownCodes(db).has('GHOST.US')).toBe(false);
  });

  it('activeCodes lists the active rows of one market by code, optionally of one type', () => {
    US_SEED();
    upsertSymbols(db, syms('BBCA'), T1);
    ensureTicker(db, { code: 'SPY.US', name: 'SPY', type: 'ETF', market: 'US' }, T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'MSFT.US'").run();
    expect(activeCodes(db, 'US', 'Common Stock')).toEqual(['AAPL.US', 'SMALL.US']);
    expect(activeCodes(db, 'US')).toEqual(['AAPL.US', 'SMALL.US', 'SPY.US']);   // the US list deactivated GSPC.INDX, as it does
    expect(activeCodes(db, 'IDX')).toEqual(['BBCA']);
    expect(activeCodes(db, 'CC')).toEqual([]);
  });

  it('a US member that is deactivated drops out of the universe', () => {
    US_SEED();
    setUniverse(db, 'US', ['AAPL.US', 'MSFT.US'], T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'MSFT.US'").run();
    expect(universeCodes(db, 'US')).toEqual(['GSPC.INDX', 'AAPL.US']);
  });

  it('restricts a US universe like the IDX one: the benchmark stays, other codes need to be members', () => {
    US_SEED();
    setUniverse(db, 'US', ['AAPL.US', 'MSFT.US'], T1);
    expect(universeCodes(db, 'US', ['MSFT.US', 'SMALL.US', 'ZZZ.US'])).toEqual(['GSPC.INDX', 'MSFT.US']);
  });

  it('BTC-USD.CC is the benchmark and a member at once, listed once and first', () => {
    for (const code of ['ETH-USD.CC', 'BTC-USD.CC', 'ADA-USD.CC']) ensureTicker(db, { code, name: code, type: 'Crypto', market: 'CC' }, T1);
    expect(universeCodes(db, 'CC')).toEqual(['BTC-USD.CC']);
    setUniverse(db, 'CC', ['ETH-USD.CC', 'BTC-USD.CC', 'ADA-USD.CC'], T1);
    expect(universeCodes(db, 'CC')).toEqual(['BTC-USD.CC', 'ADA-USD.CC', 'ETH-USD.CC']);
  });

  it('IDX output does not change when US and crypto rows exist, and allUniverseCodes joins the three', () => {
    upsertSymbols(db, syms('BBCA', 'TLKM'), T1);
    ensureIndexTicker(db, T1);
    const idx = universeCodes(db);
    US_SEED();
    setUniverse(db, 'US', ['AAPL.US'], T1);
    ensureTicker(db, { code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Crypto', market: 'CC' }, T1);
    setUniverse(db, 'CC', ['BTC-USD.CC'], T1);
    expect(universeCodes(db)).toEqual(idx);
    expect(allUniverseCodes(db)).toEqual(['JKSE.INDX', 'BBCA', 'TLKM', 'GSPC.INDX', 'AAPL.US', 'BTC-USD.CC']);
  });

  it('ensureTicker adds an active row and refreshes an existing one without touching its universe flag', () => {
    ensureTicker(db, { code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Crypto', market: 'CC' }, T1);
    setUniverse(db, 'CC', ['BTC-USD.CC'], T1);
    db.prepare("UPDATE tickers SET active = 0 WHERE code = 'BTC-USD.CC'").run();
    ensureTicker(db, { code: 'BTC-USD.CC', name: 'Bitcoin USD', type: 'Crypto', market: 'CC' }, T2);
    expect(listTickers(db).find((t) => t.code === 'BTC-USD.CC')).toEqual({
      code: 'BTC-USD.CC', name: 'Bitcoin USD', type: 'Crypto', isin: null, active: true, lastDate: null, market: 'CC',
    });
    expect(db.prepare("SELECT universe FROM tickers WHERE code = 'BTC-USD.CC'").pluck().get()).toBe(1);
  });
});
