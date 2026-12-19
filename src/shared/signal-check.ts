// Pure signal, trend, chart-level, and indicator analyzer for Scalp & Swing trading.
// Zero DOM, zero Electron, zero SQLite — runs identically in main (incoming Radar alerts) and renderer (live chart + book).
import { adx, atr, rollMax, rollMin, rsi, sma, supertrend, zigzag } from '../engine/index';
import { marketOf } from './markets';
import {
  AUTO_CHANNEL_LOOKBACK,
  AUTO_CHANNEL_MULT,
  AUTO_TRENDLINE_DEV,
  AUTO_TRENDLINE_LOOKBACK,
  MIN_TREND_BARS,
  autoTrendChannel,
  autoTrendlines,
  channelZoneOf,
  type ChannelZone,
  type TrendDir,
  type TrendStructure,
} from './trend';
import type { Bar, Bias, PatternHit } from './types';

export type TradeMode = 'scalp' | 'swing';
export type SetupGrade = 'A' | 'B' | 'C' | 'D';
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'neutral';
export type CheckCategory = 'trend' | 'chart' | 'indicator' | 'flow';
export type MaStackState = 'bullish' | 'above20' | 'mixed' | 'below20' | 'bearish';
export type RsiZone = 'oversold' | 'pullback' | 'healthy' | 'strong' | 'overbought';
export type AdxState = 'weak' | 'trending' | 'strong';

export type SetupCheckItem = {
  category: CheckCategory;
  label: string;
  detail: string;
  status: CheckStatus;
};

export type TradePlan = {
  mode: TradeMode;
  side: 'buy' | 'sell';
  entry: number;
  sl: number;
  slPct: number;
  slBasis: string;
  tp1: number;
  tp1Pct: number;
  rr1: number;
  tp2: number;
  tp2Pct: number;
  rr2: number;
  riskPctDefault: number;
};

export type ModeEvaluation = {
  mode: TradeMode;
  score: number;
  grade: SetupGrade;
  verdict: string;
  checks: SetupCheckItem[];
  plan: TradePlan | null;
};

export type SignalTrendSnapshot = {
  dir: TrendDir;
  pct: number;
  r2: number;
  structure: TrendStructure;
  pos: number;
  zone: ChannelZone;
  maStack: MaStackState;
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  ma200: number | null;
  supertrendDir: -1 | 0 | 1;
  supertrendLine: number | null;
};

export type SignalIndicatorSnapshot = {
  rsi: number | null;
  rsiPrev: number | null;
  rsiZone: RsiZone | null;
  stochK: number | null;
  stochD: number | null;
  stochCross: 'bull' | 'bear' | null;
  stochZone: 'oversold' | 'mid' | 'overbought' | null;
  adx: number | null;
  pdi: number | null;
  mdi: number | null;
  adxState: AdxState | null;
  atr: number | null;
  atrPct: number | null;
  volRatio: number | null;
};

export type SignalLevelsSnapshot = {
  support: number | null;
  resistance: number | null;
  supportDistPct: number | null;
  resistanceDistPct: number | null;
  atResistance: boolean;
  nearSupport: boolean;
  breakout20: boolean;
  breakdown20: boolean;
};

export type SignalFlowSnapshot = {
  vwap: number | null;
  vsVwapPct: number | null;
  aboveVwap: boolean | null;
  top3BidPct: number | null;
  netVal60s: number | null;
  hakaPct: number | null;
  foreign5d: number | null;
  ara: number | null;
  distToAraPct: number | null;
  spoofWarning: string | null;
  whaleSupport: boolean;
};

export type SignalSetupAnalysis = {
  code: string;
  price: number;
  side: 'buy' | 'sell';
  barsCount: number;
  trend: SignalTrendSnapshot;
  indicators: SignalIndicatorSnapshot;
  levels: SignalLevelsSnapshot;
  flow: SignalFlowSnapshot;
  scalp: ModeEvaluation;
  swing: ModeEvaluation;
};

/** Compact serializable snapshot attached to incoming LiveRadarAlert.cw.tech over IPC. */
export type SignalTechSnapshot = {
  dir: TrendDir;
  pct: number;
  zone: ChannelZone;
  structure: TrendStructure;
  maStack: MaStackState;
  supertrendDir: -1 | 0 | 1;
  rsi: number | null;
  stochK: number | null;
  stochD: number | null;
  adx: number | null;
  atrPct: number | null;
  volRatio: number | null;
  support: number | null;
  resistance: number | null;
  supportDistPct: number | null;
  resistanceDistPct: number | null;
  breakout20: boolean;
  aboveVwap: boolean | null;
  scalp: { score: number; grade: SetupGrade; verdict: string };
  swing: { score: number; grade: SetupGrade; verdict: string };
};

export type SignalPatternContext = {
  name: string;
  bias: Bias;
  status: string;
  score: number;
};

export type SignalOrderbookInput = {
  vwap?: number;
  ara?: number;
  arb?: number;
  top3BidShare?: number;
  netVal60s?: number;
  buyVal60s?: number;
  sellVal60s?: number;
  prints60s?: number;
  whaleBidPrices?: readonly number[];
  events?: readonly { kind: string; side: 'BID' | 'OFFER'; sentiment: 'bullish' | 'bearish'; label: string }[];
};

export type AnalyzeSignalInput = {
  code: string;
  bars: readonly Bar[];
  /** Signal sentiment: `'bearish'` evaluates a sell/short/exit setup; `'bullish'` or `'neutral'` evaluates long. */
  sentiment?: 'bullish' | 'bearish' | 'neutral';
  /** Optional live price override (e.g. from incoming alert or live tick). */
  livePrice?: number;
  /** Optional confirmed chart pattern hits (from ChartPayload.hits or SQLite patterns). */
  hits?: readonly PatternHit[];
  /** Optional top cached daily pattern summary (when full PatternHit list is unavailable). */
  topPattern?: SignalPatternContext | null;
  /** Optional pre-extracted S/R levels (e.g. from SQLite cached level patterns). */
  knownSupports?: readonly number[];
  knownResistances?: readonly number[];
  /** Optional 5-day net foreign flow in IDR. */
  foreign5d?: number | null;
  /** Optional live orderbook & 60s tape context. */
  orderbook?: SignalOrderbookInput | null;
  /** Optional HAKA buy share percentage (0..100) from live mini tape. */
  tapeHakaPct?: number | null;
  /** Optional higher-timeframe trend summary (e.g. Daily trend when analyzing an intraday 5m/15m chart). */
  htfTrend?: { dir: TrendDir; zone: ChannelZone; maStack: MaStackState } | null;
};

/** Official IDX price tick fraction (Fraksi Harga BEI). */
export function idxTickSize(price: number): number {
  if (price < 200) return 1;
  if (price < 500) return 2;
  if (price < 2000) return 5;
  if (price < 5000) return 10;
  return 25;
}

