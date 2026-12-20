// The stock screener's shared vocabulary: the metrics every row carries, a screen (filters, sort and columns), and what the
// main process answers. Prices and technicals come from the local daily history; market cap, EPS and dividend yield from
// EODHD's screener snapshot, refreshed once a day after a sync.
import { isMarket, type Market } from './markets';

/** Every metric a screener row carries, in the order the metric picker lists them. */
export const METRIC_KEYS = [
  'price', 'change1d', 'change1w', 'change1m', 'change3m', 'change6m', 'change1y', 'changeYtd',
  'rs1m', 'rs3m', 'rs6m', 'rs1y',
  'vsMa20', 'vsMa50', 'vsMa200', 'rsi14', 'fromHigh52w', 'fromLow52w', 'trendPct60', 'trendR2',
  'sma5', 'sma10', 'sma20', 'sma50', 'sma100', 'sma200',
  'volume', 'volMa5', 'volMa20', 'volMa50', 'avgValue20', 'volRatio20',
  'marketCap', 'eps', 'pe', 'earningsYield', 'dividendYield',
  'foreignNet1d', 'foreignNet5d', 'foreignNet20d', 'foreignStreak',
  'brokerAccum5d', 'brokerAccum20d', 'foreignDeskNet5d', 'foreignDeskNet20d',
] as const;
export type BuiltinMetricKey = (typeof METRIC_KEYS)[number];
/** Community add-on screener metric key, namespaced as `<addonId>:<metricKey>`. */
export type CommunityMetricKey = `${string}:${string}`;
export type MetricKey = BuiltinMetricKey | CommunityMetricKey;
export type Metrics = Record<BuiltinMetricKey, number | null> & Partial<Record<CommunityMetricKey, number | null>>;

/** Metrics that keep a short daily history, so a rule can ask whether one crossed another. */
export const SERIES_KEYS = [
  'price', 'sma5', 'sma10', 'sma20', 'sma50', 'sma100', 'sma200', 'volume', 'volMa5', 'volMa20', 'volMa50', 'rsi14',
] as const satisfies readonly MetricKey[];
export type SeriesKey = (typeof SERIES_KEYS)[number];
export const isSeriesKey = (v: unknown): v is SeriesKey => typeof v === 'string' && (SERIES_KEYS as readonly string[]).includes(v);
/** Ten crossings' worth of bars: a cross on bar i compares bars i-1 and i. */
export const HISTORY_LEN = 11;
/** The last HISTORY_LEN daily values of each series key, oldest first; the last entry is the latest bar. */
export type History = Record<SeriesKey, (number | null)[]>;
export const emptyHistory = (): History => Object.fromEntries(SERIES_KEYS.map(k => [k, []])) as unknown as History;

export type ScreenerRow = { code: string; name: string; sector: string | null; industry: string | null; metrics: Metrics; history: History };

/** The company data EODHD's screener endpoint gives for one stock. `dividendYield` is a fraction (0.04 is 4%). */
export type CompanySnapshot = {
  code: string; name: string; sector: string | null; industry: string | null;
  marketCap: number | null; eps: number | null; dividendYield: number | null;
};

/** The last attempt to refresh the company snapshot: its WIB date, how many stocks it stored, and why it failed. */
export type SnapshotInfo = { date: number; count: number; error: string | null };

export type ScreenerPayload = {
  /** The latest trading date of the local history; null before the first sync. */
  latestDate: number | null;
  snapshot: SnapshotInfo | null;
  rows: ScreenerRow[];
  /**
   * Foreign flow: whether it is on (from either source), the newest downloaded day, how many of the last 20 trading days are not
   * downloaded, and whether Arthara's exact figures count. Null on the US and crypto markets: foreign flow is IDX data.
   */
  flow: { enabled: boolean; through: number | null; missing: number; arthara: boolean } | null;
  /** Broker metrics: whether they are collected, the newest date a stock's metrics have, and how many listed stocks have none fresh. Null on the US and crypto markets. */
  brokers: { enabled: boolean; through: number | null; stale: number } | null;
};

export const RULE_OPS = ['gt', 'gte', 'lt', 'lte', 'crossAbove', 'crossBelow'] as const;
export type RuleOp = (typeof RULE_OPS)[number];
export const CROSS_OPS = ['crossAbove', 'crossBelow'] as const satisfies readonly RuleOp[];
export const isCrossOp = (op: RuleOp): boolean => (CROSS_OPS as readonly RuleOp[]).includes(op);
/** How many of the latest bars a crossover may have happened in. */
export const MAX_CROSS_DAYS = 10;

