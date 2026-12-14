// Candlestick detector: runs every CANDLE_RULES rule over the series and turns each non-zero signal into a
// PatternHit, after the degenerate-bar skip and (for reversal patterns) the prior-trend filter.
import type { Bar, Bias, PatternHit } from '../../shared/types';
import type { EngineConfig } from '../config';
import type { Detector, SeriesContext } from '../context';
import { clamp01, volumeSpike } from '../util/score';
import { CANDLE_RULES, type CandleRule, type CandleRuleId } from './rules';
import { candleAvg, hlRange, realBody } from './settings';

type Signal = 100 | -100;
type Variant = { name: string; bias: Bias };
/** How a pattern's shape quality q is measured: the smaller the body the better (doji, hammers, harami), the larger the body the better, or the closer the two extremes the better (tweezers). */
type Quality = 'smallBody' | 'largeBody' | 'tweezer';

const bullish = (name: string): Variant => ({ name, bias: 'bullish' });
const bearish = (name: string): Variant => ({ name, bias: 'bearish' });
const neutral = (name: string): Variant => ({ name, bias: 'neutral' });

/** Per rule: the pattern name and bias for each signal sign (engulfing, harami and marubozu name both signs), and its quality measure. */
const RULE_INFO: Record<CandleRuleId, { quality: Quality; variants: Partial<Record<Signal, Variant>> }> = {
  doji: { quality: 'smallBody', variants: { 100: neutral('doji') } },
  dragonfly_doji: { quality: 'smallBody', variants: { 100: bullish('dragonfly_doji') } },
  gravestone_doji: { quality: 'smallBody', variants: { 100: bearish('gravestone_doji') } },   // TA-Lib signals it +100
  hammer: { quality: 'smallBody', variants: { 100: bullish('hammer') } },
  inverted_hammer: { quality: 'smallBody', variants: { 100: bullish('inverted_hammer') } },
  hanging_man: { quality: 'smallBody', variants: { [-100]: bearish('hanging_man') } },
  shooting_star: { quality: 'smallBody', variants: { [-100]: bearish('shooting_star') } },
  engulfing: { quality: 'largeBody', variants: { 100: bullish('bullish_engulfing'), [-100]: bearish('bearish_engulfing') } },
  harami: { quality: 'smallBody', variants: { 100: bullish('bullish_harami'), [-100]: bearish('bearish_harami') } },
  piercing: { quality: 'largeBody', variants: { 100: bullish('piercing') } },
  dark_cloud_cover: { quality: 'largeBody', variants: { [-100]: bearish('dark_cloud_cover') } },
  morning_star: { quality: 'largeBody', variants: { 100: bullish('morning_star') } },
  evening_star: { quality: 'largeBody', variants: { [-100]: bearish('evening_star') } },
  three_white_soldiers: { quality: 'largeBody', variants: { 100: bullish('three_white_soldiers') } },
  three_black_crows: { quality: 'largeBody', variants: { [-100]: bearish('three_black_crows') } },
  marubozu: { quality: 'largeBody', variants: { 100: bullish('bullish_marubozu'), [-100]: bearish('bearish_marubozu') } },
  tweezer_top: { quality: 'tweezer', variants: { [-100]: bearish('tweezer_top') } },
  tweezer_bottom: { quality: 'tweezer', variants: { 100: bullish('tweezer_bottom') } },
};

/** Rule id → the pattern names it can emit: the 21 names of this detector. Plan 1 Task 14 derives PATTERN_NAMES.candle from it. */
export const CANDLE_NAMES: Readonly<Record<CandleRuleId, readonly string[]>> = Object.fromEntries(
  CANDLE_RULES.map(r => [r.id, Object.values(RULE_INFO[r.id].variants).map(v => v.name)]),
) as Record<CandleRuleId, string[]>;

/** Every candle name except doji and the marubozus: these reverse a move, so they only count after the trend they reverse. */
export const REVERSAL_CANDLES: ReadonlySet<string> = new Set(
  Object.values(CANDLE_NAMES).flat().filter(n => n !== 'doji' && !n.endsWith('_marubozu')),
);

/** Bar `k` of an indicator array, NaN before the first bar. */
const at = (a: number[], k: number): number => (k >= 0 ? a[k] : NaN);

