// Running a screen over the rows, and its CSV. Pure: no DOM, no window.idx.
import { isRatioRule, METRIC_KEYS, type MetricKey, type Screen, type ScreenSort, type ScreenerPayload, type ScreenerRow } from '../../shared/screener';
import type { AppStatus } from '../../shared/ipc';
import { EXTRA_SOURCE_NAMES, extraSourceCredit, type ExtraSource } from '../../shared/invezgo';

/** A note with the source's credit after it, when it has one. */
const credited = (text: string, source: ExtraSource): string => {
  const credit = extraSourceCredit(source);
  return credit === '' ? text : `${text} ${credit}`;
};
import { ymdToIso } from '../format';
import { METRIC_META, type MetricMeta } from './metrics-meta';
import { passesAll } from './rules';

const builtinMeta = (k: MetricKey): MetricMeta | undefined => (METRIC_META as Partial<Record<MetricKey, MetricMeta>>)[k];

/** Rows sorted by `sort`; rows without the value come last either way, and ties go by code. */
export function sortRows(rows: readonly ScreenerRow[], sort: ScreenSort): ScreenerRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const byCode = (a: ScreenerRow, b: ScreenerRow) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  return [...rows].sort((a, b) => {
    if (sort.key === 'code') return sign * byCode(a, b);
    const x = a.metrics[sort.key] ?? null, y = b.metrics[sort.key] ?? null;
    if (x === null || y === null) return x === y ? byCode(a, b) : x === null ? 1 : -1;
    return x < y ? -sign : x > y ? sign : byCode(a, b);
  });
}

export function runScreen(rows: readonly ScreenerRow[], screen: Pick<Screen, 'filters' | 'sort'>): ScreenerRow[] {
  return sortRows(rows.filter(r => passesAll(r, screen.filters)), screen.sort);
}

/** Whether a screen reads company data, which is missing until the first snapshot. */
export const usesFundamentals = (s: Pick<Screen, 'filters'>): boolean =>
  s.filters.some(f => builtinMeta(f.metric)?.fundamental === true || (isRatioRule(f) && builtinMeta(f.other)?.fundamental === true));

/** Whether a screen reads foreign flow: a filter, a ratio rule's other metric or a shown column is one of its metrics. */
export const usesFlow = (s: Pick<Screen, 'filters' | 'columns'>): boolean =>
  s.columns.some(k => builtinMeta(k)?.flow === true)
  || s.filters.some(f => builtinMeta(f.metric)?.flow === true || (isRatioRule(f) && builtinMeta(f.other)?.flow === true));

/** The note under the table about foreign flow, or null when the screen does not use it. */
export function flowFootnote(uses: boolean, flow: NonNullable<ScreenerPayload['flow']>, source: ExtraSource = 'arthara'): string | null {
  if (!uses) return null;
  if (!flow.enabled) return 'Foreign flow is off: turn it on in Settings to fill those columns.';
  if (flow.missing > 0) return `Foreign flow is not downloaded for ${flow.missing} of the last 20 trading days, so some of those columns are blank.`;
  const through = flow.through === null ? '—' : ymdToIso(flow.through);
  if (flow.arthara) return credited(`Foreign flow through ${through}; figures from idx.co.id are estimates, figures from ${EXTRA_SOURCE_NAMES[source]} are exact.`, source);
  return `Foreign flow from idx.co.id through ${through}; rupiah amounts are estimates.`;
}

/**
 * What of the status changes the Screener's rows without a sync: the flow version (exact foreign flow stored, or the flow mode
 * changed) and the time of the last Arthara and Invezgo attempts (a run also stores broker metrics). The tab asks for its rows
 * again when it changes.
 */
export function screenerVersion(status: (Pick<AppStatus, 'arthara'> & Partial<Pick<AppStatus, 'invezgo'>>) | null): string {
  const invezgo = status?.invezgo?.lastAttempt?.at;
  return `${status?.arthara.flowVersion ?? 0}:${status?.arthara.lastAttempt?.at ?? 0}${invezgo === undefined ? '' : `:${invezgo}`}`;
}

/** Whether a screen reads broker metrics: a filter, a ratio rule's other metric or a shown column is one of them. */
export const usesBrokers = (s: Pick<Screen, 'filters' | 'columns'>): boolean =>
  s.columns.some(k => builtinMeta(k)?.brokers === true)
  || s.filters.some(f => builtinMeta(f.metric)?.brokers === true || (isRatioRule(f) && builtinMeta(f.other)?.brokers === true));

/** The note under the table about broker metrics, or null when the screen does not use them. */
export function brokersFootnote(uses: boolean, brokers: NonNullable<ScreenerPayload['brokers']>, source: ExtraSource = 'arthara'): string | null {
  if (!uses) return null;
  if (!brokers.enabled) {
    return source === 'artharaAddon' ? `Broker summary is off: activate ${EXTRA_SOURCE_NAMES[source]} in Settings to fill those columns.`
      : `Broker summary is off: add your ${EXTRA_SOURCE_NAMES[source]} key in Settings to fill those columns.`;
  }
  if (brokers.stale > 0) return `Broker summary is not up to date for ${brokers.stale} stocks, so those columns are blank for them.`;
  return credited(`Broker summary from ${EXTRA_SOURCE_NAMES[source]} through ${brokers.through === null ? '—' : ymdToIso(brokers.through)}.`, source);
}

/** Two screens ask for the same rows and show them the same way. */
export function sameScreen(a: Screen, b: Screen): boolean {
  return a.name === b.name && a.description === b.description && JSON.stringify([a.filters, a.sort, a.columns]) === JSON.stringify([b.filters, b.sort, b.columns]);
}

/** The columns in the metric picker's order (built-in metrics first, then any custom community metrics). */
export const orderedColumns = (cols: readonly MetricKey[]): MetricKey[] => {
  const builtin = METRIC_KEYS.filter(k => cols.includes(k));
  const extra = cols.filter(k => !(METRIC_KEYS as readonly string[]).includes(k));
  return [...builtin, ...extra];
};

const field = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

/** Code, name, sector, industry, then the given columns as raw numbers (empty when missing); CRLF lines. */
export function screenCsv(rows: readonly ScreenerRow[], columns: readonly MetricKey[]): string {
  const header = ['code', 'name', 'sector', 'industry', ...columns].join(',');
  const lines = rows.map(r => [r.code, r.name, r.sector ?? '', r.industry ?? '', ...columns.map(c => {
    const v = r.metrics[c] ?? null;
    return v === null ? '' : String(Math.round(v * 1e4) / 1e4);
  })].map(field).join(','));
  return [header, ...lines].map(l => `${l}\r\n`).join('');
}
