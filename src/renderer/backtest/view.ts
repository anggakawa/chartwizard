// What the Backtest tab shows, as text and order: the coverage line, percentages, the stats table's sort, the outcome labels
// and the occurrence list's limit line. Pure: no DOM, no window.idx.
import type { BacktestCoverage, BacktestStat, OccurrenceOutcome } from '../../shared/backtest';
import type { AppStatus } from '../../shared/ipc';
import { ymdToIso } from '../format';

const count = (n: number): string => n.toLocaleString('en-US');

/**
 * The line over the table: how far the backtest runs and over how many stocks, how far a running build has got, that the first
 * build is running, or, with nothing built and no build running, that it builds after the next sync. Empty before the first
 * stats arrive (`c` null).
 */
export function coverageLine(c: BacktestCoverage | null, build: AppStatus['backtest']): string {
  if (c === null) return '';
  // Null while no stock is built yet.
  const through = c.built === 0 ? null : c.through;
  if (build.running && (build.done > 0 || through !== null)) return `Building ${count(build.done)} of ${count(build.total)} stocks. The numbers cover the stocks done so far.`;
  if (through === null) return build.running ? 'The backtest is being built. This takes a while the first time.' : 'No backtest yet. It builds after the next sync.';
  return `Backtest through ${ymdToIso(through)} · ${count(c.built)} stocks`;
}

/**
 * The floor the min-score box's text asks for: an empty box is no floor (0), a number from 0 to 1 is that floor, and anything else
 * (half-typed, not a number, outside 0 to 1) is null: the caller keeps the last valid value and shows a hint.
 */
export function parseMinScore(text: string): number | null {
  const t = text.trim();
  if (t === '') return 0;
  const v = Number(t);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

/** A fraction as a percent with one decimal: `0.031` → `3.1%`, `+3.1%` when `signed`; a negative leads with `−`; null is `—`. */
export function fmtPct(x: number | null, signed = false): string {
  if (x === null || !Number.isFinite(x)) return '—';
  const text = Math.abs(x * 100).toFixed(1);
  if (text === '0.0') return `${text}%`;
  return `${x < 0 ? '−' : signed ? '+' : ''}${text}%`;
}

/** A rate as a whole percent: `0.5612` → `56%`; null is `—`. */
export function fmtRate(x: number | null): string {
  if (x === null || !Number.isFinite(x)) return '—';
  return `${Math.round(x * 100)}%`;
}

/** The stats table's sortable columns. */
export type StatSortKey = 'name' | 'status' | 'bias' | 'signals' | 'winRate' | 'median' | 'mean' | 'excess' | 'targetRate' | 'invalidatedRate';
export type StatSort = { key: StatSortKey; dir: 'asc' | 'desc' };

/** The order the table opens in: most signals first. */
export const DEFAULT_STAT_SORT: StatSort = { key: 'signals', dir: 'desc' };

/** The columns that hold text: a first click sorts them A to Z, a number column biggest first. */
export const TEXT_STAT_KEYS: readonly StatSortKey[] = ['name', 'status', 'bias'];

/** `rows` sorted by `sort`, in a new array. Text compares the raw strings; a null sorts last in either direction; ties keep their order. */
export function sortStats(rows: readonly BacktestStat[], sort: StatSort): BacktestStat[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return x < y ? -sign : x > y ? sign : 0;
  });
}

/** How each outcome of a listed signal reads; `none` (no measure) is a dash. */
export const OUTCOME_LABEL: Record<OccurrenceOutcome, string> = {
  target: 'Target', invalidated: 'Invalidated', neither: 'Neither', skipped: 'Skipped', open: 'Open', pending: 'Pending', none: '—',
};

/** The line under a cut occurrence list, `Showing the newest 500 of 1,234.`, or null when all `total` are shown. */
export function limitLine(total: number, shown: number): string | null {
  return total > shown ? `Showing the newest ${count(shown)} of ${count(total)}.` : null;
}
