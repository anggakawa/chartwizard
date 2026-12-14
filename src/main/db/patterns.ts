import { isScanIntradayTf, type ScanIntradayTf } from '../../shared/intraday';
import type { IntradayScanOutcome } from '../../shared/ipc';
import { INDEX_BENCHMARKS } from '../../shared/markets';
import type { PatternHit, Timeframe } from '../../shared/types';
import { liveAsOfByCode } from './live';
import type { Db } from './open';
import { deleteSetting, getSetting, setJson } from './settings';
import { allSyncStates } from './sync-state';
import { allUniverseCodes } from './tickers';

/** Timeframes the scanner caches. Invalidation clears all of them. */
const SCAN_TIMEFRAMES: readonly Timeframe[] = ['D', 'W'];
const MARKER_PREFIX = 'patterns.scan.';
const INTRADAY_SCAN_PREFIX = 'intradayScan.';

/** What every timeframe parameter of the pattern cache takes: the per-ticker scans' D and W, and the intraday ones a whole scan stores. */
export type PatternTf = Timeframe | ScanIntradayTf;

/**
 * What a scan records so that a ticker with no live hits is still known to have been scanned (stored in `settings`, as JSON).
 * `liveAsOf` is the quote time of the live bar the scan included, or null; markers written before live bars lack it.
 */
type ScanMarker = { engineVersion: string; computedThrough: number; liveAsOf?: number | null };

export type StoredPattern = {
  code: string;
  tf: PatternTf;
  startDate: number;
  endDate: number;
  engineVersion: string;
  /** The last daily bar date the scan saw, for both D and W. */
  computedThrough: number;
  hit: PatternHit;
};

export function scanMarkerKey(tf: Timeframe, code: string): string {
  return `${MARKER_PREFIX}${tf}.${code}`;
}

/**
 * Replaces the cached hits of one code and timeframe and records the scan marker, in one transaction. `barDates[i]` is the date
 * of the bar a hit's index `i` refers to; a hit pointing outside `barDates` throws and leaves the previous scan untouched.
 */
export function replaceTickerPatterns(
  db: Db,
  a: {
    code: string;
    tf: Timeframe;
    engineVersion: string;
    computedThrough: number;
    barDates: readonly number[];
    hits: readonly PatternHit[];
    /** The quote time of the live bar the scan included, or null. */
    liveAsOf: number | null;
  },
): void {
  const dateAt = (idx: number): number => {
    const date = a.barDates[idx];
    if (date === undefined) throw new RangeError(`pattern index ${idx} is outside the ${a.barDates.length} bars of ${a.code}`);
    return date;
  };
  db.transaction(() => {
    db.prepare('DELETE FROM patterns WHERE code = ? AND tf = ?').run(a.code, a.tf);
    const insert = db.prepare(
      `INSERT INTO patterns (code, tf, name, kind, bias, status, start_date, end_date, score, payload, engine_version, computed_through)
       VALUES (@code, @tf, @name, @kind, @bias, @status, @startDate, @endDate, @score, @payload, @engineVersion, @computedThrough)`,
    );
    for (const hit of a.hits) {
      insert.run({
        code: a.code,
        tf: a.tf,
        name: hit.name,
        kind: hit.kind,
        bias: hit.bias,
        status: hit.status,
        startDate: dateAt(hit.startIdx),
        endDate: dateAt(hit.endIdx),
        score: hit.score,
        payload: JSON.stringify(hit),
        engineVersion: a.engineVersion,
        computedThrough: a.computedThrough,
      });
    }
    const marker: ScanMarker = { engineVersion: a.engineVersion, computedThrough: a.computedThrough, liveAsOf: a.liveAsOf };
    setJson(db, scanMarkerKey(a.tf, a.code), marker);
  }).immediate();
}

/** What the last scan of an intraday timeframe recorded (stored in `settings`, as JSON, under `intradayScan.<tf>`). */
export type IntradayScanRecord = IntradayScanOutcome & { at: number; minAvgValue: number; engineVersion: string };

/** One hit of a whole-timeframe scan, with the bar times (minute keys) its range and the scanned data end at. */
export type ScannedHit = { code: string; startDate: number; endDate: number; computedThrough: number; hit: PatternHit };

const insertSql = `INSERT INTO patterns (code, tf, name, kind, bias, status, start_date, end_date, score, payload, engine_version, computed_through)
       VALUES (@code, @tf, @name, @kind, @bias, @status, @startDate, @endDate, @score, @payload, @engineVersion, @computedThrough)`;

