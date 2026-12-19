// The screener's rows of one market: every active member that traded in the last 60 benchmark dates, with its metrics. It reads one bounded
// primary-key range per stock (never a scan of bars_daily or bars_live) and runs in the worker, so the window stays responsive.
import { INDEX_CODE } from '../../shared/data-types';
import { BENCHMARK, INDEX_BENCHMARKS, type Market } from '../../shared/markets';
import type { CompanySnapshot, ScreenerRow } from '../../shared/screener';
import { listSnapshot } from '../db/companies';
import type { Db } from '../db/open';
import { UNIVERSE_TYPE, universeCodes } from '../db/tickers';
import { codeBarsSql } from '../db/bars';
import { estNet } from '../../shared/foreign-flow';
import type { StoredFlow } from '../db/foreign-flow';
import { allCoverage, type Coverage, type StoredFlowExact } from '../db/arthara';
import { computeFlowMetrics, countingExact, loadFlowDays, type FlowSpan } from './flow-metrics';
import { computeMetricsAndHistory, metricsBasis, type DayRow } from './metrics';
import { industryOf, loadClassification, sectorOf } from '../sectors/classification';

/** A stock whose last bar is older than this many index dates has stopped trading (suspended or delisted) and is left out. */
export const ACTIVE_WITHIN_DATES = 60;

/**
 * The rows of `market`, its benchmark (`JKSE.INDX`, `GSPC.INDX` or `BTC-USD.CC`) giving the calendar and the relative-strength
 * reference. IDX members are the active common stocks; US and crypto members are the universe (indices left out, `BTC-USD.CC`
 * stays: it is a member too). The snapshot is the market's; crypto has none, so its fundamentals are null, and its metrics count
 * calendar days and dollar volume (`metricsBasis`). `ax`, the Arthara database, gives a covered IDX stock its exact foreign flow while
 * Arthara counts (`countingExact`).
 */