/** Snaps a price to an executable market tick (IDX tick fractions for IDX, clean decimals for US/Crypto). */
export function snapPriceForMarket(
  price: number,
  code: string,
  mode: 'nearest' | 'floor' | 'ceil' = 'nearest',
): number {
  if (!Number.isFinite(price) || price <= 0) return price;
  const market = marketOf(code);
  if (market === 'IDX') {
    const clamped = Math.max(1, price);
    const step = idxTickSize(clamped);
    const fn = mode === 'floor' ? Math.floor : mode === 'ceil' ? Math.ceil : Math.round;
    const snapped = Math.max(1, fn(clamped / step) * step);
    return snapped;
  }
  const factor = price >= 100 ? 100 : price >= 1 ? 1000 : 10000;
  const fn = mode === 'floor' ? Math.floor : mode === 'ceil' ? Math.ceil : Math.round;
  return fn(price * factor) / factor;
}

function lastFinite(arr: readonly number[], offset = 0): number | null {
  const idx = arr.length - 1 - offset;
  if (idx < 0 || idx >= arr.length) return null;
  const v = arr[idx];
  return Number.isFinite(v) ? v : null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function gradeOf(score: number): SetupGrade {
  if (score >= 76) return 'A';
  if (score >= 60) return 'B';
  if (score >= 42) return 'C';
  return 'D';
}

function classifyRsi(v: number): RsiZone {
  if (v < 30) return 'oversold';
  if (v < 45) return 'pullback';
  if (v <= 68) return 'healthy';
  if (v <= 75) return 'strong';
  return 'overbought';
}

function computeStoch(bars: readonly Bar[], kLen = 14, dLen = 3): { k: number | null; d: number | null } {
  const n = bars.length;
  if (n < kLen) return { k: null, d: null };
  const hh = rollMax(bars.map(b => b.h), kLen);
  const ll = rollMin(bars.map(b => b.l), kLen);
  const raw = new Array<number>(n).fill(NaN);
  for (let i = kLen - 1; i < n; i++) {
    const span = hh[i] - ll[i];
    if (Number.isFinite(span) && span > 0) {
      raw[i] = (100 * (bars[i].c - ll[i])) / span;
    }
  }
  const k = lastFinite(raw);
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, n - dLen); i < n; i++) {
    if (Number.isFinite(raw[i])) {
      sum += raw[i];
      count++;
    }
  }
  const d = count === dLen ? sum / dLen : null;
  return { k, d };
}

function extractSupportResistance(
  bars: readonly Bar[],
  price: number,
  atrVal: number | null,
  hits?: readonly PatternHit[],
  knownSupports?: readonly number[],
  knownResistances?: readonly number[],
): { support: number | null; resistance: number | null } {
  const supports: number[] = [];
  const resistances: number[] = [];

  if (knownSupports) {
    for (const p of knownSupports) if (Number.isFinite(p) && p > 0 && p < price) supports.push(p);
  }
  if (knownResistances) {
    for (const p of knownResistances) if (Number.isFinite(p) && p > 0 && p > price) resistances.push(p);
  }

  if (hits) {
    for (const h of hits) {
      if (h.kind !== 'level') continue;
      const lv = h.lines?.[0]?.from.price;
      if (typeof lv !== 'number' || !Number.isFinite(lv) || lv <= 0) continue;
      if (lv < price * 0.998) supports.push(lv);
      else if (lv > price * 1.002) resistances.push(lv);
    }
  }

  // Fallback / complement using recent zigzag swing pivots & 20-bar range so every ticker gets clean S/R anchors.
  if ((supports.length === 0 || resistances.length === 0) && bars.length >= 10) {
    const aArr = atr([...bars], 10);
    const pivs = zigzag([...bars], aArr, 1.5);
    const recentCutoff = Math.max(0, bars.length - 80);
    for (const p of pivs) {
      if (p.idx < recentCutoff) continue;
      if (p.type === 'L' && p.price < price * 0.995) supports.push(p.price);
      if (p.type === 'H' && p.price > price * 1.005) resistances.push(p.price);
    }
    const look = bars.slice(-20, -1);
    if (look.length >= 3) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const b of look) {
        if (b.l < lo) lo = b.l;
        if (b.h > hi) hi = b.h;
      }
      if (supports.length === 0 && lo < price) supports.push(lo);
      if (resistances.length === 0 && hi > price) resistances.push(hi);
    }
  }

  // Filter out levels trivially on top of price (< 0.35% away) unless ATR is tiny.
  const minGap = atrVal && atrVal > 0 ? Math.min(price * 0.004, atrVal * 0.25) : price * 0.003;
  let bestSup: number | null = null;
  for (const s of supports) {
    if (price - s >= minGap && (bestSup === null || s > bestSup)) bestSup = s;
  }
  let bestRes: number | null = null;
  for (const r of resistances) {
    if (r - price >= minGap && (bestRes === null || r < bestRes)) bestRes = r;
  }
  return { support: bestSup, resistance: bestRes };
}