/** Basic: `metric op value`. `days` (a cross op only, 1 when absent) is how many of the latest bars the cross may be in. */
export type ValueRule = { metric: MetricKey; op: RuleOp; value: number; days?: number };
/** Ratio vs Ratio: `metric op factor × other`. */
export type RatioRule = { metric: MetricKey; op: RuleOp; factor: number; other: MetricKey; days?: number };
export type ScreenFilter = ValueRule | RatioRule;
export const isRatioRule = (f: ScreenFilter): f is RatioRule => 'other' in f;
export type ScreenSort = { key: MetricKey | 'code'; dir: 'asc' | 'desc' };
/** A screen; a saved one remembers the market it was saved in (absent: IDX, as every screen saved before markets existed). */
export type Screen = { id: string; name: string; description: string; filters: ScreenFilter[]; sort: ScreenSort; columns: MetricKey[]; market?: Market };

/** The market a saved screen belongs to. */
export const screenMarket = (s: Pick<Screen, 'market'>): Market => s.market ?? 'IDX';

/** `s` saved in `market`: a US or crypto screen is tagged with it, an IDX one left untagged as screens always were. */
export function withMarket(s: Screen, market: Market): Screen {
  const { market: _, ...rest } = s;
  return market === 'IDX' ? rest : { ...rest, market };
}

const COMMUNITY_METRIC_RE = /^[a-z0-9][a-z0-9.-]{1,63}:[a-z0-9][a-z0-9._-]{0,63}$/i;

export const isCommunityMetricKey = (v: unknown): v is CommunityMetricKey =>
  typeof v === 'string' && COMMUNITY_METRIC_RE.test(v);

export const isMetricKey = (v: unknown): v is MetricKey =>
  typeof v === 'string' && ((METRIC_KEYS as readonly string[]).includes(v) || COMMUNITY_METRIC_RE.test(v));

const MAX_SCREENS = 100;
const MAX_FILTERS = 30;
const MAX_TEXT = 200;

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** `v` as a rule with only the keys of its shape, or null when malformed. A cross op needs metrics that keep a history. */
export function parseRule(v: unknown): ScreenFilter | null {
  if (typeof v !== 'object' || v === null) return null;
  const { metric, op, value, factor, other, days } = v as Record<string, unknown>;
  if (!isMetricKey(metric) || !(RULE_OPS as readonly unknown[]).includes(op)) return null;
  const ruleOp = op as RuleOp;
  const cross = isCrossOp(ruleOp);
  if (days !== undefined && (!cross || !Number.isInteger(days) || (days as number) < 1 || (days as number) > MAX_CROSS_DAYS)) return null;
  const withDays = days === undefined ? {} : { days: days as number };
  if (other === undefined && factor === undefined) {
    if (!isFiniteNumber(value) || (cross && !isSeriesKey(metric))) return null;
    return { metric, op: ruleOp, value, ...withDays };
  }
  if (value !== undefined || !isMetricKey(other) || !isFiniteNumber(factor)) return null;
  if (cross && (!isSeriesKey(metric) || !isSeriesKey(other))) return null;
  return { metric, op: ruleOp, factor, other, ...withDays };
}

/** `v` as a list of saved screens, or null when any part of it is malformed (the IPC boundary and the stored setting both check). */
export function parseScreens(v: unknown): Screen[] | null {
  if (!Array.isArray(v) || v.length > MAX_SCREENS) return null;
  const out: Screen[] = [];
  for (const s of v as unknown[]) {
    if (typeof s !== 'object' || s === null) return null;
    const { id, name, description, filters, sort, columns, market } = s as Record<string, unknown>;
    if (!isText(id, 64) || id === '' || !isText(name, MAX_TEXT) || name.trim() === '' || !isText(description, MAX_TEXT)) return null;
    if (market !== undefined && !isMarket(market)) return null;
    if (!Array.isArray(filters) || filters.length > MAX_FILTERS || !Array.isArray(columns) || columns.length > METRIC_KEYS.length + 64) return null;
    const fs: ScreenFilter[] = [];
    for (const f of filters as unknown[]) {
      const rule = parseRule(f);
      if (rule === null) return null;
      fs.push(rule);
    }
    if (!columns.every(isMetricKey)) return null;
    const { key, dir } = (sort ?? {}) as Record<string, unknown>;
    if ((key !== 'code' && !isMetricKey(key)) || (dir !== 'asc' && dir !== 'desc')) return null;
    out.push({ id, name: name.trim(), description, filters: fs, sort: { key, dir }, columns: [...new Set(columns)], ...(market === undefined ? {} : { market }) });
  }
  return out;
}
