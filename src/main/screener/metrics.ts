// The screener's per-stock metrics, from the stock's recent daily bars, the index's, and its company snapshot. Pure.
// Returns and moving averages use adjusted prices, so a split or dividend never reads as a move; the price, the traded value
// and P/E use the raw close, as the exchange quotes it; a crypto pair's volume is in dollars, so it is its traded value.
// Percentages are in percent (12.5 is 12.5%).
import { rsi, sma } from '../../engine';
import type { Market } from '../../shared/markets';
import { HISTORY_LEN, type CompanySnapshot, type History, type Metrics } from '../../shared/screener';
import { channelSummaryFromCloses } from '../../shared/trend';
import { NO_FLOW, type FlowMetrics } from './flow-metrics';

/** One stored daily bar, oldest first in a series. */
export type DayRow = { date: number; high: number; low: number; close: number; adjClose: number; volume: number };
/** The index's dates and adjusted closes, oldest first, ending on the latest trading date. */
export type IndexSeries = { dates: number[]; closes: number[] };

/** The bars in each lookback, counted on the benchmark calendar. */
export type Lookback = { readonly d1: number; readonly w1: number; readonly m1: number; readonly m3: number; readonly m6: number; readonly y1: number };
/** Trading days in each lookback, for the stock markets. */
export const LOOKBACK = { d1: 1, w1: 5, m1: 21, m3: 63, m6: 126, y1: 252 } as const satisfies Lookback;
/** Crypto trades every day, so its lookbacks are calendar days. */
export const CRYPTO_LOOKBACK = { d1: 1, w1: 7, m1: 30, m3: 91, m6: 182, y1: 365 } as const satisfies Lookback;
/** How many bars a stock needs read: a year of lookback plus slack for 52-week extremes and the RSI warm-up. */
export const BARS_NEEDED = 270;
/** The same for a crypto pair, whose year is 365 bars. */
export const CRYPTO_BARS_NEEDED = 385;

/**
 * How one market's bars are read: its lookbacks, how many bars cover them, and whether a bar's volume is already its traded
 * value (crypto volume is in dollars; a stock's is shares, so its traded value is close times volume).
 */
export type MetricsBasis = { lookback: Lookback; barsNeeded: number; volumeIsValue: boolean };
const STOCK_BASIS: MetricsBasis = { lookback: LOOKBACK, barsNeeded: BARS_NEEDED, volumeIsValue: false };
const CRYPTO_BASIS: MetricsBasis = { lookback: CRYPTO_LOOKBACK, barsNeeded: CRYPTO_BARS_NEEDED, volumeIsValue: true };
/** The basis of `market`: crypto counts calendar days and dollar volume, IDX and US trading days and shares. */
export const metricsBasis = (market: Market): MetricsBasis => (market === 'CC' ? CRYPTO_BASIS : STOCK_BASIS);
const AVG_BARS = 20;

const pct = (now: number, then: number): number | null => (then > 0 && now > 0 ? (now / then - 1) * 100 : null);
const factor = (r: DayRow): number => (r.close > 0 ? r.adjClose / r.close : 1);

/** The adjusted close of the last bar dated on or before `date`, or null when the series starts after it. */
function adjCloseOnOrBefore(s: readonly DayRow[], date: number): number | null {
  for (let i = s.length - 1; i >= 0; i--) if (s[i].date <= date) return s[i].adjClose;
  return null;
}

/** Simple average of the last `n` values, or null with fewer. */
function lastAvg(a: readonly number[], n: number): number | null {
  if (a.length < n) return null;
  let sum = 0;
  for (let i = a.length - n; i < a.length; i++) sum += a[i];
  return sum / n;
}

/**
 * What turns an adjusted close into today's quoted price: adjusted closes are back-adjusted, so scaling by the latest bar's
 * close over adjusted close puts a moving average on the same footing as the raw close. Null without a positive close.
 */
const quoteScale = (last: DayRow): number | null => (last.close > 0 && last.adjClose > 0 ? last.close / last.adjClose : null);

/** The length of each SMA level. */
const SMA_LENGTHS = { sma5: 5, sma10: 10, sma20: 20, sma50: 50, sma100: 100, sma200: 200 } as const;
const VOL_MA_LENGTHS = { volMa5: 5, volMa20: 20, volMa50: 50 } as const;

/** The first of January of `ymd`'s year. */
const yearStart = (ymd: number): number => Math.floor(ymd / 10000) * 10000 + 101;

/**
 * Every metric of one stock. `s` is the stock's bars oldest first (at least one), `index` the index series ending on the
 * latest trading date, `snap` the company's snapshot row if EODHD has one, and `basis` its market's (IDX's by default). A metric
 * the data cannot support is null.
 */
