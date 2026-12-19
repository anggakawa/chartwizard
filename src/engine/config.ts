// Every engine threshold, with the defaults from the spec (§5). Price distances are ATR multiples.
import { deepFreeze } from './util/freeze';

/** Bump whenever a change alters detector output: Plan 3's pattern cache is keyed on it. */
export const ENGINE_VERSION = '1.1.0';

export type CandleSettingName = 'BodyLong' | 'BodyVeryLong' | 'BodyShort' | 'BodyDoji' | 'ShadowLong' | 'ShadowVeryLong'
  | 'ShadowShort' | 'ShadowVeryShort' | 'Near' | 'Far' | 'Equal';

/** TA-Lib CandleSetting: threshold = factor × average `range` over the prior `period` bars (0 = the current bar). */
export type CandleSetting = { range: 'realBody' | 'highLow' | 'shadows'; period: number; factor: number };

export type EngineConfig = {
  atrPeriod: number; rsiPeriod: number; smaFast: number; smaSlow: number; volAvgPeriod: number;
  pivotScales: number[];
  liveBars: number;
  volumeSpike: number;
  mergeOverlap: number;
  score: { fit: number; shape: number; volume: number; candleQuality: number; candleVolume: number };
  candleSettings: Record<CandleSettingName, CandleSetting>;
  candle: { trendBars: number; starPenetration: number; darkCloudPenetration: number; piercingPenetration: number;
            tweezerTolerance: number; tweezerMinBodyRatio: number };
  /** Classic hits over inactive or near-constant stretches are dropped (spec 3.1). */
  activity: { maxInactiveShare: number; minDistinctCloses: number };
  double: { peakTolAtr: number; minBarsApart: number; minDepthAtr: number;
            priorBars: number; priorMoveAtr: number; wickTolAtr: number; minReboundBars: number };
  hs: { headMinAtr: number; shoulderTolAtr: number; minSpanRatio: number; maxSpanRatio: number;
        priorBars: number; priorMoveAtr: number; maxNeckTiltAtr: number; wickTolAtr: number };
  lines: { touchTolAtr: number; flatSlopeAtr: number; minTouches: number; windowSizes: number[];
           rectMaxDriftAtr: number; rectMinHeightAtr: number };
  flag: { poleMinAtr: number; poleMaxBars: number; minBars: number; maxBars: number; maxRetrace: number };
  cup: { minR2: number; minDepthAtr: number; rimTolAtr: number; minBars: number;
         handleMaxRetrace: number; handleMinBars: number; handleMaxBars: number };
  sr: { clusterTolAtr: number; halfLifeBars: number; keepEach: number; fullScoreStrength: number };
  trendline: { touchTolAtr: number; keepEach: number; maxPivots: number; fullScoreStrength: number };
  divergence: { minBars: number; maxBars: number; extremeWindow: number; minDiff: number; bullZoneMax: number;
                bearZoneMin: number; midline: number; fullScoreDiff: number };
  elliott: { minWave1Atr: number; minLegBars: number; maxSkip: number; wickOverlapTolAtr: number;
             minW5Ratio: number; maxZigzagBRetrace: number; ewoFast: number; ewoSlow: number;
             minScore: number; wickTolAtr: number };
  confluence: { windowBars: number; bonus: number };
};

