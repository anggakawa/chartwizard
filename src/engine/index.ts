/**
 * The pattern engine's public API: the only module Plans 2 and 3 import.
 *
 * Bars must be in strictly ascending `t`; otherwise `buildContext` and `scanSeries` throw `/ascending/`
 * before any detector runs, so callers scan each ticker in its own `try`/`catch`.
 *
 * Pass a fresh bars array to every call and never mutate bars in place between engine calls: per-series caches
 * (the candle window sums) are keyed by the array's identity, so an array edited in place would reuse stale values.
 */
export type { Bar, Bias, PatternHit, PatternKind, PatternStatus, Pt, Timeframe } from '../shared/types';
export { DEFAULTS, ENGINE_VERSION, resolveConfig, type CandleSetting, type CandleSettingName, type EngineConfig } from './config';
export { buildContext, type Detector, type SeriesContext } from './context';
export type { Pivot, PivotSet } from './pivots/zigzag';
// The chart's auto Fibonacci indicators measure the swings the detectors see.
export { zigzag, createIncrementalZigzag, type IncrementalZigzag } from './pivots/zigzag';
export { scanSeries, type ScanOptions } from './scan';
export { createIncrementalScanner, type IncrementalScanner } from './incremental';
export { aggregate, weekKey } from './aggregate';
export { rsi } from './indicators/rsi';
// The chart's indicator overlays draw these too, so the lines match what the detectors computed.
export { ema, rollMax, rollMin, sma, stdev } from './indicators/ma';
export { adx, atr, supertrend } from './indicators/volatility';
export { isReversal } from './confluence';
export { PATTERN_NAMES } from './names';
export { elliottWaveOscillator } from './elliott/ewo';
export { analyzeElliott, degreeLabelFor, type AnalyzeElliottOptions } from './elliott/parser';
export { buildElliottProjection, type FibScale } from './elliott/projections';
export type {
  ElliottAnalysis, ElliottConfig, ElliottProjection, FibLevelTarget, WaveCount, WaveDirection, WaveKind, WavePoint,
  WaveScoreBreakdown, WaveStage,
} from './elliott/types';
