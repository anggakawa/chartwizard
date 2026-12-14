// Candlestick rules. Sixteen are ported from TA-Lib 0.4.0 (src/ta_func/ta_CDL*.c), comparison for comparison,
// and pinned bar for bar against TA-Lib's own output; the tweezers are ported from cm45t3r/candlestick.
import type { Bar } from '../../shared/types';
import type { CandleSettingName, EngineConfig } from '../config';
import { candleAvg, color, hlRange, lowerShadow, realBody, upperShadow } from './settings';

export type CandleRuleId = 'doji' | 'dragonfly_doji' | 'gravestone_doji' | 'hammer' | 'inverted_hammer' | 'hanging_man'
  | 'shooting_star' | 'engulfing' | 'harami' | 'piercing' | 'dark_cloud_cover' | 'morning_star' | 'evening_star'
  | 'three_white_soldiers' | 'three_black_crows' | 'marubozu' | 'tweezer_top' | 'tweezer_bottom';
/**
 * `span` pattern candles end at bar i (startIdx = i − span + 1). `signal` is TA-Lib's outInteger at bar i,
 * and 0 when i < lookback(cfg) or i ≥ bars.length. `talib` names the TA-Lib function, null for the tweezers.
 */
export type CandleRule = { id: CandleRuleId; talib: string | null; span: 1 | 2 | 3;
  lookback(cfg: EngineConfig): number; signal(bars: Bar[], i: number, cfg: EngineConfig): -100 | 0 | 100 };
type Signal = ReturnType<CandleRule['signal']>;
type Test = (bars: Bar[], i: number, cfg: EngineConfig) => Signal;

const top = (b: Bar) => Math.max(b.o, b.c);
const bottom = (b: Bar) => Math.min(b.o, b.c);
/** TA_REALBODYGAPDOWN / TA_REALBODYGAPUP: the real body of `k` lies wholly below / above that of `j`. */
const gapDown = (k: Bar, j: Bar) => top(k) < bottom(j);
const gapUp = (k: Bar, j: Bar) => bottom(k) > top(j);
/** A_X(k): the CandleSetting X's threshold at bar k. */
const avg = (bars: Bar[], cfg: EngineConfig, x: CandleSettingName, k: number) => candleAvg(bars, cfg.candleSettings[x], k);
/** The largest averaging period among the settings, plus the bars the pattern reaches back before bar i. */
const periods = (extra: number, ...xs: CandleSettingName[]) => (cfg: EngineConfig) => {
  let p = -Infinity;
  for (const x of xs) p = Math.max(p, cfg.candleSettings[x].period);
  return p + extra;
};

/** Runs `test` only where every bar its averages and offsets reach exists: lookback(cfg) ≤ i < bars.length. */
function rule(id: CandleRuleId, talib: string | null, span: 1 | 2 | 3, lookback: CandleRule['lookback'], test: Test): CandleRule {
  const lbCache = new WeakMap<EngineConfig, number>();
  const cachedLb = (cfg: EngineConfig): number => {
    let lb = lbCache.get(cfg);
    if (lb === undefined) {
      lb = lookback(cfg);
      lbCache.set(cfg, lb);
    }
    return lb;
  };
  return {
    id, talib, span, lookback,
    signal: (bars, i, cfg) => (i < cachedLb(cfg) || i >= bars.length ? 0 : test(bars, i, cfg)),
  };
}

/** Short body, lower shadow longer than the body, almost no upper shadow (TA-Lib's hammer and hanging man). */
function hammerShape(bars: Bar[], i: number, cfg: EngineConfig): boolean {
  const b = bars[i];
  return realBody(b) < avg(bars, cfg, 'BodyShort', i) && lowerShadow(b) > avg(bars, cfg, 'ShadowLong', i)
    && upperShadow(b) < avg(bars, cfg, 'ShadowVeryShort', i);
}

/** Short body, upper shadow longer than the body, almost no lower shadow (inverted hammer and shooting star). */
function invertedShape(bars: Bar[], i: number, cfg: EngineConfig): boolean {
  const b = bars[i];
  return realBody(b) < avg(bars, cfg, 'BodyShort', i) && upperShadow(b) > avg(bars, cfg, 'ShadowLong', i)
    && lowerShadow(b) < avg(bars, cfg, 'ShadowVeryShort', i);
}

/** Bars i−2..i all have colour `col`, each with its closing-end shadow (upper if white, lower if black) < A_ShadowVeryShort. */
function threeInARow(bars: Bar[], i: number, cfg: EngineConfig, col: 1 | -1): boolean {
  for (let k = i - 2; k <= i; k++) {
    const shadow = col === 1 ? upperShadow(bars[k]) : lowerShadow(bars[k]);
    if (color(bars[k]) !== col || !(shadow < avg(bars, cfg, 'ShadowVeryShort', k))) return false;
  }
  return true;
}

