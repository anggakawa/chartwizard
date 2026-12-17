// One-time, lossless migration of legacy paper trading tables (market.sqlite) into
// v2 journal trading books. Legacy tables are treated as a read-only archive.
import type { Db } from '../db/open';
import {
  calculateFeeBreakdown,
  currencyScale,
  notionalMinor,
  toMinor,
} from '../../shared/trading/money';
import { IDX_RULEBOOK_VERSION, legacyFeeSchedule } from '../../shared/trading/rulebook';
import { dayOf } from '../../shared/bar-time';
import type {
  Currency,
  TradingBook,
  TradingCashEntry,
  TradingExitReason,
  TradingOrder,
  TradingOrderSide,
  TradingOrderType,
  TradingPosition,
  TradingPositionSide,
  TradingTrade,
} from '../../shared/trading/types';
import { hasCommand, insertBook } from './repository';

export type LegacyMigrationResult = { migrated: TradingBook[]; skipped: boolean };

const MIGRATION_KEY = 'legacy:paper:migration:v1';
const MIN_VALID_BAR_TIME = 19_000_101; // matches isBarTime in shared/paper.ts

type LegacyAccountRow = {
  currency: Currency;
  starting_balance: number;
  balance: number;
  fee_bps: number;
  updated_at: number;
};

type LegacyPositionRow = {
  id: string;
  currency: Currency;
  code: string;
  side: TradingPositionSide;
  qty: number;
  avg_entry: number;
  sl: number | null;
  tp: number | null;
  opened_at: number;
  last_eval_bar_time: number;
};

type LegacyOrderRow = {
  id: string;
  currency: Currency;
  code: string;
  side: TradingOrderSide;
  order_type: TradingOrderType;
  qty: number;
  price: number;
  sl: number | null;
  tp: number | null;
  created_at: number;
  last_eval_bar_time: number;
};

type LegacyTradeRow = {
  id: string;
  currency: Currency;
  code: string;
  side: TradingPositionSide;
  qty: number;
  entry_price: number;
  exit_price: number;
  entry_time: number;
  exit_time: number;
  gross_pnl: number;
  fees: number;
  net_pnl: number;
  return_pct: number;
  exit_reason: TradingExitReason;
};

function tableExists(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
  );
}

function readRows<T>(db: Db, table: string, sql: string): T[] {
  if (!tableExists(db, table)) return [];
  return db.prepare(sql).all() as T[];
}

function acquiredDateOf(openedAt: number): number {
  return Number.isInteger(openedAt) && openedAt > MIN_VALID_BAR_TIME ? dayOf(openedAt) : 0;
}

