// The four broker metrics of the Screener. The worker computes them as null (it knows nothing of Arthara); the main process, the
// only one that opens arthara.sqlite, fills them in from each stock's precomputed `broker_metrics` row.
import { BROKER_STALE_SESSIONS } from '../../shared/arthara';
import type { ScreenerPayload, ScreenerRow } from '../../shared/screener';
import type { BrokerMetricsRow } from '../db/arthara';

/** Whether a metrics row is at most BROKER_STALE_SESSIONS sessions behind the newest of `sessions` (oldest first). */
function isFresh(row: BrokerMetricsRow | undefined, sessions: readonly number[]): row is BrokerMetricsRow {
  if (row === undefined || sessions.length === 0) return false;
  let after = 0;
  for (let i = sessions.length - 1; i >= 0 && sessions[i] > row.date; i--) after++;
  return after <= BROKER_STALE_SESSIONS;
}

/** `rows` with the four broker metrics filled from `metrics`, for the stocks whose row is at most BROKER_STALE_SESSIONS sessions older than the newest of `sessions`. Returns new rows; `rows` is not changed. */
export function withBrokerMetrics(
  rows: readonly ScreenerRow[], metrics: ReadonlyMap<string, BrokerMetricsRow>, sessions: readonly number[],
): ScreenerRow[] {
  return rows.map(r => {
    const m = metrics.get(r.code);
    if (!isFresh(m, sessions)) return { ...r, metrics: { ...r.metrics } };
    return { ...r, metrics: { ...r.metrics, brokerAccum5d: m.accum5, brokerAccum20d: m.accum20, foreignDeskNet5d: m.fdesk5, foreignDeskNet20d: m.fdesk20 } };
  });
}

/** What the Screener's footnote needs: whether brokers are collected, the newest metrics date of the listed stocks, and how many have no fresh row. */
export function screenerBrokers(
  enabled: boolean, rows: readonly ScreenerRow[], metrics: ReadonlyMap<string, BrokerMetricsRow>, sessions: readonly number[],
): NonNullable<ScreenerPayload['brokers']> {
  let through: number | null = null;
  let stale = 0;
  for (const r of rows) {
    const m = metrics.get(r.code);
    if (m !== undefined && (through === null || m.date > through)) through = m.date;
    if (!isFresh(m, sessions)) stale++;
  }
  return { enabled, through, stale };
}
