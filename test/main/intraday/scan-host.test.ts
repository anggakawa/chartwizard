import { afterEach, beforeEach, expect, it } from 'vitest';
import { dayFactors, upsertBars } from '../../../src/main/db/bars';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import { listPatterns } from '../../../src/main/db/patterns';
import { ensureTicker, universeCodes } from '../../../src/main/db/tickers';
import { cacheVersion } from '../../../src/main/engine-settings';
import { adjustIntraday } from '../../../src/main/intraday/adjust';
import { createIntradayScanHost } from '../../../src/main/intraday/scan-host';
import type { PatternHit } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  seedTickers(db, { AAAA: [{ t: 20260105, o: 100, h: 110, l: 90, c: 100, v: 1000 }] });
  // AAAA's 2026-01-06 bar is on half the basis of its raw price.
  upsertBars(db, [{ code: 'AAAA', date: 20260106, open: 200, high: 200, low: 200, close: 200, adjClose: 100, volume: 1, suspect: false }]);
});
afterEach(() => db.close());

const log = { info: () => {}, warn: () => {}, error: () => {} };
const deps = () => ({
  db,
  now: () => new Date('2026-11-10T04:10:00Z'),
  log,
  provider: () => 'closed',
  chart: async () => ({ hits: [], detectorErrors: [] }),
  overrides: () => ({}),
  traded: () => new Map<string, number>(),
});

it('binds the db helpers to the given database', () => {
  const host = createIntradayScanHost(deps());
  expect(host.universeCodes('IDX')).toEqual(universeCodes(db, 'IDX'));
  expect(host.dayFactors('AAAA', 20260106)).toEqual([{ date: 20260106, factor: 0.5 }]);
  // The bound helper reads the live connection: a ticker added after the host was built is seen.
  ensureTicker(db, { code: 'BBBB', name: 'Bbbb', type: 'Common Stock', market: 'IDX' }, '2026-11-10T00:00:00.000Z');
  expect(host.universeCodes('IDX')).toContain('BBBB');
});

it('keeps the scan settings as given and does not expose its database', () => {
  const d = deps();
  const host = createIntradayScanHost(d);
  expect(host).not.toHaveProperty('db');
  expect('db' in host).toBe(false);
  expect(host.now).toBe(d.now);
  expect(host.log).toBe(d.log);
  expect(host.provider).toBe(d.provider);
  expect(host.chart).toBe(d.chart);
  expect(host.overrides).toBe(d.overrides);
  expect(host.traded).toBe(d.traded);
  expect(host.cacheVersion).toBe(cacheVersion);
  expect(host.adjustIntraday).toBe(adjustIntraday);
});

it('replaces the timeframe patterns in the given database', () => {
  const host = createIntradayScanHost(deps());
  const hit: PatternHit = {
    kind: 'classic', name: 'p', bias: 'bullish', status: 'confirmed', startIdx: 0, endIdx: 1, points: [], score: 1,
  };
  const at = 202611100800;
  host.replaceTimeframePatterns('1h', [{ code: 'AAAA', startDate: 202611100700, endDate: at, computedThrough: at, hit }], {
    ended: 'done', scanned: 1, failed: 0, total: 1, at: 1, minAvgValue: 5e9, engineVersion: cacheVersion({}),
  });
  expect(listPatterns(db, '1h', cacheVersion({})).map(p => [p.code, p.startDate, p.endDate])).toEqual([['AAAA', 202611100700, at]]);
});
