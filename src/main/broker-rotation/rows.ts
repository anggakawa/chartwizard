// The broker rotation's data: every covered stock's broker rows of the last sessions and its price state, read in the worker
// from arthara.sqlite and the daily bars. Each stock is one primary-key range in both, so the read does not grow with history.
import {
  ROTATION, STOCK_PAGE_BROKERS, aggregateFlows, buildBrokerReports, conviction, delta, footprint, net15, net5, rotationWindows, stockViews,
  type BrokerFlow, type BrokerRotationComputation, type FlowRow, type RotationStock, type StockBrokerFlow, type StockState,
} from '../../shared/broker-rotation';
import { sessionsThrough } from '../arthara/universe';
import { allCoverage } from '../db/arthara';
import { codeBarsSql } from '../db/bars';
import type { Db } from '../db/open';
import { STATE_BARS, priceState, type StateBar } from './state';

export type Span = { code: string; first: number; through: number };

/**
 * The session the analysis ends at: the newest one at least half of the covered stocks reach. A run that has only brought a
 * few stocks up to today does not move it, so the market is never read from a handful of stocks.
 */
export function rotationAsOf(spans: readonly Span[]): number | null {
  if (spans.length === 0) return null;
  const newestFirst = spans.map(s => s.through).sort((a, b) => b - a);
  return newestFirst[Math.ceil(spans.length / 2) - 1];
}

/**
 * The sessions read, oldest first: of `sessions` (ending at the as-of), those at least half of `current` (the stocks that reach
 * the as-of) have rows from. Older sessions, which only the few stocks with a deeper history hold, are dropped.
 */
export function coveredSessions(sessions: readonly number[], current: readonly Span[]): number[] {
  const from = sessions.findIndex(s => current.filter(c => c.first <= s).length * 2 >= current.length);
  return from < 0 ? [] : sessions.slice(from);
}

const EMPTY: BrokerRotationComputation = { asOf: null, windows: { recent: [], base: [], timing: [] }, stocks: [], reports: [], skipped: 0 };

/** `db` is the market database, `ax` the Arthara one. */
export function brokerRotation(db: Db, ax: Db): BrokerRotationComputation {
  const spans: Span[] = [];
  for (const [code, c] of allCoverage(ax, 'brokers')) if (c.first !== null && c.through !== null) spans.push({ code, first: c.first, through: c.through });
  const asOf = rotationAsOf(spans);
  if (asOf === null) return EMPTY;
  const current = spans.filter(s => s.through >= asOf);
  const sessions = coveredSessions(sessionsThrough(db, ROTATION.recentSessions + ROTATION.baseSessions, asOf), current);
  if (sessions.length === 0) return { ...EMPTY, asOf, skipped: spans.length };
  const windows = rotationWindows(sessions);
  // A stock whose rows start inside the windows would read as flat where it is only unknown, so it is left out.
  const codes = current.filter(s => s.first <= sessions[0]).map(s => s.code);

  // Sum both desks (local + foreign) in SQL so we halve row count and avoid spreading millions of objects in JS.
  const rowsOf = ax.prepare(
    'SELECT date, broker, sum(buy_val) AS buyVal, sum(sell_val) AS sellVal FROM broker_rows WHERE code = ? AND date >= ? AND date <= ? GROUP BY date, broker',
  );
  function* rows(): Generator<FlowRow> {
    const reusable: FlowRow = { code: '', date: 0, broker: '', buyVal: 0, sellVal: 0 };
    for (const code of codes) {
      reusable.code = code;
      for (const r of rowsOf.iterate(code, sessions[0], asOf) as IterableIterator<Omit<FlowRow, 'code'>>) {
        reusable.date = r.date;
        reusable.broker = r.broker;
        reusable.buyVal = r.buyVal;
        reusable.sellVal = r.sellVal;
        yield reusable;
      }
    }
  }
  const flows = aggregateFlows(rows(), windows);

  // Pre-filter by ROTATION.minTurnover before fetching 275 daily bars and computing priceState (skips 40-60% of stocks).
  const barsOf = db.prepare(codeBarsSql(['date', 'close', 'adj_close AS adjClose', 'volume', 'suspect'], { order: 'DESC', range: true, limit: true }));
  const states = new Map<string, StockState>();
  for (const [code, f] of flows) {
    if (f.turnover5 < ROTATION.minTurnover) continue;
    const bars = (barsOf.all({ code, from: 0, to: asOf, limit: STATE_BARS }) as (StateBar & { suspect: number })[]).filter(b => b.suspect === 0).reverse();
    const state = priceState(bars, asOf, windows.timing);
    if (state) states.set(code, state);
  }
  const views = stockViews(flows, states);

  const names = new Map((db.prepare("SELECT code, name FROM tickers WHERE market = 'IDX'").all() as { code: string; name: string }[]).map(t => [t.code, t.name]));
  const stocks: RotationStock[] = [];
  const brokers = new Set<string>();
  for (const [code, v] of views) {
    const page = (f: BrokerFlow): StockBrokerFlow => ({
      broker: f.broker, net5: net5(f), net15: net15(f), delta: delta(net5(f), net15(f), windows.recent.length, windows.base.length),
      conviction: conviction(f.buy5, f.sell5) ?? 0, footprint: footprint(net5(f), v.flows.turnover5) ?? 0, daily: f.daily,
    });
    const byNet: StockBrokerFlow[] = [];
    for (const f of v.flows.brokers.values()) {
      brokers.add(f.broker);
      byNet.push(page(f));
    }
    byNet.sort((a, b) => b.net5 - a.net5);
    const buying = byNet.filter(f => f.net5 > 0), selling = byNet.filter(f => f.net5 < 0).reverse();
    stocks.push({
      code, name: names.get(code) ?? code, state: v.state, turnover5: v.flows.turnover5, buyers: v.buyers, sellers: v.sellers,
      nBuy: buying.length, nSell: selling.length, buy: buying.slice(0, STOCK_PAGE_BROKERS), sell: selling.slice(0, STOCK_PAGE_BROKERS),
    });
  }
  stocks.sort((a, b) => b.turnover5 - a.turnover5 || (a.code < b.code ? -1 : 1));
  const reports = buildBrokerReports(brokers, views, flows, windows).sort((a, b) => b.gross5 - a.gross5 || (a.broker < b.broker ? -1 : 1));
  return { asOf, windows, stocks, reports, skipped: spans.length - views.size };
}

