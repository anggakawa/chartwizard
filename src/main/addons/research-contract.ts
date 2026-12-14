// The public contract between Chartwizard and the Pro Research add-on (engine API v2): the worker-side host objects that do every read
// and write of SQLite, the engine the pattern worker loads, the intraday scan runtime and the result types they share. Declarations only;
// no SQLite or Electron import, so the add-on can bundle this file and run in the pattern worker.
import type { EngineConfig } from '../../engine';
import type { BacktestFilter, BacktestGroup, BacktestOccurrences, BacktestStats, BacktestSummary } from '../../shared/backtest';
import type { ScanIntradayTf } from '../../shared/intraday';
import type { IntradayScanOutcome } from '../../shared/ipc';
import type { StrategyRequest, StrategyResult, StrategyTrades } from '../../shared/strategy';
import type { Bar, PatternHit } from '../../shared/types';
import type { allProgress, builtCodes, getProgress, openSignals, saveStock, selectOccurrences, selectStatInputs, selectStockSignals, signalSpans, storeChanges, storeCoverage } from '../db/backtest';
import type { avgTradedValue20, dayFactors, getFinalBars, getFinalHistory } from '../db/bars';
import type { listSnapshot } from '../db/companies';
import type { Db } from '../db/open';
import type { replaceTimeframePatterns } from '../db/patterns';
import type { allSyncStates, getSyncState } from '../db/sync-state';
import type { tickerNames, universeCodes } from '../db/tickers';
import type { cacheVersion } from '../engine-settings';
import type { adjustIntraday } from '../intraday/adjust';
import type { DataProvider } from '../providers/types';

/** The engine contract version: only an engine that says this number is loaded. */
export const RESEARCH_API_VERSION = 2;

/** How the worker's engine logs: a level and one line. */
export type ResearchLog = (level: 'info' | 'warn' | 'error', msg: string) => void;

/** A db function's type without its leading connection argument: the host methods take the rest. */
type HostCall<F> = F extends (db: Db, ...args: infer A) => infer R ? (...args: A) => R : never;

/**
 * Worker-side data access for the Pro Research engine: every SQLite read and write the engine needs, each with the signature of the
 * same-named function in `src/main/db/*` minus its connection. The core binds them to the market database and the backtest store.
 */
export type ResearchHost = {
  universeCodes: HostCall<typeof universeCodes>;
  allSyncStates: HostCall<typeof allSyncStates>;
  getSyncState: HostCall<typeof getSyncState>;
  avgTradedValue20: HostCall<typeof avgTradedValue20>;
  getFinalBars: HostCall<typeof getFinalBars>;
  getFinalHistory: HostCall<typeof getFinalHistory>;
  tickerNames: HostCall<typeof tickerNames>;
  listSnapshot: HostCall<typeof listSnapshot>;
  getProgress: HostCall<typeof getProgress>;
  allProgress: HostCall<typeof allProgress>;
  signalSpans: HostCall<typeof signalSpans>;
  openSignals: HostCall<typeof openSignals>;
  saveStock: HostCall<typeof saveStock>;
  selectStatInputs: HostCall<typeof selectStatInputs>;
  selectOccurrences: HostCall<typeof selectOccurrences>;
  storeCoverage: HostCall<typeof storeCoverage>;
  builtCodes: HostCall<typeof builtCodes>;
  selectStockSignals: HostCall<typeof selectStockSignals>;
  storeChanges: HostCall<typeof storeChanges>;
  /** A stable identity of the backtest store connection, for caches the engine keeps per connection. */
  readonly storeKey: object;
  /** The stored sector of a code with the classification already applied, or null when it has none. */
  sectorOf(code: string): string | null;
  /** The sectors a backtest filter can pick, sorted. */
  sectors(): string[];
  /** The worker's bars cache: a code's adjusted daily bars, as a strategy run reads them. */
  readBars(code: string): Bar[];
  log: ResearchLog;
};

