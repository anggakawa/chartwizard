// Chart indicators, TradingView style: the catalogue the Indicators dialog lists, what each one computes from the bars,
// and the instances the user added (saved in this browser profile). Pure: no DOM, no lightweight-charts, no window.idx.
import { adx, analyzeElliott, atr, elliottWaveOscillator, ema, rollMax, rollMin, rsi, sma, stdev, supertrend, zigzag } from '../../engine/index';
import type { Bar, WaveCount } from '../../engine/index';
import type { Time } from 'lightweight-charts';
import type { ChartFlow } from '../../shared/foreign-flow';
import type { ChartOrderflow } from '../../shared/orderflow';
import type { ChartBook } from '../../shared/book-pressure';
import { impactPrices, microValues, ofiValues, pressureValues, shownWalls } from './book-indicators';
import {
  DELTA_STYLES, cryptoLevelsNote, deltaInfo, deltaSeries, flowProfile, orderflowNote, ORDERFLOW_NOTES, profileInfo, tradeMarks, tradesInfo,
  type FlowProfile, type TradeMark, withCredit,
} from './orderflow-indicators';
import { fmtCoins } from './crypto-desk-format';
import { chartTime, isMinuteKey } from '../../shared/bar-time';
import { autoTrendChannel, autoTrendlines } from '../../shared/trend';
import { fmtMoney, fmtPrice, fmtRp, fmtVolume } from '../format';
export { autoTrendChannel, autoTrendlines };
import { fibColor } from './drawings';
import { barTimes } from './series-data';
import type { AddonIndicatorContribution, AddonIndicatorOutputData } from '../../shared/addon-sdk';
import { COLORS } from './theme';

export type IndicatorCategory = 'Moving averages' | 'Trend' | 'Volatility' | 'Momentum' | 'Volume' | 'Fibonacci' | 'Community';
export const CATEGORIES: readonly IndicatorCategory[] = ['Moving averages', 'Trend', 'Volatility', 'Momentum', 'Volume', 'Fibonacci', 'Community'];

/** Where an indicator is drawn: over the candles, over the volume bars, or in a pane of its own under the chart. */
export type Placement = 'price' | 'volume' | 'pane';
/** How its values read: as prices, as plain numbers (oscillators), as share volumes, or as rupiah. */
export type ValueFormat = 'price' | 'number' | 'volume' | 'rp';

export type NumberParam = { kind: 'number'; key: string; label: string; min: number; max: number; step: number; default: number };
export type ChoiceParam = { kind: 'choice'; key: string; label: string; options: readonly string[]; default: string };
export type ParamSpec = NumberParam | ChoiceParam;
export type ParamValues = Record<string, number | string>;

export type LineWidth = 1 | 2 | 3 | 4;
export type LineDash = 'solid' | 'dashed' | 'dotted';

/**
 * One drawn series. `values` has one entry per bar, NaN where it has no value (warm-up). A `level` is a price level of a
 * Fibonacci indicator: flat from its first value on, drawn on to the pane's right edge with its label and price.
 */
export type IndicatorLine = {
  label: string; values: number[]; color: string; kind: 'line' | 'histogram' | 'level'; width?: LineWidth; dash?: LineDash;
  /** A colour per bar, overriding `color` (Supertrend's direction, MACD's histogram). */
  colors?: string[];
  /** A level only: how strongly the band from the previous level drawn is shaded in this level's colour (0–1). */
  fill?: number;
  /** Hidden until the user ticks it in the style tab, as TradingView ships its rarer Fibonacci levels. */
  off?: boolean;
  /** A moving average's type and period: what Clear lines styles and tags it by. Set by MA, EMA, MMA and VWMA only. */
  ma?: { type: MaType; period: number };
  /** The short name Clear lines prints at the line's end and in the legend (`20`, `EMA 20`). */
  tag?: string;
  /** One flag a bar, true where the value is an estimate: the legend prints `≈` before it. */
  approx?: boolean[];
  /**
   * False for a structure drawn over the candles (a trend channel's lines): the price scale fits the candles without it, so a
   * line projected far from price does not squash them. Left out, the line counts towards the fit like any series.
   */
  fitScale?: false;
};
/** The kinds of moving average Clear lines tells apart. */
export type MaType = 'SMA' | 'EMA' | 'VWMA' | 'HMA';
/** A bar and a price: a pivot of the swing an auto Fibonacci or auto trendline indicator measures. */
export type Swing = { idx: number; price: number };
/** Shaded band painted by LevelsPrimitive between two price arrays (`curved` traces every bar; otherwise a straight channel quad). */
export type TrendBand = {
  /** Human-readable name shown in the Style tab (e.g. `Inner Area (±1σ)`). */
  name?: string;
  upper: readonly number[];
  lower: readonly number[];
  color: string;
  alpha: number;
  curved?: boolean;
  label?: string;
  anchors?: readonly Swing[];
};
/** One labelled vertex of an Elliott Wave path painted by LevelsPrimitive. */
export type WavePathPoint = {
  idx: number;
  price: number;
  label: string;
  side: 'above' | 'below';
  confirmed: boolean;
};
/** An Elliott Wave polyline overlay with optional forward target arrow into the Auto-Fib zone. */
export type WaveOverlay = {
  points: readonly WavePathPoint[];
  color: string;
  dash: LineDash;
  width: number;
  alt?: boolean;
  projection?: { from: Swing; toIdx: number; targetLow: number; targetHigh: number; primaryTarget: number; color: string };
};
export type IndicatorOutput = {
  lines: IndicatorLine[]; /** Dashed horizontal guides, e.g. Stochastic's 80 / 20. */ levels?: number[];
  /** The swing a Fibonacci indicator measured, drawn as a dashed zigzag through its pivots. */
  path?: Swing[];
  /** Elliott Wave paths, vertex badges, and projected next-leg arrows painted by LevelsPrimitive. */
  waves?: readonly WaveOverlay[];
  /** Optional shaded channel band (Auto Trend Channel / Auto Trendlines) painted behind candles/lines. */
  band?: TrendBand;
  /** Optional multiple layered shaded bands (e.g. VWAP Bands ±1σ / ±2σ) painted behind candles/lines. */
  bands?: readonly TrendBand[];
  /** Shown in the legend in place of the values: why there is nothing to draw. */
  note?: string;
  /** Shown in the legend after the values: what the drawing cannot say by itself. */
  info?: string;
  /** Order-flow levels: the per-price bars and the two zones, painted by the flow primitive. */
  profile?: FlowProfile;
  /** Big trades: the markers, painted by the flow primitive. */
  marks?: TradeMark[];
};

/** Data an indicator needs beyond the bars. `weekly`: the chart is on weekly bars; `adjusted`: on the adjusted basis. */
export type IndicatorData = { flow: ChartFlow; orderflow?: ChartOrderflow; book?: ChartBook; weekly?: boolean; adjusted?: boolean };

/** Why Net Foreign has nothing to draw. */
export const FLOW_NOTES = {
  off: 'Foreign flow is off. Turn it on in Settings.',
  notDaily: 'Foreign flow is daily IDX stock data.',
  none: 'No foreign flow downloaded for these dates yet.',
} as const;

/** How many bars back a Book Walls line reaches. */
const WALL_BARS = 30;

export type IndicatorDef = {
  id: string; name: string; short: string; category: IndicatorCategory; description: string;
  placement: Placement; format: ValueFormat; params: readonly ParamSpec[];
  /** The settings the legend label prints, by key: all of them when left out. */
  legendParams?: readonly string[];
  compute(bars: readonly Bar[], p: ParamValues, data?: IndicatorData): IndicatorOutput;
};

/** What the user changed about one line or shaded band of an indicator; anything left out keeps the indicator's default. */
export type LineStyleOverride = { color?: string; width?: LineWidth; dash?: LineDash; visible?: boolean; alpha?: number };
/** Overrides by line index (`'0'..'19'`) or band index (`'b0'..'b9'`, saved as JSON). */
export type LineStyles = Record<string, LineStyleOverride>;

/** An indicator on the chart: which one, its settings, its line styles, and whether it is hidden. */
export type IndicatorInstance = { uid: string; id: string; params: ParamValues; hidden: boolean; styles: LineStyles };

const num = (key: string, label: string, def: number, min = 1, max = 500, step = 1): NumberParam => ({ kind: 'number', key, label, min, max, step, default: def });
const length = (def: number, key = 'length', label = 'Length') => num(key, label, def);
const MA_TYPES = ['SMA', 'EMA'] as const;
const P = (p: ParamValues, key: string) => Number(p[key]);
const closes = (bars: readonly Bar[]) => bars.map(b => b.c);

/** TradingView's default indicator colours. */
const C = {
  blue: '#2962ff', orange: '#ff6d00', red: '#f23645', green: '#089981', purple: '#9c27b0', yellow: '#fbc02d', teal: '#00bcd4',
  gray: '#787b86', pink: '#e91e63',
};

/**
 * `fn` applied from the first non-NaN value on, NaN before it: the engine's averages seed from index 0, so a series that
 * starts with a warm-up (a MACD line, a raw %K) has to be cut first.
 */
function fromFirstValid(a: readonly number[], fn: (x: number[]) => number[]): number[] {
  const start = a.findIndex(x => !Number.isNaN(x));
  if (start < 0) return a.map(() => NaN);
  return [...new Array<number>(start).fill(NaN), ...fn(a.slice(start))];
}

/**
 * The mean of the last `n` values, NaN where any of them is NaN, as TradingView's `ta.sma`. Unlike the engine's running-sum
 * `sma`, a NaN in the middle (a raw %K over a flat range) blanks only the windows it sits in, not every value after it.
 */
function windowMean(a: readonly number[], n: number): number[] {
  const len = a.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len < n) return out;
  if (n <= 16) {
    for (let i = n - 1; i < len; i++) {
      let s = 0;
      for (let j = i - n + 1; j <= i; j++) s += a[j];
      out[i] = s / n;
    }
    return out;
  }
  let sum = 0, nanCount = 0;
  for (let i = 0; i < len; i++) {
    const v = a[i];
    if (Number.isFinite(v)) sum += v;
    else nanCount++;
    if (i >= n) {
      const old = a[i - n];
      if (Number.isFinite(old)) sum -= old;
      else nanCount--;
    }
    if (i >= n - 1 && nanCount === 0) out[i] = sum / n;
  }
  return out;
}

function movingAverage(type: string, a: number[], n: number): number[] {
  return type === 'EMA' ? ema(a, n) : sma(a, n);
}

/** A structure line the price scale fits without (`IndicatorLine.fitScale`). */
const outOfFit = (l: IndicatorLine): IndicatorLine => ({ ...l, fitScale: false });
const line = (label: string, values: number[], color: string, width: 1 | 2 = 1): IndicatorLine => ({ label, values, color, kind: 'line', width });

/** The typical price, (high + low + close) / 3: what MFI and VWAP weigh by volume. */
const typical = (b: Bar) => (b.h + b.l + b.c) / 3;

/** The prices an indicator can be computed on, as TradingView names them. */
const SOURCE: Record<string, (b: Bar) => number> = {
  close: b => b.c, open: b => b.o, high: b => b.h, low: b => b.l, hl2: b => (b.h + b.l) / 2, hlc3: typical, ohlc4: b => (b.o + b.h + b.l + b.c) / 4,
};
const RSI_SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;

