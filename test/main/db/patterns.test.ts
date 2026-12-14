import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INDEX_CODE } from '../../../src/shared/data-types';
import type { SymbolInfo } from '../../../src/shared/data-types';
import type { PatternHit, Timeframe } from '../../../src/shared/types';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import {
  clearPatterns,
  getIntradayScan,
  getTickerPatterns,
  invalidateScans,
  listPatterns,
  replaceTickerPatterns,
  replaceTimeframePatterns,
  scanMarkerKey,
  staleTickers,
} from '../../../src/main/db/patterns';
import type { IntradayScanRecord, ScannedHit } from '../../../src/main/db/patterns';
import { upsertBars } from '../../../src/main/db/bars';
import type { LiveBar } from '../../../src/main/db/live';
import { replaceLiveBars } from '../../../src/main/db/live';
import { getJson, getSetting, setJson, setSetting } from '../../../src/main/db/settings';
import { recordFullFetch, recordIncrement, requireFullFetch } from '../../../src/main/db/sync-state';
import { ensureIndexTicker, ensureTicker, setUniverse, upsertSymbols } from '../../../src/main/db/tickers';

const ISO = '2026-10-12T11:00:00.000Z';
const sym = (code: string, type = 'Common Stock'): SymbolInfo => ({ code, name: `${code} Tbk`, type, isin: null });

const hit = (name: string, score: number, startIdx = 1, endIdx = 3): PatternHit => ({
  kind: 'classic',
  name,
  bias: 'bullish',
  status: 'confirmed',
  startIdx,
  endIdx,
  points: [{ idx: startIdx, price: 100, role: 'start' }],
  score,
});
const barDates = [20261005, 20261006, 20261007, 20261008, 20261009];

let db: Db;
const put = (code: string, hits: PatternHit[], tf: Timeframe = 'D', engineVersion = '1.0.0', computedThrough = 20261009, liveAsOf: number | null = null): void =>
  replaceTickerPatterns(db, { code, tf, engineVersion, computedThrough, barDates, hits, liveAsOf });

