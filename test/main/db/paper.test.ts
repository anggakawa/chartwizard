import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupTo, journalSibling, restoreBackup } from '../../../src/main/db/backup';
import { upsertBars } from '../../../src/main/db/bars';
import { openJournalDb } from '../../../src/main/db/journal';
import { openDb } from '../../../src/main/db/open';
import {
  cancelPaperOrder, closePaperPosition, evaluateOpenPaperTickers, getPaperSnapshot, listPaperBooks, modifyPaperOrder,
  placePaperOrder, resetPaperAccount, updatePaperBookSettings, updatePaperBrackets,
} from '../../../src/main/paper/service';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-paper-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('paper SQLite persistence & service (v2 trading engine)', () => {
  it('starts a strict cash T+2 IDX book with IDX Online Standard fees, persists in journal.sqlite and restores with backup', async () => {
    const dir = tmp();
    const dbFile = join(dir, 'market.sqlite');
    const journalFile = join(dir, 'journal.sqlite');
    const bakFile = join(dir, 'backup.sqlite');
    const db = openDb(dbFile);
    const jdb = openJournalDb(journalFile);

    const init = getPaperSnapshot(db, 1000, jdb);
    expect(init.state.accounts.IDR.balance).toBe(100_000_000);
    expect(init.state.accounts.USD.balance).toBe(10_000);
    expect(init.books?.IDR.settlementPolicy).toBe('cash-t2');
    expect(init.books?.IDR.feeSchedule.id).toBe('idx-online-standard');
    expect(init.books?.IDR.feeSchedule.buyBps).toBe(15);
    expect(init.books?.IDR.feeSchedule.sellBps).toBe(25);
    expect(init.books?.USD.feeSchedule.id).toBe('none');

    const bought = placePaperOrder(db, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
    }, 1001, jdb);
    expect(bought.state.positions[0]).toMatchObject({ code: 'BBCA', qty: 1000 });
    // New BookSummary cash: 0.15% of Rp9,000,000 = Rp13,500 fee, principal Rp9,000,000 paid.
    expect(bought.books?.IDR.summary.balance).toBe(90_986_500);
    // Legacy UI balance keeps realized semantics (open position principal added back) so Balance + open P&L = equity.
    expect(bought.state.accounts.IDR.balance).toBe(99_986_500);

    // Strict default: same-day manual sell must be blocked until the user turns on day trade or T+2 settles.
    expect(() => closePaperPosition(db, { code: 'BBCA', price: 9300, barTime: 20261102 }, 1002, jdb))
      .toThrow(/settled\/sellable/i);
    updatePaperBookSettings(db, { currency: 'IDR', dayTrade: true }, 1003, jdb);
    expect(getPaperSnapshot(db, 1004, jdb).books?.IDR.settlementPolicy).toBe('day-trade');

    updatePaperBrackets(db, { code: 'BBCA', sl: 8600, tp: 9600 }, 9000, 1005, jdb);
    const withOrder = placePaperOrder(db, {
      code: 'AAPL.US', side: 'buy', orderType: 'limit', qty: 5, price: 190, currentPrice: 200, barTime: 20261102,
    }, 1006, jdb);
    const ordId = withOrder.state.orders[0].id;
    modifyPaperOrder(db, { id: ordId, price: 192 }, 200, 1007, jdb);

    // The market and journal are separate files; a manual backup carries both, restores both.
    await backupTo(db, bakFile);
    await backupTo(jdb, journalSibling(bakFile));
    db.close();
    jdb.close();

    const restoredFile = join(dir, 'restored.sqlite');
    const restoredJournal = join(dir, 'restored-journal.sqlite');
    restoreBackup(bakFile, restoredFile);
    restoreBackup(journalSibling(bakFile), restoredJournal);
    const db2 = openDb(restoredFile);
    const jdb2 = openJournalDb(restoredJournal);
    const after = getPaperSnapshot(db2, 2000, jdb2);
    expect(after.state.positions).toHaveLength(1);
    expect(after.state.positions[0]).toMatchObject({ code: 'BBCA', qty: 1000, sl: 8600, tp: 9600 });
    expect(after.state.orders).toHaveLength(1);
    expect(after.state.orders[0]).toMatchObject({ code: 'AAPL.US', price: 192 });

    cancelPaperOrder(db2, ordId, 2001, jdb2);
    const closed = closePaperPosition(db2, { code: 'BBCA', price: 9300, barTime: 20261102 }, 2002, jdb2);
    expect(closed.state.positions).toHaveLength(0);
    expect(closed.state.trades).toHaveLength(1);
    // Gross +300,000; entry fee 13,500 + sell fee 23,250 = 36,750; net +263,250.
    expect(closed.state.trades[0]).toMatchObject({ grossPnl: 300_000, fees: 36_750, netPnl: 263_250 });
    expect(closed.state.accounts.IDR.balance).toBe(100_263_250);

    const reset = resetPaperAccount(db2, {
      currency: 'IDR', startingBalance: 25_000_000, feePreset: 'idx-online-standard', dayTrade: false,
    }, 2003, jdb2);
    expect(reset.state.accounts.IDR).toMatchObject({ startingBalance: 25_000_000, balance: 25_000_000, feeBps: 15 });
    expect(reset.state.trades).toHaveLength(0);
    expect(reset.archivedCounts?.IDR).toBe(1);
    expect(reset.books?.IDR.settlementPolicy).toBe('cash-t2');
    const archived = listPaperBooks(db2, 'IDR', jdb2).filter(b => b.status === 'archived');
    expect(archived).toHaveLength(1);
    expect(archived[0].trades).toHaveLength(1);
    db2.close();
    jdb2.close();
  });

  it('evaluates open positions and pending orders automatically across stored bars after a sync', () => {
    const db = openDb(':memory:');
    const jdb = openJournalDb(':memory:');
    upsertBars(db, [
      { code: 'BBCA', date: 20261101, open: 9000, high: 9100, low: 8950, close: 9000, adjClose: 9000, volume: 100000, suspect: false },
    ]);
    placePaperOrder(db, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101, sl: 8700, tp: 9500,
    }, 1000, jdb);
    // Simulate a daily sync arriving with a bar hitting TP 9,500.
    upsertBars(db, [
      { code: 'BBCA', date: 20261102, open: 9100, high: 9600, low: 9050, close: 9550, adjClose: 9550, volume: 200000, suspect: false },
    ]);
    const events = evaluateOpenPaperTickers(db, 2000, jdb);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'tp', code: 'BBCA', price: 9500 });
    const snap = getPaperSnapshot(db, 2000, jdb);
    expect(snap.state.positions).toHaveLength(0);
    // +500,000 gross, entry fee 13,500 + sell fee 23,750 = 37,250 -> +462,750.
    expect(snap.state.accounts.IDR.balance).toBe(100_462_750);
    expect(snap.state.trades[0]).toMatchObject({ netPnl: 462_750 });
    db.close();
    jdb.close();
  });

  it("checks the final bar of a day whose bar was already swept while it was forming", () => {
    const db = openDb(':memory:');
    const jdb = openJournalDb(':memory:');
    const bar = (date: number, low: number, close: number) => ({
      code: 'BBCA', date, open: 9000, high: 9100, low, close, adjClose: close, volume: 100000, suspect: false,
    });
    upsertBars(db, [bar(20261101, 8950, 9000)]);
    placePaperOrder(db, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101, sl: 8700, tp: 9500,
    }, 1000, jdb);
    upsertBars(db, [bar(20261102, 8900, 8950)]);
    expect(evaluateOpenPaperTickers(db, 2000, jdb)).toHaveLength(0);
    upsertBars(db, [bar(20261102, 8600, 8800)]);
    expect(evaluateOpenPaperTickers(db, 3000, jdb)).toMatchObject([{ kind: 'sl', code: 'BBCA', price: 8700 }]);
    db.close();
    jdb.close();
  });

  it('does not trigger a stop set without a chart open on the stored bar it was priced from', () => {
    const db = openDb(':memory:');
    const jdb = openJournalDb(':memory:');
    const bar = (date: number, low: number) => ({
      code: 'BBCA', date, open: 9000, high: 9100, low, close: 9000, adjClose: 9000, volume: 100000, suspect: false,
    });
    upsertBars(db, [bar(20261101, 8950), bar(20261102, 8600)]);
    placePaperOrder(db, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
    }, 1000, jdb);
    updatePaperBrackets(db, { code: 'BBCA', sl: 8700, tp: null }, 9000, 2000, jdb);
    expect(evaluateOpenPaperTickers(db, 3000, jdb)).toHaveLength(0);
    upsertBars(db, [bar(20261103, 8650)]);
    expect(evaluateOpenPaperTickers(db, 4000, jdb)).toMatchObject([{ kind: 'sl', price: 8700, barTime: 20261103 }]);
    db.close();
    jdb.close();
  });
});
