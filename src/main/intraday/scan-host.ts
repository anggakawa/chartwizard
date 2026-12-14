// The core's intraday scan host: today's `IntradayScanDeps` without its database, with the db helpers it needs bound to that database
// and the engine settings it used to read through the main process. The add-on's scan sees only this object, never better-sqlite3.
import type { IntradayScanHost } from '../addons/research-contract';
import { dayFactors } from '../db/bars';
import type { Db } from '../db/open';
import { replaceTimeframePatterns } from '../db/patterns';
import { universeCodes } from '../db/tickers';
import { cacheVersion } from '../engine-settings';
import { adjustIntraday } from './adjust';

export type IntradayScanHostDeps = Omit<IntradayScanHost, 'universeCodes' | 'dayFactors' | 'replaceTimeframePatterns' | 'cacheVersion' | 'adjustIntraday'> & { db: Db };

/**
 * The intraday scan host: every setting the caller gives is kept as given, the db helpers are bound to `deps.db`, and the database is
 * not part of the result, so the add-on cannot reach SQLite.
 */
export function createIntradayScanHost(deps: IntradayScanHostDeps): IntradayScanHost {
  const { db, ...rest } = deps;
  return {
    ...rest,
    universeCodes: (market, only) => universeCodes(db, market, only),
    dayFactors: (code, from) => dayFactors(db, code, from),
    replaceTimeframePatterns: (tf, hits, record) => replaceTimeframePatterns(db, tf, hits, record),
    cacheVersion,
    adjustIntraday,
  };
}