const YIELD_BUDGET_MS = 12;

/** Cooperative async version of `brokerRotation` for the interactive worker: yields every ~12 ms so chart scans preempt it. */
export async function brokerRotationAsync(db: Db, ax: Db): Promise<BrokerRotationComputation> {
  const spans: Span[] = [];
  for (const [code, c] of allCoverage(ax, 'brokers')) if (c.first !== null && c.through !== null) spans.push({ code, first: c.first, through: c.through });
  const asOf = rotationAsOf(spans);
  if (asOf === null) return EMPTY;
  const current = spans.filter(s => s.through >= asOf);
  const sessions = coveredSessions(sessionsThrough(db, ROTATION.recentSessions + ROTATION.baseSessions, asOf), current);
  if (sessions.length === 0) return { ...EMPTY, asOf, skipped: spans.length };
  const windows = rotationWindows(sessions);
  const codes = current.filter(s => s.first <= sessions[0]).map(s => s.code);

  const rowsOf = ax.prepare(
    'SELECT date, broker, sum(buy_val) AS buyVal, sum(sell_val) AS sellVal FROM broker_rows WHERE code = ? AND date >= ? AND date <= ? GROUP BY date, broker',
  );
  function* rows(): Generator<FlowRow> {
    const reusable: FlowRow = { code: '', date: 0, broker: '', buyVal: 0, sellVal: 0 };
    for (const code of codes) {
      reusable.code = code;
      for (const r of rowsOf.iterate(code, sessions[0], asOf) as IterableIterator<Omit<FlowRow, 'code'>>) {
        reusable.date = r.date;
        reusable.broker = r.broker;
        reusable.buyVal = r.buyVal;
        reusable.sellVal = r.sellVal;
        yield reusable;
      }
    }
  }
  const flows = aggregateFlows(rows(), windows);
  await new Promise(resolve => setImmediate(resolve));

  const barsOf = db.prepare(codeBarsSql(['date', 'close', 'adj_close AS adjClose', 'volume', 'suspect'], { order: 'DESC', range: true, limit: true }));
  const states = new Map<string, StockState>();
  let sliceStart = performance.now();
  let seen = 0;
  for (const [code, f] of flows) {
    if (f.turnover5 < ROTATION.minTurnover) continue;
    const bars = (barsOf.all({ code, from: 0, to: asOf, limit: STATE_BARS }) as (StateBar & { suspect: number })[]).filter(b => b.suspect === 0).reverse();
    const state = priceState(bars, asOf, windows.timing);
    if (state) states.set(code, state);
    if ((++seen & 31) === 0 && performance.now() - sliceStart >= YIELD_BUDGET_MS) {
      await new Promise(resolve => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
  await new Promise(resolve => setImmediate(resolve));
  const views = stockViews(flows, states);

  const names = new Map((db.prepare("SELECT code, name FROM tickers WHERE market = 'IDX'").all() as { code: string; name: string }[]).map(t => [t.code, t.name]));
  const stocks: RotationStock[] = [];
  const brokers = new Set<string>();
  for (const [code, v] of views) {
    const page = (f: BrokerFlow): StockBrokerFlow => ({
      broker: f.broker, net5: net5(f), net15: net15(f), delta: delta(net5(f), net15(f), windows.recent.length, windows.base.length),
      conviction: conviction(f.buy5, f.sell5) ?? 0, footprint: footprint(net5(f), v.flows.turnover5) ?? 0, daily: f.daily,
    });
    const byNet: StockBrokerFlow[] = [];
    for (const f of v.flows.brokers.values()) {
      brokers.add(f.broker);
      byNet.push(page(f));
    }
    byNet.sort((a, b) => b.net5 - a.net5);
    const buying = byNet.filter(f => f.net5 > 0), selling = byNet.filter(f => f.net5 < 0).reverse();
    stocks.push({
      code, name: names.get(code) ?? code, state: v.state, turnover5: v.flows.turnover5, buyers: v.buyers, sellers: v.sellers,
      nBuy: buying.length, nSell: selling.length, buy: buying.slice(0, STOCK_PAGE_BROKERS), sell: selling.slice(0, STOCK_PAGE_BROKERS),
    });
  }
  stocks.sort((a, b) => b.turnover5 - a.turnover5 || (a.code < b.code ? -1 : 1));
  const reports = buildBrokerReports(brokers, views, flows, windows).sort((a, b) => b.gross5 - a.gross5 || (a.broker < b.broker ? -1 : 1));
  return { asOf, windows, stocks, reports, skipped: spans.length - views.size };
}
