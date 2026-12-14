import type { Bar, PatternHit, PatternKind } from '../shared/types';
import { resolveConfig, type EngineConfig } from './config';
import { sma } from './indicators/ma';
import { rsi } from './indicators/rsi';
import { atr } from './indicators/volatility';
import { zigzag, type PivotSet } from './pivots/zigzag';
import { assertAscending } from './util/bars';

/** Per-series indicators and pivots, computed once and shared by every detector. Arrays have length n. */
export type SeriesContext = {
  cfg: EngineConfig; atr: number[]; rsi: number[]; smaFast: number[]; smaSlow: number[]; volAvg: number[];
  pivots: PivotSet[];                  // one set per cfg.pivotScales entry, in that order
};

export type Detector = { name: string; kind: PatternKind; detect(bars: Bar[], ctx: SeriesContext): PatternHit[] };

/** Throws `/ascending/` unless `t` is strictly ascending. */
export function buildContext(bars: Bar[], cfg?: Partial<EngineConfig>): SeriesContext {
  assertAscending(bars);
  const c = resolveConfig(cfg);
  const close = bars.map(b => b.c);
  const a = atr(bars, c.atrPeriod);
  return {
    cfg: c,
    atr: a,
    rsi: rsi(close, c.rsiPeriod),
    smaFast: sma(close, c.smaFast),
    smaSlow: sma(close, c.smaSlow),
    volAvg: sma(bars.map(b => b.v), c.volAvgPeriod),
    pivots: c.pivotScales.map(k => ({ k, pivots: zigzag(bars, a, k) })),
  };
}
