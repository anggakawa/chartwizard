// How each screener metric is labelled, grouped, formatted and typed into a filter, per market: the relative metrics are
// against that market's benchmark, money is in its own unit, and crypto has no company data, counts calendar days and trades in
// dollars. Pure.
import type { AddonScreenerMetricContribution } from '../../shared/addon-sdk';
import type { Market } from '../../shared/markets';
import { METRIC_KEYS, type BuiltinMetricKey, type CommunityMetricKey, type MetricKey } from '../../shared/screener';
import { fmtMoney, fmtPrice, fmtRatio, fmtVolume, moneyScale, moneyUnit } from '../format';

/**
 * `pct` is a signed change (coloured up or down), `pctPlain` a level such as a yield, `money` the market's money (rupiah or
 * dollars, filters typed in its `moneyUnit`), `shares` a share count, `ratio` a multiple, `num` a plain number, `int` a whole number.
 */
export type MetricFormat = 'price' | 'pct' | 'pctPlain' | 'money' | 'shares' | 'ratio' | 'num' | 'int';

/** What each market's relative metrics compare against, as labels name it. */
export type BenchmarkName = 'IHSG' | 'S&P 500' | 'BTC';
const BENCHMARK_NAME: Readonly<Record<Market, BenchmarkName>> = { IDX: 'IHSG', US: 'S&P 500', CC: 'BTC' };
/** The benchmark's name in the relative metrics' labels: `IHSG`, `S&P 500`, `BTC`. */
export const benchmarkName = (market: Market): BenchmarkName => BENCHMARK_NAME[market];
/** Whose return a relative metric subtracts: "the IHSG’s", "BTC’s". */
const BENCHMARK_OWNER: Readonly<Record<Market, string>> = { IDX: 'the IHSG’s', US: 'the S&P 500’s', CC: 'BTC’s' };

export type MetricGroup = 'Price & returns' | `Relative to ${BenchmarkName}` | 'Trend' | 'Moving averages' | 'Volume & liquidity' | 'Fundamentals' | 'Foreign flow' | 'Brokers' | 'Community';

export type MetricMeta = { label: string; group: MetricGroup; format: MetricFormat; help: string; fundamental?: boolean; flow?: boolean; brokers?: boolean };

type WindowDays = Readonly<Record<'d1' | 'w1' | 'm1' | 'm3' | 'm6' | 'y1', string>>;
const TRADING_DAYS: WindowDays = { d1: 'the last trading day', w1: '5 trading days', m1: '21 trading days', m3: '63 trading days', m6: '126 trading days', y1: '252 trading days' };
/** How each return window is explained: trading days for the stock markets, calendar days for crypto, which trades every day. */
const WINDOW_DAYS: Readonly<Record<Market, WindowDays>> = {
  IDX: TRADING_DAYS, US: TRADING_DAYS, CC: { d1: 'the last day', w1: '7 days', m1: '30 days', m3: '91 days', m6: '182 days', y1: '365 days' },
};

/** Crypto volume is in dollars (EODHD quotes it so), a stock's in shares. */
function volumeMeta(market: Market): Pick<Record<BuiltinMetricKey, MetricMeta>, 'volume' | 'volMa5' | 'volMa20' | 'volMa50'> {
  const v = (label: string, help: string, dollarHelp: string): MetricMeta => (market === 'CC'
    ? { label, group: 'Volume & liquidity', format: 'money', help: dollarHelp }
    : { label, group: 'Volume & liquidity', format: 'shares', help });
  return {
    volume: v('Volume', 'Shares traded on the latest day', 'Dollar volume traded on the latest day'),
    volMa5: v('Volume MA5', 'Average shares traded over 5 days', 'Average dollar volume over 5 days'),
    volMa20: v('Volume MA20', 'Average shares traded over 20 days', 'Average dollar volume over 20 days'),
    volMa50: v('Volume MA50', 'Average shares traded over 50 days', 'Average dollar volume over 50 days'),
  };
}