function buildTradePlan(
  mode: TradeMode,
  code: string,
  side: 'buy' | 'sell',
  price: number,
  atrVal: number | null,
  levels: SignalLevelsSnapshot,
  trend: SignalTrendSnapshot,
  flow: SignalFlowSnapshot,
): TradePlan | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const entry = snapPriceForMarket(price, code, 'nearest');
  const effAtr = atrVal && atrVal > 0 ? atrVal : price * (mode === 'scalp' ? 0.014 : 0.025);
  const dir = side === 'buy' ? 1 : -1;

  let rawSl: number;
  let slBasis: string;

  if (mode === 'scalp') {
    const atrSl = entry - dir * Math.max(effAtr * 0.9, entry * 0.01);
    const maxScalpRisk = entry * 0.032; // Cap scalp stop at ~3.2% so it remains a scalp.
    if (side === 'buy') {
      // Prefer VWAP or tight nearby support if within scalp risk budget.
      if (flow.vwap !== null && flow.vwap < entry && entry - flow.vwap >= entry * 0.006 && entry - flow.vwap <= maxScalpRisk) {
        rawSl = flow.vwap - Math.min(effAtr * 0.2, entry * 0.004);
        slBasis = 'Below VWAP';
      } else if (levels.support !== null && entry - levels.support <= maxScalpRisk && entry - levels.support >= entry * 0.006) {
        rawSl = levels.support - Math.min(effAtr * 0.15, entry * 0.003);
        slBasis = `Below Sup ${Math.round(levels.support)}`;
      } else {
        rawSl = Math.max(atrSl, entry - maxScalpRisk);
        slBasis = '0.9× ATR';
      }
    } else {
      if (flow.vwap !== null && flow.vwap > entry && flow.vwap - entry >= entry * 0.006 && flow.vwap - entry <= maxScalpRisk) {
        rawSl = flow.vwap + Math.min(effAtr * 0.2, entry * 0.004);
        slBasis = 'Above VWAP';
      } else if (levels.resistance !== null && levels.resistance - entry <= maxScalpRisk && levels.resistance - entry >= entry * 0.006) {
        rawSl = levels.resistance + Math.min(effAtr * 0.15, entry * 0.003);
        slBasis = `Above Res ${Math.round(levels.resistance)}`;
      } else {
        rawSl = Math.min(atrSl, entry + maxScalpRisk);
        slBasis = '0.9× ATR';
      }
    }
  } else {
    // Swing mode: structural support/resistance or Supertrend or 1.5x ATR.
    const atrSl = entry - dir * Math.max(effAtr * 1.5, entry * 0.025);
    const maxSwingRisk = entry * 0.095;
    if (side === 'buy') {
      if (levels.support !== null && entry - levels.support >= entry * 0.015 && entry - levels.support <= maxSwingRisk) {
        rawSl = levels.support - Math.min(effAtr * 0.3, entry * 0.006);
        slBasis = `Below Sup ${Math.round(levels.support)}`;
      } else if (
        trend.supertrendDir === 1
        && trend.supertrendLine !== null
        && trend.supertrendLine < entry
        && entry - trend.supertrendLine <= maxSwingRisk
        && entry - trend.supertrendLine >= entry * 0.015
      ) {
        rawSl = trend.supertrendLine;
        slBasis = 'Supertrend';
      } else {
        rawSl = Math.max(atrSl, entry - maxSwingRisk);
        slBasis = '1.5× ATR';
      }
    } else {
      if (levels.resistance !== null && levels.resistance - entry >= entry * 0.015 && levels.resistance - entry <= maxSwingRisk) {
        rawSl = levels.resistance + Math.min(effAtr * 0.3, entry * 0.006);
        slBasis = `Above Res ${Math.round(levels.resistance)}`;
      } else {
        rawSl = Math.min(atrSl, entry + maxSwingRisk);
        slBasis = '1.5× ATR';
      }
    }
  }

  let sl = snapPriceForMarket(rawSl, code, side === 'buy' ? 'floor' : 'ceil');
  // Guarantee SL is strictly on the protective side of entry by at least 1 tick.
  const tick = marketOf(code) === 'IDX' ? idxTickSize(entry) : Math.max(entry * 0.002, 0.0001);
  if (side === 'buy' && sl >= entry) sl = snapPriceForMarket(entry - tick * 2, code, 'floor');
  if (side === 'sell' && sl <= entry) sl = snapPriceForMarket(entry + tick * 2, code, 'ceil');
  if (sl <= 0) return null;

  const risk = Math.abs(entry - sl);
  if (risk <= 0) return null;

  const r1Mult = mode === 'scalp' ? 1.5 : 2.0;
  const r2Mult = mode === 'scalp' ? 2.5 : 3.2;

  let rawTp1 = entry + dir * risk * r1Mult;
  let rawTp2 = entry + dir * risk * r2Mult;

  // Respect nearby resistance for buy TP1 if it still gives >= 1.2R, and cap intraday scalp TP below ARA.
  if (side === 'buy') {
    if (levels.resistance !== null && levels.resistance > entry + risk * 1.2 && levels.resistance < rawTp1 * 1.15) {
      rawTp1 = levels.resistance;
    }
    if (mode === 'scalp' && flow.ara !== null && flow.ara > entry) {
      rawTp1 = Math.min(rawTp1, flow.ara);
      rawTp2 = Math.min(rawTp2, flow.ara);
    }
  } else {
    if (levels.support !== null && levels.support < entry - risk * 1.2 && levels.support > rawTp1 * 0.85) {
      rawTp1 = levels.support;
    }
  }

  let tp1 = snapPriceForMarket(rawTp1, code, side === 'buy' ? 'ceil' : 'floor');
  let tp2 = snapPriceForMarket(rawTp2, code, side === 'buy' ? 'ceil' : 'floor');
  if (side === 'buy') {
    if (mode === 'scalp' && flow.ara !== null && flow.ara > entry) {
      const araCap = snapPriceForMarket(flow.ara, code, 'floor');
      tp1 = Math.min(tp1, araCap);
      tp2 = Math.min(tp2, araCap);
    }
    if (tp1 <= entry) tp1 = snapPriceForMarket(entry + tick * 2, code, 'ceil');
    if (tp2 < tp1) tp2 = tp1;
  } else {
    if (tp1 >= entry) tp1 = snapPriceForMarket(entry - tick * 2, code, 'floor');
    if (tp2 > tp1) tp2 = tp1;
  }

  const reward1 = Math.abs(tp1 - entry);
  const reward2 = Math.abs(tp2 - entry);

  return {
    mode,
    side,
    entry,
    sl,
    slPct: ((sl - entry) / entry) * 100,
    slBasis,
    tp1,
    tp1Pct: ((tp1 - entry) / entry) * 100,
    rr1: reward1 / risk,
    tp2,
    tp2Pct: ((tp2 - entry) / entry) * 100,
    rr2: reward2 / risk,
    riskPctDefault: mode === 'scalp' ? 0.5 : 1.0,
  };
}

