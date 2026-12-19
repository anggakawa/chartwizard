// Messages between the main process and the scan worker (a utilityProcess). Everything crosses as a structured clone.
import type { Bar, EngineConfig, PatternHit } from '../engine';
import type { BacktestFilter, BacktestGroup, BacktestOccurrences, BacktestStats, BacktestSummary } from '../shared/backtest';
import type { BrokerRotationComputation } from '../shared/broker-rotation';
import type { ScannerRow, ScannerTf } from '../shared/ipc';
import type { Market } from '../shared/markets';
import type { ScreenerRow } from '../shared/screener';
import type { SectorLevel, SectorResult } from '../shared/sectors';
import type { StrategyRequest, StrategyResult, StrategyTrades } from '../shared/strategy';
import type { RescanBatchItem } from './db-protocol';

/** Who asked for a strategy run. A newer run of the tab supersedes its running one; an agent's runs (`mcp`) are never superseded, by the tab or by each other. */
export type StrategyLane = 'tab' | 'mcp';

export type ToWorker =
  | { type: 'chart'; id: number; bars: Bar[]; cfg: Partial<EngineConfig>; label: string /* e.g. 'BBCA D', for log lines */ }
  | { type: 'scanner'; id: number; tf: ScannerTf; market: Market; engineVersion: string }
  | { type: 'rescan'; id: number; cacheVersion: string; cfg: Partial<EngineConfig> }
  | { type: 'rescan:committed'; id: number; stored: number; error?: string }
  | { type: 'screener'; id: number; market: Market }
  | { type: 'sectors'; id: number; minValue: number; level: SectorLevel }
  | { type: 'rotation'; id: number }
  | { type: 'backtest'; id: number; version: string; cfg: Partial<EngineConfig> }
  | { type: 'backtest:stats'; id: number; version: string; filter: BacktestFilter }
  | { type: 'backtest:signals'; id: number; version: string; filter: BacktestFilter; group: BacktestGroup }
  | { type: 'backtest:summary'; id: number; version: string }
  | { type: 'backtest:strategy'; id: number; version: string; request: StrategyRequest; lane: StrategyLane }
  | { type: 'backtest:strategy:trades'; id: number; version: string; request: StrategyRequest; group: BacktestGroup }
  | { type: 'pro-research:load'; id: number; modulePath: string | null; cacheKey: string; sha256: string };

export type FromWorker =
  | { type: 'chart:done'; id: number; hits: PatternHit[]; detectorErrors: string[] }
  | { type: 'scanner:done'; id: number; rows: ScannerRow[] }
  | { type: 'rescan:progress'; id: number; done: number; total: number }
  | { type: 'rescan:commit'; id: number; items: RescanBatchItem[] }
  | { type: 'rescan:done'; id: number; scanned: number; failed: number }
  | { type: 'screener:done'; id: number; rows: ScreenerRow[] }
  | { type: 'sectors:done'; id: number; result: SectorResult }
  | { type: 'rotation:done'; id: number; result: BrokerRotationComputation }
  | { type: 'backtest:progress'; id: number; done: number; total: number }
  | { type: 'backtest:done'; id: number; built: number; failed: number }
  | { type: 'backtest:stats:done'; id: number; stats: BacktestStats }
  | { type: 'backtest:signals:done'; id: number; result: BacktestOccurrences }
  | { type: 'backtest:summary:done'; id: number; summary: BacktestSummary }
  /** A null result is a superseded request: a newer one of the tab's arrived while it ran. */
  | { type: 'backtest:strategy:done'; id: number; result: StrategyResult | null }
  | { type: 'backtest:strategy:trades:done'; id: number; result: StrategyTrades | null }
  | { type: 'pro-research:loaded'; id: number; active: boolean }
  | { type: 'failed'; id: number; message: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; msg: string };