/** cm45t3r's tweezer pair: the `side` extremes of bars i−1 and i lie within tweezerTolerance × their mean range,
 *  and each body/range ≥ tweezerMinBodyRatio. */
function tweezerPair(bars: Bar[], i: number, cfg: EngineConfig, side: 'h' | 'l'): boolean {
  const a = bars[i - 1], b = bars[i], m = (hlRange(a) + hlRange(b)) / 2;
  const { tweezerTolerance, tweezerMinBodyRatio } = cfg.candle;
  return m > 0 && Math.abs(a[side] - b[side]) <= m * tweezerTolerance
    && realBody(a) / hlRange(a) >= tweezerMinBodyRatio && realBody(b) / hlRange(b) >= tweezerMinBodyRatio;
}

export const CANDLE_RULES: readonly CandleRule[] = [
  rule('doji', 'CDLDOJI', 1, periods(0, 'BodyDoji'),
    (bars, i, cfg) => (realBody(bars[i]) <= avg(bars, cfg, 'BodyDoji', i) ? 100 : 0)),
  rule('dragonfly_doji', 'CDLDRAGONFLYDOJI', 1, periods(0, 'BodyDoji', 'ShadowVeryShort'), (bars, i, cfg) => {
    const b = bars[i], svs = avg(bars, cfg, 'ShadowVeryShort', i);
    return realBody(b) <= avg(bars, cfg, 'BodyDoji', i) && upperShadow(b) < svs && lowerShadow(b) > svs ? 100 : 0;
  }),
  rule('gravestone_doji', 'CDLGRAVESTONEDOJI', 1, periods(0, 'BodyDoji', 'ShadowVeryShort'), (bars, i, cfg) => {
    const b = bars[i], svs = avg(bars, cfg, 'ShadowVeryShort', i);
    return realBody(b) <= avg(bars, cfg, 'BodyDoji', i) && lowerShadow(b) < svs && upperShadow(b) > svs ? 100 : 0;
  }),
  rule('hammer', 'CDLHAMMER', 1, periods(1, 'BodyShort', 'ShadowLong', 'ShadowVeryShort', 'Near'), (bars, i, cfg) =>
    (hammerShape(bars, i, cfg) && bottom(bars[i]) <= bars[i - 1].l + avg(bars, cfg, 'Near', i - 1) ? 100 : 0)),
  rule('hanging_man', 'CDLHANGINGMAN', 1, periods(1, 'BodyShort', 'ShadowLong', 'ShadowVeryShort', 'Near'), (bars, i, cfg) =>
    (hammerShape(bars, i, cfg) && bottom(bars[i]) >= bars[i - 1].h - avg(bars, cfg, 'Near', i - 1) ? -100 : 0)),
  rule('inverted_hammer', 'CDLINVERTEDHAMMER', 1, periods(1, 'BodyShort', 'ShadowLong', 'ShadowVeryShort'), (bars, i, cfg) =>
    (invertedShape(bars, i, cfg) && gapDown(bars[i], bars[i - 1]) ? 100 : 0)),
  rule('shooting_star', 'CDLSHOOTINGSTAR', 1, periods(1, 'BodyShort', 'ShadowLong', 'ShadowVeryShort'), (bars, i, cfg) =>
    (invertedShape(bars, i, cfg) && gapUp(bars[i], bars[i - 1]) ? -100 : 0)),
  rule('engulfing', 'CDLENGULFING', 2, () => 2, (bars, i) => {
    const a = bars[i - 1], b = bars[i];
    if (color(b) === 1 && color(a) === -1 && b.c > a.o && b.o < a.c) return 100;
    if (color(b) === -1 && color(a) === 1 && b.o > a.c && b.c < a.o) return -100;
    return 0;
  }),
  rule('harami', 'CDLHARAMI', 2, periods(1, 'BodyShort', 'BodyLong'), (bars, i, cfg) => {
    const a = bars[i - 1], b = bars[i];
    if (!(realBody(a) > avg(bars, cfg, 'BodyLong', i - 1) && realBody(b) <= avg(bars, cfg, 'BodyShort', i)
      && top(b) < top(a) && bottom(b) > bottom(a))) return 0;
    return color(a) === 1 ? -100 : 100;
  }),
  rule('piercing', 'CDLPIERCING', 2, periods(1, 'BodyLong'), (bars, i, cfg) => {
    const a = bars[i - 1], b = bars[i];
    return color(a) === -1 && realBody(a) > avg(bars, cfg, 'BodyLong', i - 1)
      && color(b) === 1 && realBody(b) > avg(bars, cfg, 'BodyLong', i)
      && b.o < a.l && b.c < a.o && b.c > a.c + realBody(a) * cfg.candle.piercingPenetration ? 100 : 0;
  }),
  rule('dark_cloud_cover', 'CDLDARKCLOUDCOVER', 2, periods(1, 'BodyLong'), (bars, i, cfg) => {
    const a = bars[i - 1], b = bars[i];
    return color(a) === 1 && realBody(a) > avg(bars, cfg, 'BodyLong', i - 1)
      && color(b) === -1 && b.o > a.h && b.c > a.o && b.c < a.c - realBody(a) * cfg.candle.darkCloudPenetration ? -100 : 0;
  }),
  rule('morning_star', 'CDLMORNINGSTAR', 3, periods(2, 'BodyShort', 'BodyLong'), (bars, i, cfg) => {
    const a = bars[i - 2], s = bars[i - 1], b = bars[i];
    return realBody(a) > avg(bars, cfg, 'BodyLong', i - 2) && color(a) === -1
      && realBody(s) <= avg(bars, cfg, 'BodyShort', i - 1) && gapDown(s, a)
      && realBody(b) > avg(bars, cfg, 'BodyShort', i) && color(b) === 1
      && b.c > a.c + realBody(a) * cfg.candle.starPenetration ? 100 : 0;
  }),
  rule('evening_star', 'CDLEVENINGSTAR', 3, periods(2, 'BodyShort', 'BodyLong'), (bars, i, cfg) => {
    const a = bars[i - 2], s = bars[i - 1], b = bars[i];
    return realBody(a) > avg(bars, cfg, 'BodyLong', i - 2) && color(a) === 1
      && realBody(s) <= avg(bars, cfg, 'BodyShort', i - 1) && gapUp(s, a)
      && realBody(b) > avg(bars, cfg, 'BodyShort', i) && color(b) === -1
      && b.c < a.c - realBody(a) * cfg.candle.starPenetration ? -100 : 0;
  }),
  rule('three_white_soldiers', 'CDL3WHITESOLDIERS', 3, periods(2, 'ShadowVeryShort', 'BodyShort', 'Far', 'Near'), (bars, i, cfg) => {
    const a = bars[i - 2], s = bars[i - 1], b = bars[i];
    return threeInARow(bars, i, cfg, 1)
      && b.c > s.c && s.c > a.c
      && s.o > a.o && s.o <= a.c + avg(bars, cfg, 'Near', i - 2)
      && b.o > s.o && b.o <= s.c + avg(bars, cfg, 'Near', i - 1)
      && realBody(s) > realBody(a) - avg(bars, cfg, 'Far', i - 2)
      && realBody(b) > realBody(s) - avg(bars, cfg, 'Far', i - 1)
      && realBody(b) > avg(bars, cfg, 'BodyShort', i) ? 100 : 0;
  }),
  rule('three_black_crows', 'CDL3BLACKCROWS', 3, periods(3, 'ShadowVeryShort'), (bars, i, cfg) => {
    const w = bars[i - 3], a = bars[i - 2], s = bars[i - 1], b = bars[i];
    return color(w) === 1 && threeInARow(bars, i, cfg, -1)
      && s.o < a.o && s.o > a.c && b.o < s.o && b.o > s.c
      && w.h > a.c && a.c > s.c && s.c > b.c ? -100 : 0;
  }),
  rule('marubozu', 'CDLMARUBOZU', 1, periods(0, 'BodyLong', 'ShadowVeryShort'), (bars, i, cfg) => {
    const b = bars[i], svs = avg(bars, cfg, 'ShadowVeryShort', i);
    if (!(realBody(b) > avg(bars, cfg, 'BodyLong', i) && upperShadow(b) < svs && lowerShadow(b) < svs)) return 0;
    return color(b) === 1 ? 100 : -100;
  }),
  rule('tweezer_top', null, 2, () => 1, (bars, i, cfg) => {
    const a = bars[i - 1], b = bars[i];
    return tweezerPair(bars, i, cfg, 'h') && a.o < a.c && b.o > b.c ? -100 : 0;
  }),
  rule('tweezer_bottom', null, 2, () => 1, (bars, i, cfg) => {
    const a = bars[i - 1], b = bars[i];
    return tweezerPair(bars, i, cfg, 'l') && a.o > a.c && b.o < b.c ? 100 : 0;
  }),
];