function buildMeta(market: Market): Record<BuiltinMetricKey, MetricMeta> {
  const bench = benchmarkName(market);
  const days = WINDOW_DAYS[market];
  const relative: MetricGroup = `Relative to ${bench}`;
  const rs = (span: string, period: string): MetricMeta =>
    ({ label: `vs ${bench} ${span}`, group: relative, format: 'pct', help: `${period} return minus ${BENCHMARK_OWNER[market]}, in percentage points` });
  return {
    price: { label: 'Price', group: 'Price & returns', format: 'price', help: 'Last close, as quoted' },
    change1d: { label: 'Change 1D', group: 'Price & returns', format: 'pct', help: `Return over ${days.d1}` },
    change1w: { label: 'Change 1W', group: 'Price & returns', format: 'pct', help: `Return over ${days.w1}` },
    change1m: { label: 'Change 1M', group: 'Price & returns', format: 'pct', help: `Return over ${days.m1}` },
    change3m: { label: 'Change 3M', group: 'Price & returns', format: 'pct', help: `Return over ${days.m3}` },
    change6m: { label: 'Change 6M', group: 'Price & returns', format: 'pct', help: `Return over ${days.m6}` },
    change1y: { label: 'Change 1Y', group: 'Price & returns', format: 'pct', help: `Return over ${days.y1}` },
    changeYtd: { label: 'Change YTD', group: 'Price & returns', format: 'pct', help: 'Return since the last close of last year' },
    rs1m: rs('1M', '1-month'),
    rs3m: rs('3M', '3-month'),
    rs6m: rs('6M', '6-month'),
    rs1y: rs('1Y', '1-year'),
    vsMa20: { label: 'vs MA20', group: 'Trend', format: 'pct', help: 'Close above (+) or below (−) its 20-day average' },
    vsMa50: { label: 'vs MA50', group: 'Trend', format: 'pct', help: 'Close above (+) or below (−) its 50-day average' },
    vsMa200: { label: 'vs MA200', group: 'Trend', format: 'pct', help: 'Close above (+) or below (−) its 200-day average' },
    rsi14: { label: 'RSI 14', group: 'Trend', format: 'num', help: 'Wilder RSI over 14 days' },
    fromHigh52w: { label: 'From 52W high', group: 'Trend', format: 'pct', help: 'How far below its 52-week high (0 is at the high)' },
    fromLow52w: { label: 'From 52W low', group: 'Trend', format: 'pct', help: 'How far above its 52-week low' },
    trendPct60: { label: 'Trend channel 60D', group: 'Trend', format: 'pct', help: 'Linear-regression trend channel move over the last 60 trading days (positive: uptrend, negative: downtrend)' },
    trendR2: { label: 'Trend channel R²', group: 'Trend', format: 'num', help: 'How cleanly closes follow the 60-day linear-regression channel (0 = choppy, 1 = straight trend)' },
    sma5: { label: 'SMA 5', group: 'Moving averages', format: 'price', help: 'Simple average of the last 5 closes, as a price' },
    sma10: { label: 'SMA 10', group: 'Moving averages', format: 'price', help: 'Simple average of the last 10 closes, as a price' },
    sma20: { label: 'SMA 20', group: 'Moving averages', format: 'price', help: 'Simple average of the last 20 closes, as a price' },
    sma50: { label: 'SMA 50', group: 'Moving averages', format: 'price', help: 'Simple average of the last 50 closes, as a price' },
    sma100: { label: 'SMA 100', group: 'Moving averages', format: 'price', help: 'Simple average of the last 100 closes, as a price' },
    sma200: { label: 'SMA 200', group: 'Moving averages', format: 'price', help: 'Simple average of the last 200 closes, as a price' },
    ...volumeMeta(market),
    avgValue20: { label: 'Avg value 20D', group: 'Volume & liquidity', format: 'money', help: 'Average daily traded value over 20 days' },
    volRatio20: { label: 'Vol vs 20D', group: 'Volume & liquidity', format: 'ratio', help: 'Latest volume over the 20 days before it' },
    marketCap: { label: 'Market cap', group: 'Fundamentals', format: 'money', help: 'Market capitalisation, from the data provider', fundamental: true },
    eps: { label: 'EPS (TTM)', group: 'Fundamentals', format: 'num', help: 'Earnings per share, trailing 12 months, from the data provider', fundamental: true },
    pe: { label: 'P/E', group: 'Fundamentals', format: 'num', help: 'Price over trailing EPS; empty for a loss', fundamental: true },
    earningsYield: { label: 'Earnings yield', group: 'Fundamentals', format: 'pctPlain', help: 'Trailing EPS over price', fundamental: true },
    dividendYield: { label: 'Dividend yield', group: 'Fundamentals', format: 'pctPlain', help: 'Dividend yield, from the data provider', fundamental: true },
    // Foreign flow is IDX data, in rupiah; the US and crypto markets do not offer these metrics (`metricKeysFor`).
    foreignNet1d: { label: 'Net foreign 1D', group: 'Foreign flow', format: 'money', help: 'Estimated rupiah foreign investors net bought (+) or sold (−) on the latest trading day', flow: true },
    foreignNet5d: { label: 'Net foreign 5D', group: 'Foreign flow', format: 'money', help: 'Estimated net foreign rupiah over 5 trading days', flow: true },
    foreignNet20d: { label: 'Net foreign 20D', group: 'Foreign flow', format: 'money', help: 'Estimated net foreign rupiah over 20 trading days', flow: true },
    foreignStreak: { label: 'Foreign streak', group: 'Foreign flow', format: 'int', help: 'Days in a row of net foreign buying (+) or selling (−)', flow: true },
    // Broker metrics are IDX data from Arthara's broker summary; the US and crypto markets do not offer them either.
    brokerAccum5d: {
      label: 'Broker accumulation 5D', group: 'Brokers', format: 'pct', brokers: true,
      help: 'The three biggest net buyers minus the three biggest net sellers, as a share of the value traded over 5 trading days. Above zero: buying is more concentrated than selling',
    },
    brokerAccum20d: { label: 'Broker accumulation 20D', group: 'Brokers', format: 'pct', help: 'The same over 20 trading days', brokers: true },
    foreignDeskNet5d: {
      label: 'Foreign desks net 5D', group: 'Brokers', format: 'money', brokers: true,
      help: 'Rupiah the brokers\' foreign client desks net bought (+) or sold (−) over 5 trading days',
    },
    foreignDeskNet20d: { label: 'Foreign desks net 20D', group: 'Brokers', format: 'money', help: 'The same over 20 trading days', brokers: true },
  };
}