export function screenerRows(db: Db, market: Market = 'IDX', ax: Db | null = null): ScreenerRow[] {
  const recent = db.prepare(
    codeBarsSql(['date', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume'], { order: 'DESC', limit: true }),
  );
  const basis = metricsBasis(market);
  const index = (recent.all({ code: BENCHMARK[market], limit: basis.barsNeeded }) as DayRow[]).reverse();
  if (index.length === 0) return [];
  const cutoff = index[Math.max(0, index.length - ACTIVE_WITHIN_DATES)].date;
  const series = { dates: index.map(r => r.date), closes: index.map(r => r.adjClose) };
  // Foreign flow is IDX data: US and crypto rows have none, so their foreign-flow metrics are null.
  const exact = market === 'IDX' ? countingExact(db, ax) : null;
  const flowDays = market === 'IDX' ? loadFlowDays(db, exact !== null) : null;
  const coverage = exact !== null && flowDays !== null ? allCoverage(exact, 'flow') : new Map<string, Coverage>();
  const snaps = new Map<string, CompanySnapshot>((market === 'CC' ? [] : listSnapshot(db, market)).map(s => [s.code, s]));
  // IDX-IC is an IDX classification: US and crypto keep the provider's sector.
  const classification = market === 'IDX' ? loadClassification(ax) : null;

  // Prepare per-stock flow queries once outside the loop (avoids ~1,800 statement compilations per run).
  const flowStmt = flowDays !== null && flowDays.ok.size > 0
    ? db.prepare('SELECT date, buy, sell, avg_price AS avgPrice FROM foreign_flow WHERE code = ? AND date >= ? ORDER BY date')
    : null;
  const exactStmt = exact !== null && flowDays !== null
    ? exact.prepare('SELECT date, buy_val AS buyVal, sell_val AS sellVal FROM flow_exact WHERE code = ? AND date >= ? ORDER BY date')
    : null;

  const rows: ScreenerRow[] = [];
  for (const t of members(db, market)) {
    const bars = (recent.all({ code: t.code, limit: basis.barsNeeded }) as DayRow[]).reverse();
    if (bars.length === 0 || bars[bars.length - 1].date < cutoff) continue;
    const snap = snaps.get(t.code);
    const nets = new Map<number, number>();
    let span: FlowSpan | null = null;
    if (flowDays !== null && flowDays.dates.length > 0) {
      const oldest = flowDays.dates[0];
      if (flowStmt !== null) {
        for (const r of flowStmt.all(t.code, oldest) as StoredFlow[]) nets.set(r.date, estNet(r));
      }
      const cov = coverage.get(t.code);
      if (exactStmt !== null && cov?.first != null && cov.through != null) {
        span = { first: cov.first, through: cov.through };
        // Inside the coverage the exact figure replaces the estimate, and a session without a row is a known zero.
        const exactNets = new Map<number, number>();
        for (const r of exactStmt.all(t.code, Math.max(span.first, oldest)) as StoredFlowExact[]) {
          exactNets.set(r.date, r.buyVal - r.sellVal);
        }
        for (const d of flowDays.dates) if (d >= span.first && d <= span.through) nets.set(d, exactNets.get(d) ?? 0);
      }
    }
    const { metrics, history } = computeMetricsAndHistory(bars, series, snap, basis, computeFlowMetrics(flowDays, nets, span));
    rows.push({
      code: t.code, name: t.name || snap?.name || t.code,
      sector: sectorOf(t.code, 'sector', classification, snap), industry: industryOf(t.code, classification, snap),
      metrics, history,
    });
  }
  return rows;
}

const YIELD_BUDGET_MS = 12;

/**
 * Cooperative version of `screenerRows` for the interactive worker: runs synchronously when the dataset finishes
 * within one 12 ms slice, and yields via `setImmediate` every ~12 ms on large markets (~850 stocks) so incoming
 * chart requests preempt it without stalling.
 */
export function screenerRowsMaybeAsync(db: Db, market: Market = 'IDX', ax: Db | null = null): ScreenerRow[] | Promise<ScreenerRow[]> {
  const list = members(db, market);
  if (list.length <= 32) return screenerRows(db, market, ax);
  return screenerRowsAsync(db, market, ax);
}
export async function screenerRowsAsync(db: Db, market: Market = 'IDX', ax: Db | null = null): Promise<ScreenerRow[]> {
  const recent = db.prepare(
    codeBarsSql(['date', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume'], { order: 'DESC', limit: true }),
  );
  const basis = metricsBasis(market);
  const index = (recent.all({ code: BENCHMARK[market], limit: basis.barsNeeded }) as DayRow[]).reverse();
  if (index.length === 0) return [];
  const cutoff = index[Math.max(0, index.length - ACTIVE_WITHIN_DATES)].date;
  const series = { dates: index.map(r => r.date), closes: index.map(r => r.adjClose) };
  const exact = market === 'IDX' ? countingExact(db, ax) : null;
  const flowDays = market === 'IDX' ? loadFlowDays(db, exact !== null) : null;
  const coverage = exact !== null && flowDays !== null ? allCoverage(exact, 'flow') : new Map<string, Coverage>();
  const snaps = new Map<string, CompanySnapshot>((market === 'CC' ? [] : listSnapshot(db, market)).map(s => [s.code, s]));
  const classification = market === 'IDX' ? loadClassification(ax) : null;

  const flowStmt = flowDays !== null && flowDays.ok.size > 0
    ? db.prepare('SELECT date, buy, sell, avg_price AS avgPrice FROM foreign_flow WHERE code = ? AND date >= ? ORDER BY date')
    : null;
  const exactStmt = exact !== null && flowDays !== null
    ? exact.prepare('SELECT date, buy_val AS buyVal, sell_val AS sellVal FROM flow_exact WHERE code = ? AND date >= ? ORDER BY date')
    : null;

  const rows: ScreenerRow[] = [];
  const list = members(db, market);
  let sliceStart = performance.now();
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const bars = (recent.all({ code: t.code, limit: basis.barsNeeded }) as DayRow[]).reverse();
    if (bars.length === 0 || bars[bars.length - 1].date < cutoff) continue;
    const snap = snaps.get(t.code);
    const nets = new Map<number, number>();
    let span: FlowSpan | null = null;
    if (flowDays !== null && flowDays.dates.length > 0) {
      const oldest = flowDays.dates[0];
      if (flowStmt !== null) {
        for (const r of flowStmt.all(t.code, oldest) as StoredFlow[]) nets.set(r.date, estNet(r));
      }
      const cov = coverage.get(t.code);
      if (exactStmt !== null && cov?.first != null && cov.through != null) {
        span = { first: cov.first, through: cov.through };
        const exactNets = new Map<number, number>();
        for (const r of exactStmt.all(t.code, Math.max(span.first, oldest)) as StoredFlowExact[]) {
          exactNets.set(r.date, r.buyVal - r.sellVal);
        }
        for (const d of flowDays.dates) if (d >= span.first && d <= span.through) nets.set(d, exactNets.get(d) ?? 0);
      }
    }
    const { metrics, history } = computeMetricsAndHistory(bars, series, snap, basis, computeFlowMetrics(flowDays, nets, span));
    rows.push({
      code: t.code, name: t.name || snap?.name || t.code,
      sector: sectorOf(t.code, 'sector', classification, snap), industry: industryOf(t.code, classification, snap),
      metrics, history,
    });
    if ((i & 31) === 31 && performance.now() - sliceStart >= YIELD_BUDGET_MS) {
      await new Promise(resolve => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
  return rows;
}

/** The tickers a market's screener lists, by code (indexed query without sync_state join). */
function members(db: Db, market: Market): { code: string; name: string }[] {
  if (market === 'IDX') {
    return db
      .prepare("SELECT code, name FROM tickers WHERE active = 1 AND market = 'IDX' AND type = ? AND code <> ? ORDER BY code")
      .all(UNIVERSE_TYPE, INDEX_CODE) as { code: string; name: string }[];
  }
  const rows = db.prepare('SELECT code, name FROM tickers WHERE market = ?').all(market) as { code: string; name: string }[];
  const names = new Map(rows.map(r => [r.code, r.name]));
  return universeCodes(db, market).filter(code => !INDEX_BENCHMARKS.includes(code)).map(code => ({ code, name: names.get(code) ?? '' }));
}
