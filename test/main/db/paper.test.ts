import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupTo, journalSibling, restoreBackup } from '../../../src/main/db/backup';
import { upsertBars } from '../../../src/main/db/bars';
import { MIGRATIONS } from '../../../src/main/db/migrations';
import { openJournalDb } from '../../../src/main/db/journal';
import { openDb } from '../../../src/main/db/open';
import { readPaperState, writePaperState } from '../../../src/main/db/paper';
import {
  cancelPaperOrder, closePaperPosition, evaluateOpenPaperTickers, getPaperSnapshot, listPaperBooks, modifyPaperOrder,
  placePaperOrder, resetPaperAccount, updatePaperBookSettings, updatePaperBrackets, updatePaperTradeJournal,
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

  it('migrates a Migration #9 database to #10 without wiping accounts or trades, and round-trips new columns', () => {
    const dir = tmp();
    const dbFile = join(dir, 'legacy.sqlite');
    const legacy = new Database(dbFile);
    for (const sql of MIGRATIONS.slice(0, 9)) legacy.exec(sql);
    legacy.pragma('user_version = 9');
    legacy.prepare(
      'INSERT INTO paper_accounts (currency, starting_balance, balance, fee_bps, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run('IDR', 100_000_000, 99_000_000, 15, 1000);
    legacy.prepare(
      `INSERT INTO paper_trades (
         id, currency, code, side, qty, entry_price, exit_price, entry_time, exit_time,
         gross_pnl, fees, net_pnl, return_pct, exit_reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy-trade', 'IDR', 'BBCA', 'long', 100, 9000, 9100, 20261101, 20261102, 10_000, 0, 10_000, 1.11, 'manual');
    legacy.close();

    const db = openDb(dbFile);
    expect(db.pragma('user_version', { simple: true })).toBe(10);
    const state = readPaperState(db, 2000);
    expect(state.accounts.IDR).toMatchObject({ startingBalance: 100_000_000, balance: 99_000_000, feeBps: 15 });
    expect(state.accounts.IDR.idxLongOnly).toBe(true);
    expect(state.accounts.IDR.respectLimits).toBe(true);
    expect(state.accounts.IDR.sellFeeBps).toBeUndefined();
    expect(state.trades).toHaveLength(1);
    expect(state.trades[0]).toMatchObject({ id: 'legacy-trade', code: 'BBCA', netPnl: 10_000 });

    // New account flags and trade journal fields round-trip.
    const next = {
      ...state,
      accounts: {
        ...state.accounts,
        IDR: { ...state.accounts.IDR, sellFeeBps: 25, idxLongOnly: false, respectLimits: false },
      },
      trades: state.trades.map(t => ({ ...t, tags: ['Breakout', 'FOMO'], note: 'legacy review' })),
    };
    writePaperState(db, next);
    const reread = readPaperState(db, 3000);
    expect(reread.accounts.IDR).toMatchObject({ sellFeeBps: 25, idxLongOnly: false, respectLimits: false });
    expect(reread.trades[0]).toMatchObject({ tags: ['Breakout', 'FOMO'], note: 'legacy review' });
    db.close();
  });

  it('edits closed-trade tags and note through the paper service (synced to journal.sqlite)', () => {
    const db = openDb(':memory:');
    const jdb = openJournalDb(':memory:');
    updatePaperBookSettings(db, { currency: 'IDR', dayTrade: true }, 900, jdb);
    placePaperOrder(db, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
    }, 1000, jdb);
    const closed = closePaperPosition(db, { code: 'BBCA', price: 9300, barTime: 20261102 }, 2000, jdb);
    const id = closed.state.trades[0].id;
    const updated = updatePaperTradeJournal(db, id, { tags: ['Breakout'], note: 'clean setup' }, 3000, jdb);
    expect(updated.state.trades[0]).toMatchObject({ id, tags: ['Breakout'], note: 'clean setup' });
    expect(getPaperSnapshot(db, 4000, jdb).state.trades[0]).toMatchObject({ tags: ['Breakout'], note: 'clean setup' });
    expect(() => updatePaperTradeJournal(db, 'nope', { note: 'x' }, 5000, jdb)).toThrow(/not found/i);
    db.close();
    jdb.close();
  });

  it('persists entryTags/entryNote on legacy paper_positions and paper_orders across SQLite round-trips', () => {
    const db = openDb(':memory:');
    const state = readPaperState(db, 1000);
    writePaperState(db, {
      ...state,
      positions: [{
        id: 'p1', currency: 'IDR', code: 'BBCA', side: 'long', qty: 1000, avgEntry: 9000,
        sl: null, tp: null, openedAt: 20261101, lastEvalBarTime: 20261101,
        entryTags: ['Breakout', 'Pattern'], entryNote: 'cup handle',
      }],
      orders: [{
        id: 'o1', currency: 'IDR', code: 'TLKM', side: 'buy', orderType: 'limit', qty: 1000, price: 3000,
        sl: null, tp: null, createdAt: 20261101, lastEvalBarTime: 20261101,
        tags: ['Pullback'], note: 'ema20 touch',
      }],
    });
    const reloaded = readPaperState(db, 1500);
    expect(reloaded.positions[0]).toMatchObject({ code: 'BBCA', entryTags: ['Breakout', 'Pattern'], entryNote: 'cup handle' });
    expect(reloaded.orders[0]).toMatchObject({ code: 'TLKM', tags: ['Pullback'], note: 'ema20 touch' });
    db.close();
  });
});