/**
 * Chaikin's money flow volume: the bar's volume scaled by where the close sits in its range, +1 at the high, −1 at the low,
 * 0 at the middle. A bar with no range (a locked limit-up day, a suspension) counts 0: it says nothing about the close.
 */
export function moneyFlowVolume(b: Bar): number {
  const range = b.h - b.l;
  return range > 0 ? (((b.c - b.l) - (b.h - b.c)) / range) * b.v : 0;
}

/** Accumulation/Distribution: the running total of money flow volume. */
export function accumulationDistribution(bars: readonly Bar[]): number[] {
  let total = 0;
  return bars.map(b => (total += moneyFlowVolume(b)));
}

/** Chaikin Money Flow: money flow volume over the last `n` bars divided by their volume; NaN in warm-up and on `n` bars of no volume. */
export function chaikinMoneyFlow(bars: readonly Bar[], n: number): number[] {
  const len = bars.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len < n) return out;
  const mfv = new Float64Array(len);
  for (let i = 0; i < len; i++) mfv[i] = moneyFlowVolume(bars[i]);
  const REANCHOR = 256;
  let flow = 0, vol = 0, sinceAnchor = 0;
  const resync = (end: number): void => {
    flow = 0; vol = 0; sinceAnchor = 0;
    for (let j = end - n + 1; j <= end; j++) { flow += mfv[j]; vol += bars[j].v; }
  };
  resync(n - 1);
  if (vol > 0) out[n - 1] = flow / vol;
  for (let i = n; i < len; i++) {
    sinceAnchor++;
    if (sinceAnchor >= REANCHOR) resync(i);
    else { flow += mfv[i] - mfv[i - n]; vol += bars[i].v - bars[i - n].v; }
    out[i] = vol > 0 ? flow / vol : NaN;
  }
  return out;
}

/**
 * Money Flow Index: a volume-weighted RSI of the typical price. Over the last `n` bars, typical price × volume counts as
 * positive flow on a bar whose typical price rose and negative on one where it fell (unchanged counts neither);
 * MFI = 100 × positive / (positive + negative). The first value is at bar `n` (each bar needs the one before); NaN where
 * the `n` bars had no flow either way, rather than TA-Lib's 0, so a suspension does not draw as oversold.
 */
export function moneyFlowIndex(bars: readonly Bar[], n: number): number[] {
  const len = bars.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len <= n) return out;
  const flow = new Float64Array(len);
  let prevTp = typical(bars[0]);
  for (let i = 1; i < len; i++) {
    const tp = typical(bars[i]);
    flow[i] = tp > prevTp ? tp * bars[i].v : tp < prevTp ? -tp * bars[i].v : 0;
    prevTp = tp;
  }
  const REANCHOR = 256;
  let pos = 0, neg = 0, posCnt = 0, negCnt = 0, sinceAnchor = 0;
  const resync = (end: number): void => {
    pos = 0; neg = 0; posCnt = 0; negCnt = 0; sinceAnchor = 0;
    for (let j = end - n + 1; j <= end; j++) {
      const f = flow[j];
      if (f > 0) { pos += f; posCnt++; } else if (f < 0) { neg -= f; negCnt++; }
    }
  };
  resync(n);
  if (posCnt + negCnt > 0 && pos + neg > 0) out[n] = (100 * pos) / (pos + neg);
  for (let i = n + 1; i < len; i++) {
    sinceAnchor++;
    if (sinceAnchor >= REANCHOR) {
      resync(i);
    } else {
      const add = flow[i];
      const rem = flow[i - n];
      if (add > 0) { pos += add; posCnt++; } else if (add < 0) { neg -= add; negCnt++; }
      if (rem > 0) { pos -= rem; posCnt--; } else if (rem < 0) { neg += rem; negCnt--; }
      // Zero counts guarantee zero rounding residue on suspended / flat stretches.
      if (posCnt === 0) pos = 0;
      if (negCnt === 0) neg = 0;
    }
    out[i] = posCnt + negCnt > 0 && pos + neg > 0 ? (100 * pos) / (pos + neg) : NaN;
  }
  return out;
}

/**
 * VWAP anchored `barsBack` bars before the end (the first bar when there are fewer): from the anchor on, typical price ×
 * volume summed over volume summed; NaN before the anchor, and from it until the first bar with volume. Daily bars have
 * no session to reset at, so the anchor is what makes it read as "the average price paid since then".
 */
export function anchoredVwap(bars: readonly Bar[], barsBack: number): number[] {
  const anchor = Math.max(0, bars.length - barsBack);
  let pv = 0, vol = 0;
  return bars.map((b, i) => {
    if (i < anchor) return NaN;
    pv += typical(b) * b.v; vol += b.v;
    return vol > 0 ? pv / vol : NaN;
  });
}

/** Weighted moving average of length `n`, NaN in warm-up or where any value in the window is NaN. */
export function wma(a: readonly number[], n: number): number[] {
  if (n <= 1) return a.map(x => x);
  const len = a.length;
  const out = new Array<number>(len).fill(NaN);
  if (len < n) return out;
  const denom = (n * (n + 1)) / 2;
  let plain = 0, weighted = 0, validRun = 0;
  for (let i = 0; i < len; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) {
      plain = 0;
      weighted = 0;
      validRun = 0;
      continue;
    }
    validRun++;
    if (validRun <= n) {
      plain += v;
      weighted += validRun * v;
      if (validRun === n) out[i] = weighted / denom;
    } else {
      weighted += n * v - plain;
      plain += v - a[i - n];
      out[i] = weighted / denom;
    }
  }
  return out;
}

/** Hull Moving Average: WMA(2 * WMA(x, floor(n/2)) - WMA(x, n), floor(sqrt(n))). */
export function hullMa(a: readonly number[], n: number): number[] {
  const half = Math.max(1, Math.floor(n / 2));
  const sq = Math.max(1, Math.floor(Math.sqrt(n)));
  const wHalf = wma(a, half);
  const wFull = wma(a, n);
  const diff = a.map((_, i) => 2 * wHalf[i] - wFull[i]);
  return fromFirstValid(diff, x => wma(x, sq));
}

/** Parabolic SAR (Wilder): tracks trend direction, acceleration factor, and extreme point. */
export function parabolicSar(bars: readonly Bar[], start: number, inc: number, maxAf: number): { sar: number[]; dir: number[] } {
  const n = bars.length;
  const sar = new Array<number>(n).fill(NaN);
  const dir = new Array<number>(n).fill(0);
  if (n < 2) return { sar, dir };
  let bull = bars[1].c >= bars[0].c;
  let af = start;
  let ep = bull ? Math.max(bars[0].h, bars[1].h) : Math.min(bars[0].l, bars[1].l);
  let cur = bull ? Math.min(bars[0].l, bars[1].l) : Math.max(bars[0].h, bars[1].h);
  sar[1] = cur;
  dir[1] = bull ? 1 : -1;
  for (let i = 2; i < n; i++) {
    let next = cur + af * (ep - cur);
    if (bull) {
      next = Math.min(next, bars[i - 1].l, bars[i - 2].l);
      if (bars[i].l < next) {
        bull = false;
        next = ep;
        ep = bars[i].l;
        af = start;
      } else if (bars[i].h > ep) {
        ep = bars[i].h;
        af = Math.min(maxAf, af + inc);
      }
    } else {
      next = Math.max(next, bars[i - 1].h, bars[i - 2].h);
      if (bars[i].h > next) {
        bull = true;
        next = ep;
        ep = bars[i].h;
        af = start;
      } else if (bars[i].l < ep) {
        ep = bars[i].l;
        af = Math.min(maxAf, af + inc);
      }
    }
    cur = next;
    sar[i] = cur;
    dir[i] = bull ? 1 : -1;
  }
  return { sar, dir };
}

/** Ichimoku Cloud lines aligned to the bar array (Tenkan, Kijun, Span A, Span B, Chikou). */
export function ichimoku(bars: readonly Bar[], tenkanLen: number, kijunLen: number, senkouBLen: number, disp: number): {
  tenkan: number[]; kijun: number[]; spanA: number[]; spanB: number[]; chikou: number[];
} {
  const n = bars.length;
  const highs = bars.map(b => b.h);
  const lows = bars.map(b => b.l);
  const mid = (len: number) => {
    const hi = rollMax(highs, len), lo = rollMin(lows, len);
    return hi.map((h, i) => (h + lo[i]) / 2);
  };
  const tenkan = mid(tenkanLen);
  const kijun = mid(kijunLen);
  const rawA = tenkan.map((t, i) => (t + kijun[i]) / 2);
  const rawB = mid(senkouBLen);
  const shift = Math.max(0, disp - 1);
  const spanA = new Array<number>(n).fill(NaN);
  const spanB = new Array<number>(n).fill(NaN);
  const chikou = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (i - shift >= 0) {
      spanA[i] = rawA[i - shift];
      spanB[i] = rawB[i - shift];
    }
    if (i + shift < n) chikou[i] = bars[i + shift].c;
  }
  return { tenkan, kijun, spanA, spanB, chikou };
}

/** Commodity Channel Index: (TP - SMA(TP)) / (0.015 * MeanDeviation); 0 on a flat stretch so suspensions stay finite. */
export function cci(bars: readonly Bar[], n: number): number[] {
  const tp = bars.map(typical);
  const ma = windowMean(tp, n);
  return tp.map((v, i) => {
    if (i < n - 1) return NaN;
    const m = ma[i];
    let md = 0;
    for (let j = i - n + 1; j <= i; j++) md += Math.abs(tp[j] - m);
    md /= n;
    return md === 0 ? 0 : (v - m) / (0.015 * md);
  });
}

/** Williams %R: -100 * (HH - C) / (HH - LL), NaN when high == low across the window. */
export function williamsR(bars: readonly Bar[], n: number): number[] {
  const hh = rollMax(bars.map(b => b.h), n);
  const ll = rollMin(bars.map(b => b.l), n);
  return bars.map((b, i) => {
    const span = hh[i] - ll[i];
    return !Number.isFinite(span) || span === 0 ? NaN : (-100 * (hh[i] - b.c)) / span;
  });
}

/** Rate of Change (%): 100 * (close[i] - close[i - n]) / close[i - n]. */
export function rateOfChange(bars: readonly Bar[], n: number): number[] {
  return bars.map((b, i) => {
    if (i < n) return NaN;
    const prev = bars[i - n].c;
    return prev === 0 ? NaN : ((b.c - prev) / prev) * 100;
  });
}

/** Stochastic RSI: Stochastic oscillator computed on RSI values, smoothed with %K and %D. */
export function stochRsi(bars: readonly Bar[], rsiLen: number, stochLen: number, kLen: number, dLen: number): { k: number[]; d: number[] } {
  const r = rsi(closes(bars), rsiLen);
  const hi = rollMax(r, stochLen);
  const lo = rollMin(r, stochLen);
  const raw = new Array<number>(r.length);
  for (let i = 0; i < r.length; i++) {
    const h = hi[i], l = lo[i];
    raw[i] = !Number.isFinite(h) || !Number.isFinite(l) || h === l ? NaN : (100 * (r[i] - l)) / (h - l);
  }
  const k = windowMean(raw, kLen);
  const d = windowMean(k, dLen);
  return { k, d };
}

