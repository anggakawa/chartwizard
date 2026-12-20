// Screener rules: whether a stock passes one, and the edits the rule builder makes to one. Pure: no DOM, no window.idx.
// A Basic rule compares a metric with a number; a Ratio vs Ratio rule compares it with a multiple of another metric.
// Comparisons read the latest values; a crossover reads the short daily history every screener row carries.
import {
  isCrossOp, isRatioRule, isSeriesKey, MAX_CROSS_DAYS, RULE_OPS,
  type MetricKey, type RatioRule, type RuleOp, type ScreenFilter, type ScreenerRow, type ValueRule,
} from '../../shared/screener';
import type { Market } from '../../shared/markets';
import { filterUnit, metricKeysFor, metricMeta, toInput } from './metrics-meta';

export const OP_LABELS: Record<RuleOp, string> = {
  gt: '>', gte: '≥', lt: '<', lte: '≤', crossAbove: 'crossed above', crossBelow: 'crossed below',
};

const compare = (op: RuleOp, a: number, b: number): boolean => {
  switch (op) {
    case 'gt': case 'crossAbove': return a > b;
    case 'gte': return a >= b;
    case 'lt': case 'crossBelow': return a < b;
    case 'lte': return a <= b;
  }
};

/**
 * Whether the history of `a` crossed `b` (above for crossAbove, below for crossBelow) on one of the last `days` bars and
 * is still on that side on the latest bar. Touching counts as not yet across; a pair with a missing value is skipped.
 */
function crossed(a: readonly (number | null)[], b: readonly (number | null)[], above: boolean, days: number): boolean {
  const last = a.length - 1;
  const now = a[last], level = b[last];
  if (last < 1 || now == null || level == null || !(above ? now > level : now < level)) return false;
  for (let i = Math.max(1, a.length - days); i <= last; i++) {
    const a0 = a[i - 1], b0 = b[i - 1], a1 = a[i], b1 = b[i];
    if (a0 == null || b0 == null || a1 == null || b1 == null) continue;
    if (above ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1) return true;
  }
  return false;
}

/** Whether `r` passes `f`. A missing value fails, so a rule on company data hides stocks the provider has none for. */
export function passesRule(r: ScreenerRow, f: ScreenFilter): boolean {
  if (isCrossOp(f.op)) {
    if (!isSeriesKey(f.metric)) return false;
    const a = r.history[f.metric];
    let b: (number | null)[];
    if (isRatioRule(f)) {
      if (!isSeriesKey(f.other)) return false;
      b = r.history[f.other].map(v => (v === null ? null : f.factor * v));
    } else {
      b = a.map(() => f.value);
    }
    return crossed(a, b, f.op === 'crossAbove', f.days ?? 1);
  }
  const a = r.metrics[f.metric] ?? null;
  const other = isRatioRule(f) ? (r.metrics[f.other] ?? null) : null;
  const b = isRatioRule(f) ? (other === null ? null : f.factor * other) : f.value;
  return a !== null && b !== null && compare(f.op, a, b);
}

export const passesAll = (r: ScreenerRow, fs: readonly ScreenFilter[]): boolean => fs.every(f => passesRule(r, f));

const crossable = (f: ScreenFilter): boolean => isSeriesKey(f.metric) && (!isRatioRule(f) || isSeriesKey(f.other));

/** The ops `f` may use: the crossovers only when every metric in it keeps a history. */
export const opsFor = (f: ScreenFilter): RuleOp[] => RULE_OPS.filter(op => !isCrossOp(op) || crossable(f));

/** The metrics of `market` a Ratio vs Ratio rule may compare `metric` with: those in the same unit, in the picker's order. */
export const otherChoices = (metric: MetricKey, market: Market = 'IDX'): MetricKey[] => {
  const meta = metricMeta(market);
  const fmt = meta[metric]?.format ?? 'num';
  return metricKeysFor(market).filter(k => k !== metric && (meta[k]?.format ?? 'num') === fmt);
};

/** `f` with a cross op it can no longer use turned into the plain comparison, without its days. */
function settled<T extends ScreenFilter>(f: T): T {
  if (!isCrossOp(f.op) || crossable(f)) return f;
  const { days: _, ...rest } = f;
  return { ...rest, op: f.op === 'crossAbove' ? 'gt' : 'lt' } as T;
}

const daysOf = (f: ScreenFilter) => (f.days === undefined ? {} : { days: f.days });

/** `f` comparing `metric`: a Basic rule's value starts again at 0; a ratio keeps its other metric while the unit matches. */
export function withMetric(f: ScreenFilter, metric: MetricKey, market: Market = 'IDX'): ScreenFilter {
  if (isRatioRule(f)) {
    const choices = otherChoices(metric, market);
    const other = choices.includes(f.other) ? f.other : choices[0];
    if (other !== undefined) return settled<RatioRule>({ metric, op: f.op, factor: f.factor, other, ...daysOf(f) });
  }
  return settled<ValueRule>({ metric, op: f.op, value: 0, ...daysOf(f) });
}

export const withOther = (f: RatioRule, other: MetricKey): RatioRule => settled({ ...f, other });

/** `f` with `op`: a crossover gets its days (1 to start), and loses them when it becomes a plain comparison. */
export function withOp(f: ScreenFilter, op: RuleOp): ScreenFilter {
  const { days, ...rest } = f;
  return isCrossOp(op) ? { ...rest, op, days: days ?? 1 } : { ...rest, op };
}

/** A number as the rule's value box shows it, with its unit: 2e9 of rupiah is "Rp2 bn" (-2e9 "−Rp2 bn"), 2e7 of dollars "$20 M", 5 percent "5%". */
function valueText(metric: MetricKey, value: number, market: Market): string {
  const v = toInput(metric, value, market);
  switch (filterUnit(metric, market)) {
    case '%': return `${v}%`;
    case 'Rp bn': return v.startsWith('-') ? `−Rp${v.slice(1)} bn` : `Rp${v} bn`;
    case '$ M': return `$${v} M`;
    case '×': return `${v}×`;
    case 'shares': return `${v} shares`;
    default: return v;
  }
}

/** One line for a rule in `market`, as its chip reads: "Price > SMA 20", "SMA 50 crossed above SMA 200 · 5d". */
export function ruleSummary(f: ScreenFilter, market: Market = 'IDX'): string {
  const meta = metricMeta(market);
  const right = isRatioRule(f) ? `${f.factor === 1 ? '' : `${f.factor}× `}${meta[f.other]?.label ?? f.other}` : valueText(f.metric, f.value, market);
  const window = isCrossOp(f.op) ? ` · ${f.days ?? 1}d` : '';
  return `${meta[f.metric]?.label ?? f.metric} ${OP_LABELS[f.op]} ${right}${window}`;
}

export const newBasicRule = (): ValueRule => ({ metric: 'price', op: 'gt', value: 0 });
export const newRatioRule = (): RatioRule => ({ metric: 'price', op: 'gt', factor: 1, other: 'sma20' });

/** What the factor box holds as a number, or null when it is not one. */
export function parseFactor(text: string): number | null {
  const t = text.trim();
  const n = Number(t);
  return t === '' || !Number.isFinite(n) ? null : n;
}

/** What the days box holds as a whole number of days from 1 to MAX_CROSS_DAYS, or null. */
export function parseDays(text: string): number | null {
  const t = text.trim();
  const n = Number(t);
  return t !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_CROSS_DAYS ? n : null;
}
