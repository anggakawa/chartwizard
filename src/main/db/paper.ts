// SQLite persistence for the live paper-trading portfolio (stored in market.sqlite, Migration #8).
import {
  DEFAULT_FEE_BPS,
  DEFAULT_PAPER_BALANCE,
  PAPER_CURRENCIES,
  type ExitReason,
  type OrderSide,
  type PaperAccount,
  type PaperCurrency,
  type PaperOrder,
  type PaperPosition,
  type PaperState,
  type PaperTrade,
  type PendingOrderType,
  type PositionSide,
} from '../../shared/paper';
import { codeBarsSql } from './bars';
import type { Db } from './open';

type AccountRow = { currency: PaperCurrency; starting_balance: number; balance: number; fee_bps: number; updated_at: number };
type PositionRow = {
  id: string; currency: PaperCurrency; code: string; side: PositionSide; qty: number; avg_entry: number;
  sl: number | null; tp: number | null; opened_at: number; last_eval_bar_time: number;
};
type OrderRow = {
  id: string; currency: PaperCurrency; code: string; side: OrderSide; order_type: PendingOrderType; qty: number;
  price: number; sl: number | null; tp: number | null; created_at: number; last_eval_bar_time: number;
};
type TradeRow = {
  id: string; currency: PaperCurrency; code: string; side: PositionSide; qty: number; entry_price: number;
  exit_price: number; entry_time: number; exit_time: number; gross_pnl: number; fees: number; net_pnl: number;
  return_pct: number; exit_reason: ExitReason;
};

/** Ensures both virtual currency wallets (`IDR` and `USD`) exist in `paper_accounts`. */
export function ensurePaperAccounts(db: Db, nowMs = Date.now()): void {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const c of PAPER_CURRENCIES) {
    ins.run(c, DEFAULT_PAPER_BALANCE[c], DEFAULT_PAPER_BALANCE[c], DEFAULT_FEE_BPS, nowMs);
  }
}

/** Reads the complete live paper-trading state from SQLite. */
export function readPaperState(db: Db, nowMs = Date.now()): PaperState {
  ensurePaperAccounts(db, nowMs);
  const accRows = db.prepare('SELECT currency, starting_balance, balance, fee_bps, updated_at FROM paper_accounts').all() as AccountRow[];
  const accounts = {} as Record<PaperCurrency, PaperAccount>;
  for (const r of accRows) {
    accounts[r.currency] = {
      currency: r.currency,
      startingBalance: r.starting_balance,
      balance: r.balance,
      feeBps: r.fee_bps,
      updatedAt: r.updated_at,
    };
  }
  const posRows = db.prepare(
    'SELECT id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time FROM paper_positions ORDER BY opened_at DESC',
  ).all() as PositionRow[];
  const positions: PaperPosition[] = posRows.map(r => ({
    id: r.id,
    currency: r.currency,
    code: r.code,
    side: r.side,
    qty: r.qty,
    avgEntry: r.avg_entry,
    sl: r.sl,
    tp: r.tp,
    openedAt: r.opened_at,
    lastEvalBarTime: r.last_eval_bar_time,
  }));

  const ordRows = db.prepare(
    'SELECT id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time FROM paper_orders ORDER BY created_at DESC',
  ).all() as OrderRow[];
  const orders: PaperOrder[] = ordRows.map(r => ({
    id: r.id,
    currency: r.currency,
    code: r.code,
    side: r.side,
    orderType: r.order_type,
    qty: r.qty,
    price: r.price,
    sl: r.sl,
    tp: r.tp,
    createdAt: r.created_at,
    lastEvalBarTime: r.last_eval_bar_time,
  }));

  const tradeRows = db.prepare(
    `SELECT id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
            gross_pnl, fees, net_pnl, return_pct, exit_reason
     FROM paper_trades ORDER BY exit_time DESC, rowid DESC LIMIT 2000`,
  ).all() as TradeRow[];
  const trades: PaperTrade[] = tradeRows.map(r => ({
    id: r.id,
    currency: r.currency,
    code: r.code,
    side: r.side,
    qty: r.qty,
    entryPrice: r.entry_price,
    exitPrice: r.exit_price,
    entryTime: r.entry_time,
    exitTime: r.exit_time,
    grossPnl: r.gross_pnl,
    fees: r.fees,
    netPnl: r.net_pnl,
    returnPct: r.return_pct,
    exitReason: r.exit_reason,
  }));

  return { accounts, positions, orders, trades };
}