/** Anchored VWAP with volume-weighted standard deviation bands (±mult and ±mult2). */
export function anchoredVwapBands(bars: readonly Bar[], barsBack: number, mult: number, mult2 = mult * 2): {
  vwap: number[]; up1: number[]; lo1: number[]; up2: number[]; lo2: number[];
} {
  const n = bars.length;
  const anchor = Math.max(0, n - barsBack);
  const vwap = new Array<number>(n).fill(NaN);
  const up1 = new Array<number>(n).fill(NaN);
  const lo1 = new Array<number>(n).fill(NaN);
  const up2 = new Array<number>(n).fill(NaN);
  const lo2 = new Array<number>(n).fill(NaN);
  let pv = 0, pv2 = 0, vol = 0;
  for (let i = anchor; i < n; i++) {
    const tp = typical(bars[i]);
    const v = bars[i].v;
    pv += tp * v;
    pv2 += tp * tp * v;
    vol += v;
    if (vol > 0) {
      const mean = pv / vol;
      const variance = Math.max(0, pv2 / vol - mean * mean);
      const sd = Math.sqrt(variance);
      vwap[i] = mean;
      up1[i] = mean + mult * sd;
      lo1[i] = mean - mult * sd;
      up2[i] = mean + mult2 * sd;
      lo2[i] = mean - mult2 * sd;
    }
  }
  return { vwap, up1, lo1, up2, lo2 };
}

/** Classic Pivot Points (P, R1–R3, S1–S3) derived from the prior `period`-bar window, drawn across the current window. */
export function classicPivots(bars: readonly Bar[], period: number): IndicatorLine[] {
  const specs: { label: string; color: string; off?: boolean; value: (p: number, h: number, l: number) => number }[] = [
    { label: 'R3', color: C.red, off: true, value: (p, h, l) => h + 2 * (p - l) },
    { label: 'R2', color: C.red, value: (p, h, l) => p + (h - l) },
    { label: 'R1', color: C.orange, value: (p, _h, l) => 2 * p - l },
    { label: 'P', color: C.yellow, value: p => p },
    { label: 'S1', color: C.teal, value: (p, h) => 2 * p - h },
    { label: 'S2', color: C.green, value: (p, h, l) => p - (h - l) },
    { label: 'S3', color: C.green, off: true, value: (p, h, l) => l - 2 * (h - p) },
  ];
  const n = bars.length;
  if (n < 2) {
    return specs.map(s => ({ label: s.label, kind: 'level', color: s.color, width: 1, values: bars.map(() => NaN), ...(s.off && { off: true }) }));
  }
  const win = Math.max(1, Math.min(period, Math.floor(n / 2)));
  const start = n - win;
  const prevStart = Math.max(0, start - win);
  let h = -Infinity, l = Infinity;
  for (let i = prevStart; i < start; i++) {
    if (bars[i].h > h) h = bars[i].h;
    if (bars[i].l < l) l = bars[i].l;
  }
  const c = bars[start - 1].c;
  const p = (h + l + c) / 3;
  return specs.map(s => {
    const level = s.value(p, h, l);
    return {
      label: s.label, kind: 'level', color: s.color, width: 1, dash: s.label === 'P' ? 'solid' : 'dashed',
      values: bars.map((_, i) => (i >= start ? level : NaN)),
      ...(s.off && { off: true }),
    };
  });
}

/** The ATR length the auto Fibonacci zigzag measures its deviation in. */
const AUTO_FIB_ATR = 10;

/**
 * The last `count` pivots of the zigzag that turns on a close `deviation` × ATR(10) away from the extreme, the running
 * extreme (the latest high or low, not confirmed yet) last: the swing TradingView's Auto Fib measures, which follows a
 * new high or low as it is made. Null while the bars have fewer pivots.
 */
export function lastSwings(bars: readonly Bar[], deviation: number, count: number): Swing[] | null {
  if (bars.length < 2) return null;
  const pivots = zigzag([...bars], atr([...bars], AUTO_FIB_ATR), deviation);
  return pivots.length < count ? null : pivots.slice(-count).map(p => ({ idx: p.idx, price: p.price }));
}

type FibSpec = { level: number; off?: boolean; fill?: number; color?: string; label?: string };

/** One level line per spec at `priceAt(level)` from bar `start` on; all NaN (the templates) when there is no swing. */
function fibLines(bars: readonly Bar[], specs: readonly FibSpec[], start: number | null, priceAt: (level: number) => number): IndicatorLine[] {
  return specs.map(f => ({
    label: f.label ?? String(f.level), kind: 'level', color: f.color ?? fibColor(f.level), width: 1,
    values: bars.map((_, i) => (start !== null && i >= start ? priceAt(f.level) : NaN)),
    ...(f.fill !== undefined && { fill: f.fill }), ...(f.off && { off: true }),
  }));
}

/** How faintly the bands inside a swing are shaded. */
const BAND = 0.06;
const RETRACE_LEVELS: readonly FibSpec[] = [
  { level: 0 }, { level: 0.236, fill: BAND }, { level: 0.382, fill: BAND }, { level: 0.5, fill: BAND }, { level: 0.618, fill: BAND },
  { level: 0.65, fill: BAND, off: true }, { level: 0.786, fill: BAND }, { level: 1, fill: BAND }, { level: 1.272, off: true },
  { level: 1.618 }, { level: 2.618, off: true },
];
const EXTENSION_LEVELS: readonly FibSpec[] = [
  { level: 0 }, { level: 0.236, fill: BAND, off: true }, { level: 0.382, fill: BAND }, { level: 0.5, fill: BAND, off: true },
  { level: 0.618, fill: BAND }, { level: 0.786, fill: BAND, off: true }, { level: 1, fill: BAND }, { level: 1.272, off: true },
  { level: 1.618 }, { level: 2, off: true }, { level: 2.618 },
];
const GOLD = '#ffb300';
/** The golden pocket, 0.618–0.65 back into the swing, and the same pocket past the swing's end (1.618–1.65 of it) as a target. */
const POCKET_LEVELS: readonly FibSpec[] = [
  { level: 0.5, color: '#787b86' }, { level: 0.618, color: GOLD }, { level: 0.65, color: GOLD, fill: 0.22 }, { level: 0.786, off: true },
  { level: -0.618, color: GOLD, label: 'Target 1.618' }, { level: -0.65, color: GOLD, fill: 0.12, label: 'Target 1.65' },
];
const deviation = () => num('dev', 'Deviation (× ATR)', 3, 0.5, 20, 0.5);

/** `specs` measured over the latest swing as a retracement: 0 at its newest pivot, 1 where it began. */
function retracement(bars: readonly Bar[], dev: number, specs: readonly FibSpec[]): IndicatorOutput {
  const sw = lastSwings(bars, dev, 2);
  if (!sw) return { lines: fibLines(bars, specs, null, () => NaN) };
  const [from, to] = sw;
  return { lines: fibLines(bars, specs, from.idx, l => to.price + (from.price - to.price) * l), path: sw };
}

const ELLIOTT_DEGREE_SCALES: Record<string, readonly number[]> = {
  'Minor (2 ATR)': [2],
  'Intermediate (3.5 ATR)': [3.5],
  'Primary (6 ATR)': [6],
};

function wavePointsToOverlay(count: WaveCount, color: string, alt: boolean): WaveOverlay {
  const pts: WavePathPoint[] = count.points.map((pt, i) => {
    const isHigh = (i % 2 === 1) === (count.dir === 1);
    return {
      idx: pt.idx,
      price: pt.price,
      label: alt ? `(${pt.label})` : pt.label,
      side: isHigh ? 'above' : 'below',
      confirmed: pt.confirmed,
    };
  });
  return {
    points: pts,
    color: count.invalidated ? C.gray : color,
    dash: count.invalidated ? 'dotted' : alt ? 'dashed' : 'solid',
    width: alt ? 1 : 2,
    ...(alt ? { alt: true } : {}),
  };
}

/** Auto Elliott Wave indicator output: labeled wave paths + context-aware Auto-Fibonacci projection levels. */
function computeAutoElliott(bars: readonly Bar[], p: ParamValues): IndicatorOutput {
  const showFib = p.showFib !== 'Off';
  const showAlt = p.showAlt === 'On';
  const includeZigzag = p.patterns !== 'Impulse only';
  const fibScale = p.fibScale === 'Linear' ? 'linear' : 'log';
  const scales = ELLIOTT_DEGREE_SCALES[String(p.degree)];

  if (bars.length === 0) {
    // Template lines for Style tab & colour picking when called with an empty array.
    return {
      lines: [
        { label: 'Fib 1', kind: 'level', color: C.gray, width: 1, values: [] },
        { label: 'Target Zone Low', kind: 'level', color: GOLD, width: 1, fill: 0.14, values: [] },
        { label: 'Target Zone High', kind: 'level', color: GOLD, width: 1, fill: 0.14, values: [] },
        { label: 'Fib Outer', kind: 'level', color: C.blue, width: 1, values: [] },
        { label: 'Invalidation', kind: 'level', color: C.red, width: 1, dash: 'dashed', values: [] },
      ],
    };
  }

  const analysis = analyzeElliott(bars, { scales, includeZigzag, fibScale });
  const { primary, alternate, projection } = analysis;
  if (!primary) {
    return { lines: [], note: 'No valid Elliott Wave count on this chart yet.' };
  }

  const mainColor = primary.dir === 1 ? C.green : C.red;
  const primaryWave = wavePointsToOverlay(primary, mainColor, false);
  const lastPt = primary.points[primary.points.length - 1];
  if (showFib && projection && !primary.invalidated) {
    primaryWave.projection = {
      from: { idx: lastPt.idx, price: lastPt.price },
      toIdx: bars.length - 1 + 8,
      targetLow: projection.targetLow,
      targetHigh: projection.targetHigh,
      primaryTarget: projection.primaryTarget,
      color: GOLD,
    };
  }

  const waves: WaveOverlay[] = [primaryWave];
  if (showAlt && alternate) {
    waves.push(wavePointsToOverlay(alternate, C.purple, true));
  }

  const lines: IndicatorLine[] = [];
  if (showFib && projection) {
    // Sort non-invalidation levels by price so consecutive `inZone` levels shade cleanly in LevelsPrimitive.
    const fibTargets = projection.levels
      .filter(l => l.kind !== 'invalidation')
      .sort((a, b) => a.price - b.price);
    let prevInZone = false;
    for (const lv of fibTargets) {
      const shade = lv.inZone && prevInZone ? 0.16 : undefined;
      lines.push({
        label: lv.label,
        kind: 'level',
        color: lv.inZone ? GOLD : fibColor(lv.ratio),
        width: lv.inZone ? 2 : 1,
        values: bars.map((_, i) => (i >= projection.anchorIdx ? lv.price : NaN)),
        ...(shade !== undefined ? { fill: shade } : {}),
      });
      prevInZone = lv.inZone;
    }
    const inv = projection.levels.find(l => l.kind === 'invalidation');
    if (inv) {
      lines.push({
        label: inv.label,
        kind: 'level',
        color: C.red,
        width: 1,
        dash: 'dashed',
        values: bars.map((_, i) => (i >= projection.anchorIdx ? inv.price : NaN)),
      });
    }
  }

  const scorePct = `${Math.round(primary.score * 100)}%`;
  const zoneText = projection
    ? ` · Target ${fmtPrice(projection.targetLow)}–${fmtPrice(projection.targetHigh)} · Invalid ${fmtPrice(projection.invalidation)}`
    : '';
  const invTag = primary.invalidated ? ' [Invalidated]' : '';
  const info = `${projection?.summary ?? (primary.kind === 'impulse' ? 'Impulse' : 'Zigzag')} (${primary.degreeLabel}, ${scorePct})${zoneText}${invTag}`;

  return { lines, waves, info };
}