export function computeMetrics(
  s: readonly DayRow[], index: IndexSeries, snap: CompanySnapshot | undefined, basis: MetricsBasis = STOCK_BASIS, flow: FlowMetrics = NO_FLOW,
): Metrics {
  const { lookback } = basis;
  const last = s[s.length - 1];
  const latest = index.dates[index.dates.length - 1] ?? last.date;
  const closes = s.map(r => r.adjClose);
  const now = last.adjClose;
  const price = last.close > 0 ? last.close : null;

  /** The stock's return over the last `n` index dates, and its excess over the index's. */
  const change = (n: number): number | null => {
    const at = index.dates.length - 1 - n;
    if (at < 0) return null;
    const then = adjCloseOnOrBefore(s, index.dates[at]);
    return then === null ? null : pct(now, then);
  };
  const indexChange = (n: number): number | null => {
    const at = index.closes.length - 1 - n;
    return at < 0 ? null : pct(index.closes[index.closes.length - 1], index.closes[at]);
  };
  const relative = (n: number): number | null => {
    const a = change(n), b = indexChange(n);
    return a === null || b === null ? null : a - b;
  };

  const ytdRef = (() => {
    const start = yearStart(latest);
    for (let i = index.dates.length - 1; i >= 0; i--) if (index.dates[i] < start) return adjCloseOnOrBefore(s, index.dates[i]);
    return null;
  })();

  const vsMa = (n: number): number | null => {
    const ma = lastAvg(closes, n);
    return ma === null ? null : pct(now, ma);
  };
  const scale = quoteScale(last);
  const smaLevel = (n: number): number | null => {
    const ma = lastAvg(closes, n);
    return ma === null || scale === null ? null : ma * scale;
  };
  const volumes = s.map(r => r.volume);

  const rsiNow = closes.length > 14 ? rsi(closes, 14).at(-1) ?? Number.NaN : Number.NaN;
  const trendChannel = channelSummaryFromCloses(closes);

  // 52 weeks on the calendar: bars after the same date a year before the latest.
  const yearAgo = latest - 10000;
  let high = -Infinity, low = Infinity;
  for (const r of s) {
    if (r.date <= yearAgo) continue;
    const f = factor(r);
    high = Math.max(high, r.high * f);
    low = Math.min(low, r.low * f);
  }

  const tradedToday = last.date === latest;
  const recent = s.slice(-AVG_BARS);
  const volMa20 = recent.length === AVG_BARS ? recent.reduce((sum, r) => sum + r.volume, 0) / AVG_BARS : null;
  const avgValue20 = recent.length > 0 ? recent.reduce((sum, r) => sum + (basis.volumeIsValue ? r.volume : r.close * r.volume), 0) / recent.length : null;
  const before = s.slice(-AVG_BARS - 1, -1);
  const beforeAvg = before.length === AVG_BARS ? before.reduce((sum, r) => sum + r.volume, 0) / AVG_BARS : 0;

  const eps = snap?.eps ?? null;
  return {
    price,
    change1d: change(lookback.d1),
    change1w: change(lookback.w1),
    change1m: change(lookback.m1),
    change3m: change(lookback.m3),
    change6m: change(lookback.m6),
    change1y: change(lookback.y1),
    changeYtd: ytdRef === null ? null : pct(now, ytdRef),
    rs1m: relative(lookback.m1),
    rs3m: relative(lookback.m3),
    rs6m: relative(lookback.m6),
    rs1y: relative(lookback.y1),
    vsMa20: vsMa(20),
    vsMa50: vsMa(50),
    vsMa200: vsMa(200),
    rsi14: Number.isFinite(rsiNow) ? rsiNow : null,
    fromHigh52w: Number.isFinite(high) ? pct(now, high) : null,
    fromLow52w: Number.isFinite(low) ? pct(now, low) : null,
    trendPct60: trendChannel ? trendChannel.pct : null,
    trendR2: trendChannel ? trendChannel.r2 : null,
    sma5: smaLevel(5),
    sma10: smaLevel(10),
    sma20: smaLevel(20),
    sma50: smaLevel(50),
    sma100: smaLevel(100),
    sma200: smaLevel(200),
    volume: tradedToday ? last.volume : 0,
    volMa5: lastAvg(volumes, 5),
    volMa20,
    volMa50: lastAvg(volumes, 50),
    avgValue20,
    volRatio20: tradedToday && beforeAvg > 0 ? last.volume / beforeAvg : null,
    marketCap: snap?.marketCap ?? null,
    eps,
    pe: eps !== null && eps > 0 && price !== null ? price / eps : null,
    earningsYield: eps !== null && price !== null ? (eps / price) * 100 : null,
    dividendYield: snap?.dividendYield == null ? null : snap.dividendYield * 100,
    ...flow,
    // Filled in by the main process from Arthara's broker summary; the worker does not open that database.
    brokerAccum5d: null,
    brokerAccum20d: null,
    foreignDeskNet5d: null,
    foreignDeskNet20d: null,
  };
}