beforeEach(() => {
  db = openDb(':memory:');
  upsertSymbols(db, [sym('ASII'), sym('BBCA'), sym('TLKM')], ISO);
  ensureIndexTicker(db, ISO);
  for (const code of ['ASII', 'BBCA', 'TLKM', INDEX_CODE]) {
    recordFullFetch(db, code, { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
  }
});
afterEach(() => {
  db.close();
});

describe('replaceTickerPatterns', () => {
  it('stores hits with bar dates and replaces that code and timeframe', () => {
    put('BBCA', [hit('double_bottom', 0.7), hit('hammer', 0.4, 4, 4)]);
    put('BBCA', [hit('double_bottom', 0.8)]);
    expect(getTickerPatterns(db, 'BBCA', 'D')).toEqual([
      {
        code: 'BBCA',
        tf: 'D',
        startDate: 20261006,
        endDate: 20261008,
        engineVersion: '1.0.0',
        computedThrough: 20261009,
        hit: hit('double_bottom', 0.8),
      },
    ]);
  });

  it('copies name, kind, bias, status and score into their own columns', () => {
    put('BBCA', [{ ...hit('hammer', 0.4), kind: 'candle', bias: 'bearish', status: 'forming' }]);
    expect(db.prepare('SELECT name, kind, bias, status, score FROM patterns').all()).toEqual([
      { name: 'hammer', kind: 'candle', bias: 'bearish', status: 'forming', score: 0.4 },
    ]);
  });

  it('leaves other codes and the other timeframe alone', () => {
    put('BBCA', [hit('a', 0.5)]);
    put('BBCA', [hit('b', 0.6)], 'W');
    put('TLKM', [hit('c', 0.7)]);
    put('BBCA', [hit('d', 0.9)]);
    expect(getTickerPatterns(db, 'BBCA', 'D').map((p) => p.hit.name)).toEqual(['d']);
    expect(getTickerPatterns(db, 'BBCA', 'W').map((p) => p.hit.name)).toEqual(['b']);
    expect(getTickerPatterns(db, 'TLKM', 'D').map((p) => p.hit.name)).toEqual(['c']);
  });

  it('writes the scan marker, even for a scan without hits', () => {
    put('BBCA', [], 'W', '1.2.0', 20261008);
    expect(scanMarkerKey('W', 'BBCA')).toBe('patterns.scan.W.BBCA');
    expect(getJson(db, 'patterns.scan.W.BBCA')).toEqual({ engineVersion: '1.2.0', computedThrough: 20261008, liveAsOf: null });
  });

  it('stores nothing when a hit points outside the bars, keeping the earlier scan', () => {
    put('BBCA', [hit('a', 0.5)]);
    expect(() => put('BBCA', [hit('b', 0.6), hit('bad', 0.7, 1, 5)], 'D', '2.0.0')).toThrow(RangeError);
    expect(getTickerPatterns(db, 'BBCA', 'D').map((p) => [p.hit.name, p.engineVersion])).toEqual([['a', '1.0.0']]);
    expect(getJson(db, 'patterns.scan.D.BBCA')).toMatchObject({ engineVersion: '1.0.0' });
  });
});

describe('listPatterns', () => {
  it('returns one timeframe and engine version, best score first', () => {
    put('BBCA', [hit('a', 0.5)]);
    put('TLKM', [hit('b', 0.9)]);
    put('ASII', [hit('c', 0.99)], 'W');
    put('ASII', [hit('d', 0.95)], 'D', '0.9.0');
    expect(listPatterns(db, 'D', '1.0.0').map((p) => [p.code, p.hit.name])).toEqual([
      ['TLKM', 'b'],
      ['BBCA', 'a'],
    ]);
  });
});

describe('getTickerPatterns', () => {
  it('returns the best score first', () => {
    put('BBCA', [hit('low', 0.2), hit('high', 0.9), hit('mid', 0.5)]);
    expect(getTickerPatterns(db, 'BBCA', 'D').map((p) => p.hit.name)).toEqual(['high', 'mid', 'low']);
  });
});

describe('staleTickers', () => {
  it('lists never-scanned, outdated-engine and behind-the-data tickers but not fresh zero-hit scans', () => {
    put('BBCA', [hit('a', 0.5)]);
    put('TLKM', []);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['ASII']);
    expect(staleTickers(db, 'W', '1.0.0')).toEqual(['ASII', 'BBCA', 'TLKM']);
    expect(staleTickers(db, 'D', '1.1.0')).toEqual(['ASII', 'BBCA', 'TLKM']);
    recordIncrement(db, 'TLKM', 20261012);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['ASII', 'TLKM']);
  });

  it('is fresh again once a rescan reaches the new last date', () => {
    put('ASII', []);
    put('BBCA', []);
    put('TLKM', []);
    recordIncrement(db, 'TLKM', 20261012);
    put('TLKM', [], 'D', '1.0.0', 20261012);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual([]);
  });

  const live = (code: string, asOf: number): LiveBar => ({ code, date: 20261012, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, asOf });

  it('a new live quote makes a scanned code stale, the same quote does not', () => {
    put('ASII', []);
    put('TLKM', []);
    put('BBCA', [], 'D', '1.0.0', 20261012, 1000);
    replaceLiveBars(db, [live('BBCA', 1000)]);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual([]);
    replaceLiveBars(db, [live('BBCA', 2000)]);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['BBCA']);
  });

  it('the final bar replacing a live bar makes the code stale', () => {
    put('ASII', []);
    put('TLKM', []);
    put('BBCA', [], 'D', '1.0.0', 20261012, 1000);
    replaceLiveBars(db, [live('BBCA', 1000)]);
    upsertBars(db, [{ code: 'BBCA', date: 20261012, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, suspect: false }]);
    recordIncrement(db, 'BBCA', 20261012);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['BBCA']);
  });

  it('an old marker without liveAsOf is fresh while no live bar shows', () => {
    put('ASII', []);
    put('TLKM', []);
    setJson(db, scanMarkerKey('D', 'BBCA'), { engineVersion: '1.0.0', computedThrough: 20261009 });
    expect(staleTickers(db, 'D', '1.0.0')).toEqual([]);
  });

  it('a ticker queued for a full refetch is not offered for scanning', () => {
    put('BBCA', []);
    put('TLKM', []);
    requireFullFetch(db, 'ASII');
    expect(staleTickers(db, 'D', '1.0.0')).toEqual([]);
  });

  it('offers only active common stocks that have bars', () => {
    put('ASII', []);
    put('BBCA', []);
    upsertSymbols(db, [sym('ASII'), sym('BBCA'), sym('XWAR', 'Warrant'), sym('GOTO'), sym('NEWC')], ISO);
    recordFullFetch(db, 'XWAR', { firstDate: 20200101, lastDate: 20261009, atIso: ISO });
    recordFullFetch(db, 'NEWC', { firstDate: null, lastDate: null, atIso: ISO });
    // TLKM left the symbol list (deactivated); GOTO has no sync_state row; NEWC has none of its own bars; XWAR is a warrant.
    expect(staleTickers(db, 'D', '1.0.0')).toEqual([]);
  });

  it('offers US and crypto members with a complete history, never the GSPC.INDX benchmark', () => {
    for (const code of ['ASII', 'BBCA', 'TLKM']) put(code, []);
    ensureTicker(db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, ISO);
    upsertSymbols(db, [sym('AAPL.US'), sym('MSFT.US')], ISO, 'US');
    ensureTicker(db, { code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Crypto', market: 'CC' }, ISO);
    setUniverse(db, 'US', ['AAPL.US'], ISO);
    setUniverse(db, 'CC', ['BTC-USD.CC'], ISO);
    for (const code of ['GSPC.INDX', 'AAPL.US', 'MSFT.US', 'BTC-USD.CC']) {
      recordFullFetch(db, code, { firstDate: 20150102, lastDate: 20261009, atIso: ISO });
    }
    // MSFT.US has a history but is no member; GSPC.INDX is a benchmark index, not a scan target.
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['AAPL.US', 'BTC-USD.CC']);
    put('AAPL.US', []);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['BTC-USD.CC']);
  });
});