export const INDICATORS: readonly IndicatorDef[] = [
  {
    id: 'sma', name: 'Moving Average', short: 'MA', category: 'Moving averages', placement: 'price', format: 'price',
    description: 'Simple average of the last N closes.', params: [length(20)],
    compute: (bars, p) => ({ lines: [{ ...line('MA', sma(closes(bars), P(p, 'length')), C.blue, 2), ma: { type: 'SMA', period: P(p, 'length') } }] }),
  },
  {
    id: 'ema', name: 'Moving Average Exponential', short: 'EMA', category: 'Moving averages', placement: 'price', format: 'price',
    description: 'Average that weighs recent closes more.', params: [length(20)],
    compute: (bars, p) => ({ lines: [{ ...line('EMA', ema(closes(bars), P(p, 'length')), C.orange, 2), ma: { type: 'EMA', period: P(p, 'length') } }] }),
  },
  {
    id: 'mma', name: 'Multiple Moving Averages', short: 'MMA', category: 'Moving averages', placement: 'price', format: 'price',
    description: 'Four moving averages at once: 20, 50, 100 and 200 by default.',
    params: [
      { kind: 'choice', key: 'type', label: 'Type', options: MA_TYPES, default: 'SMA' },
      length(20, 'len1', 'Length 1'), length(50, 'len2', 'Length 2'), length(100, 'len3', 'Length 3'), length(200, 'len4', 'Length 4'),
    ],
    compute: (bars, p) => {
      const c = closes(bars), type = String(p.type) as 'SMA' | 'EMA';
      const colors = [C.yellow, C.orange, C.pink, C.blue];
      return {
        lines: ['len1', 'len2', 'len3', 'len4'].map((k, i) => (
          { ...line(`${type} ${P(p, k)}`, movingAverage(type, c, P(p, k)), colors[i]), ma: { type, period: P(p, k) } }
        )),
      };
    },
  },
  {
    id: 'vwma', name: 'Volume Weighted Moving Average', short: 'VWMA', category: 'Moving averages', placement: 'price', format: 'price',
    description: 'Moving average where high-volume days count more.', params: [length(20)],
    compute: (bars, p) => {
      const n = P(p, 'length');
      const pv = sma(bars.map(b => b.c * b.v), n), v = sma(bars.map(b => b.v), n);
      return { lines: [{ ...line('VWMA', pv.map((x, i) => (v[i] > 0 ? x / v[i] : NaN)), C.teal, 2), ma: { type: 'VWMA', period: n } }] };
    },
  },
  {
    id: 'hma', name: 'Hull Moving Average', short: 'HMA', category: 'Moving averages', placement: 'price', format: 'price',
    description: 'Fast, low-lag moving average built from weighted averages.', params: [num('length', 'Length', 16, 2)],
    compute: (bars, p) => {
      const n = P(p, 'length');
      return { lines: [{ ...line('HMA', hullMa(closes(bars), n), C.purple, 2), ma: { type: 'HMA', period: n } }] };
    },
  },
  {
    id: 'supertrend', name: 'Supertrend', short: 'Supertrend', category: 'Trend', placement: 'price', format: 'price',
    description: 'ATR trailing stop that flips with the trend: green below price, red above.',
    params: [length(10, 'atr', 'ATR length'), num('factor', 'Factor', 3, 0.1, 20, 0.1)],
    compute: (bars, p) => {
      const st = supertrend([...bars], P(p, 'atr'), P(p, 'factor'));
      return {
        lines: [
          line('Up trend', st.line.map((v, i) => (st.dir[i] === 1 ? v : NaN)), COLORS.bull, 2),
          line('Down trend', st.line.map((v, i) => (st.dir[i] === -1 ? v : NaN)), COLORS.bear, 2),
        ],
      };
    },
  },
  {
    id: 'ichimoku', name: 'Ichimoku Cloud', short: 'Ichimoku', category: 'Trend', placement: 'price', format: 'price',
    description: 'Conversion, base, lagging span, and leading cloud lines for trend and dynamic support/resistance.',
    params: [
      length(9, 'tenkan', 'Conversion (Tenkan)'), length(26, 'kijun', 'Base (Kijun)'),
      length(52, 'senkouB', 'Leading B (Senkou)'), length(26, 'disp', 'Displacement'),
    ],
    legendParams: ['tenkan', 'kijun', 'senkouB'],
    compute: (bars, p) => {
      const ic = ichimoku(bars, P(p, 'tenkan'), P(p, 'kijun'), P(p, 'senkouB'), P(p, 'disp'));
      return {
        lines: [
          line('Tenkan', ic.tenkan, C.blue),
          line('Kijun', ic.kijun, C.red),
          line('Span A', ic.spanA, C.green),
          line('Span B', ic.spanB, C.pink),
          { ...line('Chikou', ic.chikou, C.gray), dash: 'dashed' },
        ],
      };
    },
  },
  {
    id: 'psar', name: 'Parabolic SAR', short: 'PSAR', category: 'Trend', placement: 'price', format: 'price',
    description: 'Accelerating trailing stop dots below uptrends and above downtrends.',
    params: [
      num('start', 'Start', 0.02, 0.001, 1, 0.005),
      num('inc', 'Increment', 0.02, 0.001, 1, 0.005),
      num('max', 'Max', 0.2, 0.01, 1, 0.01),
    ],
    compute: (bars, p) => {
      const s = parabolicSar(bars, P(p, 'start'), P(p, 'inc'), P(p, 'max'));
      return {
        lines: [
          { ...line('Up SAR', s.sar.map((v, i) => (s.dir[i] === 1 ? v : NaN)), COLORS.bull, 2), dash: 'dotted' },
          { ...line('Down SAR', s.sar.map((v, i) => (s.dir[i] === -1 ? v : NaN)), COLORS.bear, 2), dash: 'dotted' },
        ],
      };
    },
  },
  {
    id: 'pivots', name: 'Pivot Points', short: 'Pivots', category: 'Trend', placement: 'price', format: 'price',
    description: 'Classic floor pivot (P) and support/resistance levels (S1–S3, R1–R3) from the prior period.',
    params: [num('period', 'Period (bars)', 20, 2, 250)],
    compute: (bars, p) => ({ lines: classicPivots(bars, P(p, 'period')) }),
  },
  {
    id: 'autoChannel', name: 'Auto Trend Channel', short: 'Trend Channel', category: 'Trend', placement: 'price', format: 'price',
    description: 'Automatic recent linear-regression trend channel showing current direction (uptrend, downtrend, or sideways) and strength (R²).',
    params: [num('length', 'Lookback (bars)', 60, 15, 300), num('mult', 'Width (σ)', 2, 0.5, 4, 0.1)],
    compute: (bars, p) => {
      const ch = autoTrendChannel(bars, P(p, 'length'), P(p, 'mult'));
      // Structure, not a signal: one quiet colour whatever the direction, which the label says (bull and bear are the candles').
      const color = COLORS.structure;
      const word = ch.dir === 'up' ? 'Uptrend' : ch.dir === 'down' ? 'Downtrend' : 'Sideways';
      const label = `${word} ${ch.pct >= 0 ? '+' : ''}${ch.pct.toFixed(1)}%`;
      return {
        lines: ([
          line('Upper', ch.upper, color, 2),
          { ...line('Mid', ch.mid, color, 1), dash: 'dashed' },
          line('Lower', ch.lower, color, 2),
        ] satisfies IndicatorLine[]).map(outOfFit),
        // A faint fill: the lines carry the channel, and a strong tint would colour every candle inside it.
        band: { name: 'Channel Area', upper: ch.upper, lower: ch.lower, color, alpha: 0.04, label },
        info: `${label} · R² ${ch.r2.toFixed(2)}`,
      };
    },
  },
  {
    id: 'autoTrendline', name: 'Auto Trendlines', short: 'Auto Trend', category: 'Trend', placement: 'price', format: 'price',
    description: 'Automatically connects the cleanest recent swing highs and lows into active support/resistance trendlines.',
    params: [num('lookback', 'Lookback (bars)', 100, 20, 300), num('dev', 'Sensitivity (× ATR)', 2, 0.5, 10, 0.5)],
    compute: (bars, p) => {
      const tl = autoTrendlines(bars, P(p, 'lookback'), P(p, 'dev'));
      // Structure, in its one colour as the auto channel; the band's label names it ("Uptrend channel").
      const color = COLORS.structure;
      return {
        lines: ([
          line('Resistance', tl.upper, color, 2),
          line('Support', tl.lower, color, 2),
        ] satisfies IndicatorLine[]).map(outOfFit),
        band: { name: 'Trend Area', upper: tl.upper, lower: tl.lower, color, alpha: 0.04, label: tl.structure, anchors: tl.anchors },
        info: tl.structure,
      };
    },
  },
  {
    id: 'adx', name: 'Directional Movement Index', short: 'DMI', category: 'Trend', placement: 'pane', format: 'number',
    description: 'ADX trend strength with +DI and −DI.', params: [length(14)],
    compute: (bars, p) => {
      const d = adx([...bars], P(p, 'length'));
      return { lines: [line('ADX', d.adx, C.red, 2), line('+DI', d.pdi, C.blue), line('−DI', d.mdi, C.orange)], levels: [25] };
    },
  },
  {
    id: 'bb', name: 'Bollinger Bands', short: 'BB', category: 'Volatility', placement: 'price', format: 'price',
    description: 'Moving average with bands N standard deviations away.',
    params: [length(20), num('mult', 'StdDev', 2, 0.1, 10, 0.1)],
    compute: (bars, p) => {
      const n = P(p, 'length'), k = P(p, 'mult'), c = closes(bars);
      const basis = sma(c, n), dev = stdev(c, n);
      return {
        lines: [
          line('Basis', basis, C.orange), line('Upper', basis.map((m, i) => m + k * dev[i]), C.blue),
          line('Lower', basis.map((m, i) => m - k * dev[i]), C.blue),
        ],
      };
    },
  },
  {
    id: 'kc', name: 'Keltner Channels', short: 'KC', category: 'Volatility', placement: 'price', format: 'price',
    description: 'EMA envelope spaced by a multiple of ATR: complements Bollinger Bands for squeeze setups.',
    params: [length(20), num('mult', 'Multiplier', 2, 0.1, 10, 0.1), length(10, 'atr', 'ATR length')],
    compute: (bars, p) => {
      const basis = ema(closes(bars), P(p, 'length'));
      const a = atr([...bars], P(p, 'atr'));
      const k = P(p, 'mult');
      return {
        lines: [
          line('Basis', basis, C.teal),
          line('Upper', basis.map((m, i) => m + k * a[i]), C.purple),
          line('Lower', basis.map((m, i) => m - k * a[i]), C.purple),
        ],
      };
    },
  },
  {
    id: 'donchian', name: 'Donchian Channels', short: 'DC', category: 'Volatility', placement: 'price', format: 'price',
    description: 'Highest high and lowest low of the last N bars.', params: [length(20)],
    compute: (bars, p) => {
      const n = P(p, 'length');
      const up = rollMax(bars.map(b => b.h), n), lo = rollMin(bars.map(b => b.l), n);
      return { lines: [line('Upper', up, C.blue), line('Basis', up.map((u, i) => (u + lo[i]) / 2), C.orange), line('Lower', lo, C.blue)] };
    },
  },
  {
    id: 'atr', name: 'Average True Range', short: 'ATR', category: 'Volatility', placement: 'pane', format: 'price',
    description: 'Average daily range, gaps included.', params: [length(14)],
    compute: (bars, p) => ({ lines: [line('ATR', atr([...bars], P(p, 'length')), C.red, 2)] }),
  },
  {
    id: 'macd', name: 'MACD', short: 'MACD', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Fast EMA minus slow EMA, its signal line and histogram.',
    params: [length(12, 'fast', 'Fast length'), length(26, 'slow', 'Slow length'), length(9, 'signal', 'Signal length')],
    compute: (bars, p) => {
      const c = closes(bars), fast = ema(c, P(p, 'fast')), slow = ema(c, P(p, 'slow'));
      const macd = fast.map((f, i) => f - slow[i]);
      const signal = fromFirstValid(macd, x => ema(x, P(p, 'signal')));
      const hist = macd.map((m, i) => m - signal[i]);
      // TradingView's four histogram shades: above or below zero, growing or shrinking.
      const colors = hist.map((h, i) => {
        const rising = i > 0 && h > hist[i - 1];
        return h >= 0 ? (rising ? '#26a69a' : '#b2dfdb') : (rising ? '#ffcdd2' : '#ff5252');
      });
      return {
        lines: [
          { label: 'Histogram', values: hist, color: '#26a69a', kind: 'histogram', colors },
          line('MACD', macd, C.blue), line('Signal', signal, C.orange),
        ],
        levels: [0],
      };
    },
  },
  {
    id: 'rsi', name: 'Relative Strength Index', short: 'RSI', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Speed of recent gains against losses, 0–100.',
    params: [
      num('length', 'Length', 14, 2), { kind: 'choice', key: 'source', label: 'Source', options: RSI_SOURCES, default: 'close' },
      num('overbought', 'Overbought', 70, 1, 100), num('oversold', 'Oversold', 30, 0, 99),
    ],
    legendParams: ['length', 'source'],
    compute: (bars, p) => {
      const src = SOURCE[String(p.source)] ?? SOURCE.close;
      return { lines: [line('RSI', rsi(bars.map(src), P(p, 'length')), COLORS.rsi)], levels: [P(p, 'overbought'), P(p, 'oversold')] };
    },
  },
  {
    id: 'stoch', name: 'Stochastic', short: 'Stoch', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Where the close sits in the recent high–low range (%K, %D).',
    params: [length(14, 'k', '%K length'), length(1, 'smooth', '%K smoothing'), length(3, 'd', '%D smoothing')],
    compute: (bars, p) => {
      const n = P(p, 'k');
      const hh = rollMax(bars.map(b => b.h), n), ll = rollMin(bars.map(b => b.l), n);
      const raw = bars.map((b, i) => (hh[i] - ll[i] === 0 ? NaN : (100 * (b.c - ll[i])) / (hh[i] - ll[i])));
      // A range that is flat for n bars (a suspension, a stock stuck at its floor) has no %K; the lines pick up after it.
      const k = windowMean(raw, P(p, 'smooth'));
      const d = windowMean(k, P(p, 'd'));
      return { lines: [line('%K', k, C.blue), line('%D', d, C.orange)], levels: [80, 20] };
    },
  },
  {
    id: 'stochRsi', name: 'Stochastic RSI', short: 'Stoch RSI', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Stochastic oscillator applied to RSI for faster overbought/oversold turns.',
    params: [
      num('rsiLen', 'RSI length', 14, 2), num('stochLen', 'Stoch length', 14, 2),
      length(3, 'k', '%K smoothing'), length(3, 'd', '%D smoothing'),
    ],
    compute: (bars, p) => {
      const s = stochRsi(bars, P(p, 'rsiLen'), P(p, 'stochLen'), P(p, 'k'), P(p, 'd'));
      return { lines: [line('%K', s.k, C.blue), line('%D', s.d, C.orange)], levels: [80, 20] };
    },
  },
  {
    id: 'cci', name: 'Commodity Channel Index', short: 'CCI', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Measures how far typical price has strayed from its statistical mean (+100 / −100).',
    params: [num('length', 'Length', 20, 2)],
    compute: (bars, p) => ({ lines: [line('CCI', cci(bars, P(p, 'length')), C.teal, 2)], levels: [100, -100] }),
  },
  {
    id: 'willr', name: 'Williams %R', short: 'Will %R', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Momentum oscillator from 0 to −100 showing where close sits relative to the recent high.',
    params: [length(14)],
    compute: (bars, p) => ({ lines: [line('%R', williamsR(bars, P(p, 'length')), C.purple, 2)], levels: [-20, -80] }),
  },
  {
    id: 'roc', name: 'Rate of Change', short: 'ROC', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'Percentage price change over the last N bars.',
    params: [length(9)],
    compute: (bars, p) => ({ lines: [line('ROC', rateOfChange(bars, P(p, 'length')), C.blue, 2)], levels: [0] }),
  },
  {
    id: 'volma', name: 'Volume Moving Average', short: 'Vol MA', category: 'Volume', placement: 'volume', format: 'volume',
    description: 'Average volume over N bars, drawn over the volume bars.', params: [length(20)],
    compute: (bars, p) => ({ lines: [line('Vol MA', sma(bars.map(b => b.v), P(p, 'length')), C.blue, 2)] }),
  },
  {
    id: 'obv', name: 'On Balance Volume', short: 'OBV', category: 'Volume', placement: 'pane', format: 'volume',
    description: 'Running total of volume, added on up days and taken off on down days.', params: [],
    compute: bars => {
      let total = 0;
      const values = bars.map((b, i) => {
        if (i > 0) total += b.c > bars[i - 1].c ? b.v : b.c < bars[i - 1].c ? -b.v : 0;
        return total;
      });
      return { lines: [line('OBV', values, C.blue, 2)] };
    },
  },
  {
    id: 'ad', name: 'Accumulation/Distribution', short: 'A/D', category: 'Volume', placement: 'pane', format: 'volume',
    description: 'Running total of volume, weighted by where each close sits in its high–low range: rises on accumulation.',
    params: [],
    compute: bars => ({ lines: [line('A/D', accumulationDistribution(bars), C.blue, 2)] }),
  },
  {
    id: 'cmf', name: 'Chaikin Money Flow', short: 'CMF', category: 'Volume', placement: 'pane', format: 'number',
    description: 'Accumulation/distribution over the last N bars as a share of their volume: above zero is buying pressure.',
    params: [length(20)],
    compute: (bars, p) => ({ lines: [line('CMF', chaikinMoneyFlow(bars, P(p, 'length')), C.green, 2)], levels: [0] }),
  },
  {
    id: 'mfi', name: 'Money Flow Index', short: 'MFI', category: 'Volume', placement: 'pane', format: 'number',
    description: 'RSI of the typical price weighted by volume: above 80 overbought, below 20 oversold.',
    params: [length(14)],
    compute: (bars, p) => ({ lines: [line('MFI', moneyFlowIndex(bars, P(p, 'length')), C.purple, 2)], levels: [80, 20] }),
  },
  {
    id: 'netForeign', name: 'Net Foreign', short: 'Net Foreign', category: 'Volume', placement: 'pane', format: 'rp',
    description: 'Net rupiah foreign investors bought (above zero) or sold. Exact from Arthara where it is stored, estimated from idx.co.id elsewhere. Daily IDX stocks only.',
    params: [{ kind: 'choice', key: 'mode', label: 'Mode', options: ['Daily', 'Cumulative'], default: 'Daily' }],
    compute: (bars, p, data) => {
      const flow = data?.flow;
      const points = new Map(flow?.state === 'ok' ? flow.points.map(pt => [pt.t, pt] as const) : []);
      let total = 0;
      const daily = bars.map(b => points.get(b.t)?.net ?? NaN);
      const dailyApprox = bars.map(b => points.get(b.t)?.est ?? false);
      const cumulative = daily.map(v => (Number.isNaN(v) ? NaN : (total += v)));
      // Once a running sum has taken in an estimate, every later value carries it.
      let passed = false;
      const cumulativeApprox = dailyApprox.map(a => (passed ||= a));
      const note = !flow || flow.state === 'off' ? FLOW_NOTES.off : flow.state !== 'ok' ? FLOW_NOTES.notDaily
        : daily.every(Number.isNaN) ? FLOW_NOTES.none : undefined;
      const out = p.mode === 'Cumulative'
        ? { lines: [{ ...line('Cumulative', cumulative, C.blue, 2), approx: cumulativeApprox }] }
        : { lines: [{ label: 'Net foreign', values: daily, color: C.green, kind: 'histogram' as const, colors: daily.map(v => (v >= 0 ? C.green : C.red)), approx: dailyApprox }] };
      return { ...out, levels: [0], ...(note ? { note } : {}) };
    },
  },
  {
    id: 'delta', name: 'Delta', short: 'Delta', category: 'Volume', placement: 'pane', format: 'volume',
    description: 'Lots bought at the offer minus lots sold at the bid: which side was in more of a hurry. From Invezgo or Arthara order flow. IDX stocks, and crypto from Binance.',
    params: [{ kind: 'choice', key: 'style', label: 'Style', options: DELTA_STYLES, default: 'Delta' }],
    compute: (bars, p, data) => {
      const of = data?.orderflow;
      const note = orderflowNote(of);
      // Without order flow the lines are still listed (empty), so the style tab has them.
      const none = bars.map(() => NaN);
      const s = of?.state === 'ok' ? deltaSeries(bars, of) : { delta: none, cumulative: none, buy: none, sell: none, covered: none };
      const info = of?.state === 'ok' ? withCredit(deltaInfo(s.covered, of.thin, of.bars.some(b => b.partial === true), of.crypto === true), of) : '';
      const delta: IndicatorLine = { label: 'Delta', values: s.delta, color: C.green, kind: 'histogram', colors: s.delta.map(v => (v >= 0 ? C.green : C.red)) };
      const lines: IndicatorLine[] = p.style === 'Cumulative' ? [line('Cumulative delta', s.cumulative, C.blue, 2)]
        : p.style === 'Buy vs sell'
          ? [{ label: 'Bought at offer', values: s.buy, color: C.green, kind: 'histogram' }, { label: 'Sold at bid', values: s.sell, color: C.red, kind: 'histogram' },
            line('Net', s.delta, C.gray, 1)]
          : [delta];
      return { lines, levels: [0], ...(info === '' ? {} : { info }), ...(note === null ? {} : { note }) };
    },
  },
  {
    id: 'flowLevels', name: 'Order-flow Levels', short: 'Flow levels', category: 'Volume', placement: 'price', format: 'price',
    description: 'Traded volume per price beside the candles, green bought at the offer and red sold at the bid, with the heaviest buying and selling '
      + 'bands shaded: where a bounce or a break is likely. From Invezgo or Arthara order flow. Daily and intraday IDX charts.',
    params: [
      { kind: 'choice', key: 'sessions', label: 'Sessions', options: ['1', '5', '20'], default: '5' },
      { kind: 'choice', key: 'basis', label: 'Based on', options: ['Large trades', 'All trades'], default: 'Large trades' },
    ],
    compute: (bars, p, data) => {
      const of = data?.orderflow;
      const note = cryptoLevelsNote(of) ?? (data?.weekly ? ORDERFLOW_NOTES.weekly : orderflowNote(of));
      if (of?.state !== 'ok' || note !== null) return { lines: [], note: note ?? ORDERFLOW_NOTES.noData };
      const asked = Number(p.sessions);
      const profile = flowProfile(of, asked, p.basis === 'All trades' ? 'all' : 'large', data?.adjusted === true);
      if (profile === null || profile.rows.length === 0) return { lines: [], note: 'No trades of that kind in these sessions.' };
      return { lines: [], profile, info: withCredit(profileInfo(profile, asked, bars.at(-1)?.c ?? NaN), of) };
    },
  },
  {
    id: 'bigTrades', name: 'Big Trades', short: 'Big trades', category: 'Volume', placement: 'price', format: 'price',
    description: 'A marker where an unusually large trade executed: a circle above the candle when it bought at the offer, a diamond below when it '
      + 'sold at the bid. From Invezgo or Arthara order flow. Intraday IDX charts.',
    params: [num('size', 'Smallest size (lots)', 5000, 1, 1000000, 100)],
    compute: (bars, p, data) => {
      const of = data?.orderflow;
      const note = cryptoLevelsNote(of) ?? orderflowNote(of);
      if (of?.state !== 'ok' || note !== null) return { lines: [], note: note ?? ORDERFLOW_NOTES.noData };
      const size = P(p, 'size');
      const marks = bars.length > 0 && isMinuteKey(bars[0].t) ? tradeMarks(bars, of.trades, size) : [];
      return { lines: [], marks, info: withCredit(tradesInfo(bars, of, size, marks.length), of) };
    },
  },
  {
    id: 'bookPressure', name: 'Book Pressure', short: 'Book pressure', category: 'Volume', placement: 'pane', format: 'number',
    description: 'Which side of the order book has more lots waiting near the price, averaged per bar: 100 only buyers, −100 only sellers. '
      + 'Drawn for the minutes the app was open and following the stock, as order books have no history. Intraday IDX and crypto charts.',
    params: [],
    compute: (bars, _p, data) => {
      const { values, note, info } = pressureValues(bars, data?.book);
      return {
        lines: [{ label: 'Pressure', values, color: C.green, kind: 'histogram', colors: values.map(v => (v >= 0 ? C.green : C.red)) }], levels: [50, 0, -50],
        ...(info === undefined ? {} : { info }), ...(note === undefined ? {} : { note }),
      };
    },
  },
  {
    id: 'bookWalls', name: 'Book Walls', short: 'Book walls', category: 'Volume', placement: 'price', format: 'price',
    description: 'Lines at the prices where unusually many lots wait in the live order book now, three a side at most. Walls can be pulled at any moment. '
      + 'Intraday IDX and crypto charts.',
    params: [num('times', 'Times the usual lots', 4, 1.5, 50, 0.5)],
    compute: (bars, p, data) => {
      const book = data?.book;
      const { walls, note, info } = shownWalls(book, P(p, 'times'));
      const crypto = book?.state === 'ok' && book.crypto === true;
      // The line starts a little before the last bar: a wall says nothing about earlier ones.
      const start = Math.max(0, bars.length - WALL_BARS);
      const lines = walls.map((w): IndicatorLine => ({
        label: w.lot === null ? w.name
          : `${w.name} ${crypto ? `${fmtCoins(w.lot)} coins` : `${w.lot.toLocaleString('en-US')} lots`}`, kind: 'level', width: 2,
        color: w.side === 'bid' ? C.green : C.red,
        values: bars.map((_, i) => (w.price !== null && i >= start ? w.price : NaN)),
      }));
      return { lines, ...(info === undefined ? {} : { info }), ...(note === undefined ? {} : { note }) };
    },
  },
  {
    id: 'bookMicroprice', name: 'Microprice Premium', short: 'Microprice', category: 'Volume', placement: 'pane', format: 'number',
    description: 'The best bid and the best offer weighted by the lots waiting opposite each, against the midpoint between them, in basis '
      + 'points: positive when buyers wait heavier at the touch. Averaged per bar from the minutes the app followed the stock. Intraday IDX and crypto charts.',
    params: [],
    compute: (bars, _p, data) => {
      const { values, note, info } = microValues(bars, data?.book);
      return {
        lines: [{ label: 'Microprice', values, color: C.green, kind: 'histogram', colors: values.map(v => (v >= 0 ? C.green : C.red)) }], levels: [0],
        ...(info === undefined ? {} : { info }), ...(note === undefined ? {} : { note }),
      };
    },
  },
  {
    id: 'bookOfi', name: 'Book OFI', short: 'Book OFI', category: 'Volume', placement: 'pane', format: 'number',
    description: 'Passive order-flow imbalance near the touch, in lots (coins for crypto): the bid lots added less the offer lots added within 15 bps of the '
      + 'best bid and the best offer, every change of the bar added up. Positive: buyers are stacking; negative: sellers. Counts only while the app '
      + 'follows the stock. Intraday IDX and crypto charts.',
    params: [],
    compute: (bars, _p, data) => {
      const { values, note, info } = ofiValues(bars, data?.book);
      return {
        lines: [{ label: 'OFI', values, color: C.green, kind: 'histogram', colors: values.map(v => (v >= 0 ? C.green : C.red)) }], levels: [0],
        ...(info === undefined ? {} : { info }), ...(note === undefined ? {} : { note }),
      };
    },
  },
  {
    id: 'bookImpact', name: 'Book Impact', short: 'Book impact', category: 'Volume', placement: 'price', format: 'price',
    description: 'The average price to buy and to sell a notional in the live order book now: the further a line sits from the mid, '
      + 'the thinner the book. Drawn only for the last bars, from the book that stands now. Intraday IDX and crypto charts.',
    params: [
      num('notional', 'Notional for IDX (Rp)', 10_000_000, 100_000, 10_000_000_000, 100_000),
      num('notionalUsd', 'Notional for crypto ($)', 10_000, 100, 10_000_000, 100),
    ],
    // Only one of the two is used, by the chart's market: the row's info says which amount it is.
    legendParams: [],
    compute: (bars, p, data) => {
      const crypto = data?.book?.state === 'ok' && data.book.crypto === true;
      const notional = Number(crypto ? p.notionalUsd ?? 10_000 : p.notional ?? 10_000_000);
      const amount = `For ${fmtMoney(notional, crypto ? 'CC' : 'IDX')}.`;
      const { buy, sell, note, info } = impactPrices(data?.book, notional);
      // Like the walls, the lines start a little before the last bar: the live book says nothing about earlier ones.
      const start = Math.max(0, bars.length - WALL_BARS);
      const values = (price: number | null) => bars.map((_, i) => (price !== null && i >= start ? price : NaN));
      const lines: IndicatorLine[] = [
        { label: 'Buy', kind: 'level', width: 2, color: C.red, values: values(buy) },
        { label: 'Sell', kind: 'level', width: 2, color: C.green, values: values(sell) },
      ];
      return { lines, ...(note === undefined ? { info: info === undefined ? amount : `${amount} ${info}` } : { note }) };
    },
  },
  {
    id: 'avwap', name: 'Anchored VWAP', short: 'AVWAP', category: 'Volume', placement: 'price', format: 'price',
    description: 'Volume-weighted average price since N bars ago: the average cost of everyone who bought since then.',
    params: [num('back', 'Bars back', 60, 1, 5000)],
    compute: (bars, p) => ({ lines: [line('AVWAP', anchoredVwap(bars, P(p, 'back')), C.yellow, 2)] }),
  },
  {
    id: 'vwapBands', name: 'VWAP Bands', short: 'VWAP Bands', category: 'Volume', placement: 'price', format: 'price',
    description: 'Anchored VWAP with configurable shaded inner and outer volume-weighted standard deviation envelopes.',
    params: [
      num('back', 'Bars back', 60, 1, 5000),
      num('mult', 'Inner band (σ)', 1, 0.1, 5, 0.1),
      num('mult2', 'Outer band (σ)', 2, 0.1, 10, 0.1),
    ],
    legendParams: ['back', 'mult', 'mult2'],
    compute: (bars, p) => {
      const m1 = P(p, 'mult');
      const m2 = p.mult2 !== undefined ? P(p, 'mult2') : m1 * 2;
      const b = anchoredVwapBands(bars, P(p, 'back'), m1, m2);
      return {
        lines: [
          line('VWAP', b.vwap, C.teal, 2),
          { ...line(`+${m1}σ`, b.up1, C.teal), dash: 'dotted', off: true },
          { ...line(`−${m1}σ`, b.lo1, C.teal), dash: 'dotted', off: true },
          { ...line(`+${m2}σ`, b.up2, C.blue), dash: 'dashed' },
          { ...line(`−${m2}σ`, b.lo2, C.blue), dash: 'dashed' },
        ],
        bands: [
          { name: `Outer Area (±${m2}σ)`, upper: b.up2, lower: b.lo2, color: C.blue, alpha: 0.08, curved: true },
          { name: `Inner Area (±${m1}σ)`, upper: b.up1, lower: b.lo1, color: C.teal, alpha: 0.12, curved: true },
        ],
      };
    },
  },
  {
    id: 'autofib', name: 'Auto Fib Retracement', short: 'Auto Fib', category: 'Fibonacci', placement: 'price', format: 'price',
    description: 'Fibonacci retracement of the latest swing, found for you: 0 at its newest high or low, 1 where it began. '
      + 'A bigger deviation picks bigger swings.',
    params: [deviation()],
    compute: (bars, p) => retracement(bars, P(p, 'dev'), RETRACE_LEVELS),
  },
  {
    id: 'autofibext', name: 'Auto Fib Extension', short: 'Auto Fib Ext', category: 'Fibonacci', placement: 'price', format: 'price',
    description: 'Trend-based Fibonacci extension of the latest three pivots, found for you: the A → B move projected from C, '
      + 'for targets.',
    params: [deviation()],
    compute: (bars, p) => {
      const sw = lastSwings(bars, P(p, 'dev'), 3);
      if (!sw) return { lines: fibLines(bars, EXTENSION_LEVELS, null, () => NaN) };
      const [a, b, c] = sw;
      return { lines: fibLines(bars, EXTENSION_LEVELS, c.idx, l => c.price + (b.price - a.price) * l), path: sw };
    },
  },
  {
    id: 'goldenpocket', name: 'Golden Pocket', short: 'Golden Pocket', category: 'Fibonacci', placement: 'price', format: 'price',
    description: 'The 0.618–0.65 golden zone of the latest swing, where pullbacks often turn, and the 1.618–1.65 zone past '
      + 'its end as a target.',
    params: [deviation()],
    compute: (bars, p) => retracement(bars, P(p, 'dev'), POCKET_LEVELS),
  },
  {
    id: 'ewo', name: 'Elliott Wave Oscillator', short: 'EWO', category: 'Momentum', placement: 'pane', format: 'number',
    description: 'SMA(5) minus SMA(35) of the median price (H+L)/2: peaks during Wave 3, pulls back toward zero in Wave 4, '
      + 'and diverges on Wave 5.',
    params: [num('fast', 'Fast length', 5, 1, 100), num('slow', 'Slow length', 35, 2, 250)],
    compute: (bars, p) => {
      const vals = elliottWaveOscillator(bars, P(p, 'fast'), P(p, 'slow'));
      return {
        lines: [{ label: 'EWO', values: vals, color: C.green, kind: 'histogram', colors: vals.map(v => (v >= 0 ? C.green : C.red)) }],
        levels: [0],
      };
    },
  },
  {
    id: 'autoElliott', name: 'Auto Elliott Waves', short: 'Auto Elliott', category: 'Fibonacci', placement: 'price', format: 'price',
    description: 'Causal multi-scale Elliott Wave counter (Impulse 1–5 & Zigzag A–B–C) with automatic context-aware Fibonacci '
      + 'retracement/extension target zones and structural invalidation levels.',
    params: [
      { kind: 'choice', key: 'degree', label: 'Degree', options: ['Auto', 'Minor (2 ATR)', 'Intermediate (3.5 ATR)', 'Primary (6 ATR)'], default: 'Auto' },
      { kind: 'choice', key: 'showFib', label: 'Auto Fibonacci', options: ['On', 'Off'], default: 'On' },
      { kind: 'choice', key: 'fibScale', label: 'Fib scale', options: ['Log', 'Linear'], default: 'Log' },
      { kind: 'choice', key: 'showAlt', label: 'Alternate count', options: ['Off', 'On'], default: 'Off' },
      { kind: 'choice', key: 'patterns', label: 'Patterns', options: ['Impulse + Zigzag', 'Impulse only'], default: 'Impulse + Zigzag' },
    ],
    legendParams: ['degree'],
    compute: (bars, p) => computeAutoElliott(bars, p),
  },
];