/** Computes both `Metrics` and `History` in one pass, reusing `closes`, `volumes`, and Wilder RSI-14 instead of computing them twice. */
export function computeMetricsAndHistory(
  s: readonly DayRow[], index: IndexSeries, snap: CompanySnapshot | undefined, basis: MetricsBasis = STOCK_BASIS, flow: FlowMetrics = NO_FLOW,
): { metrics: Metrics; history: History } {
  const { lookback } = basis;
  const last = s[s.length - 1];
  const latest = index.dates[index.dates.length - 1] ?? last.date;
  const n = s.length;
  const closes = new Array<number>(n);
  const volumes = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    closes[i] = s[i].adjClose;
    volumes[i] = s[i].volume;
  }
  const now = last.adjClose;
  const price = last.close > 0 ? last.close : null;

  const change = (k: number): number | null => {
    const at = index.dates.length - 1 - k;
    if (at < 0) return null;
    const then = adjCloseOnOrBefore(s, index.dates[at]);
    return then === null ? null : pct(now, then);
  };
  const indexChange = (k: number): number | null => {
    const at = index.closes.length - 1 - k;
    return at < 0 ? null : pct(index.closes[index.closes.length - 1], index.closes[at]);
  };
  const relative = (k: number): number | null => {
    const a = change(k), b = indexChange(k);
    return a === null || b === null ? null : a - b;
  };

  const ytdRef = (() => {
    const start = yearStart(latest);
    for (let i = index.dates.length - 1; i >= 0; i--) if (index.dates[i] < start) return adjCloseOnOrBefore(s, index.dates[i]);
    return null;
  })();

  const scale = quoteScale(last);
  const rsiSeries = n > 14 ? rsi(closes, 14) : [];
  const rsiNow = rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1] : Number.NaN;
  const trendChannel = channelSummaryFromCloses(closes);

  const yearAgo = latest - 10000;
  let high = -Infinity, low = Infinity;
  for (let i = 0; i < n; i++) {
    const r = s[i];
    if (r.date <= yearAgo) continue;
    const f = factor(r);
    const h = r.high * f, l = r.low * f;
    if (h > high) high = h;
    if (l < low) low = l;
  }

  const tradedToday = last.date === latest;
  const recentStart = Math.max(0, n - AVG_BARS);
  const recentCount = n - recentStart;
  let recentVolSum = 0, recentValSum = 0;
  for (let i = recentStart; i < n; i++) {
    const r = s[i];
    recentVolSum += r.volume;
    recentValSum += basis.volumeIsValue ? r.volume : r.close * r.volume;
  }
  const volMa20 = recentCount === AVG_BARS ? recentVolSum / AVG_BARS : null;
  const avgValue20 = recentCount > 0 ? recentValSum / recentCount : null;
  let beforeAvg = 0;
  if (n > AVG_BARS) {
    let beforeSum = 0;
    for (let i = n - AVG_BARS - 1; i < n - 1; i++) beforeSum += s[i].volume;
    beforeAvg = beforeSum / AVG_BARS;
  }

  // Compute only the last HISTORY_LEN values of each SMA in O(len + HISTORY_LEN) using a sliding sum.
  const smaTail = (a: readonly number[], period: number, mult: number | null): { last: number | null; tail: (number | null)[] } => {
    const out = new Array<number | null>(HISTORY_LEN).fill(null);
    if (n < period) return { last: null, tail: out };
    const startIdx = Math.max(period - 1, n - HISTORY_LEN);
    let sum = 0;
    for (let i = startIdx - period + 1; i <= startIdx; i++) sum += a[i];
    let lastRaw = sum / period;
    const offset = HISTORY_LEN - n;
    if (mult !== null && Number.isFinite(lastRaw)) out[startIdx + offset] = lastRaw * mult;
    for (let i = startIdx + 1; i < n; i++) {
      sum += a[i] - a[i - period];
      lastRaw = sum / period;
      if (mult !== null && Number.isFinite(lastRaw)) out[i + offset] = lastRaw * mult;
    }
    return { last: lastRaw, tail: out };
  };

  const rawTail = (a: readonly number[], mult: number | null): (number | null)[] => {
    const out = new Array<number | null>(HISTORY_LEN).fill(null);
    const take = Math.min(a.length, HISTORY_LEN);
    const dstStart = HISTORY_LEN - take;
    const srcStart = a.length - take;
    for (let i = 0; i < take; i++) {
      const v = a[srcStart + i];
      if (Number.isFinite(v) && mult !== null) out[dstStart + i] = v * mult;
    }
    return out;
  };

  const s5 = smaTail(closes, 5, scale);
  const s10 = smaTail(closes, 10, scale);
  const s20 = smaTail(closes, 20, scale);
  const s50 = smaTail(closes, 50, scale);
  const s100 = smaTail(closes, 100, scale);
  const s200 = smaTail(closes, 200, scale);
  const v5 = smaTail(volumes, 5, 1);
  const v20 = smaTail(volumes, 20, 1);
  const v50 = smaTail(volumes, 50, 1);

  const eps = snap?.eps ?? null;
  const metrics: Metrics = {
    price,
    change1d: change(lookback.d1),
    change1w: change(lookback.w1),
    change1m: change(lookback.m1),
    change3m: change(lookback.m3),
    change6m: change(lookback.m6),
    change1y: change(lookback.y1),
    changeYtd: ytdRef === null ? null : pct(now, ytdRef),
    rs1m: relative(lookback.m1),
    rs3m: relative(lookback.m3),
    rs6m: relative(lookback.m6),
    rs1y: relative(lookback.y1),
    vsMa20: s20.last === null ? null : pct(now, s20.last),
    vsMa50: s50.last === null ? null : pct(now, s50.last),
    vsMa200: s200.last === null ? null : pct(now, s200.last),
    rsi14: Number.isFinite(rsiNow) ? rsiNow : null,
    fromHigh52w: Number.isFinite(high) ? pct(now, high) : null,
    fromLow52w: Number.isFinite(low) ? pct(now, low) : null,
    trendPct60: trendChannel ? trendChannel.pct : null,
    trendR2: trendChannel ? trendChannel.r2 : null,
    sma5: s5.last === null || scale === null ? null : s5.last * scale,
    sma10: s10.last === null || scale === null ? null : s10.last * scale,
    sma20: s20.last === null || scale === null ? null : s20.last * scale,
    sma50: s50.last === null || scale === null ? null : s50.last * scale,
    sma100: s100.last === null || scale === null ? null : s100.last * scale,
    sma200: s200.last === null || scale === null ? null : s200.last * scale,
    volume: tradedToday ? last.volume : 0,
    volMa5: v5.last,
    volMa20,
    volMa50: v50.last,
    avgValue20,
    volRatio20: tradedToday && beforeAvg > 0 ? last.volume / beforeAvg : null,
    marketCap: snap?.marketCap ?? null,
    eps,
    pe: eps !== null && eps > 0 && price !== null ? price / eps : null,
    earningsYield: eps !== null && price !== null ? (eps / price) * 100 : null,
    dividendYield: snap?.dividendYield == null ? null : snap.dividendYield * 100,
    ...flow,
    brokerAccum5d: null,
    brokerAccum20d: null,
    foreignDeskNet5d: null,
    foreignDeskNet20d: null,
  };
  const history: History = {
    price: rawTail(closes, scale),
    sma5: s5.tail,
    sma10: s10.tail,
    sma20: s20.tail,
    sma50: s50.tail,
    sma100: s100.tail,
    sma200: s200.tail,
    volume: rawTail(volumes, 1),
    volMa5: v5.tail,
    volMa20: v20.tail,
    volMa50: v50.tail,
    rsi14: rawTail(rsiSeries, 1),
  };
  return { metrics, history };
}

