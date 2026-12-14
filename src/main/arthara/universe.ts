import { avgTradedValue20 } from '../db/bars';
import { newestIndexDates } from '../db/foreign-flow';
import type { Db } from '../db/open';
import { universeCodes } from '../db/tickers';
import { INDEX_CODE } from '../../shared/data-types';

/** The sessions the universe looks back over for a bar. */
const UNIVERSE_SESSIONS = 20;

/** `codes`: the IDX universe stocks with a bar in the newest 20 sessions, most traded first (ties by code). `liquid`: those at `liquidMin` or more. */
export type ArtharaUniverse = { codes: string[]; liquid: ReadonlySet<string> };

/** The newest `n` sessions (final index dates), oldest first. */
export function newestSessions(db: Db, n: number): number[] {
  return newestIndexDates(db, n);
}

/**
 * The newest `n` sessions at or before `asOf`, oldest first, plus `asOf` itself when it is newer than all of them: the market may
 * not hold Arthara's newest session yet (a sync in flight), and a list cut at the as-of must still end at it. Empty before the
 * first sync.
 */
export function sessionsThrough(db: Db, n: number, asOf: number): number[] {
  const upTo = (db.prepare('SELECT date FROM bars_daily WHERE code = ? AND date <= ? ORDER BY date DESC LIMIT ?').pluck()
    .all(INDEX_CODE, asOf, n) as number[]).reverse();
  if (upTo.length > 0 && upTo[upTo.length - 1] < asOf) upTo.push(asOf);
  return upTo;
}

type UniverseCache = { stamp: string; codes: string[]; traded: Map<string, number> };
const universeCache = new WeakMap<Db, UniverseCache>();

function dbStamp(db: Db): string {
  const changes = db.prepare('SELECT total_changes()').pluck().get() as number;
  const ver = db.pragma('data_version', { simple: true }) as number;
  return `${changes}:${ver}`;
}

export function artharaUniverse(db: Db, liquidMin: number): ArtharaUniverse {
  const stamp = dbStamp(db);
  let cached = universeCache.get(db);
  if (cached?.stamp !== stamp) {
    const oldest = newestSessions(db, UNIVERSE_SESSIONS)[0];
    if (oldest === undefined) {
      cached = { stamp, codes: [], traded: new Map() };
    } else {
      const hasBar = db.prepare('SELECT 1 FROM bars_daily WHERE code = ? AND date >= ? LIMIT 1').pluck();
      const traded = avgTradedValue20(db);
      const value = (code: string): number => traded.get(code) ?? 0;
      const codes = universeCodes(db, 'IDX')
        .filter(code => code !== INDEX_CODE && traded.has(code) && hasBar.get(code, oldest) !== undefined)
        .sort((a, b) => value(b) - value(a) || (a < b ? -1 : a > b ? 1 : 0));
      cached = { stamp, codes, traded };
    }
    universeCache.set(db, cached);
  }
  const { codes, traded } = cached;
  const liquid = new Set<string>();
  for (const code of codes) {
    if ((traded.get(code) ?? 0) >= liquidMin) liquid.add(code);
  }
  return { codes, liquid };
}