const BY_ID = new Map(INDICATORS.map(d => [d.id, d]));
const ADDON_INDICATORS: IndicatorDef[] = [];
const ADDON_BY_ID = new Map<string, IndicatorDef>();
const ADDON_RESULTS = new Map<string, IndicatorOutput>();
const ADDON_MAX_CACHE = 128;
let addonIndicatorRev = 0;
let addonIndicatorDefsRev = 0;
const addonIndicatorListeners = new Set<() => void>();

function notifyAddonIndicators(): void {
  addonIndicatorRev += 1;
  for (const fn of addonIndicatorListeners) fn();
}

export function subscribeAddonIndicators(fn: () => void): () => void {
  addonIndicatorListeners.add(fn);
  return () => { addonIndicatorListeners.delete(fn); };
}

export const addonIndicatorsVersion = (): number => addonIndicatorRev;

/** Changes only when the add-on indicators themselves do, not with every computed value as `addonIndicatorsVersion` does. */
export const addonIndicatorDefsVersion = (): number => addonIndicatorDefsRev;

/** Deterministic cache key for a sandbox-computed community indicator on a specific bar slice and params. */
export function addonIndicatorCacheKey(addonId: string, indicatorId: string, bars: readonly Bar[], params: ParamValues): string {
  const firstT = bars.length > 0 ? bars[0].t : 0;
  const last = bars.length > 0 ? bars[bars.length - 1] : null;
  return `${addonId}:${indicatorId}|${bars.length}|${firstT}|${last ? `${last.t}:${last.c}:${last.v}` : ''}|${JSON.stringify(params)}`;
}

