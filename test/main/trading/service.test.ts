import { describe, expect, it } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { upsertCorpActions } from '../../../src/main/db/corp-actions';
import { openJournalDb } from '../../../src/main/db/journal';
import { openDb } from '../../../src/main/db/open';
import { listBookEvents } from '../../../src/main/trading/repository';
import {
  activatePaperBook, archivePaperBook, closePaperPosition, createPaperBook, evaluatePaperTicker,
  getPaperSnapshot, listPaperBooks, placePaperOrder, resetPaperAccount, updatePaperBookSettings, updatePaperBrackets,
} from '../../../src/main/trading/service';

function env() {
  const marketDb = openDb(':memory:');
  const journalDb = openJournalDb(':memory:');
  return { marketDb, journalDb, d: { marketDb, journalDb } };
}

describe('trading service integration', () => {
  it('new IDR book defaults to strict cash T+2 and IDX Online Standard; settings are editable without losing history', () => {
    const { marketDb, journalDb, d } = env();
    const init = getPaperSnapshot(d, 1000);
    const idr = init.books!.IDR;
    expect(idr.settlementPolicy).toBe('cash-t2');
    expect(idr.allowShort).toBe(false);
    expect(idr.feeSchedule.id).toBe('idx-online-standard');
    expect(idr.summary.startingBalance).toBe(100_000_000);
    expect(init.books!.USD.settlementPolicy).toBe('instant');
    expect(init.books!.USD.feeSchedule.id).toBe('none');

    const bought = placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
    }, 1001);
    expect(bought.books!.IDR.summary.balance).toBe(90_986_500);
    expect(bought.books!.IDR.summary.settledBalance).toBe(90_986_500);
    expect(bought.state.positions[0]).toMatchObject({ avgEntry: 9000, sl: null, tp: null });

    // Scaling in keeps one episode, weighted average entry (9000 + 9400)/2 = 9200, fees on both buys.
    const scaled = placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9400, currentPrice: 9400, barTime: 20261102,
    }, 1002);
    expect(scaled.state.positions).toHaveLength(1);
    expect(scaled.state.positions[0].avgEntry).toBe(9200);
    expect(scaled.state.positions[0].qty).toBe(2000);

    // Change fees to the itemised component preset; existing fills/position are not repriced.
    const updated = updatePaperBookSettings(d, { currency: 'IDR', feePreset: 'idx-component', dayTrade: true }, 1003);
    expect(updated.books!.IDR.feeSchedule.id).toBe('idx-component');
    expect(updated.books!.IDR.feeSchedule.buyBps).toBe(19.33);
    expect(updated.books!.IDR.feeSchedule.sellBps).toBe(39.33);
    expect(updated.books!.IDR.settlementPolicy).toBe('day-trade');
    expect(updated.books!.IDR.summary.balance).toBe(scaled.books!.IDR.summary.balance);
    expect(listBookEvents(journalDb, idr.id).some(e => e.type === 'book.updated')).toBe(true);

    // Partial close at 9,500: 500 shares. Gross = (9500-9200)*500 = 150,000.
    // Entry fees on the open position: buy1 13,500 + buy2 14,100 = 27,600; half allocated = 13,800.
    // Exit fee component sell on 4,750,000: broker 25bps 11,875 + exchange 855 + clearing 428 + ksei 143
    // + guarantee 475 + VAT 157 + sales tax 4,750 = 18,683. Total fees = 32,483; net = 117,517.
    const partial = closePaperPosition(d, { code: 'BBCA', price: 9500, barTime: 20261102, qty: 500 }, 1004);
    expect(partial.state.positions[0].qty).toBe(1500);
    expect(partial.state.trades).toHaveLength(0); // still one open episode until flat

    const full = closePaperPosition(d, { code: 'BBCA', price: 9600, barTime: 20261102 }, 1005);
    expect(full.state.positions).toHaveLength(0);
    expect(full.state.trades).toHaveLength(1);
    const trade = full.state.trades[0];
    // Remaining 1,500 @ 9,600: gross 600,000; entry fees left 13,800; exit fee sell 14,400,000:
    // broker 36,000 + exchange 2,592 + clearing 1,296 + ksei 432 + guarantee 1,440 + vat 475 + sales tax 14,400 = 56,635.
    // Total gross 750,000; fees 32,483 + 13,800 + 56,635 = 102,918; net 647,082.
    expect(trade.grossPnl).toBe(750_000);
    expect(trade.fees).toBe(102_918);
    expect(trade.netPnl).toBe(647_082);
    expect(trade.exitReason).toBe('manual');
    // No initial stop was attached, so R is null rather than inferred.
    const engineTrade = listPaperBooks(d, 'IDR').find(b => b.id === full.books!.IDR.id)!.trades[0];
    expect(engineTrade.rMultiple).toBeNull();
    expect(engineTrade.initialStop).toBeNull();

    // Archive/new book keeps old history in the archived book and starts a clean strict book.
    const reset = resetPaperAccount(d, {
      currency: 'IDR', startingBalance: 50_000_000, feePreset: 'custom-bps', buyBps: 10, sellBps: 20, dayTrade: false,
    }, 1006);
    expect(reset.books!.IDR.settlementPolicy).toBe('cash-t2');
    expect(reset.books!.IDR.feeSchedule).toMatchObject({ id: 'custom-bps', buyBps: 10, sellBps: 20 });
    expect(reset.books!.IDR.summary.startingBalance).toBe(50_000_000);
    expect(reset.archivedCounts!.IDR).toBe(1);
    expect(reset.state.trades).toHaveLength(0);
    const books = listPaperBooks(d, 'IDR');
    expect(books.filter(b => b.status === 'archived')).toHaveLength(1);
    expect(books.find(b => b.status === 'archived')!.trades).toHaveLength(1);
    marketDb.close();
    journalDb.close();
  });

  it('captures initial stop risk once and keeps R when brackets move later', () => {
    const { marketDb, journalDb, d } = env();
    updatePaperBookSettings(d, { currency: 'IDR', dayTrade: true }, 999);
    placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
      sl: 8800, tp: null,
    }, 1000);
    // Move the stop up after entry; current brackets change but initial risk stays frozen at (9000-8800)*1000 = 200,000.
    const moved = updatePaperBrackets(d, { code: 'BBCA', sl: 8900, tp: 9600 }, 9050, 1001);
    expect(moved.state.positions[0]).toMatchObject({ sl: 8900, tp: 9600 });
    // Close BBCA at 9,200: gross 200,000; entry fee 13,500; exit fee 0.25%*9,200,000 = 23,000; net 163,500; R = 0.8175.
    const closed = closePaperPosition(d, { code: 'BBCA', price: 9200, barTime: 20261102 }, 1002);
    const tradeBook = listPaperBooks(d, 'IDR').find(b => b.id === closed.books!.IDR.id)!;
    const trade = tradeBook.trades.find(t => t.code === 'BBCA')!;
    expect(trade.initialStop).toBe(8800);
    expect(trade.initialRiskMinor).toBe(200_000);
    expect(trade.netPnlMinor).toBe(163_500);
    expect(trade.rMultiple).toBeCloseTo(0.8175, 6);
    marketDb.close();
    journalDb.close();
  });

  it('enforces the 2026 transitional ARA/ARB band from stored previous close on new orders', () => {
    const { marketDb, journalDb, d } = env();
    upsertBars(marketDb, [
      { code: 'BBCA', date: 20261102, open: 990, high: 1010, low: 980, close: 1000, adjClose: 1000, volume: 100000, suspect: false },
    ]);
    // Previous close 1000, board main, 2026-11-03: upper = 1250 (+25%), tick 5.
    expect(() => placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'stop', qty: 100, price: 1255, currentPrice: 1000, barTime: 20261103,
    }, 1000)).toThrow(/price limit|ARA|upper/i);
    const ok = placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'stop', qty: 100, price: 1250, currentPrice: 1000, barTime: 20261103,
    }, 1001);
    expect(ok.state.orders).toHaveLength(1);
    marketDb.close();
    journalDb.close();
  });

  it('supports multiple active books: create, activate, archive and switch', () => {
    const { marketDb, journalDb, d } = env();
    const init = getPaperSnapshot(d, 1000);
    const firstId = init.books!.IDR.id;
    const created = createPaperBook(d, {
      currency: 'IDR', name: 'Swing book', startingBalance: 10_000_000, dayTrade: true,
    }, 2000);
    expect(created.books!.IDR.name).toBe('Swing book');
    expect(created.books!.IDR.id).not.toBe(firstId);
    expect(created.books!.IDR.settlementPolicy).toBe('day-trade');
    expect(created.books!.IDR.summary.startingBalance).toBe(10_000_000);

    const back = activatePaperBook(d, firstId, 3000);
    expect(back.books!.IDR.id).toBe(firstId);
    expect(back.books!.IDR.name).toBe('Paper IDR');

    const archived = archivePaperBook(d, firstId, 4000);
    expect(archived.books!.IDR.id).not.toBe(firstId);
    expect(archived.archivedCounts!.IDR).toBe(1);
    expect(archived.books!.IDR.settlementPolicy).toBe('cash-t2');
    marketDb.close();
    journalDb.close();
  });

  it('applies stored splits and dividends once to open positions and leaves closed history untouched', () => {
    const { marketDb, journalDb, d } = env();
    getPaperSnapshot(d, 1000); // books created before the 2026 actions
    placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
    }, 1001);
    const before = getPaperSnapshot(d, 1002).books!.IDR.summary.balance;

    upsertCorpActions(marketDb, [{ code: 'BBCA', date: 20261105, type: 'split', value: '2.000000/1.000000' }]);
    const afterSplit = getPaperSnapshot(d, Date.UTC(2026, 10, 6)); // 2026-11-06 WIB
    expect(afterSplit.state.positions[0]).toMatchObject({ code: 'BBCA', qty: 2000, avgEntry: 4500 });
    expect(afterSplit.books!.IDR.summary.balance).toBe(before);
    const bookAfterSplit = listPaperBooks(d, 'IDR').find(b => b.id === afterSplit.books!.IDR.id)!;
    expect(bookAfterSplit.fills).toHaveLength(1);
    expect(bookAfterSplit.fills[0]).toMatchObject({ qty: 1000, price: 9000 });

    upsertCorpActions(marketDb, [{ code: 'BBCA', date: 20261106, type: 'dividend', value: '50' }]);
    const afterDiv = getPaperSnapshot(d, Date.UTC(2026, 10, 7)); // 2026-11-07 WIB
    // 2,000 post-split shares held before the 2026-11-06 ex-date x Rp50 = Rp100,000 cash dividend.
    expect(afterDiv.books!.IDR.summary.balance).toBe(before + 100_000);
    const bookAfterDiv = listPaperBooks(d, 'IDR').find(b => b.id === afterDiv.books!.IDR.id)!;
    expect(bookAfterDiv.cashEntries.filter(e => e.kind === 'dividend')).toHaveLength(1);
    expect(bookAfterDiv.trades).toHaveLength(1);
    expect(bookAfterDiv.trades[0].status).toBe('open');
    expect(bookAfterDiv.trades[0].netPnlMinor).toBe(0);

    // Another snapshot/command does not pay again.
    const again = getPaperSnapshot(d, Date.UTC(2026, 10, 8));
    expect(again.books!.IDR.summary.balance).toBe(before + 100_000);
    marketDb.close();
    journalDb.close();
  });

  it('evaluates a ticker through the persisted engine and reports legacy fill events', () => {
    const { marketDb, journalDb, d } = env();
    updatePaperBookSettings(d, { currency: 'IDR', dayTrade: true }, 999);
    placePaperOrder(d, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261102,
      sl: 8700, tp: 9500,
    }, 1000);
    const res = evaluatePaperTicker(d, {
      code: 'BBCA', bars: [{ t: 20261103, o: 9100, h: 9600, l: 9000, c: 9550 }], settledBefore: 20261103,
    }, 2000);
    expect(res.events).toMatchObject([{ kind: 'tp', code: 'BBCA', side: 'long', price: 9500 }]);
    expect(res.state.positions).toHaveLength(0);
    expect(res.state.trades).toHaveLength(1);
    expect(res.books!.IDR.summary.tradeCount).toBe(1);
    marketDb.close();
    journalDb.close();
  });
});