/** The Pro Research engine the pattern worker loads from the verified bundle, apiVersion 2. */
export type ProResearchWorkerEngine = {
  apiVersion: 2;
  backtestVersion: string;
  buildBacktest(h: ResearchHost, o: { version: string; cfg: Partial<EngineConfig>; onProgress?: (done: number, total: number) => void }): Promise<{ built: number; failed: number }>;
  readStats(h: ResearchHost, version: string, filter: BacktestFilter): BacktestStats;
  readOccurrences(h: ResearchHost, version: string, filter: BacktestFilter, group: BacktestGroup): BacktestOccurrences;
  readSummary(h: ResearchHost, version: string): BacktestSummary;
  runStrategy(h: ResearchHost, o: { version: string; request: StrategyRequest; superseded?: () => boolean }): Promise<StrategyResult | null>;
  readStrategyTrades(h: ResearchHost, o: { version: string; request: StrategyRequest; group: BacktestGroup; superseded?: () => boolean }): Promise<StrategyTrades | null>;
};

/** The intraday scan's shared vocabulary lives in `src/shared/intraday.ts`, where the add-on's engine can value-import it; re-exported here for the core. */
export { INTRADAY_SCAN_MIN_VALUE, NEEDS_YAHOO, SCAN_NO_STOCKS, SCAN_RUNNING } from '../../shared/intraday';

/**
 * Everything the intraday scan reads or writes: today's `IntradayScanDeps` minus its database, plus the db helpers and the engine
 * settings it used to reach through the main process.
 */
export type IntradayScanHost = {
  now: () => Date;
  log: { info(m: string, e?: unknown): void; warn(m: string, e?: unknown): void; error(m: string, e?: unknown): void };
  /** The active provider, or the text of why intraday bars cannot be fetched from it. */
  provider: () => DataProvider | string;
  /** Every detector over one bar series: the worker's chart job. */
  chart: (bars: Bar[], cfg: Partial<EngineConfig>, label: string) => Promise<{ hits: PatternHit[]; detectorErrors: string[] }>;
  overrides: () => Partial<EngineConfig>;
  /** Each stock's 20-day average traded value. */
  traded: () => Map<string, number>;
  universeCodes: HostCall<typeof universeCodes>;
  dayFactors: HostCall<typeof dayFactors>;
  replaceTimeframePatterns: HostCall<typeof replaceTimeframePatterns>;
  cacheVersion: typeof cacheVersion;
  adjustIntraday: typeof adjustIntraday;
};

export type IntradayScan = {
  /**
   * Rejects when a scan is running, the gate is closed or no stock passes the floor; otherwise resolves when the scan ends.
   * `onProgress` hears `(0, total)` synchronously as the scan starts, then each stock as it finishes.
   */
  run(tf: ScanIntradayTf, minAvgValue: number, onProgress?: (done: number, total: number) => void): Promise<IntradayScanOutcome>;
  /** Lets the requests in flight finish and starts no more. */
  stop(): void;
  readonly running: boolean;
};

/** The Pro Research runtime the main process uses from the add-on, apiVersion 2. */
export type ProResearchRuntime = {
  apiVersion: 2;
  backtestVersion: string;
  createIntradayScan(h: IntradayScanHost): IntradayScan;
};

const WORKER_ENGINE_FUNCTIONS = ['buildBacktest', 'readStats', 'readOccurrences', 'readSummary', 'runStrategy', 'readStrategyTrades'] as const;

/** Whether a loaded bundle's `workerEngine` is an apiVersion 2 engine with every function. */
export function isWorkerEngine(v: unknown): v is ProResearchWorkerEngine {
  if (typeof v !== 'object' || v === null) return false;
  const engine = v as Record<string, unknown>;
  return engine.apiVersion === RESEARCH_API_VERSION
    && typeof engine.backtestVersion === 'string'
    && WORKER_ENGINE_FUNCTIONS.every(name => typeof engine[name] === 'function');
}