/** Stores a sandbox-computed community indicator output in the renderer cache and notifies chart views. */
export function setCachedAddonIndicator(key: string, data: AddonIndicatorOutputData | null): void {
  const output: IndicatorOutput = data
    ? {
      lines: data.lines.map(l => ({
        label: l.label,
        values: [...l.values],
        color: l.color,
        kind: l.kind,
        ...(l.width !== undefined ? { width: l.width } : {}),
        ...(l.dash !== undefined ? { dash: l.dash } : {}),
        ...(l.colors !== undefined ? { colors: [...l.colors] } : {}),
      })),
      ...(data.levels !== undefined ? { levels: [...data.levels] } : {}),
      ...(data.note !== undefined ? { note: data.note } : {}),
      ...(data.info !== undefined ? { info: data.info } : {}),
    }
    : { lines: [], note: 'No output' };
  if (ADDON_RESULTS.size >= ADDON_MAX_CACHE) {
    const oldest = ADDON_RESULTS.keys().next().value;
    if (oldest !== undefined) ADDON_RESULTS.delete(oldest);
  }
  ADDON_RESULTS.set(key, output);
  notifyAddonIndicators();
}

export function hasCachedAddonIndicator(key: string): boolean {
  return ADDON_RESULTS.has(key);
}

/** Looks up the `(addonId, indicatorId)` pair for a community indicator definition ID, or null for built-ins. */
export function parseAddonIndicatorId(id: string): { addonId: string; indicatorId: string } | null {
  const def = ADDON_BY_ID.get(id);
  if (!def) return null;
  const sep = id.indexOf(':');
  if (sep <= 0) return null;
  return { addonId: id.slice(0, sep), indicatorId: id.slice(sep + 1) };
}