/**
 * The trend the pattern reverses sits in the bar before it, `p`: bullish needs the close under the slow SMA and
 * the fast SMA lower than `trendBars` bars earlier, bearish the mirror. NaN anywhere fails every comparison,
 * and a pattern that starts at bar 0 has no bar before it.
 */
function priorTrendHolds(bars: Bar[], ctx: SeriesContext, p: number, bias: Bias): boolean {
  if (p < 0) return false;
  const earlier = at(ctx.smaFast, p - ctx.cfg.candle.trendBars);
  return bias === 'bullish'
    ? bars[p].c < at(ctx.smaSlow, p) && at(ctx.smaFast, p) < earlier
    : bars[p].c > at(ctx.smaSlow, p) && at(ctx.smaFast, p) > earlier;
}

/** Shape quality q in [0, 1] of the pattern ending at bar `i`. Every pattern bar has a positive range here. */
function shapeQuality(bars: Bar[], cfg: EngineConfig, rule: CandleRule, i: number): number {
  const b = bars[i];
  switch (RULE_INFO[rule.id].quality) {
    case 'smallBody': return clamp01(1 - realBody(b) / hlRange(b));
    case 'largeBody': return clamp01(realBody(b) / candleAvg(bars, cfg.candleSettings.BodyVeryLong, i));
    case 'tweezer': {
      const a = bars[i - 1], side = rule.id === 'tweezer_top' ? 'h' : 'l';
      const m = (hlRange(a) + hlRange(b)) / 2;
      return clamp01(1 - Math.abs(a[side] - b[side]) / (cfg.candle.tweezerTolerance * m));
    }
  }
}

/** Zero-range bars carry no candle information, and an inverted-range (`suspect`) bar carries wrong information. */
function hasDegenerateBar(bars: Bar[], from: number, to: number): boolean {
  for (let k = from; k <= to; k++) if (bars[k].h <= bars[k].l) return true;
  return false;
}

function buildHit(bars: Bar[], ctx: SeriesContext, rule: CandleRule, i: number, v: Variant): PatternHit {
  const startIdx = i - rule.span + 1;
  const price = (b: Bar) => (v.bias === 'bullish' ? b.l : v.bias === 'bearish' ? b.h : b.c);
  const points = [];
  for (let k = startIdx; k <= i; k++) points.push({ idx: k, price: price(bars[k]), role: 'bar' });

  // Neutral hits never break out; the others break out on the next close beyond the last pattern bar's extreme.
  const next = i + 1 < bars.length ? bars[i + 1] : undefined;
  const broke = next !== undefined && (v.bias === 'bullish' ? next.c > bars[i].h : v.bias === 'bearish' && next.c < bars[i].l);

  const hit: PatternHit = {
    kind: 'candle', name: v.name, bias: v.bias, status: broke ? 'breakout' : 'confirmed',
    startIdx, endIdx: broke ? i + 1 : i, points,
    // clamped: overridden weights may add up to more than 1
    score: clamp01(ctx.cfg.score.candleQuality * shapeQuality(bars, ctx.cfg, rule, i) + ctx.cfg.score.candleVolume * volumeSpike(bars, ctx, i)),
  };
  if (v.bias !== 'neutral') {                  // the points hold each bar's low (bullish) or high (bearish)
    const prices = points.map(p => p.price);
    hit.invalidation = v.bias === 'bullish' ? Math.min(...prices) : Math.max(...prices);
  }
  return hit;
}

export const candleDetector: Detector = {
  name: 'candles',
  kind: 'candle',
  detect(bars, ctx) {
    const hits: PatternHit[] = [];
    for (let i = 0; i < bars.length; i++) {
      for (const rule of CANDLE_RULES) {
        const signal = rule.signal(bars, i, ctx.cfg);
        if (signal === 0) continue;
        const v = RULE_INFO[rule.id].variants[signal];
        if (!v || hasDegenerateBar(bars, i - rule.span + 1, i)) continue;
        if (REVERSAL_CANDLES.has(v.name) && !priorTrendHolds(bars, ctx, i - rule.span, v.bias)) continue;
        hits.push(buildHit(bars, ctx, rule, i, v));
      }
    }
    return hits;
  },
};
