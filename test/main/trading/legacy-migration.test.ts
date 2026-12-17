import { describe, expect, it } from 'vitest';
import { openDb, type Db } from '../../../src/main/db/open';
import { openJournalDb } from '../../../src/main/db/journal';
import { migrateLegacyPaper } from '../../../src/main/trading/legacy-migration';
import { getBook, hasCommand, listBookEvents, listBooks } from '../../../src/main/trading/repository';
import { IDX_RULEBOOK_VERSION } from '../../../src/shared/trading/rulebook';

const MARKER_KEY = 'legacy:paper:migration:v1';

function seedIdrAccount(db: Db): void {
  db.prepare(
    `INSERT INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run('IDR', 100_000_000, 100_250_000, 15, 1_700_000_000_000);

  db.prepare(
    `INSERT INTO paper_positions
       (id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('pos-1', 'IDR', 'BBCA', 'long', 1000, 9000, 8600, null, 202601051000, 202601051500);

  db.prepare(
    `INSERT INTO paper_orders
       (id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('ord-1', 'IDR', 'BBRI', 'buy', 'limit', 500, 4500, 4300, 5000, 202601061000, 202601061000);
}

function seedTrades(db: Db, count: number, currency: 'IDR' | 'USD' = 'IDR'): void {
  const ins = db.prepare(
    `INSERT INTO paper_trades
       (id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
        gross_pnl, fees, net_pnl, return_pct, exit_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const base = 202601000000 + i;
      if (currency === 'IDR') {
        ins.run(`trd-${i}`, 'IDR', 'BBCA', 'long', 100, 9000, 9100, base, base + 1, 10_000, 27, 9_973, 1.11, 'tp');
      } else {
        ins.run(`usd-trd-${i}`, 'USD', 'AAPL', 'long', 10, 200, 210, base, base + 1, 100, 3.15, 96.85, 5, 'manual');
      }
    }
  })();
}

describe('legacy paper migration', () => {
  it('migrates IDR account: all trades, position, order, cash entry and archive tables untouched', () => {
    const marketDb = openDb(':memory:');
    const journalDb = openJournalDb(':memory:');
    seedIdrAccount(marketDb);
    seedTrades(marketDb, 2105);

    const nowMs = 1_800_000_000_000;
    const result = migrateLegacyPaper({ marketDb, journalDb, nowMs });

    expect(result.skipped).toBe(false);
    expect(result.migrated).toHaveLength(1);
    const book = result.migrated[0];

    expect(book).toMatchObject({
      id: 'legacy-paper-IDR',
      name: 'Legacy Paper (IDR)',
      kind: 'paper',
      currency: 'IDR',
      status: 'active',
      startingCashMinor: 100_000_000,
      cashMinor: 100_250_000,
      allowShort: true,
      settlementPolicy: 'day-trade',
      rulebookVersion: IDX_RULEBOOK_VERSION,
      board: 'main',
      version: 0,
      createdAt: 1_700_000_000_000,
      updatedAt: nowMs,
      archivedAt: null,
      lastCloses: {},
      fills: [],
    });

    expect(book.feeSchedule).toMatchObject({
      id: 'legacy-bps',
      buyBps: 15,
      sellBps: 15,
      statutory: false,
    });

    // Position
    expect(book.positions).toHaveLength(1);
    expect(book.positions[0]).toEqual({
      id: 'legacy-pos-pos-1',
      bookId: 'legacy-paper-IDR',
      code: 'BBCA',
      side: 'long',
      qty: 1000,
      avgEntry: 9000,
      sl: 8600,
      tp: null,
      openedAt: 202601051000,
      lastEvalBarTime: 202601051500,
      tradeId: 'legacy-trade-pos-1',
      initialStop: 8600,
      initialRiskMinor: 400_000,
      entryFeesMinor: 0,
      costMinor: 9_000_000,
      lots: [{ qty: 1000, price: 9000, acquiredDate: 20260105, settleDate: 0 }],
    });

    // Pending order (limit buy, with reserve including legacy commission)
    expect(book.orders).toHaveLength(1);
    expect(book.orders[0]).toMatchObject({
      id: 'ord-1',
      bookId: 'legacy-paper-IDR',
      code: 'BBRI',
      side: 'buy',
      orderType: 'limit',
      qty: 500,
      price: 4500,
      sl: 4300,
      tp: 5000,
      status: 'open',
      createdAt: 202601061000,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      lastEvalBarTime: 202601061000,
      filledQty: 0,
      avgFillPrice: null,
      filledAt: null,
      closedAtMs: null,
      rejectReason: null,
      board: 'main',
      rulebookVersion: IDX_RULEBOOK_VERSION,
      reserveMinor: 2_250_000 + 3375, // 2,250,000 notional + round(2,250,000 * 15 / 10000)
    });
    expect(book.orders[0].feeSchedule).toEqual(book.feeSchedule);

    // All 2105 closed trades migrated (no 2000-row truncation), plus one open episode for the open position.
    expect(book.trades).toHaveLength(2106);
    const closed = book.trades.filter(t => t.status === 'closed');
    expect(closed).toHaveLength(2105);
    const tradeIds = new Set(closed.map((t) => t.id));
    expect(tradeIds.size).toBe(2105);
    expect(tradeIds.has('trd-0')).toBe(true);
    expect(tradeIds.has('trd-2104')).toBe(true);
    for (const trade of closed) {
      expect(trade.bookId).toBe('legacy-paper-IDR');
      expect(trade.status).toBe('closed');
      expect(trade.closedQty).toBe(trade.qty);
      expect(trade.exitFeesMinor).toBe(0);
    }
    // Closed trades are chronological so drawdown walks forward in time.
    expect(closed[0].exitTime ?? 0).toBeLessThanOrEqual(closed[closed.length - 1].exitTime ?? 0);
    const open = book.trades.find(t => t.status === 'open')!;
    expect(open).toMatchObject({
      id: book.positions[0].tradeId,
      bookId: 'legacy-paper-IDR',
      code: book.positions[0].code,
      side: book.positions[0].side,
      qty: 1000,
      closedQty: 0,
      avgEntry: 9000,
      initialStop: 8600,
    });
    const sample = book.trades.find((t) => t.id === 'trd-100')!;
    expect(sample).toEqual({
      id: 'trd-100',
      bookId: 'legacy-paper-IDR',
      code: 'BBCA',
      side: 'long',
      status: 'closed',
      qty: 100,
      closedQty: 100,
      avgEntry: 9000,
      avgExit: 9100,
      entryTime: 202601000100,
      exitTime: 202601000101,
      entryNotionalMinor: 900_000,
      exitNotionalMinor: 910_000,
      entryFeesMinor: 27,
      exitFeesMinor: 0,
      grossPnlMinor: 10_000,
      feesMinor: 27,
      netPnlMinor: 9_973,
      returnPct: 1.11,
      exitReason: 'tp',
      initialStop: null,
      initialRiskMinor: null,
      rMultiple: null,
      lowestPrice: null,
      highestPrice: null,
      maeMinor: null,
      mfeMinor: null,
    });

    // Synthetic cash entry reconciles starting balance to legacy balance
    expect(book.cashEntries).toEqual([
      {
        id: 'legacy-cash-IDR',
        bookId: 'legacy-paper-IDR',
        kind: 'adjustment',
        amountMinor: 250_000,
        tradeDate: 0,
        settleDate: null,
        fillId: null,
        tradeId: null,
        recordedAtMs: nowMs,
        note: 'Migrated legacy paper balance',
      },
    ]);
    const entrySum = book.cashEntries.reduce((sum, e) => sum + e.amountMinor, 0);
    expect(book.startingCashMinor + entrySum).toBe(book.cashMinor);

    // Legacy archive tables untouched
    const count = (table: string) =>
      (marketDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count('paper_accounts')).toBe(1);
    expect(count('paper_positions')).toBe(1);
    expect(count('paper_orders')).toBe(1);
    expect(count('paper_trades')).toBe(2105);
    const rawTrade = marketDb
      .prepare('SELECT id, currency, qty, entry_price, exit_price, gross_pnl, fees, net_pnl FROM paper_trades WHERE id = ?')
      .get('trd-2104');
    expect(rawTrade).toEqual({
      id: 'trd-2104',
      currency: 'IDR',
      qty: 100,
      entry_price: 9000,
      exit_price: 9100,
      gross_pnl: 10000,
      fees: 27,
      net_pnl: 9973,
    });
    const rawAccount = marketDb
      .prepare('SELECT currency, starting_balance, balance, fee_bps, updated_at FROM paper_accounts')
      .get();
    expect(rawAccount).toEqual({
      currency: 'IDR',
      starting_balance: 100_000_000,
      balance: 100_250_000,
      fee_bps: 15,
      updated_at: 1_700_000_000_000,
    });

    // Persisted to journal DB
    expect(getBook(journalDb, 'legacy-paper-IDR')).toEqual(book);
    expect(listBooks(journalDb)).toEqual([book]);
    expect(hasCommand(journalDb, MARKER_KEY)).toBe(true);
    const marker = journalDb
      .prepare('SELECT key, book_id, applied_at, result_version FROM trading_commands WHERE key = ?')
      .get(MARKER_KEY);
    expect(marker).toEqual({
      key: MARKER_KEY,
      book_id: 'system',
      applied_at: nowMs,
      result_version: 0,
    });
    const events = listBookEvents(journalDb, 'legacy-paper-IDR');
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('book.created');
    expect(events[0].actor).toBe('migration');
  });

  it('is idempotent: second call skips and creates no duplicate books or events', () => {
    const marketDb = openDb(':memory:');
    const journalDb = openJournalDb(':memory:');
    seedIdrAccount(marketDb);
    seedTrades(marketDb, 2105);

    const first = migrateLegacyPaper({ marketDb, journalDb, nowMs: 1_800_000_000_000 });
    expect(first.skipped).toBe(false);

    const eventsBefore = (journalDb.prepare('SELECT COUNT(*) AS n FROM trading_events').get() as { n: number }).n;
    const booksBefore = (journalDb.prepare('SELECT COUNT(*) AS n FROM trading_books').get() as { n: number }).n;

    const second = migrateLegacyPaper({ marketDb, journalDb, nowMs: 1_900_000_000_000 });
    expect(second).toEqual({ migrated: [], skipped: true });

    expect(listBooks(journalDb)).toHaveLength(1);
    expect((journalDb.prepare('SELECT COUNT(*) AS n FROM trading_books').get() as { n: number }).n).toBe(booksBefore);
    expect((journalDb.prepare('SELECT COUNT(*) AS n FROM trading_events').get() as { n: number }).n).toBe(eventsBefore);
    expect((journalDb.prepare('SELECT COUNT(*) AS n FROM trading_commands').get() as { n: number }).n).toBe(1);
    // Marker timestamp was not rewritten by the skipped call
    const marker = journalDb
      .prepare('SELECT applied_at FROM trading_commands WHERE key = ?')
      .get(MARKER_KEY) as { applied_at: number };
    expect(marker.applied_at).toBe(1_800_000_000_000);
  });

  it('records the marker with no accounts, so later calls skip and no default books exist', () => {
    const marketDb = openDb(':memory:');
    const journalDb = openJournalDb(':memory:');

    const nowMs = 1_800_000_000_000;
    const result = migrateLegacyPaper({ marketDb, journalDb, nowMs });
    expect(result).toEqual({ migrated: [], skipped: false });
    expect(listBooks(journalDb)).toEqual([]);
    expect(hasCommand(journalDb, MARKER_KEY)).toBe(true);
    const marker = journalDb
      .prepare('SELECT key, book_id, applied_at, result_version FROM trading_commands WHERE key = ?')
      .get(MARKER_KEY);
    expect(marker).toEqual({ key: MARKER_KEY, book_id: 'system', applied_at: nowMs, result_version: 0 });

    const second = migrateLegacyPaper({ marketDb, journalDb, nowMs: nowMs + 1 });
    expect(second).toEqual({ migrated: [], skipped: true });
    expect(listBooks(journalDb)).toEqual([]);
  });

  it('treats missing legacy paper tables as no rows', () => {
    // Raw database without market migrations: no paper_* tables at all.
    const marketDb = openDb(':memory:');
    marketDb.exec('DROP TABLE paper_accounts; DROP TABLE paper_positions; DROP TABLE paper_orders; DROP TABLE paper_trades;');
    const journalDb = openJournalDb(':memory:');

    const result = migrateLegacyPaper({ marketDb, journalDb, nowMs: 1_800_000_000_000 });
    expect(result).toEqual({ migrated: [], skipped: false });
    expect(hasCommand(journalDb, MARKER_KEY)).toBe(true);
    expect(listBooks(journalDb)).toEqual([]);
  });

  it('migrates USD account with instant settlement, shorting allowed and cents minor units', () => {
    const marketDb = openDb(':memory:');
    const journalDb = openJournalDb(':memory:');
    const nowMs = 1_800_000_000_000;

    marketDb
      .prepare(
        `INSERT INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run('USD', 10_000, 10_250.5, 10, 0);
    marketDb
      .prepare(
        `INSERT INTO paper_positions
           (id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('usd-pos-1', 'USD', 'AAPL', 'long', 10, 200, 190, 220, 202601051000, 202601051500);
    marketDb
      .prepare(
        `INSERT INTO paper_orders
           (id, currency, code, side, order_type, qty, price, sl, tp, created_at, last_eval_bar_time)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('usd-ord-1', 'USD', 'AAPL', 'sell', 'limit', 5, 215, null, null, 202601061000, 202601061000);
    seedTrades(marketDb, 3, 'USD');

    const result = migrateLegacyPaper({ marketDb, journalDb, nowMs });
    expect(result.skipped).toBe(false);
    expect(result.migrated).toHaveLength(1);
    const book = result.migrated[0];

    expect(book).toMatchObject({
      id: 'legacy-paper-USD',
      name: 'Legacy Paper (USD)',
      kind: 'paper',
      currency: 'USD',
      status: 'active',
      startingCashMinor: 1_000_000,
      cashMinor: 1_025_050,
      allowShort: true,
      settlementPolicy: 'instant',
      createdAt: nowMs, // updated_at 0 falls back to nowMs
      updatedAt: nowMs,
    });
    expect(book.feeSchedule).toMatchObject({ id: 'legacy-bps', buyBps: 10, sellBps: 10, statutory: false });

    expect(book.positions).toHaveLength(1);
    expect(book.positions[0]).toMatchObject({
      id: 'legacy-pos-usd-pos-1',
      bookId: 'legacy-paper-USD',
      qty: 10,
      avgEntry: 200,
      sl: 190,
      tp: 220,
      initialRiskMinor: 10_000, // |200 - 190| * 10 shares * 100 cents
      costMinor: 200_000,
    });

    expect(book.orders).toHaveLength(1);
    expect(book.orders[0]).toMatchObject({
      id: 'usd-ord-1',
      side: 'sell',
      reserveMinor: 0,
      bookId: 'legacy-paper-USD',
    });

    expect(book.trades).toHaveLength(4); // 3 closed + 1 open episode for the open USD position
    expect(book.trades.find((t) => t.status === 'open')).toMatchObject({
      id: book.positions[0].tradeId,
      qty: 10,
      avgEntry: 200,
      initialStop: 190,
    });
    expect(book.trades.find((t) => t.id === 'usd-trd-0')).toMatchObject({
      id: 'usd-trd-0',
      bookId: 'legacy-paper-USD',
      status: 'closed',
      entryNotionalMinor: 200_000,
      exitNotionalMinor: 210_000,
      entryFeesMinor: 315,
      feesMinor: 315,
      grossPnlMinor: 10_000,
      netPnlMinor: 9_685,
      exitReason: 'manual',
    });

    expect(book.cashEntries).toEqual([
      {
        id: 'legacy-cash-USD',
        bookId: 'legacy-paper-USD',
        kind: 'adjustment',
        amountMinor: 25_050,
        tradeDate: 0,
        settleDate: null,
        fillId: null,
        tradeId: null,
        recordedAtMs: nowMs,
        note: 'Migrated legacy paper balance',
      },
    ]);
    expect(book.startingCashMinor + book.cashEntries[0].amountMinor).toBe(book.cashMinor);
    expect(getBook(journalDb, 'legacy-paper-USD')).toEqual(book);
  });
});
