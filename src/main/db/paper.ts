// SQLite persistence for the live paper-trading portfolio (stored in market.sqlite, Migration #8, extended by #10).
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

type AccountRow = {
  currency: PaperCurrency; starting_balance: number; balance: number; fee_bps: number;
  sell_fee_bps: number | null; idx_long_only: number; respect_limits: number; updated_at: number;
};
type PositionRow = {
  id: string; currency: PaperCurrency; code: string; side: PositionSide; qty: number; avg_entry: number;
  sl: number | null; tp: number | null; opened_at: number; last_eval_bar_time: number;
  entry_tags_json: string | null; entry_note: string | null;
};
type OrderRow = {
  id: string; currency: PaperCurrency; code: string; side: OrderSide; order_type: PendingOrderType; qty: number;
  price: number; sl: number | null; tp: number | null; created_at: number; last_eval_bar_time: number;
  tags_json: string | null; note: string | null;
};
type TradeRow = {
  id: string; currency: PaperCurrency; code: string; side: PositionSide; qty: number; entry_price: number;
  exit_price: number; entry_time: number; exit_time: number; gross_pnl: number; fees: number; net_pnl: number;
  return_pct: number; exit_reason: ExitReason; tags_json: string | null; note: string | null;
};

function parseTagsJson(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Ensures both virtual currency wallets (`IDR` and `USD`) exist in `paper_accounts`. */
export function ensurePaperAccounts(db: Db, nowMs = Date.now()): void {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO paper_accounts (
       currency, starting_balance, balance, fee_bps, idx_long_only, respect_limits, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const c of PAPER_CURRENCIES) {
    const idxDefault = c === 'IDR' ? 1 : 0;
    ins.run(c, DEFAULT_PAPER_BALANCE[c], DEFAULT_PAPER_BALANCE[c], DEFAULT_FEE_BPS, idxDefault, idxDefault, nowMs);
  }
}

/** Reads the complete live paper-trading state from SQLite. */
export function readPaperState(db: Db, nowMs = Date.now()): PaperState {
  ensurePaperAccounts(db, nowMs);
  const accRows = db.prepare(
    `SELECT currency, starting_balance, balance, fee_bps, sell_fee_bps, idx_long_only, respect_limits, updated_at
     FROM paper_accounts`,
  ).all() as AccountRow[];
  const accounts = {} as Record<PaperCurrency, PaperAccount>;
  for (const r of accRows) {
    accounts[r.currency] = {
      currency: r.currency,
      startingBalance: r.starting_balance,
      balance: r.balance,
      feeBps: r.fee_bps,
      ...(r.sell_fee_bps !== null && r.sell_fee_bps !== undefined ? { sellFeeBps: r.sell_fee_bps } : {}),
      idxLongOnly: r.idx_long_only !== 0,
      respectLimits: r.respect_limits !== 0,
      updatedAt: r.updated_at,
    };
  }
  const posRows = db.prepare(
    'SELECT id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time, entry_tags_json, entry_note FROM paper_positions ORDER BY opened_at DESC',
  ).all() as PositionRow[];
  const positions: PaperPosition[] = posRows.map(r => {
    const entryTags = parseTagsJson(r.entry_tags_json);
    const entryNote = typeof r.entry_note === 'string' ? r.entry_note : '';
    return {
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
      ...(entryTags.length > 0 ? { entryTags } : {}),
      ...(entryNote !== '' ? { entryNote } : {}),
    };
  });

  const ordRows = db.prepare(
    'SELECT id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time, tags_json, note FROM paper_orders ORDER BY created_at DESC',
  ).all() as OrderRow[];
  const orders: PaperOrder[] = ordRows.map(r => {
    const tags = parseTagsJson(r.tags_json);
    const note = typeof r.note === 'string' ? r.note : '';
    return {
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
      ...(tags.length > 0 ? { tags } : {}),
      ...(note !== '' ? { note } : {}),
    };
  });

  const tradeRows = db.prepare(
    `SELECT id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
            gross_pnl, fees, net_pnl, return_pct, exit_reason, tags_json, note
     FROM paper_trades ORDER BY exit_time DESC, rowid DESC LIMIT 2000`,
  ).all() as TradeRow[];
  const trades: PaperTrade[] = tradeRows.map(r => {
    const tags = parseTagsJson(r.tags_json);
    const note = typeof r.note === 'string' ? r.note : '';
    return {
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
      ...(tags.length > 0 ? { tags } : {}),
      ...(note !== '' ? { note } : {}),
    };
  });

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
      `INSERT INTO paper_accounts (
         currency, starting_balance, balance, fee_bps, sell_fee_bps, idx_long_only, respect_limits, updated_at
       ) VALUES (
         @currency, @startingBalance, @balance, @feeBps, @sellFeeBps, @idxLongOnly, @respectLimits, @updatedAt
       )
       ON CONFLICT(currency) DO UPDATE SET
         starting_balance = excluded.starting_balance,
         balance = excluded.balance,
         fee_bps = excluded.fee_bps,
         sell_fee_bps = excluded.sell_fee_bps,
         idx_long_only = excluded.idx_long_only,
         respect_limits = excluded.respect_limits,
         updated_at = excluded.updated_at`,
    );
    for (const c of PAPER_CURRENCIES) {
      const a = state.accounts[c];
      const idxDefault = c === 'IDR' ? 1 : 0;
      upsertAcc.run({
        currency: c,
        startingBalance: a.startingBalance,
        balance: a.balance,
        feeBps: a.feeBps,
        sellFeeBps: a.sellFeeBps ?? null,
        idxLongOnly: a.idxLongOnly === undefined ? idxDefault : a.idxLongOnly ? 1 : 0,
        respectLimits: a.respectLimits === undefined ? idxDefault : a.respectLimits ? 1 : 0,
        updatedAt: a.updatedAt,
      });
    }

    db.prepare('DELETE FROM paper_positions').run();
    const insPos = db.prepare(
      `INSERT INTO paper_positions (
         id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time, entry_tags_json, entry_note
       ) VALUES (
         @id, @currency, @code, @side, @qty, @avgEntry, @sl, @tp, @openedAt, @lastEvalBarTime, @entryTagsJson, @entryNote
       )`,
    );
    for (const p of state.positions) {
      insPos.run({
        id: p.id,
        currency: p.currency,
        code: p.code,
        side: p.side,
        qty: p.qty,
        avgEntry: p.avgEntry,
        sl: p.sl,
        tp: p.tp,
        openedAt: p.openedAt,
        lastEvalBarTime: p.lastEvalBarTime,
        entryTagsJson: JSON.stringify(p.entryTags ?? []),
        entryNote: p.entryNote ?? '',
      });
    }

    db.prepare('DELETE FROM paper_orders').run();
    const insOrd = db.prepare(
      `INSERT INTO paper_orders (
         id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time, tags_json, note
       ) VALUES (
         @id, @currency, @code, @side, @orderType, @qty, @price, @sl, @tp, @createdAt, @lastEvalBarTime, @tagsJson, @note
       )`,
    );
    for (const o of state.orders) {
      insOrd.run({
        id: o.id,
        currency: o.currency,
        code: o.code,
        side: o.side,
        orderType: o.orderType,
        qty: o.qty,
        price: o.price,
        sl: o.sl,
        tp: o.tp,
        createdAt: o.createdAt,
        lastEvalBarTime: o.lastEvalBarTime,
        tagsJson: JSON.stringify(o.tags ?? []),
        note: o.note ?? '',
      });
    }

    db.prepare('DELETE FROM paper_trades').run();
    const insTrade = db.prepare(
      `INSERT INTO paper_trades (
         id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
         gross_pnl, fees, net_pnl, return_pct, exit_reason, tags_json, note
       ) VALUES (
         @id, @currency, @code, @side, @qty, @entryPrice, @exitPrice, @entryTime, @exitTime,
         @grossPnl, @fees, @netPnl, @returnPct, @exitReason, @tagsJson, @note
       )`,
    );
    // Insert oldest first so `rowid DESC` matches newest-first order when two trades share a barTime.
    for (let i = state.trades.length - 1; i >= 0; i--) {
      const t = state.trades[i];
      insTrade.run({
        id: t.id,
        currency: t.currency,
        code: t.code,
        side: t.side,
        qty: t.qty,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        grossPnl: t.grossPnl,
        fees: t.fees,
        netPnl: t.netPnl,
        returnPct: t.returnPct,
        exitReason: t.exitReason,
        tagsJson: JSON.stringify(t.tags ?? []),
        note: t.note ?? '',
      });
    }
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
