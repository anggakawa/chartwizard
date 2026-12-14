// The screener's foreign-flow metrics: a stock's net rupiah over the newest 1, 5 and 20 index dates, and its streak of days in a
// row of net buying or selling. A session is known for a stock when it is a downloaded idx.co.id day (an estimate; a stock with no
// row counts as 0) or lies inside the stock's Arthara `flow` coverage (exact; 0 without a row). A metric is blank when any session
// of its window is not known. The windows follow the final index dates, never a live bar.
import type { Metrics, ScreenerPayload } from '../../shared/screener';
import { readArtharaSettings } from '../arthara/settings';
import { artharaUniverse } from '../arthara/universe';
import { activeCollectsFlow } from '../invezgo/active';
import { allCoverage, hasCoverage } from '../db/arthara';
import { flowDayStatuses, newestIndexDates } from '../db/foreign-flow';
import type { Db } from '../db/open';
import { isFlowOn } from '../flow/settings';

/** How many of the newest index dates the metrics look back over (the streak stops here). */
export const FLOW_LOOKBACK = 60;
/** The days the screener checks to say the downloaded flow is complete. */
const FOOTNOTE_DAYS = 20;

/** The newest final index dates, oldest first (at most FLOW_LOOKBACK), and which of them are `ok` idx.co.id days (none while that source does not count). */
export type FlowDays = { dates: readonly number[]; ok: ReadonlySet<number> };
/** The sessions a stock's Arthara `flow` coverage holds, both ends included. */
export type FlowSpan = { first: number; through: number };
export type FlowMetrics = Pick<Metrics, 'foreignNet1d' | 'foreignNet5d' | 'foreignNet20d' | 'foreignStreak'>;
export const NO_FLOW: FlowMetrics = { foreignNet1d: null, foreignNet5d: null, foreignNet20d: null, foreignStreak: null };

/**
 * `ax` when its stored exact flow counts, else null: the extra-data database is there, the active source collects flow (Arthara
 * unless its flow mode is `off`, Invezgo unless its mode is `off`), and at least one stock has `flow` coverage. A key is not
 * needed, so stored flow still counts after the key is removed, and the worker (which has no key) decides it the same way. The
 * chart, the worker's rows and the Screener's footnote all ask here.
 */
export function countingExact(db: Db, ax: Db | null): Db | null {
  return ax !== null && activeCollectsFlow(db) && hasCoverage(ax, 'flow') ? ax : null;
}

/** `days` is null when foreign flow is off. `nets`: the stock's net by date. `covered`: the stock's Arthara coverage, while it counts. */
export function computeFlowMetrics(days: FlowDays | null, nets: ReadonlyMap<number, number>, covered: FlowSpan | null = null): FlowMetrics {
  if (days === null) return NO_FLOW;
  const net = (d: number): number => nets.get(d) ?? 0;
  const known = (d: number): boolean => days.ok.has(d) || (covered !== null && d >= covered.first && d <= covered.through);
  const windowSum = (n: number): number | null => {
    if (days.dates.length < n) return null;
    const window = days.dates.slice(-n);
    return window.every(known) ? window.reduce((sum, d) => sum + net(d), 0) : null;
  };

  let foreignStreak: number | null = null;
  const newest = days.dates[days.dates.length - 1];
  if (newest !== undefined && known(newest)) {
    const sign = Math.sign(net(newest));
    foreignStreak = 0;
    if (sign !== 0) {
      for (let i = days.dates.length - 1; i >= 0; i--) {
        const d = days.dates[i];
        if (!known(d) || Math.sign(net(d)) !== sign) break;
        foreignStreak += sign;
      }
    }
  }
  return { foreignNet1d: windowSum(1), foreignNet5d: windowSum(5), foreignNet20d: windowSum(20), foreignStreak };
}

/** Null when neither source counts; `arthara` is whether Arthara's does. The `ok` set is empty while idx.co.id does not count. */
export function loadFlowDays(db: Db, arthara: boolean): FlowDays | null {
  const idx = isFlowOn(db);
  if (!idx && !arthara) return null;
  const dates = newestIndexDates(db, FLOW_LOOKBACK);
  if (!idx || dates.length === 0) return { dates, ok: new Set() };
  const statuses = flowDayStatuses(db, dates[0]);
  return { dates, ok: new Set(dates.filter(d => statuses.get(d) === 'ok')) };
}

/**
 * Whether foreign flow is on, whether Arthara counts, the newest downloaded session and how many of the newest 20 final index
 * dates are not downloaded. A session is downloaded when it is an `ok` idx.co.id day, or when at least half of the Arthara
 * universe's stocks have `flow` coverage holding it (while Arthara counts). With Arthara not counting, an `ok` day counts whether or
 * not the idx.co.id switch is on, as it always has (the footnote then says only that flow is off).
 */
export function screenerFlow(db: Db, ax: Db | null): ScreenerPayload['flow'] {
  const idx = isFlowOn(db);
  const exact = countingExact(db, ax);
  const dates = newestIndexDates(db, FOOTNOTE_DAYS);
  const statuses = (idx || exact === null) && dates.length > 0 ? flowDayStatuses(db, dates[0]) : new Map<number, 'ok' | 'empty'>();
  const okDays = [...statuses].filter(([, status]) => status === 'ok').map(([date]) => date);
  const halfCovered = exact === null ? () => false : coveredByHalf(db, exact);
  const byArthara = new Set(dates.filter(halfCovered));
  const downloaded = [...okDays, ...byArthara];
  return {
    enabled: idx || exact !== null,
    through: downloaded.length > 0 ? Math.max(...downloaded) : null,
    missing: dates.filter(d => statuses.get(d) !== 'ok' && !byArthara.has(d)).length,
    arthara: exact !== null,
  };
}

/** Whether at least half of the Arthara universe's stocks have `flow` coverage holding a session; never with an empty universe. */
function coveredByHalf(db: Db, ax: Db): (date: number) => boolean {
  const { codes } = artharaUniverse(db, readArtharaSettings(db).liquidMin);
  const coverage = allCoverage(ax, 'flow');
  const spans = codes.flatMap(code => {
    const c = coverage.get(code);
    return c?.first != null && c.through != null ? [{ first: c.first, through: c.through }] : [];
  });
  return date => codes.length > 0 && spans.filter(s => date >= s.first && date <= s.through).length * 2 >= codes.length;
}