export type MarketMetricMeta = Readonly<Record<BuiltinMetricKey, MetricMeta> & Partial<Record<CommunityMetricKey, MetricMeta>>>;

const BASE_META_BY_MARKET: Readonly<Record<Market, Readonly<Record<BuiltinMetricKey, MetricMeta>>>> = {
  IDX: buildMeta('IDX'), US: buildMeta('US'), CC: buildMeta('CC'),
};

const ADDON_FORMAT_MAP: Record<AddonScreenerMetricContribution['format'], MetricFormat> = {
  number: 'num',
  percent: 'pct',
  price: 'price',
  rp: 'money',
  ratio: 'ratio',
};

let communityMetricKeys: CommunityMetricKey[] = [];
let communityMetaMap: Partial<Record<CommunityMetricKey, MetricMeta>> = {};
let metricsVersion = 0;
const metricListeners = new Set<() => void>();
let metaCache: Record<Market, MarketMetricMeta> | null = null;
let keysCache: Record<Market, readonly MetricKey[]> | null = null;
let optionsCache: Record<Market, readonly MetricOption[]> | null = null;

export function subscribeScreenerMetrics(fn: () => void): () => void {
  metricListeners.add(fn);
  return () => { metricListeners.delete(fn); };
}

export const screenerMetricsVersion = (): number => metricsVersion;

/** Registers custom screener metrics contributed by active community add-ons. */
export function setAddonScreenerMetrics(items: readonly (AddonScreenerMetricContribution & { readonly addonId: string })[]): void {
  const keys: CommunityMetricKey[] = [];
  const map: Partial<Record<CommunityMetricKey, MetricMeta>> = {};
  for (const item of items) {
    const fullKey = `${item.addonId}:${item.key}` as CommunityMetricKey;
    if (map[fullKey]) continue;
    keys.push(fullKey);
    map[fullKey] = {
      label: item.label,
      group: 'Community',
      format: ADDON_FORMAT_MAP[item.format] ?? 'num',
      help: item.description || `Custom metric from ${item.addonId}`,
    };
  }
  communityMetricKeys = keys;
  communityMetaMap = map;
  metaCache = null;
  keysCache = null;
  optionsCache = null;
  metricsVersion += 1;
  for (const fn of metricListeners) fn();
}

/** The IDX built-in labels; the group kind and `fundamental` and `flow` flags of a metric are the same in every market (crypto volume's format is not). */
export const METRIC_META: Readonly<Record<BuiltinMetricKey, MetricMeta>> = BASE_META_BY_MARKET.IDX;

/** Foreign flow and broker metrics are IDX data, so only IDX stocks have them. */
const NO_FLOW_KEYS = METRIC_KEYS.filter(k => METRIC_META[k].flow !== true && METRIC_META[k].brokers !== true);
/** Crypto pairs have no company data (market cap, EPS, P/E, yields); IDX stocks have every metric, US stocks all but foreign flow and brokers. */
const BASE_KEYS_BY_MARKET: Readonly<Record<Market, readonly BuiltinMetricKey[]>> = {
  IDX: METRIC_KEYS, US: NO_FLOW_KEYS, CC: NO_FLOW_KEYS.filter(k => METRIC_META[k].fundamental !== true),
};