/** Deep-frozen, so a stray write throws instead of changing every later resolveConfig; resolveConfig returns copies. */
export const DEFAULTS: EngineConfig = deepFreeze({
  atrPeriod: 14, rsiPeriod: 14, smaFast: 10, smaSlow: 20, volAvgPeriod: 20,
  pivotScales: [2, 3.5, 6],
  liveBars: 20,
  volumeSpike: 1.5,                    // × volAvg
  mergeOverlap: 0.6,
  score: { fit: 0.5, shape: 0.3, volume: 0.2, candleQuality: 0.6, candleVolume: 0.4 },
  candleSettings: {                    // TA-Lib defaults (spec §5.2)
    BodyLong: { range: 'realBody', period: 10, factor: 1 },
    BodyVeryLong: { range: 'realBody', period: 10, factor: 3 },
    BodyShort: { range: 'realBody', period: 10, factor: 1 },
    BodyDoji: { range: 'highLow', period: 10, factor: 0.1 },
    ShadowLong: { range: 'realBody', period: 0, factor: 1 },
    ShadowVeryLong: { range: 'realBody', period: 0, factor: 2 },
    ShadowShort: { range: 'shadows', period: 10, factor: 1 },
    ShadowVeryShort: { range: 'highLow', period: 10, factor: 0.1 },
    Near: { range: 'highLow', period: 5, factor: 0.2 },
    Far: { range: 'highLow', period: 5, factor: 0.6 },
    Equal: { range: 'highLow', period: 5, factor: 0.05 },
  },
  candle: { trendBars: 5, starPenetration: 0.3, darkCloudPenetration: 0.5, piercingPenetration: 0.5,
            tweezerTolerance: 0.01, tweezerMinBodyRatio: 0.4 },
  activity: { maxInactiveShare: 0.15, minDistinctCloses: 8 },
  double: { peakTolAtr: 0.5, minBarsApart: 10, minDepthAtr: 2,
            priorBars: 30, priorMoveAtr: 3, wickTolAtr: 1, minReboundBars: 2 },
  hs: { headMinAtr: 1, shoulderTolAtr: 1, minSpanRatio: 0.5, maxSpanRatio: 2,
        priorBars: 30, priorMoveAtr: 3, maxNeckTiltAtr: 1.5, wickTolAtr: 1 },
  lines: { touchTolAtr: 0.3, flatSlopeAtr: 0.05, minTouches: 5, windowSizes: [6, 5],
           rectMaxDriftAtr: 1, rectMinHeightAtr: 2 },
  flag: { poleMinAtr: 4, poleMaxBars: 15, minBars: 5, maxBars: 20, maxRetrace: 0.5 },
  cup: { minR2: 0.8, minDepthAtr: 3, rimTolAtr: 1, minBars: 15,       // minBars: from the left rim to the right rim
         handleMaxRetrace: 1 / 3, handleMinBars: 5, handleMaxBars: 25 },
  sr: { clusterTolAtr: 0.5, halfLifeBars: 120, keepEach: 3, fullScoreStrength: 4 },
  trendline: { touchTolAtr: 0.3, keepEach: 2, maxPivots: 40, fullScoreStrength: 4 },
  divergence: { minBars: 5, maxBars: 60, extremeWindow: 2, minDiff: 3, bullZoneMax: 40,
                bearZoneMin: 60, midline: 50, fullScoreDiff: 10 },
  elliott: { minWave1Atr: 2.0, minLegBars: 2, maxSkip: 1, wickOverlapTolAtr: 0,
             minW5Ratio: 0.382, maxZigzagBRetrace: 0.85, ewoFast: 5, ewoSlow: 35,
             minScore: 0.62, wickTolAtr: 1 },
  confluence: { windowBars: 3, bonus: 0.15 },
});

/**
 * Overrides on top of DEFAULTS, as a fresh object that shares nothing with DEFAULTS or `cfg`.
 * Each group is spread over its default group and each candle setting over its default setting,
 * so partial groups and partial settings are safe; arrays and scalars are replaced.
 */
export function resolveConfig(cfg: Partial<EngineConfig> = {}): EngineConfig {
  const candleSettings = { ...DEFAULTS.candleSettings };
  for (const name of Object.keys(candleSettings) as CandleSettingName[]) {
    candleSettings[name] = { ...candleSettings[name], ...cfg.candleSettings?.[name] };
  }
  return {
    ...DEFAULTS, ...cfg,
    pivotScales: [...(cfg.pivotScales ?? DEFAULTS.pivotScales)],
    score: { ...DEFAULTS.score, ...cfg.score },
    candleSettings,
    candle: { ...DEFAULTS.candle, ...cfg.candle },
    activity: { ...DEFAULTS.activity, ...cfg.activity },
    double: { ...DEFAULTS.double, ...cfg.double },
    hs: { ...DEFAULTS.hs, ...cfg.hs },
    lines: { ...DEFAULTS.lines, ...cfg.lines, windowSizes: [...(cfg.lines?.windowSizes ?? DEFAULTS.lines.windowSizes)] },
    flag: { ...DEFAULTS.flag, ...cfg.flag },
    cup: { ...DEFAULTS.cup, ...cfg.cup },
    sr: { ...DEFAULTS.sr, ...cfg.sr },
    trendline: { ...DEFAULTS.trendline, ...cfg.trendline },
    divergence: { ...DEFAULTS.divergence, ...cfg.divergence },
    elliott: { ...DEFAULTS.elliott, ...cfg.elliott },
    confluence: { ...DEFAULTS.confluence, ...cfg.confluence },
  };
}