/** Registers community indicators contributed by active SDK v3 add-ons. */
export function setAddonIndicators(items: readonly (AddonIndicatorContribution & { readonly addonId: string })[]): void {
  ADDON_INDICATORS.length = 0;
  ADDON_BY_ID.clear();
  ADDON_RESULTS.clear();
  for (const item of items) {
    const fullId = `${item.addonId}:${item.id}`;
    const params: ParamSpec[] = item.params.map(p => (
      p.kind === 'choice'
        ? { kind: 'choice', key: p.key, label: p.label, options: [...(p.options ?? [String(p.default)])], default: String(p.default) }
        : { kind: 'number', key: p.key, label: p.label, min: p.min ?? 1, max: p.max ?? 500, step: p.step ?? 1, default: Number(p.default) || 1 }
    ));
    const def: IndicatorDef = {
      id: fullId,
      name: item.name,
      short: item.name,
      category: item.category,
      placement: item.placement,
      format: item.valueFormat,
      description: item.description ? `${item.description} (${item.addonId})` : `Community indicator from ${item.addonId}`,
      params,
      compute: (bars, p) => {
        if (bars.length === 0) return { lines: [] };
        const key = addonIndicatorCacheKey(item.addonId, item.id, bars, p);
        return ADDON_RESULTS.get(key) ?? { lines: [], info: 'Computing…' };
      },
    };
    ADDON_INDICATORS.push(def);
    ADDON_BY_ID.set(fullId, def);
  }
  addonIndicatorDefsRev += 1;
  notifyAddonIndicators();
}

export function indicatorDef(id: string): IndicatorDef | undefined {
  return BY_ID.get(id) ?? ADDON_BY_ID.get(id);
}

export function defaultParams(def: IndicatorDef): ParamValues {
  return Object.fromEntries(def.params.map(p => [p.key, p.default]));
}

/** `MA 20`, `BB 20 2`, `MMA SMA 20 50 100 200`: the short name and the settings, as the legend shows them. */
export function instanceLabel(def: IndicatorDef, params: ParamValues): string {
  const shown = def.legendParams ? def.params.filter(p => def.legendParams!.includes(p.key)) : def.params;
  return [def.short, ...shown.map(p => String(params[p.key] ?? p.default))].join(' ');
}

/** The catalogue entries in `category` (all of them for null) whose name, short name or description contains `query`. */
export function searchIndicators(query: string, category: IndicatorCategory | null): IndicatorDef[] {
  const q = query.trim().toLowerCase();
  const all = ADDON_INDICATORS.length === 0 ? INDICATORS : [...INDICATORS, ...ADDON_INDICATORS];
  return all.filter(d => (category === null || d.category === category)
    && (q === '' || [d.name, d.short, d.description].some(s => s.toLowerCase().includes(q))));
}

/** A setting as typed into the settings box: a number inside its range (snapped to whole for a step of 1), or null. */
export function parseParam(spec: NumberParam, text: string): number | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < spec.min || n > spec.max) return null;
  return spec.step >= 1 ? Math.round(n) : n;
}

/** `saved` as settings of `def`: filled in from the defaults, and a value out of range dropped. */
function validParams(def: IndicatorDef, saved: Record<string, unknown>): ParamValues {
  const values = defaultParams(def);
  for (const spec of def.params) {
    const v = saved[spec.key];
    if (spec.kind === 'number' && typeof v === 'number' && parseParam(spec, String(v)) !== null) values[spec.key] = v;
    if (spec.kind === 'choice' && typeof v === 'string' && spec.options.includes(v)) values[spec.key] = v;
  }
  return values;
}

/** Whether `id` is an add-on's (`<addonId>:<indicatorId>`): no built-in id has a colon. */
const isAddonIndicatorId = (id: string): boolean => id.indexOf(':') > 0;

/**
 * The saved instances, kept only where they still make sense: a known indicator, its settings filled in from the defaults
 * and dropped when out of range. An add-on's indicator is kept as it was saved, since add-ons load after the saved list is
 * read; `availableInstances` checks it once its add-on is there. Anything unreadable gives no instances rather than an error.
 */
export function parseSaved(text: string | null): IndicatorInstance[] {
  if (!text) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: IndicatorInstance[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const { uid, id, params, hidden } = r as Record<string, unknown>;
    const def = typeof id === 'string' ? indicatorDef(id) : undefined;
    if (typeof id !== 'string' || typeof uid !== 'string' || (!def && !isAddonIndicatorId(id))) continue;
    const saved = typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    const values: ParamValues = def ? validParams(def, saved)
      : Object.fromEntries(Object.entries(saved).filter((e): e is [string, number | string] => typeof e[1] === 'number' || typeof e[1] === 'string'));
    out.push({ uid, id, params: values, hidden: hidden === true, styles: parseStyles((r as Record<string, unknown>).styles) });
  }
  return out;
}

/**
 * The instances whose indicator exists now, an add-on's with its settings checked against the add-on's current ones. The
 * others belong to an add-on that is off, removed or not loaded yet. `list` itself when that changes nothing.
 */
export function availableInstances(list: IndicatorInstance[]): IndicatorInstance[] {
  const out = list.flatMap(i => {
    const def = indicatorDef(i.id);
    if (!def) return [];
    if (!isAddonIndicatorId(i.id)) return [i];
    const params = validParams(def, i.params);
    const keys = Object.keys(params);
    const same = keys.length === Object.keys(i.params).length && keys.every(k => params[k] === i.params[k]);
    return [same ? i : { ...i, params }];
  });
  return out.length === list.length && out.every((i, n) => i === list[n]) ? list : out;
}

/** A value as the legend shows it: a price, a plain number to two decimals, or a short volume; a dash where there is none. */
export function fmtIndicatorValue(v: number | undefined, format: ValueFormat): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  return format === 'price' ? fmtPrice(v) : format === 'volume' ? fmtVolume(v) : format === 'rp' ? fmtRp(v) : v.toFixed(2);
}