export type MetricOption = { group: MetricGroup; keys: MetricKey[] };

function buildOptions(market: Market): MetricOption[] {
  const meta = metricMeta(market);
  const keys = metricKeysFor(market);
  return metricGroups(market).map(g => ({ group: g, keys: keys.filter(k => meta[k]?.group === g) }));
}

function rebuildCaches(): void {
  metaCache = {
    IDX: communityMetricKeys.length === 0 ? BASE_META_BY_MARKET.IDX : { ...BASE_META_BY_MARKET.IDX, ...communityMetaMap },
    US: communityMetricKeys.length === 0 ? BASE_META_BY_MARKET.US : { ...BASE_META_BY_MARKET.US, ...communityMetaMap },
    CC: communityMetricKeys.length === 0 ? BASE_META_BY_MARKET.CC : { ...BASE_META_BY_MARKET.CC, ...communityMetaMap },
  };
  keysCache = {
    IDX: communityMetricKeys.length === 0 ? BASE_KEYS_BY_MARKET.IDX : [...BASE_KEYS_BY_MARKET.IDX, ...communityMetricKeys],
    US: communityMetricKeys.length === 0 ? BASE_KEYS_BY_MARKET.US : [...BASE_KEYS_BY_MARKET.US, ...communityMetricKeys],
    CC: communityMetricKeys.length === 0 ? BASE_KEYS_BY_MARKET.CC : [...BASE_KEYS_BY_MARKET.CC, ...communityMetricKeys],
  };
  optionsCache = {
    IDX: buildOptions('IDX'),
    US: buildOptions('US'),
    CC: buildOptions('CC'),
  };
}

/** Every metric's label, group, format and help in `market` (built-in plus active community metrics). */
export function metricMeta(market: Market): MarketMetricMeta {
  if (metaCache === null) rebuildCaches();
  return metaCache![market];
}

/** The metrics a market's rows can have, in the metric picker's order. */
export function metricKeysFor(market: Market): readonly MetricKey[] {
  if (keysCache === null) rebuildCaches();
  return keysCache![market];
}

/** The metric picker's groups in `market`, in order; only those with a metric the market has. */
export function metricGroups(market: Market): MetricGroup[] {
  const meta = metricMeta(market);
  return [...new Set(metricKeysFor(market).map(k => meta[k]?.group).filter((g): g is MetricGroup => g !== undefined))];
}

/** The IDX built-in groups. */
export const METRIC_GROUPS: readonly MetricGroup[] = metricGroups('IDX');

/** The metric pickers' groups in `market`, each with the metrics the market has in it, in order. */
export function metricOptions(market: Market): readonly MetricOption[] {
  if (optionsCache === null) rebuildCaches();
  return optionsCache![market];
}

const INT_FMT = new Intl.NumberFormat('en-US');
const NUM_FMT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The number as the table shows it, money in `market`'s; null is a dash. */
export function fmtMetric(key: MetricKey, v: number | null | undefined, market: Market = 'IDX'): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  switch (metricMeta(market)[key]?.format ?? 'num') {
    case 'price': return fmtPrice(v);
    case 'pct': return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;
    case 'pctPlain': return `${v.toFixed(2)}%`;
    case 'money': return fmtMoney(v, market);
    case 'shares': return fmtVolume(v);
    case 'ratio': return fmtRatio(v);
    case 'int': return `${v < 0 ? '−' : ''}${INT_FMT.format(Math.abs(Math.round(v)))}`;
    case 'num': return NUM_FMT.format(v);
  }
}

const isMoney = (key: MetricKey, market: Market): boolean => metricMeta(market)[key]?.format === 'money';

/** The unit next to a filter's value box; money is typed in `market`'s unit (`Rp bn`, `$ M`). */
export function filterUnit(key: MetricKey, market: Market = 'IDX'): string {
  switch (metricMeta(market)[key]?.format ?? 'num') {
    case 'pct': case 'pctPlain': return '%';
    case 'money': return moneyUnit(market);
    case 'ratio': return '×';
    case 'shares': return 'shares';
    default: return '';
  }
}

/** A stored filter value as the user types it (money in `market`'s unit: billions of rupiah, millions of dollars). */
export const toInput = (key: MetricKey, value: number, market: Market = 'IDX'): string =>
  String(isMoney(key, market) ? value / moneyScale(market) : value);

/** What the user typed as a stored filter value, or null when it is not a number. */
export function fromInput(key: MetricKey, text: string, market: Market = 'IDX'): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return isMoney(key, market) ? Math.round(n * moneyScale(market)) : n;
}
