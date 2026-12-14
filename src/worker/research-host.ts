// The core's research host: every SQLite read and write the Pro Research engine makes, bound to the worker's market database and its
// backtest store, with the sector classification already applied and the worker's bars cache for strategy runs. The engine sees only
// this object, never better-sqlite3, so the private add-on can run in the pattern worker.
import type { ResearchHost, ResearchLog } from '../main/addons/research-contract';
import {
  allProgress, builtCodes, getProgress, openSignals, saveStock, selectOccurrences, selectStatInputs, selectStockSignals, signalSpans,
  storeChanges, storeCoverage,
} from '../main/db/backtest';
import { avgTradedValue20, getFinalBars, getFinalHistory } from '../main/db/bars';
import { listSnapshot } from '../main/db/companies';
import type { Db } from '../main/db/open';
import { allSyncStates, getSyncState } from '../main/db/sync-state';
import { tickerNames, universeCodes } from '../main/db/tickers';
import { sectorOf, type Classification } from '../main/sectors/classification';
import type { Bar } from '../shared/types';

/**
 * A stock's adjusted final daily bars, read once and kept until the stock's sync state (its last date and its last full fetch)
 * changes; a stock without a sync state is read every time. Reading the bars is half of a classic or divergence run (measured:
 * strategy spec 9), so the worker keeps one of these for its lifetime and a changed exit rule is answered from memory.
 * The state is read before the bars: a sync that commits between the two leaves the key older than the bars, never newer, so the
 * next call reads again instead of serving stale bars under a fresh key.
 */
export function createBarsCache(db: Db): { get(code: string): Bar[] } {
  const kept = new Map<string, { key: string; bars: Bar[] }>();
  return {
    get(code) {
      const state = getSyncState(db, code);
      if (state === null) return getFinalBars(db, code);
      const key = `${state.lastDate}|${state.lastFullFetch}`;
      const entry = kept.get(code);
      if (entry?.key === key) return entry.bars;
      const bars = getFinalBars(db, code);
      kept.set(code, { key, bars });
      return bars;
    },
  };
}

/** Each IDX code with its sector (`sectorOf` at the sector level): IDX-IC's codes when a classification is stored, else the snapshot's. */
export function codeSectors(db: Db, c: Classification | null): [string, string | null][] {
  return c !== null
    ? [...c.keys()].map(code => [code, sectorOf(code, 'sector', c, undefined)])
    : listSnapshot(db, 'IDX').map(s => [s.code, s.sector]);
}

/** The sectors a filter can pick, sorted. */
export function sectorsOf(db: Db, c: Classification | null = null): string[] {
  return [...new Set(codeSectors(db, c).flatMap(([, s]) => (s ? [s] : [])))].sort();
}

/** What a host is built over: the worker's market database, the backtest store and the classification the worker request loaded. */
export type ResearchHostOptions = {
  db: Db;
  store: Db;
  /** The stored IDX-IC classification the sector filter follows; null or absent: the snapshot's sectors. */
  classification: Classification | null;
  /** The worker's bars cache: a code's adjusted daily bars, as a strategy run reads them. */
  readBars: (code: string) => Bar[];
  log: ResearchLog;
};

/** A db function with its leading connection argument filled in by `conn`. */
const boundTo = <A extends unknown[], R>(conn: Db, f: (db: Db, ...args: A) => R) => (...args: A): R => f(conn, ...args);

/**
 * The Pro Research host of one worker request: every db helper is bound to `o.db` or `o.store`, the sector filter uses the loaded
 * classification, and the engine reads bars through `o.readBars`. A host lives for one worker request (the handler builds one per Pro
 * read), so `sectorOf` builds its code-to-sector map lazily on first use and keeps it for the host's life.
 */
export function createResearchHost(o: ResearchHostOptions): ResearchHost {
  let sectorByCode: Map<string, string | null> | null = null;
  const sectorMap = (): Map<string, string | null> => (sectorByCode ??= new Map(codeSectors(o.db, o.classification)));
  return {
    universeCodes: boundTo(o.db, universeCodes),
    allSyncStates: boundTo(o.db, allSyncStates),
    getSyncState: boundTo(o.db, getSyncState),
    avgTradedValue20: boundTo(o.db, avgTradedValue20),
    getFinalBars: boundTo(o.db, getFinalBars),
    getFinalHistory: boundTo(o.db, getFinalHistory),
    tickerNames: boundTo(o.db, tickerNames),
    listSnapshot: boundTo(o.db, listSnapshot),
    getProgress: boundTo(o.store, getProgress),
    allProgress: boundTo(o.store, allProgress),
    signalSpans: boundTo(o.store, signalSpans),
    openSignals: boundTo(o.store, openSignals),
    saveStock: boundTo(o.store, saveStock),
    selectStatInputs: boundTo(o.store, selectStatInputs),
    selectOccurrences: boundTo(o.store, selectOccurrences),
    storeCoverage: boundTo(o.store, storeCoverage),
    builtCodes: boundTo(o.store, builtCodes),
    selectStockSignals: boundTo(o.store, selectStockSignals),
    storeChanges: boundTo(o.store, storeChanges),
    storeKey: o.store,
    sectorOf: (code) => sectorMap().get(code) ?? null,
    sectors: () => sectorsOf(o.db, o.classification),
    readBars: o.readBars,
    log: o.log,
  };
}