/** In one transaction: deletes every row of `tf`, inserts `hits` under `record.engineVersion`, stores `record`. */
export function replaceTimeframePatterns(db: Db, tf: ScanIntradayTf, hits: readonly ScannedHit[], record: IntradayScanRecord): void {
  // It deletes every row of `tf`: never let a daily or weekly timeframe through, whatever the caller's types said.
  if (!isScanIntradayTf(tf)) throw new RangeError(`not an intraday scan timeframe: ${String(tf)}`);
  db.transaction(() => {
    db.prepare('DELETE FROM patterns WHERE tf = ?').run(tf);
    const insert = db.prepare(insertSql);
    for (const h of hits) {
      insert.run({
        code: h.code, tf, name: h.hit.name, kind: h.hit.kind, bias: h.hit.bias, status: h.hit.status,
        startDate: h.startDate, endDate: h.endDate, score: h.hit.score, payload: JSON.stringify(h.hit),
        engineVersion: record.engineVersion, computedThrough: h.computedThrough,
      });
    }
    setJson(db, `${INTRADAY_SCAN_PREFIX}${tf}`, record);
  }).immediate();
}

const isRecord = (v: unknown): v is IntradayScanRecord => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return ['at', 'minAvgValue', 'scanned', 'failed', 'total'].every(k => typeof r[k] === 'number')
    && typeof r.engineVersion === 'string' && (r.ended === 'done' || r.ended === 'stopped' || r.ended === 'aborted');
};

/** The last scan of `tf`, or null when there is none or the stored value is not a record. A database error still throws. */
export function getIntradayScan(db: Db, tf: ScanIntradayTf): IntradayScanRecord | null {
  const raw = getSetting(db, `${INTRADAY_SCAN_PREFIX}${tf}`);
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
  return isRecord(value) ? value : null;
}

type PatternRow = Omit<StoredPattern, 'hit'> & { payload: string };

const SELECT_PATTERNS = `SELECT code, tf, start_date AS startDate, end_date AS endDate, engine_version AS engineVersion,
  computed_through AS computedThrough, payload FROM patterns`;

function toStored({ payload, ...row }: PatternRow): StoredPattern {
  return { ...row, hit: JSON.parse(payload) as PatternHit };
}

export function getTickerPatterns(db: Db, code: string, tf: PatternTf): StoredPattern[] {
  const rows = db.prepare(`${SELECT_PATTERNS} WHERE code = ? AND tf = ? ORDER BY score DESC, rowid`).all(code, tf) as PatternRow[];
  return rows.map(toStored);
}

/** Every cached hit of one timeframe computed by `engineVersion`, best score first. */
export function listPatterns(db: Db, tf: PatternTf, engineVersion: string): StoredPattern[] {
  const rows = db
    .prepare(`${SELECT_PATTERNS} WHERE tf = ? AND engine_version = ? ORDER BY score DESC, code, rowid`)
    .all(tf, engineVersion) as PatternRow[];
  return rows.map(toStored);
}

/** Exclusive upper bound for an indexed prefix range scan (`key >= prefix AND key < upper`) on TEXT PRIMARY KEY. */
function prefixUpper(prefix: string): string {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
}

/**
 * Codes whose cache for `tf` needs a (re)scan, ascending. Only universe members (IDX, US and crypto; the benchmark indices are not scanned) with bars and a complete history are considered:
 * a code queued for a full refetch may hold bars on two adjustment bases, so it waits for the refetch. A code is stale when it
 * has no marker, was scanned by another engine version, or was scanned before its latest bar, or when its live bar changed
 * since the scan: a newer quote, a live bar the final bar replaced, or a new live bar.
 */
export function staleTickers(db: Db, tf: Timeframe, engineVersion: string): string[] {
  const prefix = `${MARKER_PREFIX}${tf}.`;
  const markers = new Map<string, ScanMarker>();
  for (const row of db.prepare('SELECT key, value FROM settings WHERE key >= ? AND key < ?').all(prefix, prefixUpper(prefix)) as { key: string; value: string }[]) {
    markers.set(row.key.slice(prefix.length), JSON.parse(row.value) as ScanMarker);
  }
  const live = liveAsOfByCode(db);
  const states = allSyncStates(db);
  return allUniverseCodes(db)
    .filter((code) => !INDEX_BENCHMARKS.includes(code))
    .filter((code) => {
      const state = states.get(code);
      if (state === undefined || state.lastDate === null || state.lastFullFetch === null) return false;
      const marker = markers.get(code);
      return marker === undefined || marker.engineVersion !== engineVersion || marker.computedThrough < state.lastDate
        || (marker.liveAsOf ?? null) !== (live.get(code) ?? null);
    });
}

/**
 * Forgets a code's scans: its hits and its markers, so it is stale again. A full history refetch calls this, because replaced
 * bars do not move `last_date` and the markers alone would call the old hits fresh.
 */
export function invalidateScans(db: Db, code: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM patterns WHERE code = ?').run(code);
    for (const tf of SCAN_TIMEFRAMES) deleteSetting(db, scanMarkerKey(tf, code));
  }).immediate();
}

export function clearPatterns(db: Db): void {
  db.transaction(() => {
    db.prepare('DELETE FROM patterns').run();
    db.prepare('DELETE FROM settings WHERE key >= ? AND key < ?').run(MARKER_PREFIX, prefixUpper(MARKER_PREFIX));
    db.prepare('DELETE FROM settings WHERE key >= ? AND key < ?').run(INTRADAY_SCAN_PREFIX, prefixUpper(INTRADAY_SCAN_PREFIX));
  }).immediate();
}