/** What the legend prints before line `l`'s value at bar `i`: `≈` where the value is an estimate; nothing on a bar without a value. */
export function legendApprox(l: Pick<IndicatorLine, 'approx' | 'values'>, i: number): string {
  return l.approx?.[i] === true && Number.isFinite(l.values[i]) ? '≈' : '';
}

/** A line's points for lightweight-charts: one per bar, whitespace (a time with no value) where the value is NaN. */
export function toIndicatorPoints(bars: readonly Bar[], l: IndicatorLine): ({ time: Time; value: number; color?: string } | { time: Time })[] {
  const times = barTimes(bars);
  const vals = l.values;
  const cols = l.colors;
  const out = new Array<{ time: Time; value: number; color?: string } | { time: Time }>(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const time = times[i], value = vals[i];
    if (!Number.isFinite(value)) out[i] = { time };
    else out[i] = cols ? { time, value, color: cols[i] } : { time, value };
  }
  return out;
}

/** Bar `i`'s point of line `l`, as `toIndicatorPoints` gives it: what a live update sends for one bar. */
export function indicatorPoint(bar: Bar, l: IndicatorLine, i: number): { time: Time; value: number; color?: string } | { time: Time } {
  const time = chartTime(bar.t) as Time, value = l.values[i];
  if (!Number.isFinite(value)) return { time };
  return l.colors ? { time, value, color: l.colors[i] } : { time, value };
}

/**
 * The lines the legend shows a value for at bar `i`: those with a value there, so Supertrend shows only its current side
 * and a long average still warming up drops out; every line when none has one, so the row still shows its dashes.
 */
export function legendLines(lines: readonly IndicatorLine[], i: number): readonly IndicatorLine[] {
  // Levels carry their prices on the chart, so a Fibonacci indicator's legend row is its name alone.
  const series = lines.filter(l => l.kind !== 'level');
  const valued = series.filter(l => Number.isFinite(l.values[i]));
  return valued.length > 0 ? valued : series;
}

// ---- Line styles ----

/** TradingView's colour swatches: the style tab's palette, in its order. */
export const PALETTE: readonly string[] = [
  '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7', '#9c27b0', '#e91e63',
  '#f7525f', '#ffb74d', '#fff176', '#81c784', '#42bda8', '#4dd0e1', '#5b9cf6', '#9575cd', '#ba68c8', '#f06292',
  '#ffffff', '#b2b5be', '#787b86', '#434651',
];
/**
 * The order a second copy of an indicator takes its colours in: clearly different hues first, so two MAs or two MMAs
 * never read as one.
 */
export const DISTINCT_COLORS: readonly string[] = [
  '#ff9800', '#e91e63', '#00bcd4', '#4caf50', '#9c27b0', '#ffeb3b', '#f23645', '#2962ff', '#089981', '#673ab7',
  '#cddc39', '#795548', '#ffffff', '#3f51b5', '#ffb74d', '#5b9cf6', '#81c784', '#ba68c8', '#f06292', '#4dd0e1',
];
export const LINE_WIDTHS: readonly LineWidth[] = [1, 2, 3, 4];
export const LINE_DASHES: readonly LineDash[] = ['solid', 'dashed', 'dotted'];
export const BAND_ALPHAS: readonly number[] = [0.04, 0.08, 0.12, 0.18, 0.25, 0.35];

const HEX = /^#[0-9a-f]{6}$/i;

/** The saved overrides, keeping only valid fields of lines 0–19 and shaded bands b0–b9. */
export function parseStyles(raw: unknown): LineStyles {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: LineStyles = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!/^(1?\d|b\d)$/.test(k) || typeof v !== 'object' || v === null) continue;
    const { color, width, dash, visible, alpha } = v as Record<string, unknown>;
    const s: LineStyleOverride = {};
    if (typeof color === 'string' && HEX.test(color)) s.color = color.toLowerCase();
    if (LINE_WIDTHS.includes(width as LineWidth)) s.width = width as LineWidth;
    if (LINE_DASHES.includes(dash as LineDash)) s.dash = dash as LineDash;
    if (typeof visible === 'boolean') s.visible = visible;
    if (typeof alpha === 'number' && Number.isFinite(alpha) && alpha >= 0.01 && alpha <= 0.6) s.alpha = alpha;
    if (Object.keys(s).length > 0) out[k] = s;
  }
  return out;
}

/** The indicator's lines with no bars: their labels, kinds and default colours, for the style tab and colour picking. */
export function lineTemplates(def: IndicatorDef, params: ParamValues): IndicatorLine[] {
  return def.compute([], params).lines;
}

/** The indicator's configurable shaded area bands with no bars, for the style tab. */
export function bandTemplates(def: IndicatorDef, params: ParamValues): TrendBand[] {
  const out = def.compute([], params);
  const raw: TrendBand[] = [];
  if (out.band) raw.push(out.band);
  if (out.bands) raw.push(...out.bands);
  return raw;
}

export const bandStyleKey = (i: number): string => `b${i}`;

/** Whether band `i` is drawn (defaults to visible). */
export function bandVisible(styles: LineStyles, i: number): boolean {
  return styles[bandStyleKey(i)]?.visible ?? true;
}

/** Band `i`'s fill colour as drawn: the user's, else the indicator's default. */
export function effectiveBandColor(b: TrendBand, styles: LineStyles, i: number): string {
  return styles[bandStyleKey(i)]?.color ?? b.color;
}

/** Band `i`'s fill opacity as drawn: the user's, else the indicator's default. */
export function effectiveBandAlpha(b: TrendBand, styles: LineStyles, i: number): number {
  return styles[bandStyleKey(i)]?.alpha ?? b.alpha;
}

/** Whether line `i` is drawn: as the user ticked it, else unless it ships hidden. */
export function lineVisible(line: IndicatorLine, styles: LineStyles, i: number): boolean {
  return styles[String(i)]?.visible ?? !line.off;
}

/** Line `i`'s colour as drawn: the user's, else the indicator's default. */
export function effectiveColor(line: IndicatorLine, styles: LineStyles, i: number): string {
  return styles[String(i)]?.color ?? line.color;
}

/**
 * The output with the user's styles applied: a chosen colour replaces the default (and the per-bar colours, so a MACD
 * histogram can be one colour), width and dash replace theirs, hidden lines/bands are left out, and band fills apply `b0..b9`.
 */
export function applyStyles(out: IndicatorOutput, styles: LineStyles): IndicatorOutput {
  const lines = out.lines.flatMap((l, i) => {
    if (!lineVisible(l, styles, i)) return [];
    const s = styles[String(i)];
    if (!s) return [l];
    const styled: IndicatorLine = { ...l, color: s.color ?? l.color, width: s.width ?? l.width, dash: s.dash ?? l.dash };
    if (s.color !== undefined) delete styled.colors;
    return [styled];
  });
  let band = out.band;
  let bandIdx = 0;
  if (band !== undefined) {
    const i = bandIdx++;
    if (!bandVisible(styles, i)) band = undefined;
    else {
      const s = styles[bandStyleKey(i)];
      if (s) band = { ...band, color: s.color ?? band.color, alpha: s.alpha ?? band.alpha };
    }
  }
  let bands = out.bands;
  if (bands !== undefined) {
    bands = bands.flatMap(b => {
      const i = bandIdx++;
      if (!bandVisible(styles, i)) return [];
      const s = styles[bandStyleKey(i)];
      return [s ? { ...b, color: s.color ?? b.color, alpha: s.alpha ?? b.alpha } : b];
    });
  }
  return { ...out, lines, band, bands };
}

/**
 * Colours for a new copy of `def` that the copies already on the chart (`others`) do not use: each default colour that
 * is taken is swapped for the first free one in DISTINCT_COLORS. The first copy keeps every default.
 */
export function distinctStyles(def: IndicatorDef, params: ParamValues, others: readonly IndicatorInstance[]): LineStyles {
  const used = new Set<string>();
  for (const o of others) {
    if (o.id !== def.id) continue;
    lineTemplates(def, o.params).forEach((l, i) => used.add(effectiveColor(l, o.styles, i).toLowerCase()));
  }
  if (used.size === 0) return {};
  const clashes = (c: string) => [...used].some(u => looksAlike(u, c));
  const styles: LineStyles = {};
  lineTemplates(def, params).forEach((l, i) => {
    const own = l.color.toLowerCase();
    if (!clashes(own)) {
      used.add(own);
      return;
    }
    // Rather a colour unlike every one in use; failing that, one merely not in use; failing that, the default.
    const free = DISTINCT_COLORS.find(c => !clashes(c)) ?? DISTINCT_COLORS.find(c => !used.has(c));
    if (!free) return;
    used.add(free);
    styles[String(i)] = { color: free };
  });
  return styles;
}

/** Whether two colours read as the same on the chart: closer than 64 in RGB space (#ff6d00 and #ff9800 are 43 apart). */
export function looksAlike(a: string, b: string): boolean {
  const rgb = (h: string) => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
  const [p, q] = [rgb(a), rgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 64;
}

/**
 * The saved instances with RSI added once, first so its pane sits right under the volume, where the fixed RSI pane used
 * to be. A list that already holds an RSI is left as it is, so a lost `migrated` flag never adds a second one.
 */
export function migrateRsi(list: IndicatorInstance[], migrated: boolean, uid: string): IndicatorInstance[] {
  if (migrated || list.some(i => i.id === 'rsi')) return list;
  return [{ uid, id: 'rsi', params: defaultParams(indicatorDef('rsi')!), hidden: false, styles: {} }, ...list];
}

/**
 * The RSI the divergence lines are drawn on: the first shown one on closes over the engine's period, whose values are the
 * ones the divergences were found on. Null when there is none: then only their price side is drawn.
 */
export function divergenceRsiUid(list: readonly IndicatorInstance[], rsiPeriod: number): string | null {
  return list.find(i => i.id === 'rsi' && !i.hidden && i.params.length === rsiPeriod && i.params.source === 'close')?.uid ?? null;
}

/** The settings an open settings dialog is showing on the chart, before OK keeps them. */
export type IndicatorPreview = { uid: string; params: ParamValues; styles: LineStyles };

/** `list` with the previewed instance's params and styles swapped in; the list itself when there is no preview. */
export function withPreview(list: IndicatorInstance[], p: IndicatorPreview | null): IndicatorInstance[] {
  if (p === null) return list;
  return list.map(i => (i.uid === p.uid ? { ...i, params: p.params, styles: p.styles } : i));
}

/**
 * The migrated RSI (`uid`) set to the engine's RSI period, which the old fixed pane drew and the divergences use, while it
 * still has the default length: a user who has edited it keeps their length, and a period outside the Length input's
 * range is not taken. The list itself when nothing changes.
 */
export function adoptEnginePeriod(list: IndicatorInstance[], uid: string, rsiPeriod: number): IndicatorInstance[] {
  const def = indicatorDef('rsi')!;
  const i = list.findIndex(x => x.uid === uid);
  const spec = def.params.find(p => p.key === 'length') as NumberParam;
  if (i < 0 || list[i].params.length !== spec.default || rsiPeriod === spec.default || parseParam(spec, String(rsiPeriod)) === null) return list;
  return list.map((x, j) => (j === i ? { ...x, params: { ...x.params, length: rsiPeriod } } : x));
}
