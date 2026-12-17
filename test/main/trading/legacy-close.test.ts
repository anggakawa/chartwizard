import { describe, expect, it } from 'vitest';
import { openJournalDb } from '../../../src/main/db/journal';
import { openDb } from '../../../src/main/db/open';
import { migrateLegacyPaper } from '../../../src/main/trading/legacy-migration';
import { getBook } from '../../../src/main/trading/repository';
import { closePosition } from '../../../src/shared/trading/engine';

describe('legacy migration open positions', () => {
  it('has an open trade episode that closes with correct P&L, cash and history', () => {
    const marketDb = openDb(':memory:');
    marketDb.prepare(
      `INSERT INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at) VALUES ('IDR', 100000000, 90000000, 15, 1000)`,
    ).run();
    marketDb.prepare(
      `INSERT INTO paper_positions (id, currency, code, side, qty, avg_entry, sl, tp, opened_at, last_eval_bar_time)
       VALUES ('p1', 'IDR', 'BBCA', 'long', 1000, 9000, 8600, 9600, 20261102, 20261102)`,
    ).run();
    const journalDb = openJournalDb(':memory:');
    const migrated = migrateLegacyPaper({ marketDb, journalDb, nowMs: 1000 });
    expect(migrated.skipped).toBe(false);
    const book = getBook(journalDb, 'legacy-paper-IDR')!;
    expect(book.trades).toHaveLength(1);
    expect(book.trades[0]).toMatchObject({ status: 'open', qty: 1000, closedQty: 0, avgEntry: 9000 });

    let seq = 0;
    const res = closePosition(book, { code: 'BBCA', price: 9200, barTime: 20261103 }, { idGen: () => `id-${++seq}`, nowMs: 2000 });
    expect(res.book.positions).toEqual([]);
    expect(res.book.trades).toHaveLength(1);
    const trade = res.book.trades[0];
    expect(trade).toMatchObject({ status: 'closed', closedQty: 1000, avgExit: 9200, exitReason: 'manual' });
    // Gross 200,000; only the exit fee 0.15% of 9,200,000 = 13,800 is charged (entry fees were in the legacy balance).
    expect(trade.grossPnlMinor).toBe(200_000);
    expect(trade.feesMinor).toBe(13_800);
    expect(trade.netPnlMinor).toBe(186_200);
    expect(res.book.cashMinor).toBe(99_186_200);
    marketDb.close();
    journalDb.close();
  });
});
