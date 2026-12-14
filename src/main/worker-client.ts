// The main-process side of the scan worker: typed requests over a message port, spawned on first use and respawned
// after an exit. The port is a seam so tests can run the worker's handler in-process (see test/helpers/worker.ts).
import type { Bar, EngineConfig, PatternHit } from '../engine';
import type { BacktestFilter, BacktestGroup, BacktestOccurrences, BacktestStats, BacktestSummary } from '../shared/backtest';
import type { BrokerRotationComputation } from '../shared/broker-rotation';
import type { Market } from '../shared/markets';
import type { ScreenerRow } from '../shared/screener';
import type { SectorLevel, SectorResult } from '../shared/sectors';
import type { StrategyRequest, StrategyResult, StrategyTrades } from '../shared/strategy';
import type { FromWorker, StrategyLane, ToWorker } from '../worker/protocol';
import type { Log } from './log';

export type WorkerPort = {
  post(m: ToWorker): void;
  onMessage(cb: (m: FromWorker) => void): void;
  onExit(cb: (code: number) => void): void;
  kill(): void;
};

export type WorkerClient = {
  chart(bars: Bar[], cfg: Partial<EngineConfig>, label: string): Promise<{ hits: PatternHit[]; detectorErrors: string[] }>;
  rescan(cacheVersion: string, cfg: Partial<EngineConfig>, onProgress?: (done: number, total: number) => void): Promise<{ scanned: number; failed: number }>;
  /** Every screener row of a market (IDX by default), computed from the stored bars and company snapshot. */
  screener(market?: Market): Promise<ScreenerRow[]>;
  /** Every sector's index, returns and RRG tails, its members trading at least `minValue` a day on average. */
  sectors(minValue: number, level: SectorLevel): Promise<SectorResult>;
  /** Every broker's rotation over the stored Arthara broker rows; rejects when the worker cannot open `arthara.sqlite`. */
  rotation(): Promise<BrokerRotationComputation>;
  /** Builds or continues the backtest store under `version`; resolves when the pass ends. Progress is per stock. */
  backtest(version: string, cfg: Partial<EngineConfig>, onProgress?: (done: number, total: number) => void): Promise<{ built: number; failed: number }>;
  /** The coverage, the stats rows of the filter and the sectors it can pick. */
  backtestStats(version: string, filter: BacktestFilter): Promise<BacktestStats>;
  /** The newest past signals of one group under the filter. */
  backtestSignals(version: string, filter: BacktestFilter, group: BacktestGroup): Promise<BacktestOccurrences>;
  /** The per-pattern record shown inline on the pattern cards. */
  backtestSummary(version: string): Promise<BacktestSummary>;
  /** A strategy run over the stored signals. On the `tab` lane, null when a newer tab run replaced it before it finished; an `mcp` run always answers. */
  backtestStrategy(version: string, request: StrategyRequest, lane: StrategyLane): Promise<StrategyResult | null>;
  /** The newest trades of one group under the request. Null when a newer trade list replaced it before it finished. */
  backtestStrategyTrades(version: string, request: StrategyRequest, group: BacktestGroup): Promise<StrategyTrades | null>;
  /** Loads or unloads the verified external Pro Research ESM bundle inside the worker (replayed automatically on respawn). */
  setProResearchModule?(modulePath: string | null, cacheKey: string, sha256: string): Promise<boolean>;
  dispose(): void;
};

type Pending = { resolve(v: unknown): void; reject(e: Error): void; onProgress?: (done: number, total: number) => void };

/**
 * `spawn` is called on the first request, and again on the first request after the worker exits. An exit rejects every
 * request still waiting (a crashed or killed worker never answers them); `dispose` does the same and ends the client.
 */