function evaluateScalp(
  code: string,
  side: 'buy' | 'sell',
  price: number,
  trend: SignalTrendSnapshot,
  ind: SignalIndicatorSnapshot,
  levels: SignalLevelsSnapshot,
  flow: SignalFlowSnapshot,
  pattern: SignalPatternContext | null,
  htfTrend: AnalyzeSignalInput['htfTrend'],
): ModeEvaluation {
  const isBuy = side === 'buy';
  let score = 50;
  const checks: SetupCheckItem[] = [];

  // 1. Short-term Trend & MA Stack (fast momentum matters most for scalping)
  const fastBull = trend.ma5 !== null && trend.ma10 !== null && price > trend.ma5 && trend.ma5 >= trend.ma10;
  const fastBear = trend.ma5 !== null && trend.ma10 !== null && price < trend.ma5 && trend.ma5 <= trend.ma10;
  const above20 = trend.ma20 !== null ? price >= trend.ma20 : null;
  if (isBuy) {
    if (fastBull && above20 !== false) {
      score += 12;
      checks.push({ category: 'trend', label: 'Fast MAs', detail: 'Price > MA5 > MA10 > MA20', status: 'pass' });
    } else if (above20 === true || trend.supertrendDir === 1) {
      score += 4;
      checks.push({ category: 'trend', label: 'Fast MAs', detail: 'Above MA20 / bullish bias', status: 'neutral' });
    } else if (above20 === false) {
      score -= 12;
      checks.push({ category: 'trend', label: 'Fast MAs', detail: 'Below MA20 — weak scalp momentum', status: 'fail' });
    }
  } else {
    if (fastBear && above20 !== true) {
      score += 12;
      checks.push({ category: 'trend', label: 'Fast MAs', detail: 'Price < MA5 < MA10 < MA20', status: 'pass' });
    } else if (above20 === true) {
      score -= 10;
      checks.push({ category: 'trend', label: 'Fast MAs', detail: 'Still above MA20', status: 'warn' });
    }
  }

  // Trend channel + higher-TF alignment
  const trendDir = htfTrend?.dir ?? trend.dir;
  if ((isBuy && trendDir === 'up') || (!isBuy && trendDir === 'down')) {
    score += 8;
    checks.push({
      category: 'trend',
      label: htfTrend ? 'Daily Trend' : 'Trend Channel',
      detail: `${trendDir === 'up' ? 'Uptrend' : 'Downtrend'} · ${trend.structure}`,
      status: 'pass',
    });
  } else if (trendDir === 'flat') {
    checks.push({
      category: 'trend',
      label: htfTrend ? 'Daily Trend' : 'Trend Channel',
      detail: `Sideways (${trend.pct >= 0 ? '+' : ''}${trend.pct.toFixed(1)}%) · ${trend.structure}`,
      status: 'neutral',
    });
  } else {
    score -= 9;
    checks.push({
      category: 'trend',
      label: htfTrend ? 'Daily Trend' : 'Trend Channel',
      detail: `Counter-trend (${trendDir === 'down' ? 'Downtrend' : 'Uptrend'}) — scalp quick`,
      status: 'warn',
    });
  }

  // 2. VWAP & Orderbook Microstructure (critical for IDX scalping)
  if (flow.vwap !== null && flow.vsVwapPct !== null) {
    if (isBuy) {
      if (flow.aboveVwap && flow.vsVwapPct <= 4.5) {
        score += 12;
        checks.push({ category: 'flow', label: 'VWAP', detail: `Above VWAP (+${flow.vsVwapPct.toFixed(1)}%)`, status: 'pass' });
      } else if (flow.aboveVwap && flow.vsVwapPct > 4.5) {
        score -= 4;
        checks.push({ category: 'flow', label: 'VWAP', detail: `Extended +${flow.vsVwapPct.toFixed(1)}% above VWAP`, status: 'warn' });
      } else {
        score -= 10;
        checks.push({ category: 'flow', label: 'VWAP', detail: `Below VWAP (${flow.vsVwapPct.toFixed(1)}%)`, status: 'fail' });
      }
    } else {
      if (!flow.aboveVwap) {
        score += 10;
        checks.push({ category: 'flow', label: 'VWAP', detail: `Below VWAP (${flow.vsVwapPct.toFixed(1)}%)`, status: 'pass' });
      } else {
        score -= 8;
        checks.push({ category: 'flow', label: 'VWAP', detail: `Above VWAP (+${flow.vsVwapPct.toFixed(1)}%)`, status: 'warn' });
      }
    }
  }

  if (flow.top3BidPct !== null || flow.hakaPct !== null) {
    const bidOk = flow.top3BidPct !== null ? (isBuy ? flow.top3BidPct >= 55 : flow.top3BidPct <= 45) : false;
    const bidWeak = flow.top3BidPct !== null ? (isBuy ? flow.top3BidPct <= 38 : flow.top3BidPct >= 62) : false;
    const tapeOk = flow.hakaPct !== null ? (isBuy ? flow.hakaPct >= 58 : flow.hakaPct <= 42) : false;
    const tapeWeak = flow.hakaPct !== null ? (isBuy ? flow.hakaPct <= 40 : flow.hakaPct >= 60) : false;
    const parts: string[] = [];
    if (flow.top3BidPct !== null) parts.push(`Top-3 Bid ${Math.round(flow.top3BidPct)}%`);
    if (flow.hakaPct !== null) parts.push(`HAKA ${Math.round(flow.hakaPct)}%`);
    if (bidOk || tapeOk) {
      score += 10;
      checks.push({ category: 'flow', label: 'Book & Tape', detail: parts.join(' · '), status: 'pass' });
    } else if (bidWeak || tapeWeak) {
      score -= 12;
      checks.push({ category: 'flow', label: 'Book & Tape', detail: `${parts.join(' · ')} (opposing flow)`, status: 'fail' });
    } else {
      checks.push({ category: 'flow', label: 'Book & Tape', detail: `${parts.join(' · ')} (balanced)`, status: 'neutral' });
    }
  }

  if (flow.spoofWarning) {
    score -= 10;
    checks.push({ category: 'flow', label: 'Book Alert', detail: flow.spoofWarning, status: 'warn' });
  } else if (flow.whaleSupport && isBuy) {
    score += 4;
    checks.push({ category: 'flow', label: 'Whale Bid', detail: 'Concentrated whale bid support active', status: 'pass' });
  }

  // 3. Chart Levels & Room to Run (Resistance / ARA / Breakout)
  if (isBuy && flow.distToAraPct !== null && flow.distToAraPct < 2.2) {
    score -= 12;
    checks.push({ category: 'chart', label: 'ARA Ceiling', detail: `Only +${flow.distToAraPct.toFixed(1)}% to ARA — tight scalp room`, status: 'warn' });
  }
  if (isBuy && levels.breakout20) {
    score += 8;
    checks.push({ category: 'chart', label: 'Breakout', detail: 'Breaking above 20-bar high', status: 'pass' });
  } else if (!isBuy && levels.breakdown20) {
    score += 8;
    checks.push({ category: 'chart', label: 'Breakdown', detail: 'Breaking below 20-bar low', status: 'pass' });
  } else if (isBuy && levels.atResistance && levels.resistance !== null) {
    score -= 7;
    checks.push({
      category: 'chart',
      label: 'Resistance',
      detail: `Right into resistance ${Math.round(levels.resistance)} (+${(levels.resistanceDistPct ?? 0).toFixed(1)}%)`,
      status: 'warn',
    });
  } else if (isBuy && levels.nearSupport && levels.support !== null) {
    score += 6;
    checks.push({
      category: 'chart',
      label: 'Support',
      detail: `Near support ${Math.round(levels.support)} (${(levels.supportDistPct ?? 0).toFixed(1)}%)`,
      status: 'pass',
    });
  } else if (levels.resistance !== null && levels.resistanceDistPct !== null && isBuy) {
    checks.push({
      category: 'chart',
      label: 'Room to Res',
      detail: `Next resistance ${Math.round(levels.resistance)} (+${levels.resistanceDistPct.toFixed(1)}%)`,
      status: levels.resistanceDistPct >= 3 ? 'pass' : 'neutral',
    });
  }

  if (pattern) {
    const aligned = (isBuy && pattern.bias === 'bullish') || (!isBuy && pattern.bias === 'bearish');
    const conflict = (isBuy && pattern.bias === 'bearish') || (!isBuy && pattern.bias === 'bullish');
    if (aligned) {
      score += 6;
      checks.push({ category: 'chart', label: 'Pattern', detail: `${pattern.name} (${pattern.status})`, status: 'pass' });
    } else if (conflict) {
      score -= 6;
      checks.push({ category: 'chart', label: 'Pattern Conflict', detail: `${pattern.name} (${pattern.bias})`, status: 'warn' });
    }
  }

  // 4. Indicators (Volume Surge, RSI, Stoch, ATR volatility)
  if (ind.volRatio !== null) {
    if (ind.volRatio >= 1.8) {
      score += 10;
      checks.push({ category: 'indicator', label: 'Volume', detail: `${ind.volRatio.toFixed(1)}× 20-bar avg (strong surge)`, status: 'pass' });
    } else if (ind.volRatio >= 1.2) {
      score += 4;
      checks.push({ category: 'indicator', label: 'Volume', detail: `${ind.volRatio.toFixed(1)}× 20-bar avg`, status: 'neutral' });
    } else {
      score -= 5;
      checks.push({ category: 'indicator', label: 'Volume', detail: `${ind.volRatio.toFixed(1)}× avg (thin volume)`, status: 'warn' });
    }
  }

  if (ind.rsi !== null) {
    const rising = ind.rsiPrev !== null ? ind.rsi >= ind.rsiPrev : true;
    if (isBuy) {
      if (ind.rsi >= 50 && ind.rsi <= 76 && rising) {
        score += 8;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · momentum rising`, status: 'pass' });
      } else if (ind.rsi > 80) {
        score -= 10;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · overbought / chase risk`, status: 'warn' });
      } else if (ind.rsi < 35) {
        score += 2;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · oversold bounce`, status: 'neutral' });
      } else {
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · ${ind.rsiZone ?? 'mid'}`, status: 'neutral' });
      }
    } else {
      if (ind.rsi <= 50 && ind.rsi >= 24 && !rising) {
        score += 8;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · downside momentum`, status: 'pass' });
      } else if (ind.rsi < 22) {
        score -= 8;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · oversold bounce risk`, status: 'warn' });
      }
    }
  }

  if (ind.stochK !== null && ind.stochD !== null) {
    const bullCross = ind.stochK >= ind.stochD;
    if (isBuy && bullCross && ind.stochK < 85) {
      score += 5;
      checks.push({ category: 'indicator', label: 'Stoch (14,1,3)', detail: `%K ${ind.stochK.toFixed(0)} > %D ${ind.stochD.toFixed(0)}`, status: 'pass' });
    } else if (isBuy && ind.stochK >= 88) {
      score -= 5;
      checks.push({ category: 'indicator', label: 'Stoch (14,1,3)', detail: `%K ${ind.stochK.toFixed(0)} overbought`, status: 'warn' });
    } else if (!isBuy && !bullCross && ind.stochK > 15) {
      score += 5;
      checks.push({ category: 'indicator', label: 'Stoch (14,1,3)', detail: `%K ${ind.stochK.toFixed(0)} < %D ${ind.stochD.toFixed(0)}`, status: 'pass' });
    } else {
      checks.push({
        category: 'indicator',
        label: 'Stoch (14,1,3)',
        detail: `%K ${ind.stochK.toFixed(0)} / %D ${ind.stochD.toFixed(0)}`,
        status: 'neutral',
      });
    }
  }

  const finalScore = clamp(Math.round(score), 0, 100);
  const grade = gradeOf(finalScore);
  const verdict = grade === 'A'
    ? (levels.breakout20 ? 'High-Conviction Scalp Breakout' : 'Aligned Scalp Momentum')
    : grade === 'B'
      ? 'Playable Scalp Setup'
      : grade === 'C'
        ? (ind.rsi !== null && ind.rsi > 78 ? 'Extended — Wait Pullback' : 'Mixed Scalp Signals')
        : 'Avoid — Weak / Opposing Flow';

  const plan = buildTradePlan('scalp', code, side, price, ind.atr, levels, trend, flow);
  return { mode: 'scalp', score: finalScore, grade, verdict, checks, plan };
}

