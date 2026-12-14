import { addDaysYmd, weekdaysBetween, wibDate } from '../sync/dates';
import { ARTHARA_BATCH, HISTORY_MIN_SESSIONS, HISTORY_PAGE_ROWS, WEEKLY_BEHIND_SESSIONS, isSweepMode } from '../../shared/arthara';
import type { ArtharaDataset, ArtharaMode } from '../../shared/arthara';
import type { Coverage } from '../db/arthara';

/** Sweeps in a month the daily part runs (weekdays) and the weekly part (weeks). */
const DAILY_SWEEPS = 21;
const WEEKLY_SWEEPS = 4.3;

/** How many of `sessions` lie after `through` and at or before `asOf`. */
export function sessionsBehind(sessions: readonly number[], through: number, asOf: number): number {
  return sessions.filter(s => s > through && s <= asOf).length;
}

/** `through` is null for a group without coverage. */
export type DueGroup = { codes: string[]; through: number | null };

/**
 * The groups a sweep asks for, in order (spec §4.5 "Order"). `codes` is the universe in value order; `batch` is the group size.
 * A code with `skipUntil > today` is left out. `off` and `open` give none.
 */
export function dueGroups(i: {
  mode: ArtharaMode; codes: readonly string[]; liquid: ReadonlySet<string>; coverage: ReadonlyMap<string, Coverage>;
  sessions: readonly number[]; asOf: number; today: number; batch: number;
}): DueGroup[] {
  if (!isSweepMode(i.mode) || i.sessions.length === 0) return [];
  const daily: string[] = [];
  const weekly: string[] = [];
  for (const code of i.codes) {
    const cov = i.coverage.get(code);
    if (cov?.skipUntil != null && cov.skipUntil > i.today) continue;
    const inDaily = i.mode === 'daily' || (i.mode === 'liquidDaily' && i.liquid.has(code));
    const threshold = inDaily ? 1 : WEEKLY_BEHIND_SESSIONS;
    const through = cov?.through ?? null;
    if (through !== null && sessionsBehind(i.sessions, through, i.asOf) < threshold) continue;
    (inDaily ? daily : weekly).push(code);
  }
  return [...part(daily, i.coverage, i.batch), ...part(weekly, i.coverage, i.batch)];
}

/** One part's due codes (in value order) as groups: buckets by `through`, newest first and no coverage last, `batch` at a time. */
function part(codes: readonly string[], coverage: ReadonlyMap<string, Coverage>, batch: number): DueGroup[] {
  const buckets = new Map<number | null, string[]>();
  for (const code of codes) {
    const through = coverage.get(code)?.through ?? null;
    const bucket = buckets.get(through);
    if (bucket) bucket.push(code);
    else buckets.set(through, [code]);
  }
  const order = [...buckets.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : b - a));
  const size = Math.max(1, batch);
  const groups: DueGroup[] = [];
  for (const through of order) {
    const bucket = buckets.get(through) as string[];
    for (let at = 0; at < bucket.length; at += size) groups.push({ codes: bucket.slice(at, at + size), through });
  }
  return groups;
}

/** The stocks a mode sweeps daily and weekly. */
function split(mode: ArtharaMode, universe: number, liquid: number): { daily: number; weekly: number } {
  if (mode === 'daily') return { daily: universe, weekly: 0 };
  if (mode === 'liquidDaily') return { daily: liquid, weekly: universe - liquid };
  if (mode === 'weekly') return { daily: 0, weekly: universe };
  return { daily: 0, weekly: 0 };
}

const calls = (stocks: number): number => Math.ceil(stocks / ARTHARA_BATCH);

/** Calls a month a mode costs: `ceil(n / 3)` a sweep, 21 sweeps for the daily part and 4.3 for the weekly, rounded. */
export function monthlyEstimate(mode: ArtharaMode, universe: number, liquid: number): number {
  const { daily, weekly } = split(mode, universe, liquid);
  return Math.round(calls(daily) * DAILY_SWEEPS + calls(weekly) * WEEKLY_SWEEPS);
}

/** Calls the sweeps still need before the reset (spec §4.5 "Budget rules", without the calendars' share). */
export function sweepNeed(mode: ArtharaMode, universe: number, liquid: number, weekdaysLeft: number): number {
  const { daily, weekly } = split(mode, universe, liquid);
  return calls(daily) * weekdaysLeft + calls(weekly) * Math.ceil(weekdaysLeft / 5);
}

/** The oldest as-of among the datasets whose mode is a sweep mode: what a run has fully seen. Null when none sweeps or one of them has no as-of. */
export function seenAsOf(
  asOf: Readonly<Record<ArtharaDataset, number | null>>, modes: Readonly<Record<ArtharaDataset, ArtharaMode>>,
): number | null {
  const swept = (Object.keys(modes) as ArtharaDataset[]).filter((dataset) => isSweepMode(modes[dataset]));
  if (swept.length === 0) return null;
  let oldest: number | null = null;
  for (const dataset of swept) {
    const a = asOf[dataset];
    if (a === null) return null;
    if (oldest === null || a < oldest) oldest = a;
  }
  return oldest;
}

/** Mondays to Fridays after `today` up to and including the WIB date of `resetsAt`. */
export function weekdaysLeft(today: number, resetsAt: string): number {
  const reset = wibDate(new Date(resetsAt));
  return reset <= today ? 0 : weekdaysBetween(today, addDaysYmd(reset, 1)).length;
}

/** The session `history` sessions before the newest of `sessions` (the oldest when fewer exist); null with none. */
export function historyTarget(sessions: readonly number[], history: number): number | null {
  if (sessions.length === 0) return null;
  return sessions[Math.max(0, sessions.length - 1 - history)];
}

/**
 * The window a history request covers: the `floor(HISTORY_PAGE_ROWS / rowsPerSession)` sessions (at least HISTORY_MIN_SESSIONS)
 * just before `first`, not before `target`. Null when `first <= target`.
 */
export function historyWindow(
  sessions: readonly number[], first: number, target: number, rowsPerSession: number,
): { from: number; to: number } | null {
  if (first <= target) return null;
  const fit = rowsPerSession > 0 ? Math.floor(HISTORY_PAGE_ROWS / rowsPerSession) : HISTORY_PAGE_ROWS;
  const n = Math.max(HISTORY_MIN_SESSIONS, fit);
  const before = sessions.filter(s => s >= target && s < first);
  if (before.length === 0) return null;
  const window = before.slice(-n);
  return { from: window[0], to: window[window.length - 1] };
}
