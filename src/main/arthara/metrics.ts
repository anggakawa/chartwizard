// The Screener's broker metrics (spec §4.8), computed from one stock's stored broker rows.
import { brokerRange, getCoverage, setBrokerMetrics, type Coverage, type StoredBrokerRow } from '../db/arthara';
import type { Db } from '../db/open';

/** How many brokers each side of the accumulation counts. */
const ACCUM_SIDE = 3;

export type BrokerTotals = { broker: string; buyVol: number; buyVal: number; sellVol: number; sellVal: number; net: number };

/** One total a broker: its rows summed over every day and desk of `rows`. */
export function brokerTotals(rows: readonly StoredBrokerRow[]): BrokerTotals[] {
  const by = new Map<string, BrokerTotals>();
  for (const r of rows) {
    let t = by.get(r.broker);
    if (!t) by.set(r.broker, (t = { broker: r.broker, buyVol: 0, buyVal: 0, sellVol: 0, sellVal: 0, net: 0 }));
    t.buyVol += r.buyVol;
    t.buyVal += r.buyVal;
    t.sellVol += r.sellVol;
    t.sellVal += r.sellVal;
  }
  for (const t of by.values()) t.net = t.buyVal - t.sellVal;
  return [...by.values()];
}

/** Spec §4.8. `rows` are one stock's rows of the window. Null when the window's total buy value is 0. */
export function brokerAccumulation(rows: readonly StoredBrokerRow[]): number | null {
  const totals = brokerTotals(rows);
  const totalBuy = totals.reduce((s, t) => s + t.buyVal, 0);
  if (totalBuy === 0) return null;
  const nets = totals.map((t) => t.net);
  const buyers = nets.filter((n) => n > 0).sort((a, b) => b - a).slice(0, ACCUM_SIDE);
  const sellers = nets.filter((n) => n < 0).sort((a, b) => a - b).slice(0, ACCUM_SIDE);
  const sum = (xs: number[]): number => xs.reduce((s, n) => s + n, 0);
  return ((sum(buyers) + sum(sellers)) / totalBuy) * 100;
}

/** Buy value minus sell value of the foreign desks. */
export function foreignDeskNet(rows: readonly StoredBrokerRow[]): number {
  return rows.reduce((s, r) => (r.desk === 1 ? s + r.buyVal - r.sellVal : s), 0);
}

/** The newest `n` of `sessions` at or before `through`; null when that window reaches before `first`. */
export function metricWindow(sessions: readonly number[], first: number, through: number, n: number): number[] | null {
  const upTo = sessions.filter((s) => s <= through);
  if (upTo.length < n) return null;
  const window = upTo.slice(upTo.length - n);
  return window[0] >= first ? window : null;
}

/**
 * `refreshBrokerMetrics` when the stock's coverage moved since `before` (its coverage when the fetch started), so `broker_metrics`
 * never stays at an old date while `through` moved, also after a fetch cut short or failed part-way.
 */
export function refreshIfMoved(ax: Db, code: string, before: Coverage | null, sessions: readonly number[]): void {
  const now = getCoverage(ax, 'brokers', code);
  if (now?.first !== before?.first || now?.through !== before?.through) refreshBrokerMetricsWithCov(ax, code, now, sessions);
}

/** Computes the four metrics from the stock's stored rows and coverage and writes its `broker_metrics` row. Does nothing without coverage. */
export function refreshBrokerMetrics(ax: Db, code: string, sessions: readonly number[]): void {
  refreshBrokerMetricsWithCov(ax, code, getCoverage(ax, 'brokers', code), sessions);
}

function refreshBrokerMetricsWithCov(ax: Db, code: string, cov: Coverage | null, sessions: readonly number[]): void {
  if (!cov || cov.first === null || cov.through === null) return;
  const { first, through } = cov;
  const w5 = metricWindow(sessions, first, through, 5);
  const w20 = metricWindow(sessions, first, through, 20);
  if (!w5 && !w20) {
    setBrokerMetrics(ax, code, { date: through, accum5: null, accum20: null, fdesk5: null, fdesk20: null });
    return;
  }
  // One DB range read covers both windows (w20 always starts at or before w5).
  const earliest = w20 ? w20[0] : (w5 as number[])[0];
  const rowsAll = brokerRange(ax, code, earliest, through);
  const rows5 = w5 ? (w20 && w20[0] < w5[0] ? rowsAll.filter((r) => r.date >= w5[0]) : rowsAll) : null;
  const five = rows5 ? { accum: brokerAccumulation(rows5), fdesk: foreignDeskNet(rows5) } : { accum: null, fdesk: null };
  const twenty = w20 ? { accum: brokerAccumulation(rowsAll), fdesk: foreignDeskNet(rowsAll) } : { accum: null, fdesk: null };
  setBrokerMetrics(ax, code, { date: through, accum5: five.accum, accum20: twenty.accum, fdesk5: five.fdesk, fdesk20: twenty.fdesk });
}