/**
 * The last HISTORY_LEN bars of each crossable series, oldest first, for rules that ask whether one series crossed another.
 * Prices and SMA levels are adjusted closes scaled by the latest bar's factor, so a split inside the window is no jump.
 * Volume is each bar's raw volume. A bar too early for a value, or before the stock's first bar, holds null.
 */
export function computeHistory(s: readonly DayRow[]): History {
  const last = s[s.length - 1];
  const scale = last === undefined ? null : quoteScale(last);
  const closes = s.map(r => r.adjClose);
  const volumes = s.map(r => r.volume);
  const tail = (a: readonly number[], factor: number | null): (number | null)[] => {
    const out = a.slice(-HISTORY_LEN).map(v => (Number.isFinite(v) && factor !== null ? v * factor : null));
    return [...Array<null>(HISTORY_LEN - out.length).fill(null), ...out];
  };
  const smaTails = Object.fromEntries(Object.entries(SMA_LENGTHS).map(([k, n]) => [k, tail(sma(closes, n), scale)]));
  const volTails = Object.fromEntries(Object.entries(VOL_MA_LENGTHS).map(([k, n]) => [k, tail(sma(volumes, n), 1)]));
  return {
    price: tail(closes, scale),
    ...smaTails,
    volume: tail(volumes, 1),
    ...volTails,
    rsi14: tail(closes.length > 14 ? rsi(closes, 14) : [], 1),
  } as History;
}
