import { weekKey } from '../../engine/aggregate';
import { flowExactRange, getCoverage } from '../db/arthara';
import { countingExact } from '../screener/flow-metrics';
import type { Db } from '../db/open';
import { flowDayStatuses, flowRange } from '../db/foreign-flow';
import { estNet, type ChartFlow, type FlowPoint } from '../../shared/foreign-flow';
import { INDEX_CODE } from '../../shared/data-types';
import { isIntradayTf } from '../../shared/intraday';
import type { ChartTf } from '../../shared/ipc';
import { marketOf } from '../../shared/markets';
import type { Bar } from '../../shared/types';
import { isFlowOn } from './settings';

/** A day's net rupiah and whether it is an idx.co.id estimate. */
type Day = { net: number; est: boolean };

/**
 * The foreign-flow series for a chart's bars: one point per known session (D) or per bar with a known session (W).
 * A session inside the stock's Arthara `flow` coverage is exact (0 where it has no row); outside it, an `ok` idx.co.id day is the
 * estimate; any other session is a gap. Arthara counts as `countingExact` says, whether or not a key is stored.
 */
export function chartFlow(db: Db, ax: Db | null, code: string, tf: ChartTf, bars: readonly Bar[]): ChartFlow {
  if (marketOf(code) !== 'IDX' || code === INDEX_CODE) return { state: 'notIdx' };
  if (isIntradayTf(tf)) return { state: 'intraday' };
  const idxOn = isFlowOn(db);
  const exactDb = countingExact(db, ax);
  if (!idxOn && exactDb === null) return { state: 'off' };
  if (bars.length === 0) return { state: 'ok', points: [] };

  const from = bars[0].t;
  const okDays = idxOn ? [...flowDayStatuses(db, from)].filter(([, s]) => s === 'ok').map(([d]) => d) : [];
  const nets = idxOn ? new Map(flowRange(db, code, from).map(r => [r.date, estNet(r)])) : new Map<number, number>();
  const cov = exactDb !== null ? getCoverage(exactDb, 'flow', code) : null;
  const span = cov !== null && cov.first !== null && cov.through !== null ? { first: cov.first, through: cov.through } : null;
  const exact = span === null || exactDb === null ? new Map<number, number>()
    : new Map(flowExactRange(exactDb, code, span.first).map(r => [r.date, r.buyVal - r.sellVal]));
  const covered = (date: number): boolean => span !== null && date >= span.first && date <= span.through;

  const points: FlowPoint[] = [];
  if (tf === 'W') {
    // The known days: the estimates, then the covered sessions (the index's dates and the stock's rows) over them.
    const days = new Map<number, Day>();
    for (const d of okDays) days.set(d, { net: nets.get(d) ?? 0, est: true });
    if (span !== null) {
      const sessions = db.prepare('SELECT date FROM bars_daily WHERE code = ? AND date BETWEEN ? AND ?').pluck()
        .all(INDEX_CODE, span.first, span.through) as number[];
      for (const d of [...sessions, ...exact.keys(), ...days.keys()]) if (covered(d)) days.set(d, { net: exact.get(d) ?? 0, est: false });
    }
    const byWeek = new Map<number, Day>();
    for (const [d, day] of days) {
      const k = weekKey(d), cur = byWeek.get(k);
      byWeek.set(k, { net: (cur?.net ?? 0) + day.net, est: (cur?.est ?? false) || day.est });
    }
    for (const b of bars) {
      const week = byWeek.get(weekKey(b.t));
      if (week !== undefined) points.push({ t: b.t, ...week });
    }
  } else {
    const ok = new Set(okDays);
    for (const b of bars) {
      if (covered(b.t)) points.push({ t: b.t, net: exact.get(b.t) ?? 0, est: false });
      else if (ok.has(b.t)) points.push({ t: b.t, net: nets.get(b.t) ?? 0, est: true });
    }
  }
  return { state: 'ok', points };
}