describe('invalidateScans', () => {
  it('makes a scanned ticker stale without a new date and drops its hits', () => {
    put('ASII', []);
    put('BBCA', [hit('a', 0.5)]);
    put('BBCA', [], 'W');
    put('TLKM', []);
    invalidateScans(db, 'BBCA');
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['BBCA']);
    expect(getTickerPatterns(db, 'BBCA', 'D')).toEqual([]);
    expect(getSetting(db, scanMarkerKey('W', 'BBCA'))).toBeNull();
  });

  it('drops the hits of both timeframes and leaves other codes alone', () => {
    put('BBCA', [hit('a', 0.5)]);
    put('BBCA', [hit('b', 0.6)], 'W');
    put('TLKM', [hit('c', 0.7)]);
    put('TLKM', [hit('d', 0.8)], 'W');
    invalidateScans(db, 'BBCA');
    expect(getTickerPatterns(db, 'BBCA', 'W')).toEqual([]);
    expect(getTickerPatterns(db, 'TLKM', 'D').map((p) => p.hit.name)).toEqual(['c']);
    expect(getTickerPatterns(db, 'TLKM', 'W').map((p) => p.hit.name)).toEqual(['d']);
    expect(staleTickers(db, 'W', '1.0.0')).toEqual(['ASII', 'BBCA']);
  });
});

describe('clearPatterns', () => {
  it('removes all hits and scan markers', () => {
    put('BBCA', [hit('a', 0.5)]);
    put('TLKM', []);
    clearPatterns(db);
    expect(getTickerPatterns(db, 'BBCA', 'D')).toEqual([]);
    expect(staleTickers(db, 'D', '1.0.0')).toEqual(['ASII', 'BBCA', 'TLKM']);
  });

  it('leaves unrelated settings alone', () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('watchlist', '[]')").run();
    put('BBCA', []);
    clearPatterns(db);
    expect(getSetting(db, 'watchlist')).toBe('[]');
    expect(getSetting(db, scanMarkerKey('D', 'BBCA'))).toBeNull();
  });
});

const REC: IntradayScanRecord = { at: 1794300000, minAvgValue: 5e9, total: 2, scanned: 2, failed: 0, ended: 'done', engineVersion: 'v1' };
const scanned = (code: string, name: string, end: number): ScannedHit =>
  ({ code, startDate: end - 100, endDate: end, computedThrough: end, hit: hit(name, 0.5) });

describe('intraday scan store', () => {
  it('replaceTimeframePatterns swaps the rows of a timeframe and stores the record, leaving other timeframes alone', () => {
    put('BBCA', [hit('doji', 0.5)], 'D', 'v1');
    replaceTimeframePatterns(db, '1h', [scanned('BBCA', 'doji', 202611101100), scanned('TLKM', 'hammer', 202611101000)], REC);
    replaceTimeframePatterns(db, '4h', [scanned('BBCA', 'doji', 202611100900)], { ...REC, total: 1, scanned: 1 });
    expect(listPatterns(db, '1h', 'v1').map(p => [p.code, p.tf, p.endDate, p.hit.name])).toEqual(expect.arrayContaining([
      ['BBCA', '1h', 202611101100, 'doji'], ['TLKM', '1h', 202611101000, 'hammer']]));
    expect(listPatterns(db, '1h', 'v1')).toHaveLength(2);
    replaceTimeframePatterns(db, '1h', [scanned('ASII', 'doji', 202611101300)], { ...REC, at: 1794303600, total: 1, scanned: 1 });
    expect(listPatterns(db, '1h', 'v1').map(p => p.code)).toEqual(['ASII']);
    expect(listPatterns(db, '4h', 'v1')).toHaveLength(1);
    expect(listPatterns(db, 'D', 'v1')).toHaveLength(1);
    expect(getIntradayScan(db, '1h')).toEqual({ ...REC, at: 1794303600, total: 1, scanned: 1 });
    expect(listPatterns(db, '1h', 'v2')).toEqual([]);
  });

  it('replaceTimeframePatterns refuses a daily or weekly timeframe and leaves its rows in place', () => {
    put('BBCA', [hit('doji', 0.5)], 'D', 'v1');
    expect(() => replaceTimeframePatterns(db, 'D' as unknown as '1h', [], REC)).toThrow(RangeError);
    expect(listPatterns(db, 'D', 'v1').map(p => p.code)).toEqual(['BBCA']);
    expect(getIntradayScan(db, '1h')).toBeNull();
  });

  it('getIntradayScan is null before a scan and for a value that is not a record; clearPatterns forgets the records', () => {
    expect(getIntradayScan(db, '4h')).toBeNull();
    for (const raw of ['not json', '[1]', 'null', '{"at":"x"}']) {
      setSetting(db, 'intradayScan.4h', raw);
      expect(getIntradayScan(db, '4h')).toBeNull();
    }
    replaceTimeframePatterns(db, '1h', [], REC);
    clearPatterns(db);
    expect(getIntradayScan(db, '1h')).toBeNull();
    expect(listPatterns(db, '1h', 'v1')).toEqual([]);
  });
});