export function migrateLegacyPaper(deps: { marketDb: Db; journalDb: Db; nowMs?: number }): LegacyMigrationResult {
  const { marketDb, journalDb } = deps;
  const nowMs = deps.nowMs ?? Date.now();

  if (hasCommand(journalDb, MIGRATION_KEY)) {
    return { migrated: [], skipped: true };
  }

  // Read every legacy row directly with SQL (no LIMIT) so nothing is truncated.
  const accounts = readRows<LegacyAccountRow>(
    marketDb,
    'paper_accounts',
    `SELECT currency, starting_balance, balance, fee_bps, updated_at
       FROM paper_accounts ORDER BY currency ASC`,
  );
  const positions = readRows<LegacyPositionRow>(
    marketDb,
    'paper_positions',
    `SELECT id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time
       FROM paper_positions ORDER BY opened_at DESC`,
  );
  const orders = readRows<LegacyOrderRow>(
    marketDb,
    'paper_orders',
    `SELECT id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time
       FROM paper_orders ORDER BY created_at DESC`,
  );
  const trades = readRows<LegacyTradeRow>(
    marketDb,
    'paper_trades',
    `SELECT id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
            gross_pnl, fees, net_pnl, return_pct, exit_reason
       FROM paper_trades ORDER BY exit_time ASC, rowid ASC`,
  );

  return journalDb
    .transaction((): LegacyMigrationResult => {
      // Re-check inside the immediate transaction in case another connection committed first.
      if (hasCommand(journalDb, MIGRATION_KEY)) {
        return { migrated: [], skipped: true };
      }

      const books: TradingBook[] = [];

      for (const account of accounts) {
        const currency = account.currency;
        const bookId = `legacy-paper-${currency}`;
        const startingCashMinor = toMinor(account.starting_balance, currency);
        const cashMinor = toMinor(account.balance, currency);
        const feeSchedule = legacyFeeSchedule(account.fee_bps);

        const bookPositions: TradingPosition[] = positions
          .filter((row) => row.currency === currency)
          .map((row) => {
            const sl = row.sl;
            return {
              id: `legacy-pos-${row.id}`,
              bookId,
              code: row.code,
              side: row.side,
              qty: row.qty,
              avgEntry: row.avg_entry,
              sl,
              tp: row.tp,
              openedAt: row.opened_at,
              lastEvalBarTime: row.last_eval_bar_time,
              tradeId: `legacy-trade-${row.id}`,
              initialStop: sl,
              initialRiskMinor:
                sl != null
                  ? Math.max(
                      0,
                      Math.round(Math.abs(row.avg_entry - sl) * row.qty * 10 ** currencyScale(currency)),
                    )
                  : null,
              entryFeesMinor: 0,
              costMinor: notionalMinor(row.qty, row.avg_entry, currency),
              lots: [
                {
                  qty: row.qty,
                  price: row.avg_entry,
                  acquiredDate: acquiredDateOf(row.opened_at),
                  settleDate: 0,
                },
              ],
            };
          });

        const bookOrders: TradingOrder[] = orders
          .filter((row) => row.currency === currency)
          .map((row) => {
            const orderNotional = notionalMinor(row.qty, row.price, currency);
            return {
              id: row.id,
              bookId,
              code: row.code,
              side: row.side,
              orderType: row.order_type,
              qty: row.qty,
              price: row.price,
              sl: row.sl,
              tp: row.tp,
              status: 'open',
              createdAt: row.created_at,
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
              lastEvalBarTime: row.last_eval_bar_time,
              filledQty: 0,
              avgFillPrice: null,
              filledAt: null,
              closedAtMs: null,
              rejectReason: null,
              board: 'main',
              rulebookVersion: IDX_RULEBOOK_VERSION,
              feeSchedule,
              reserveMinor:
                row.side === 'buy'
                  ? orderNotional + calculateFeeBreakdown(orderNotional, 'buy', feeSchedule).total
                  : 0,
            };
          });

        const closedTrades: TradingTrade[] = trades
          .filter((row) => row.currency === currency)
          .map((row) => ({
            id: row.id,
            bookId,
            code: row.code,
            side: row.side,
            status: 'closed',
            qty: row.qty,
            closedQty: row.qty,
            avgEntry: row.entry_price,
            avgExit: row.exit_price,
            entryTime: row.entry_time,
            exitTime: row.exit_time,
            entryNotionalMinor: notionalMinor(row.qty, row.entry_price, currency),
            exitNotionalMinor: notionalMinor(row.qty, row.exit_price, currency),
            entryFeesMinor: toMinor(row.fees, currency),
            exitFeesMinor: 0,
            grossPnlMinor: toMinor(row.gross_pnl, currency),
            feesMinor: toMinor(row.fees, currency),
            netPnlMinor: toMinor(row.net_pnl, currency),
            returnPct: row.return_pct,
            exitReason: row.exit_reason,
            initialStop: null,
            initialRiskMinor: null,
            rMultiple: null,
            lowestPrice: null,
            highestPrice: null,
            maeMinor: null,
            mfeMinor: null,
          }));
        // Every migrated open position needs an open trade episode; otherwise closing it later has no trade row to
        // update and its realized P&L/history disappears.
        const openTrades: TradingTrade[] = bookPositions.map((pos) => ({
          id: pos.tradeId,
          bookId,
          code: pos.code,
          side: pos.side,
          status: 'open',
          qty: pos.qty,
          closedQty: 0,
          avgEntry: pos.avgEntry,
          avgExit: null,
          entryTime: pos.openedAt,
          exitTime: null,
          entryNotionalMinor: pos.costMinor,
          exitNotionalMinor: 0,
          entryFeesMinor: 0,
          exitFeesMinor: 0,
          grossPnlMinor: 0,
          feesMinor: 0,
          netPnlMinor: 0,
          returnPct: 0,
          exitReason: null,
          initialStop: pos.initialStop,
          initialRiskMinor: pos.initialRiskMinor,
          rMultiple: null,
          lowestPrice: null,
          highestPrice: null,
          maeMinor: null,
          mfeMinor: null,
        }));
        const bookTrades: TradingTrade[] = [...closedTrades, ...openTrades];

        const cashEntries: TradingCashEntry[] = [
          {
            id: `legacy-cash-${currency}`,
            bookId,
            kind: 'adjustment',
            amountMinor: cashMinor - startingCashMinor,
            tradeDate: 0,
            settleDate: null,
            fillId: null,
            tradeId: null,
            recordedAtMs: nowMs,
            note: 'Migrated legacy paper balance',
          },
        ];

        books.push({
          id: bookId,
          name: `Legacy Paper (${currency})`,
          kind: 'paper',
          currency,
          status: 'active',
          startingCashMinor,
          cashMinor,
          allowShort: true,
          settlementPolicy: currency === 'IDR' ? 'day-trade' : 'instant',
          feeSchedule,
          rulebookVersion: IDX_RULEBOOK_VERSION,
          board: 'main',
          version: 0,
          createdAt: account.updated_at || nowMs,
          updatedAt: nowMs,
          archivedAt: null,
          positions: bookPositions,
          orders: bookOrders,
          trades: bookTrades,
          fills: [],
          cashEntries,
          lastCloses: {},
        });
      }

      for (const book of books) {
        insertBook(journalDb, book, 'migration');
      }

      journalDb
        .prepare(
          `INSERT INTO trading_commands (key, book_id, applied_at, result_version)
           VALUES (?, 'system', ?, 0)`,
        )
        .run(MIGRATION_KEY, nowMs);

      return { migrated: books, skipped: false };
    })
    .immediate();
}