function evaluateSwing(
  code: string,
  side: 'buy' | 'sell',
  price: number,
  trend: SignalTrendSnapshot,
  ind: SignalIndicatorSnapshot,
  levels: SignalLevelsSnapshot,
  flow: SignalFlowSnapshot,
  pattern: SignalPatternContext | null,
  htfTrend: AnalyzeSignalInput['htfTrend'],
): ModeEvaluation {
  const isBuy = side === 'buy';
  let score = 48;
  const checks: SetupCheckItem[] = [];

  // 1. Primary Trend & Channel Zone (most important for swing)
  const dir = htfTrend?.dir ?? trend.dir;
  const zone = htfTrend?.zone ?? trend.zone;
  const maStack = htfTrend?.maStack ?? trend.maStack;

  if ((isBuy && dir === 'up') || (!isBuy && dir === 'down')) {
    score += 16;
    checks.push({
      category: 'trend',
      label: 'Primary Trend',
      detail: `${dir === 'up' ? 'Uptrend' : 'Downtrend'} (${trend.pct >= 0 ? '+' : ''}${trend.pct.toFixed(1)}%, R² ${trend.r2.toFixed(2)})`,
      status: 'pass',
    });
  } else if (dir === 'flat') {
    score += 2;
    checks.push({
      category: 'trend',
      label: 'Primary Trend',
      detail: `Sideways / Base (${trend.structure})`,
      status: 'neutral',
    });
  } else {
    score -= 16;
    checks.push({
      category: 'trend',
      label: 'Primary Trend',
      detail: `Counter-trend (${dir === 'down' ? 'Downtrend' : 'Uptrend'})`,
      status: 'fail',
    });
  }

  // Channel zone: Swing rewards lower/mid channel entries and penalizes chasing upper rail.
  if (isBuy) {
    if (zone === 'lower') {
      score += 8;
      checks.push({ category: 'chart', label: 'Channel Zone', detail: `Lower rail (${Math.round(trend.pos * 100)}%) — favorable R:R`, status: 'pass' });
    } else if (zone === 'mid') {
      score += 4;
      checks.push({ category: 'chart', label: 'Channel Zone', detail: `Mid channel (${Math.round(trend.pos * 100)}%)`, status: 'pass' });
    } else {
      score -= 8;
      checks.push({ category: 'chart', label: 'Channel Zone', detail: `Upper rail (${Math.round(trend.pos * 100)}%) — stretched`, status: 'warn' });
    }
  } else {
    if (zone === 'upper') {
      score += 8;
      checks.push({ category: 'chart', label: 'Channel Zone', detail: `Upper rail (${Math.round(trend.pos * 100)}%)`, status: 'pass' });
    } else if (zone === 'lower') {
      score -= 8;
      checks.push({ category: 'chart', label: 'Channel Zone', detail: `Lower rail (${Math.round(trend.pos * 100)}%) — stretched`, status: 'warn' });
    }
  }

  // MA Stack & Supertrend
  if (isBuy) {
    if (maStack === 'bullish') {
      score += 12;
      checks.push({ category: 'trend', label: 'MA Alignment', detail: 'Bullish stack (Price > MA20 > MA60)', status: 'pass' });
    } else if (maStack === 'above20') {
      score += 6;
      checks.push({ category: 'trend', label: 'MA Alignment', detail: 'Above MA20 (reclaiming trend)', status: 'pass' });
    } else if (maStack === 'bearish') {
      score -= 12;
      checks.push({ category: 'trend', label: 'MA Alignment', detail: 'Bearish stack (Price < MA20 < MA60)', status: 'fail' });
    } else {
      checks.push({ category: 'trend', label: 'MA Alignment', detail: maStack === 'below20' ? 'Below MA20' : 'Mixed MAs', status: 'warn' });
    }
  } else {
    if (maStack === 'bearish') {
      score += 12;
      checks.push({ category: 'trend', label: 'MA Alignment', detail: 'Bearish stack (Price < MA20 < MA60)', status: 'pass' });
    } else if (maStack === 'bullish') {
      score -= 12;
      checks.push({ category: 'trend', label: 'MA Alignment', detail: 'Bullish MA stack', status: 'fail' });
    }
  }

  if (trend.supertrendDir !== 0) {
    const stAligned = (isBuy && trend.supertrendDir === 1) || (!isBuy && trend.supertrendDir === -1);
    score += stAligned ? 6 : -6;
    checks.push({
      category: 'trend',
      label: 'Supertrend',
      detail: trend.supertrendDir === 1 ? 'Bullish support active' : 'Bearish resistance active',
      status: stAligned ? 'pass' : 'fail',
    });
  }

  // 2. Chart Pattern & Key Levels
  if (pattern) {
    const aligned = (isBuy && pattern.bias === 'bullish') || (!isBuy && pattern.bias === 'bearish');
    const conflict = (isBuy && pattern.bias === 'bearish') || (!isBuy && pattern.bias === 'bullish');
    if (aligned) {
      score += pattern.status === 'breakout' ? 12 : 8;
      checks.push({
        category: 'chart',
        label: 'Chart Pattern',
        detail: `${pattern.name} (${pattern.status}, ${(pattern.score * 100).toFixed(0)}%)`,
        status: 'pass',
      });
    } else if (conflict) {
      score -= 12;
      checks.push({
        category: 'chart',
        label: 'Pattern Conflict',
        detail: `${pattern.name} (${pattern.bias} ${pattern.status})`,
        status: 'fail',
      });
    }
  }

  if (isBuy) {
    if (levels.nearSupport && levels.support !== null) {
      score += 8;
      checks.push({ category: 'chart', label: 'Key Level', detail: `Near support ${Math.round(levels.support)} (${(levels.supportDistPct ?? 0).toFixed(1)}%)`, status: 'pass' });
    } else if (levels.breakout20) {
      score += 7;
      checks.push({ category: 'chart', label: 'Key Level', detail: 'Fresh 20-bar breakout', status: 'pass' });
    } else if (levels.atResistance && levels.resistance !== null) {
      score -= 8;
      checks.push({ category: 'chart', label: 'Key Level', detail: `At resistance ${Math.round(levels.resistance)} (+${(levels.resistanceDistPct ?? 0).toFixed(1)}%)`, status: 'warn' });
    } else if (levels.resistance !== null && levels.resistanceDistPct !== null) {
      checks.push({
        category: 'chart',
        label: 'Upside Room',
        detail: `Res ${Math.round(levels.resistance)} (+${levels.resistanceDistPct.toFixed(1)}%)`,
        status: levels.resistanceDistPct >= 5 ? 'pass' : 'neutral',
      });
    }
  }

  // 3. Swing Indicators (RSI healthy zone, ADX trend strength, Volume)
  if (ind.rsi !== null) {
    if (isBuy) {
      if (ind.rsi >= 42 && ind.rsi <= 68) {
        score += 8;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · healthy swing zone`, status: 'pass' });
      } else if (ind.rsi < 35) {
        score += 4;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · oversold mean-reversion`, status: 'neutral' });
      } else if (ind.rsi > 73) {
        score -= 11;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · overbought for swing entry`, status: 'fail' });
      } else {
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · strong`, status: 'neutral' });
      }
    } else {
      if (ind.rsi <= 58 && ind.rsi >= 32) {
        score += 8;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · bearish swing zone`, status: 'pass' });
      } else if (ind.rsi < 28) {
        score -= 10;
        checks.push({ category: 'indicator', label: 'RSI (14)', detail: `${ind.rsi.toFixed(1)} · oversold`, status: 'warn' });
      }
    }
  }

  if (ind.adx !== null && ind.pdi !== null && ind.mdi !== null) {
    const diAligned = isBuy ? ind.pdi > ind.mdi : ind.mdi > ind.pdi;
    if (ind.adx >= 20 && diAligned) {
      score += 7;
      checks.push({
        category: 'indicator',
        label: 'ADX (14)',
        detail: `${ind.adx.toFixed(0)} · trending (${isBuy ? '+DI > -DI' : '-DI > +DI'})`,
        status: 'pass',
      });
    } else if (ind.adx >= 20 && !diAligned) {
      score -= 7;
      checks.push({
        category: 'indicator',
        label: 'ADX (14)',
        detail: `${ind.adx.toFixed(0)} · opposing DI dominance`,
        status: 'warn',
      });
    } else {
      checks.push({ category: 'indicator', label: 'ADX (14)', detail: `${ind.adx.toFixed(0)} · low trend strength`, status: 'neutral' });
    }
  }

  if (ind.volRatio !== null) {
    if (ind.volRatio >= 1.5) {
      score += 6;
      checks.push({ category: 'indicator', label: 'Volume', detail: `${ind.volRatio.toFixed(1)}× 20-bar avg (accumulation)`, status: 'pass' });
    } else {
      checks.push({ category: 'indicator', label: 'Volume', detail: `${ind.volRatio.toFixed(1)}× 20-bar avg`, status: 'neutral' });
    }
  }

  // 4. Institutional / Foreign Flow (5D)
  if (flow.foreign5d !== null && flow.foreign5d !== 0) {
    const fAligned = (isBuy && flow.foreign5d > 0) || (!isBuy && flow.foreign5d < 0);
    score += fAligned ? 7 : -5;
    const absB = Math.abs(flow.foreign5d);
    const fmt = absB >= 1e9 ? `${(absB / 1e9).toFixed(1)}B` : `${(absB / 1e6).toFixed(0)}M`;
    checks.push({
      category: 'flow',
      label: 'Foreign 5D',
      detail: `${flow.foreign5d > 0 ? '+' : '-'}Rp ${fmt} net ${flow.foreign5d > 0 ? 'buy' : 'sell'}`,
      status: fAligned ? 'pass' : 'warn',
    });
  }

  const finalScore = clamp(Math.round(score), 0, 100);
  const grade = gradeOf(finalScore);
  const verdict = grade === 'A'
    ? (zone === 'lower' ? 'Prime Swing Pullback' : 'Strong Swing Trend')
    : grade === 'B'
      ? 'Playable Swing Setup'
      : grade === 'C'
        ? (zone === 'upper' || (ind.rsi !== null && ind.rsi > 72) ? 'Extended — Wait Dip' : 'Mixed Swing Structure')
        : 'Avoid — Counter-Trend';

  const plan = buildTradePlan('swing', code, side, price, ind.atr, levels, trend, flow);
  return { mode: 'swing', score: finalScore, grade, verdict, checks, plan };
}

/**
 * Evaluates a stock's current trend, chart levels/patterns, technical indicators, and orderflow
 * for both Scalp and Swing trade setups, including executable SL/TP plans snapped to IDX tick sizes.
 */
/** Maximum tail bars analyzed by `analyzeSignalSetup`: covers SMA(200), autoTrendlines(100), zigzag(80) and Wilder warm-up to 1e-12 precision. */
const MAX_SIGNAL_BARS = 350;

export function analyzeSignalSetup(input: AnalyzeSignalInput): SignalSetupAnalysis | null {
  const { code, bars } = input;
  if (bars.length === 0) return null;

  const totalBars = bars.length;
  const sliceStart = totalBars > MAX_SIGNAL_BARS ? totalBars - MAX_SIGNAL_BARS : 0;
  // Fold livePrice into the tail bar if provided so indicators reflect live price without mutating caller's bars.
  const workBars: Bar[] = new Array(totalBars - sliceStart);
  for (let i = sliceStart; i < totalBars; i++) workBars[i - sliceStart] = { ...bars[i] };
  const last = workBars[workBars.length - 1];
  const price = input.livePrice && input.livePrice > 0 ? input.livePrice : last.c;
  if (price <= 0) return null;
  if (input.livePrice && input.livePrice > 0 && input.livePrice !== last.c) {
    last.c = price;
    if (price > last.h) last.h = price;
    if (price < last.l) last.l = price;
  }

  const side: 'buy' | 'sell' = input.sentiment === 'bearish' ? 'sell' : 'buy';
  const n = workBars.length;
  const closes = workBars.map(b => b.c);

  // Trend channel & auto trendlines
  let dir: TrendDir = 'flat';
  let pct = 0;
  let r2 = 0;
  let structure: TrendStructure = 'Range';
  let pos = 0.5;
  if (n >= MIN_TREND_BARS) {
    const ch = autoTrendChannel(workBars, AUTO_CHANNEL_LOOKBACK, AUTO_CHANNEL_MULT);
    const tl = autoTrendlines(workBars, AUTO_TRENDLINE_LOOKBACK, AUTO_TRENDLINE_DEV);
    dir = ch.dir;
    pct = ch.pct;
    r2 = ch.r2;
    structure = tl.structure;
    const lo = ch.lower[n - 1];
    const hi = ch.upper[n - 1];
    const span = hi - lo;
    pos = Number.isFinite(span) && span > 0 ? clamp((price - lo) / span, 0, 1) : 0.5;
  }
  const zone = channelZoneOf(pos);

  // Moving averages
  const ma5 = n >= 5 ? lastFinite(sma(closes, 5)) : null;
  const ma10 = n >= 10 ? lastFinite(sma(closes, 10)) : null;
  const ma20 = n >= 20 ? lastFinite(sma(closes, 20)) : null;
  const ma60 = n >= 60 ? lastFinite(sma(closes, 60)) : null;
  const ma200 = n >= 200 ? lastFinite(sma(closes, 200)) : null;

  let maStack: MaStackState = 'mixed';
  if (ma20 !== null && ma60 !== null) {
    if (price > ma20 && ma20 > ma60) maStack = 'bullish';
    else if (price < ma20 && ma20 < ma60) maStack = 'bearish';
    else if (price >= ma20) maStack = 'above20';
    else maStack = 'below20';
  } else if (ma20 !== null) {
    maStack = price >= ma20 ? 'above20' : 'below20';
  } else if (ma5 !== null && ma10 !== null) {
    if (price > ma5 && ma5 > ma10) maStack = 'bullish';
    else if (price < ma5 && ma5 < ma10) maStack = 'bearish';
  }

  // Supertrend (10, 3)
  let supertrendDir: -1 | 0 | 1 = 0;
  let supertrendLine: number | null = null;
  if (n >= 12) {
    const st = supertrend(workBars, 10, 3);
    const d = st.dir[n - 1];
    supertrendDir = d === 1 ? 1 : d === -1 ? -1 : 0;
    supertrendLine = lastFinite(st.line);
  }

  const trend: SignalTrendSnapshot = {
    dir,
    pct,
    r2,
    structure,
    pos,
    zone,
    maStack,
    ma5,
    ma10,
    ma20,
    ma60,
    ma200,
    supertrendDir,
    supertrendLine,
  };

  // Indicators: RSI(14), Stoch(14,1,3), ADX(14), ATR(14), Volume ratio (vs prior 20 bars)
  const rsiArr = n >= 15 ? rsi(closes, 14) : [];
  const rsiVal = lastFinite(rsiArr);
  const rsiPrev = lastFinite(rsiArr, 1);

  const stoch = computeStoch(workBars, 14, 3);
  const stochCross = stoch.k !== null && stoch.d !== null ? (stoch.k >= stoch.d ? 'bull' : 'bear') : null;
  const stochZone = stoch.k !== null ? (stoch.k <= 20 ? 'oversold' : stoch.k >= 80 ? 'overbought' : 'mid') : null;

  let adxVal: number | null = null;
  let pdiVal: number | null = null;
  let mdiVal: number | null = null;
  if (n >= 29) {
    const adxOut = adx(workBars, 14);
    adxVal = lastFinite(adxOut.adx);
    pdiVal = lastFinite(adxOut.pdi);
    mdiVal = lastFinite(adxOut.mdi);
  }
  const adxState: AdxState | null = adxVal !== null ? (adxVal >= 35 ? 'strong' : adxVal >= 20 ? 'trending' : 'weak') : null;

  const atrArr = n >= 15 ? atr(workBars, 14) : [];
  const atrVal = lastFinite(atrArr);
  const atrPct = atrVal !== null && price > 0 ? (atrVal / price) * 100 : null;

  let volRatio: number | null = null;
  if (n >= 6) {
    const win = Math.min(20, n - 1);
    let volSum = 0;
    for (let i = n - 1 - win; i < n - 1; i++) volSum += workBars[i].v;
    const avgVol = volSum / win;
    if (avgVol > 0 && last.v > 0) volRatio = last.v / avgVol;
  }

  const indicators: SignalIndicatorSnapshot = {
    rsi: rsiVal,
    rsiPrev,
    rsiZone: rsiVal !== null ? classifyRsi(rsiVal) : null,
    stochK: stoch.k,
    stochD: stoch.d,
    stochCross,
    stochZone,
    adx: adxVal,
    pdi: pdiVal,
    mdi: mdiVal,
    adxState,
    atr: atrVal,
    atrPct,
    volRatio,
  };

  // Levels & Breakout
  const { support, resistance } = extractSupportResistance(
    workBars,
    price,
    atrVal,
    input.hits,
    input.knownSupports,
    input.knownResistances,
  );
  const supportDistPct = support !== null ? ((support - price) / price) * 100 : null;
  const resistanceDistPct = resistance !== null ? ((resistance - price) / price) * 100 : null;

  let breakout20 = false;
  let breakdown20 = false;
  if (n >= 21) {
    let hi20 = -Infinity;
    let lo20 = Infinity;
    for (let i = n - 21; i < n - 1; i++) {
      if (workBars[i].h > hi20) hi20 = workBars[i].h;
      if (workBars[i].l < lo20) lo20 = workBars[i].l;
    }
    breakout20 = price > hi20;
    breakdown20 = price < lo20;
  }

  const levels: SignalLevelsSnapshot = {
    support,
    resistance,
    supportDistPct,
    resistanceDistPct,
    atResistance: resistanceDistPct !== null && resistanceDistPct <= 1.6,
    nearSupport: supportDistPct !== null && Math.abs(supportDistPct) <= 2.5,
    breakout20,
    breakdown20,
  };

  // Orderflow / Microstructure
  const ob = input.orderbook ?? null;
  const vwap = ob?.vwap && ob.vwap > 0 ? ob.vwap : null;
  const vsVwapPct = vwap !== null ? ((price - vwap) / vwap) * 100 : null;
  const aboveVwap = vwap !== null ? price >= vwap : null;
  const top3BidPct = ob?.top3BidShare !== undefined && Number.isFinite(ob.top3BidShare) ? ob.top3BidShare * 100 : null;
  const netVal60s = ob?.netVal60s !== undefined && Number.isFinite(ob.netVal60s) && (ob.prints60s ?? 0) > 0 ? ob.netVal60s : null;
  let hakaPct: number | null = input.tapeHakaPct ?? null;
  if (hakaPct === null && ob?.buyVal60s !== undefined && ob?.sellVal60s !== undefined) {
    const tot = ob.buyVal60s + ob.sellVal60s;
    if (tot > 0) hakaPct = (ob.buyVal60s / tot) * 100;
  }
  const ara = ob?.ara && ob.ara > 0 ? ob.ara : null;
  const distToAraPct = ara !== null && ara > price ? ((ara - price) / price) * 100 : ara !== null ? 0 : null;
  const opposingEvent = ob?.events?.find(ev => (side === 'buy' ? ev.sentiment === 'bearish' : ev.sentiment === 'bullish'));
  const whaleSupport = Boolean(ob?.whaleBidPrices && ob.whaleBidPrices.length > 0);

  const flow: SignalFlowSnapshot = {
    vwap,
    vsVwapPct,
    aboveVwap,
    top3BidPct,
    netVal60s,
    hakaPct,
    foreign5d: input.foreign5d !== undefined ? input.foreign5d : null,
    ara,
    distToAraPct,
    spoofWarning: opposingEvent ? `${opposingEvent.label} detected` : null,
    whaleSupport,
  };

  // Resolve top pattern from either explicit topPattern or chart PatternHit list.
  let pattern: SignalPatternContext | null = input.topPattern ?? null;
  if (!pattern && input.hits && input.hits.length > 0) {
    const nonLevel = input.hits
      .filter(h => h.kind !== 'level' && h.endIdx >= Math.max(0, totalBars - 15))
      .sort((a, b) => {
        const ra = a.status === 'breakout' ? 0 : a.status === 'forming' ? 1 : 2;
        const rb = b.status === 'breakout' ? 0 : b.status === 'forming' ? 1 : 2;
        return ra - rb || b.score - a.score;
      })[0];
    if (nonLevel) {
      pattern = { name: nonLevel.name, bias: nonLevel.bias, status: nonLevel.status, score: nonLevel.score };
    }
  }

  const scalp = evaluateScalp(code, side, price, trend, indicators, levels, flow, pattern, input.htfTrend);
  const swing = evaluateSwing(code, side, price, trend, indicators, levels, flow, pattern, input.htfTrend);

  return {
    code,
    price,
    side,
    barsCount: totalBars,
    trend,
    indicators,
    levels,
    flow,
    scalp,
    swing,
  };
}

/** Extracts the compact IPC-friendly technical snapshot from a full `SignalSetupAnalysis`. */
export function toSignalTechSnapshot(a: SignalSetupAnalysis): SignalTechSnapshot {
  return {
    dir: a.trend.dir,
    pct: Number(a.trend.pct.toFixed(1)),
    zone: a.trend.zone,
    structure: a.trend.structure,
    maStack: a.trend.maStack,
    supertrendDir: a.trend.supertrendDir,
    rsi: a.indicators.rsi !== null ? Number(a.indicators.rsi.toFixed(1)) : null,
    stochK: a.indicators.stochK !== null ? Number(a.indicators.stochK.toFixed(0)) : null,
    stochD: a.indicators.stochD !== null ? Number(a.indicators.stochD.toFixed(0)) : null,
    adx: a.indicators.adx !== null ? Number(a.indicators.adx.toFixed(0)) : null,
    atrPct: a.indicators.atrPct !== null ? Number(a.indicators.atrPct.toFixed(2)) : null,
    volRatio: a.indicators.volRatio !== null ? Number(a.indicators.volRatio.toFixed(2)) : null,
    support: a.levels.support !== null ? snapPriceForMarket(a.levels.support, a.code, 'nearest') : null,
    resistance: a.levels.resistance !== null ? snapPriceForMarket(a.levels.resistance, a.code, 'nearest') : null,
    supportDistPct: a.levels.supportDistPct !== null ? Number(a.levels.supportDistPct.toFixed(1)) : null,
    resistanceDistPct: a.levels.resistanceDistPct !== null ? Number(a.levels.resistanceDistPct.toFixed(1)) : null,
    breakout20: a.levels.breakout20,
    aboveVwap: a.flow.aboveVwap,
    scalp: { score: a.scalp.score, grade: a.scalp.grade, verdict: a.scalp.verdict },
    swing: { score: a.swing.score, grade: a.swing.grade, verdict: a.swing.verdict },
  };
}