/**
 * Replaces the persisted paper-trading tables with `state` inside a single immediate transaction.
 * Paper portfolios hold tens of positions/orders and hundreds of trades, so a clean transactional sync
 * keeps the pure engine (`src/paper/`) the single source of truth with zero drift.
 */
export function writePaperState(db: Db, state: PaperState): void {
  db.transaction(() => {
    const upsertAcc = db.prepare(
      `INSERT INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at)
       VALUES (@currency, @startingBalance, @balance, @feeBps, @updatedAt)
       ON CONFLICT(currency) DO UPDATE SET
         starting_balance = excluded.starting_balance,
         balance = excluded.balance,
         fee_bps = excluded.fee_bps,
         updated_at = excluded.updated_at`,
    );
    for (const c of PAPER_CURRENCIES) upsertAcc.run(state.accounts[c]);

    db.prepare('DELETE FROM paper_positions').run();
    const insPos = db.prepare(
      `INSERT INTO paper_positions (id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time)
       VALUES (@id, @currency, @code, @side, @qty, @avgEntry, @sl, @tp, @openedAt, @lastEvalBarTime)`,
    );
    for (const p of state.positions) insPos.run(p);

    db.prepare('DELETE FROM paper_orders').run();
    const insOrd = db.prepare(
      `INSERT INTO paper_orders (id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time)
       VALUES (@id, @currency, @code, @side, @orderType, @qty, @price, @sl, @tp, @createdAt, @lastEvalBarTime)`,
    );
    for (const o of state.orders) insOrd.run(o);

    db.prepare('DELETE FROM paper_trades').run();
    const insTrade = db.prepare(
      `INSERT INTO paper_trades (
         id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
         gross_pnl, fees, net_pnl, return_pct, exit_reason
       ) VALUES (
         @id, @currency, @code, @side, @qty, @entryPrice, @exitPrice, @entryTime, @exitTime,
         @grossPnl, @fees, @netPnl, @returnPct, @exitReason
       )`,
    );
    // Insert oldest first so `rowid DESC` matches newest-first order when two trades share a barTime.
    for (let i = state.trades.length - 1; i >= 0; i--) insTrade.run(state.trades[i]);
  }).immediate();
}

/** Distinct ticker codes currently holding an open position or a pending order. */
export function activePaperCodes(db: Db): string[] {
  const rows = db.prepare(
    'SELECT DISTINCT code FROM (SELECT code FROM paper_positions UNION SELECT code FROM paper_orders)',
  ).pluck().all() as string[];
  return rows;
}

/** The day of `code`'s latest stored bar, today's live one included; undefined when none is stored. */
export function latestPaperBarDate(db: Db, code: string): number | undefined {
  return db.prepare(codeBarsSql(['date'], { order: 'DESC', limit: true })).pluck().get({ code, limit: 1 }) as number | undefined;
}

/** Latest adjusted close from `bars_daily` + `bars_live` for each requested code via primary-key seek. */
export function latestPaperMarkPrices(db: Db, codes: readonly string[]): Record<string, number> {
  const stmt = db.prepare(codeBarsSql(['date', 'adj_close AS adjClose'], { order: 'DESC', limit: true }));
  const marks: Record<string, number> = {};
  for (const code of codes) {
    const row = stmt.get({ code, limit: 1 }) as { adjClose: number } | undefined;
    const v = row?.adjClose;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) marks[code] = v;
  }
  return marks;
}