export function createWorkerClient(spawn: () => WorkerPort, log: Log): WorkerClient {
  const pending = new Map<number, Pending>();
  let port: WorkerPort | null = null;
  let nextId = 1;
  let stopped = false;
  let proModule: { modulePath: string; cacheKey: string; sha256: string } | null = null;

  const rejectAll = (e: Error): void => {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) p.reject(e);
  };

  const onMessage = (m: FromWorker): void => {
    if (m.type === 'log') {
      log[m.level](m.msg);
      return;
    }
    const req = pending.get(m.id);
    if (!req) return;
    if (m.type === 'rescan:progress' || m.type === 'backtest:progress') {
      req.onProgress?.(m.done, m.total);
      return;
    }
    pending.delete(m.id);
    if (m.type === 'failed') req.reject(new Error(m.message));
    else if (m.type === 'chart:done') req.resolve({ hits: m.hits, detectorErrors: m.detectorErrors });
    else if (m.type === 'screener:done') req.resolve(m.rows);
    else if (m.type === 'sectors:done' || m.type === 'rotation:done') req.resolve(m.result);
    else if (m.type === 'backtest:done') req.resolve({ built: m.built, failed: m.failed });
    else if (m.type === 'backtest:stats:done') req.resolve(m.stats);
    else if (m.type === 'backtest:signals:done') req.resolve(m.result);
    else if (m.type === 'backtest:summary:done') req.resolve(m.summary);
    else if (m.type === 'backtest:strategy:done' || m.type === 'backtest:strategy:trades:done') req.resolve(m.result);
    else if (m.type === 'pro-research:loaded') req.resolve(m.active);
    else req.resolve({ scanned: m.scanned, failed: m.failed });
  };

  const ensurePort = (): WorkerPort => {
    if (port) return port;
    const p = spawn();
    p.onMessage(onMessage);
    p.onExit(code => {
      port = null;
      rejectAll(new Error(`pattern worker exited with code ${code}`));
    });
    port = p;
    if (proModule !== null) {
      p.post({ type: 'pro-research:load', id: 0, modulePath: proModule.modulePath, cacheKey: proModule.cacheKey, sha256: proModule.sha256 });
    }
    return p;
  };

  const request = <T>(build: (id: number) => ToWorker, onProgress?: Pending['onProgress']): Promise<T> => {
    if (stopped) return Promise.reject(new Error('pattern worker stopped'));
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      const p = ensurePort();
      pending.set(id, { resolve: v => resolve(v as T), reject, onProgress });
      p.post(build(id));
    });
  };

  return {
    chart: (bars, cfg, label) => request(id => ({ type: 'chart', id, bars, cfg, label })),
    rescan: (cacheVersion, cfg, onProgress) => request(id => ({ type: 'rescan', id, cacheVersion, cfg }), onProgress),
    screener: (market = 'IDX') => request(id => ({ type: 'screener', id, market })),
    sectors: (minValue, level) => request(id => ({ type: 'sectors', id, minValue, level })),
    rotation: () => request(id => ({ type: 'rotation', id })),
    backtest: (version, cfg, onProgress) => request(id => ({ type: 'backtest', id, version, cfg }), onProgress),
    backtestStats: (version, filter) => request(id => ({ type: 'backtest:stats', id, version, filter })),
    backtestSignals: (version, filter, group) => request(id => ({ type: 'backtest:signals', id, version, filter, group })),
    backtestSummary: version => request(id => ({ type: 'backtest:summary', id, version })),
    backtestStrategy: (version, request_, lane) => request(id => ({ type: 'backtest:strategy', id, version, request: request_, lane })),
    backtestStrategyTrades: (version, request_, group) => request(id => ({ type: 'backtest:strategy:trades', id, version, request: request_, group })),
    setProResearchModule(modulePath, cacheKey, sha256) {
      proModule = modulePath === null ? null : { modulePath, cacheKey, sha256 };
      if (stopped || port === null) return Promise.resolve(false);
      return request(id => ({ type: 'pro-research:load', id, modulePath, cacheKey, sha256 }));
    },
    dispose() {
      stopped = true;
      const p = port;
      port = null;
      rejectAll(new Error('pattern worker stopped'));
      p?.kill();
    },
  };
}
