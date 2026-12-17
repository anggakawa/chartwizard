import { describe, expect, it } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { openJournalDb } from '../../../src/main/db/journal';
import { listJournalAudit } from '../../../src/main/db/journal-meta';
import { openDb } from '../../../src/main/db/open';
import {
  archiveJournalPlaybook,
  getJournalBook,
  listJournalBooks,
  listJournalPlaybooks,
  saveJournalPlaybook,
  saveJournalTradeChecklist,
  updateJournalTradeMeta,
} from '../../../src/main/trading/journal-service';
import { getBook, listBooks } from '../../../src/main/trading/repository';
import {
  archivePaperBook,
  closePaperPosition,
  placePaperOrder,
  updatePaperBookSettings,
  type TradingEnv,
} from '../../../src/main/trading/service';
import type { TradingTrade } from '../../../src/shared/trading/types';

// Deterministic WIB as-of: 2027-04-15 12:00 WIB (05:00 UTC), asOfDate = 20270415.
const NOW_MS = Date.UTC(2027, 3, 15, 5);
const AS_OF_DATE = 20270415;
// 30d lower bound = 20270317, 90d lower bound = 20270116, ytd lower bound = 20270101.
const STARTING_IDR = 100_000_000;

function makeEnv() {
  const marketDb = openDb(':memory:');
  const journalDb = openJournalDb(':memory:');
  const env: TradingEnv = { marketDb, journalDb };
  return {
    env,
    marketDb,
    journalDb,
    close: () => {
      marketDb.close();
      journalDb.close();
    },
  };
}

function activeIdrBookId(env: TradingEnv): string {
  const book = listJournalBooks(env, NOW_MS).find(b => b.currency === 'IDR' && b.status === 'active');
  if (!book) throw new Error('expected an active IDR paper book');
  return book.id;
}

/** Enables day-trade on the IDR book so round trips at different dates close without T+2 waiting. */
function enableIdrDayTrade(env: TradingEnv): string {
  updatePaperBookSettings(env, { currency: 'IDR', dayTrade: true }, 1000);
  return activeIdrBookId(env);
}

type RoundTripOpts = {
  code?: string;
  qty?: number;
  buyPrice: number;
  sellPrice: number;
  buyBar: number;
  sellBar: number;
  nowMs: number;
};

/** Places and fully closes one long IDR paper trade; returns the stored engine trade. */
function roundTrip(env: TradingEnv, opts: RoundTripOpts): TradingTrade {
  const code = opts.code ?? 'BBCA';
  const qty = opts.qty ?? 100;
  placePaperOrder(
    env,
    {
      code,
      side: 'buy',
      orderType: 'market',
      qty,
      price: opts.buyPrice,
      currentPrice: opts.buyPrice,
      barTime: opts.buyBar,
    },
    opts.nowMs,
  );
  closePaperPosition(env, { code, price: opts.sellPrice, barTime: opts.sellBar }, opts.nowMs + 1);
  const book = listBooks(env.journalDb, { kind: 'paper', currency: 'IDR', status: 'active' })[0];
  if (!book) throw new Error('expected an active IDR book after round trip');
  const trade = [...book.trades]
    .reverse()
    .find(t => t.status === 'closed' && t.code === code && t.exitTime === opts.sellBar);
  if (!trade) throw new Error('expected closed trade in stored book');
  return trade;
}

describe('journal service', () => {
  it('lists default IDR and USD books separately with per-currency empty analytics', () => {
    const { env, close } = makeEnv();
    try {
      const books = listJournalBooks(env, NOW_MS);
      expect(books).toHaveLength(2);
      const idr = books.find(b => b.currency === 'IDR')!;
      const usd = books.find(b => b.currency === 'USD')!;
      expect(idr.id).not.toBe(usd.id);
      expect(idr).toMatchObject({
        kind: 'paper',
        currency: 'IDR',
        status: 'active',
        archivedAt: null,
        tradeCount: 0,
        openCount: 0,
        realizedPnl: 0,
        openPnl: 0,
        returnPct: 0,
        board: 'main',
        settlementPolicy: 'cash-t2',
      });
      expect(idr.feeScheduleLabel.length).toBeGreaterThan(0);
      expect(idr.rulebookVersion.length).toBeGreaterThan(0);
      expect(usd).toMatchObject({
        kind: 'paper',
        currency: 'USD',
        status: 'active',
        settlementPolicy: 'instant',
        tradeCount: 0,
        openCount: 0,
        realizedPnl: 0,
        openPnl: 0,
        returnPct: 0,
      });
      // Calling again is idempotent: no duplicate default books.
      expect(listJournalBooks(env, NOW_MS).map(b => b.id).sort()).toEqual([idr.id, usd.id].sort());

      const idrDetail = getJournalBook(env, { bookId: idr.id }, NOW_MS);
      expect(idrDetail.book).toEqual(idr);
      expect(idrDetail.asOfDate).toBe(AS_OF_DATE);
      expect(idrDetail.analytics.timeframe).toBe('all');
      expect(idrDetail.analytics.fromDate).toBeNull();
      expect(idrDetail.analytics.toDate).toBe(AS_OF_DATE);
      expect(idrDetail.analytics.trades).toEqual([]);
      expect(idrDetail.analytics.openPositions).toEqual([]);
      expect(idrDetail.analytics.equityCurve).toEqual([]);
      expect(idrDetail.analytics.calendar).toEqual([]);
      expect(idrDetail.analytics.kpi).toMatchObject({
        realizedPnl: 0,
        openPnl: 0,
        netPnl: 0,
        equity: STARTING_IDR,
        grossPnl: 0,
        fees: 0,
        tradeCount: 0,
        winCount: 0,
        lossCount: 0,
        winRate: null,
        profitFactor: null,
        avgWin: null,
        avgLoss: null,
        expectancy: null,
        avgR: null,
        expectancyR: null,
        maxDrawdownPct: 0,
        avgHoldingDays: null,
      });

      const usdDetail = getJournalBook(env, { bookId: usd.id, timeframe: 'ytd' }, NOW_MS);
      expect(usdDetail.book.currency).toBe('USD');
      expect(usdDetail.analytics.timeframe).toBe('ytd');
      expect(usdDetail.analytics.fromDate).toBe(20270101);
      expect(usdDetail.analytics.kpi.equity).toBe(10_000);
    } finally {
      close();
    }
  });

  it('derives closed-trade rows, default metadata and KPIs from engine net P&L and fees', () => {
    const { env, journalDb, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      const trade = roundTrip(env, {
        qty: 100,
        buyPrice: 9000,
        sellPrice: 9600,
        buyBar: 20261102,
        sellBar: 20261110,
        nowMs: 2000,
      });
      expect(trade.netPnlMinor).toBeGreaterThan(0);

      const detail = getJournalBook(env, { bookId, timeframe: 'all' }, NOW_MS);
      expect(detail.analytics.trades).toHaveLength(1);
      const row = detail.analytics.trades[0];
      expect(row).toMatchObject({
        id: trade.id,
        bookId,
        currency: 'IDR',
        code: 'BBCA',
        side: 'long',
        qty: 100,
        closedQty: 100,
        entryTime: 20261102,
        exitTime: 20261110,
        holdingDays: 8,
        grossPnl: trade.grossPnlMinor,
        fees: trade.feesMinor,
        netPnl: trade.netPnlMinor,
        exitReason: 'manual',
      });
      expect(row.netPnl).toBeCloseTo(row.grossPnl - row.fees, 6);
      // No saved review row: default metadata with zero timestamps and identity matching the row.
      expect(row.meta).toEqual({
        tradeId: trade.id,
        bookId,
        setup: null,
        thesis: '',
        notes: '',
        tags: [],
        mistakes: [],
        emotions: [],
        confidence: null,
        followedPlan: null,
        processGrade: null,
        reviewStatus: 'unreviewed',
        reviewedAt: null,
        createdAt: 0,
        updatedAt: 0,
      });

      const { kpi } = detail.analytics;
      expect(kpi.realizedPnl).toBe(trade.netPnlMinor);
      expect(kpi.fees).toBe(trade.feesMinor);
      expect(kpi.grossPnl).toBe(trade.grossPnlMinor);
      expect(kpi.openPnl).toBe(0);
      expect(kpi.netPnl).toBe(trade.netPnlMinor);
      expect(kpi.tradeCount).toBe(1);
      expect(kpi.winCount).toBe(1);
      expect(kpi.lossCount).toBe(0);
      expect(kpi.winRate).toBe(100);
      expect(kpi.profitFactor).toBe(Infinity);
      expect(kpi.avgWin).toBe(trade.netPnlMinor);
      expect(kpi.avgLoss).toBeNull();
      expect(kpi.expectancy).toBe(trade.netPnlMinor);
      expect(kpi.avgHoldingDays).toBe(8);
      // Equity is cash after the round trip (no open positions to mark).
      const stored = getBook(journalDb, bookId)!;
      expect(kpi.equity).toBe(stored.cashMinor);

      expect(detail.analytics.equityCurve).toEqual([
        { tradeId: null, t: null, cumulativeNet: 0 },
        { tradeId: trade.id, t: 20261110, cumulativeNet: trade.netPnlMinor },
      ]);
      expect(detail.analytics.calendar).toEqual([
        { date: 20261110, netPnl: trade.netPnlMinor, tradeCount: 1 },
      ]);
      expect(detail.analytics.bySymbol.map(r => r.label)).toEqual(['BBCA']);
      expect(detail.analytics.bySide).toMatchObject([{ key: 'long', label: 'Long', trades: 1 }]);
      expect(detail.analytics.byExitReason).toMatchObject([{ key: 'manual', label: 'Manual', trades: 1 }]);
      expect(detail.analytics.bySetup).toMatchObject([{ key: '__unlabelled__', label: 'Unlabelled', trades: 1 }]);

      // All-time summary (also used by the book list) matches the closed trade.
      expect(detail.book).toMatchObject({
        id: bookId,
        tradeCount: 1,
        openCount: 0,
        realizedPnl: trade.netPnlMinor,
        openPnl: 0,
      });
      expect(detail.book.returnPct).toBeCloseTo((trade.netPnlMinor / STARTING_IDR) * 100, 9);
      const listed = listJournalBooks(env, NOW_MS).find(b => b.id === bookId)!;
      expect(listed).toEqual(detail.book);
    } finally {
      close();
    }
  });

  it('filters closed trades by 30d/90d/ytd WIB date boundaries while keeping all-time summary', () => {
    const { env, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      // As-of 20270415: 30d starts 20270317, 90d starts 20270116, ytd starts 20270101.
      const t1 = roundTrip(env, { code: 'BBCA', buyPrice: 9000, sellPrice: 8700, buyBar: 20261105, sellBar: 20261110, nowMs: 2000 });
      const t2 = roundTrip(env, { code: 'TLKM', buyPrice: 4000, sellPrice: 4300, buyBar: 20270104, sellBar: 20270108, nowMs: 3000 });
      const t3 = roundTrip(env, { code: 'ASII', buyPrice: 5000, sellPrice: 4900, buyBar: 20270305, sellBar: 20270310, nowMs: 4000 });
      const t4 = roundTrip(env, { code: 'BBRI', buyPrice: 4500, sellPrice: 4800, buyBar: 20270405, sellBar: 20270409, nowMs: 5000 });
      const net = new Map([t1, t2, t3, t4].map(t => [t.id, t.netPnlMinor]));

      const all = getJournalBook(env, { bookId, timeframe: 'all' }, NOW_MS);
      expect(all.analytics.trades.map(r => r.id)).toEqual([t4.id, t3.id, t2.id, t1.id]); // newest exit first
      expect(all.analytics.kpi.tradeCount).toBe(4);
      expect(all.analytics.kpi.realizedPnl).toBe([t1, t2, t3, t4].reduce((s, t) => s + t.netPnlMinor, 0));
      expect(all.analytics.kpi.winCount).toBe(2);
      expect(all.analytics.kpi.lossCount).toBe(2);
      expect(all.analytics.fromDate).toBeNull();
      expect(all.analytics.toDate).toBe(AS_OF_DATE);

      const today = getJournalBook(env, { bookId, timeframe: 'today' }, NOW_MS);
      expect(today.analytics.fromDate).toBe(AS_OF_DATE);
      expect(today.analytics.toDate).toBe(AS_OF_DATE);
      expect(today.analytics.trades).toEqual([]);
      expect(today.analytics.kpi.tradeCount).toBe(0);
      expect(today.analytics.kpi.realizedPnl).toBe(0);

      const d30 = getJournalBook(env, { bookId, timeframe: '30d' }, NOW_MS);
      expect(d30.analytics.fromDate).toBe(20270317);
      expect(d30.analytics.toDate).toBe(AS_OF_DATE);
      expect(d30.analytics.trades.map(r => r.id)).toEqual([t4.id]);
      expect(d30.analytics.kpi.realizedPnl).toBe(net.get(t4.id));
      expect(d30.analytics.kpi.tradeCount).toBe(1);
      // The summary stays all-time regardless of the timeframe filter.
      expect(d30.book.tradeCount).toBe(4);
      expect(d30.book.realizedPnl).toBe(all.book.realizedPnl);

      const d90 = getJournalBook(env, { bookId, timeframe: '90d' }, NOW_MS);
      expect(d90.analytics.fromDate).toBe(20270116);
      expect(d90.analytics.trades.map(r => r.id)).toEqual([t4.id, t3.id]);
      expect(d90.analytics.kpi.realizedPnl).toBe(net.get(t4.id)! + net.get(t3.id)!);
      expect(d90.analytics.kpi.tradeCount).toBe(2);

      const ytd = getJournalBook(env, { bookId, timeframe: 'ytd' }, NOW_MS);
      expect(ytd.analytics.fromDate).toBe(20270101);
      expect(ytd.analytics.trades.map(r => r.id)).toEqual([t4.id, t3.id, t2.id]);
      expect(ytd.analytics.kpi.realizedPnl).toBe(net.get(t4.id)! + net.get(t3.id)! + net.get(t2.id)!);
      expect(ytd.analytics.kpi.tradeCount).toBe(3);
      expect(ytd.analytics.trades.some(r => r.id === t1.id)).toBe(false);

      expect(() => getJournalBook(env, { bookId, timeframe: '1y' as never }, NOW_MS)).toThrow('Invalid journal timeframe');
    } finally {
      close();
    }
  });

  it('persists metadata updates, audit rows and review timestamps and rejects invalid writes', () => {
    const { env, journalDb, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      const trade = roundTrip(env, { buyPrice: 9000, sellPrice: 9600, buyBar: 20261102, sellBar: 20261110, nowMs: 2000 });
      const tradeId = trade.id;

      const t1 = Date.UTC(2027, 0, 2, 3, 4, 5);
      const saved = updateJournalTradeMeta(
        env,
        {
          bookId,
          tradeId,
          patch: {
            setup: ' Breakout ',
            thesis: 'Momentum breakout',
            notes: 'Waited for volume',
            tags: [' momentum ', 'MOMENTUM', ''],
            mistakes: ['fomo', ' fomo '],
            emotions: ['calm'],
            confidence: 4,
            followedPlan: true,
            processGrade: 'B',
            reviewStatus: 'reviewed',
          },
        },
        t1,
      );
      expect(saved).toEqual({
        tradeId,
        bookId,
        setup: 'Breakout',
        thesis: 'Momentum breakout',
        notes: 'Waited for volume',
        tags: ['momentum'],
        mistakes: ['fomo'],
        emotions: ['calm'],
        confidence: 4,
        followedPlan: true,
        processGrade: 'B',
        reviewStatus: 'reviewed',
        reviewedAt: t1,
        createdAt: t1,
        updatedAt: t1,
      });

      const audit = listJournalAudit(journalDb, bookId);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ bookId, tradeId, action: 'trade_meta.updated', recordedAt: t1 });
      expect(audit[0].payload).toEqual({
        setup: 'Breakout',
        thesis: 'Momentum breakout',
        notes: 'Waited for volume',
        tags: ['momentum'],
        mistakes: ['fomo'],
        emotions: ['calm'],
        confidence: 4,
        followedPlan: true,
        processGrade: 'B',
        reviewStatus: 'reviewed',
      });

      // A fresh env object over the same databases reads the persisted review back through analytics.
      const freshEnv: TradingEnv = { marketDb: env.marketDb, journalDb: env.journalDb };
      const detail = getJournalBook(freshEnv, { bookId, timeframe: 'all' }, NOW_MS);
      expect(detail.analytics.trades[0].meta).toEqual(saved);
      expect(detail.analytics.bySetup).toMatchObject([{ key: 'Breakout', label: 'Breakout', trades: 1 }]);
      expect(detail.analytics.byMistake).toMatchObject([{ key: 'fomo', label: 'fomo', trades: 1 }]);
      expect(detail.analytics.byEmotion).toMatchObject([{ key: 'calm', label: 'calm', trades: 1 }]);

      // Marking an already-reviewed trade reviewed again preserves reviewedAt; unreviewed clears it.
      const t2 = t1 + 1000;
      const again = updateJournalTradeMeta(env, { bookId, tradeId, patch: { reviewStatus: 'reviewed', notes: 'Updated notes' } }, t2);
      expect(again.reviewedAt).toBe(t1);
      expect(again.createdAt).toBe(t1);
      expect(again.updatedAt).toBe(t2);
      expect(again.notes).toBe('Updated notes');

      const t3 = t1 + 2000;
      const cleared = updateJournalTradeMeta(env, { bookId, tradeId, patch: { reviewStatus: 'unreviewed' } }, t3);
      expect(cleared.reviewStatus).toBe('unreviewed');
      expect(cleared.reviewedAt).toBeNull();
      expect(cleared.updatedAt).toBe(t3);

      const t4 = t1 + 3000;
      const reReviewed = updateJournalTradeMeta(env, { bookId, tradeId, patch: { reviewStatus: 'reviewed' } }, t4);
      expect(reReviewed.reviewStatus).toBe('reviewed');
      expect(reReviewed.reviewedAt).toBe(t4);
      expect(listJournalAudit(journalDb, bookId).map(a => a.recordedAt)).toEqual([t4, t3, t2, t1]);

      // Invalid patches throw clear errors and leave stored metadata/audit untouched.
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId, patch: { confidence: 9 } }, t4 + 1)).toThrow(/confidence/);
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId, patch: { setup: 42 } }, t4 + 1)).toThrow(/setup/);
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId, patch: 'notes' }, t4 + 1)).toThrow(/expected an object/);
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId, patch: null }, t4 + 1)).toThrow(/expected an object/);
      expect(listJournalAudit(journalDb, bookId)).toHaveLength(4);
      expect(getJournalBook(env, { bookId }, NOW_MS).analytics.trades[0].meta).toEqual(reReviewed);

      // Unknown books/trades and empty ids are rejected without touching the database.
      expect(() => getJournalBook(env, { bookId: 'no-such-book' }, NOW_MS)).toThrow('Journal book not found');
      expect(() => updateJournalTradeMeta(env, { bookId: 'no-such-book', tradeId, patch: { setup: 'X' } }, t4 + 1)).toThrow('Journal book not found');
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId: 'no-such-trade', patch: { setup: 'X' } }, t4 + 1)).toThrow('Trade not found in book');
      expect(() => updateJournalTradeMeta(env, { bookId: '  ', tradeId, patch: {} }, t4 + 1)).toThrow(/Book ID/);
      expect(() => updateJournalTradeMeta(env, { bookId, tradeId: '', patch: {} }, t4 + 1)).toThrow(/Trade ID/);
      expect(() => getJournalBook(env, { bookId: '' }, NOW_MS)).toThrow(/Book ID/);
      expect(listJournalAudit(journalDb, bookId)).toHaveLength(4);
    } finally {
      close();
    }
  });

  it('lists archived books alongside active ones and keeps archived detail loadable', () => {
    const { env, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      const trade = roundTrip(env, { buyPrice: 9000, sellPrice: 9600, buyBar: 20270104, sellBar: 20270108, nowMs: 2000 });
      const archivedAt = NOW_MS + 5000;
      archivePaperBook(env, bookId, archivedAt);

      const books = listJournalBooks(env, NOW_MS + 10_000);
      const archived = books.find(b => b.id === bookId)!;
      expect(archived).toMatchObject({
        id: bookId,
        status: 'archived',
        archivedAt,
        currency: 'IDR',
        tradeCount: 1,
        realizedPnl: trade.netPnlMinor,
      });
      // Repository order: active books first, archived afterwards.
      const firstArchived = books.findIndex(b => b.status === 'archived');
      expect(firstArchived).toBeGreaterThan(0);
      expect(books.slice(0, firstArchived).every(b => b.status === 'active')).toBe(true);
      expect(books.filter(b => b.currency === 'IDR' && b.status === 'active')).toHaveLength(1);
      const replacement = books.find(b => b.currency === 'IDR' && b.status === 'active')!;
      expect(replacement.id).not.toBe(bookId);
      expect(replacement.tradeCount).toBe(0);

      const detail = getJournalBook(env, { bookId, timeframe: 'all' }, NOW_MS + 10_000);
      expect(detail.book.status).toBe('archived');
      expect(detail.book.archivedAt).toBe(archivedAt);
      expect(detail.analytics.trades).toHaveLength(1);
      expect(detail.analytics.trades[0].id).toBe(trade.id);
      expect(detail.analytics.kpi.realizedPnl).toBe(trade.netPnlMinor);

      // Service-level metadata updates remain allowed for archived books (UI decides read-only).
      const saved = updateJournalTradeMeta(env, { bookId, tradeId: trade.id, patch: { setup: 'Archive review' } }, archivedAt + 100);
      expect(saved.setup).toBe('Archive review');
      expect(getJournalBook(env, { bookId }, archivedAt + 200).analytics.trades[0].meta.setup).toBe('Archive review');
    } finally {
      close();
    }
  });

  it('includes open positions in openPnl/equity but keeps them out of closed trade rows', () => {
    const { env, marketDb, journalDb, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      upsertBars(marketDb, [
        {
          code: 'BBCA',
          date: 20270305,
          open: 9000,
          high: 9600,
          low: 8900,
          close: 9500,
          adjClose: 9500,
          volume: 100_000,
          suspect: false,
        },
      ]);
      placePaperOrder(
        env,
        {
          code: 'BBCA',
          side: 'buy',
          orderType: 'market',
          qty: 100,
          price: 9000,
          currentPrice: 9000,
          barTime: 20270305,
        },
        2000,
      );

      const detail = getJournalBook(env, { bookId, timeframe: 'all' }, NOW_MS);
      expect(detail.analytics.trades).toEqual([]); // open position is not a closed trade row
      expect(detail.analytics.openPositions).toHaveLength(1);
      const pos = detail.analytics.openPositions[0];
      expect(pos).toMatchObject({
        code: 'BBCA',
        side: 'long',
        qty: 100,
        avgEntry: 9000,
        mark: 9500,
        sl: null,
        tp: null,
        openedAt: 20270305,
      });
      expect(pos.unrealizedPnl).toBeCloseTo((9500 - 9000) * 100, 6);
      expect(pos.unrealizedPct).toBeCloseTo(((9500 - 9000) / 9000) * 100, 6);

      const { kpi } = detail.analytics;
      expect(kpi.openPnl).toBeCloseTo(50_000, 6);
      expect(kpi.realizedPnl).toBe(0);
      expect(kpi.netPnl).toBeCloseTo(50_000, 6);
      expect(kpi.tradeCount).toBe(0);
      expect(kpi.winRate).toBeNull();
      const stored = getBook(journalDb, bookId)!;
      // Cash already paid for the 100 shares; equity adds their market value (100 x 9,500), not just the P&L.
      expect(kpi.equity).toBeCloseTo(stored.cashMinor + pos.mark * pos.qty, 6);
      expect(kpi.equity).toBeCloseTo(100_048_650, 6);

      expect(detail.book).toMatchObject({ openCount: 1, tradeCount: 0, realizedPnl: 0 });
      expect(detail.book.openPnl).toBeCloseTo(50_000, 6);
      expect(detail.book.returnPct).toBeCloseTo((50_000 / STARTING_IDR) * 100, 9);
      const listed = listJournalBooks(env, NOW_MS).find(b => b.id === bookId)!;
      expect(listed.openCount).toBe(1);
      expect(listed.openPnl).toBeCloseTo(50_000, 6);
    } finally {
      close();
    }
  });

  it('manages playbook lifecycle: create, list active/archived, versioned edit and idempotent archive', () => {
    const { env, close } = makeEnv();
    try {
      expect(listJournalPlaybooks(env)).toEqual([]);

      const t1 = NOW_MS;
      const created = saveJournalPlaybook(
        env,
        { name: ' Breakout ', description: 'Momentum plays', checklist: [' Setup ', 'setup', '', 'Risk'] },
        t1,
      );
      expect(created.id).toMatch(/^pb-/);
      expect(created).toEqual({
        id: created.id,
        name: 'Breakout',
        description: 'Momentum plays',
        checklist: [
          { id: 'item-1', label: 'Setup' },
          { id: 'item-2', label: 'Risk' },
        ],
        version: 1,
        createdAt: t1,
        updatedAt: t1,
        archivedAt: null,
      });
      expect(listJournalPlaybooks(env)).toEqual([created]);
      expect(listJournalPlaybooks(env, true)).toEqual([created]);

      // Editing the same id publishes a new version and preserves createdAt.
      const t2 = t1 + 1000;
      const updated = saveJournalPlaybook(
        env,
        { id: created.id, name: 'Breakout v2', description: 'Updated', checklist: ['Setup', 'Risk', 'Volume'] },
        t2,
      );
      expect(updated).toEqual({
        id: created.id,
        name: 'Breakout v2',
        description: 'Updated',
        checklist: [
          { id: 'item-1', label: 'Setup' },
          { id: 'item-2', label: 'Risk' },
          { id: 'item-3', label: 'Volume' },
        ],
        version: 2,
        createdAt: t1,
        updatedAt: t2,
        archivedAt: null,
      });
      expect(listJournalPlaybooks(env)).toEqual([updated]);

      const t3 = t2 + 1000;
      const archived = archiveJournalPlaybook(env, ` ${created.id} `, t3);
      expect(archived).toMatchObject({ id: created.id, version: 2, archivedAt: t3, updatedAt: t3 });
      expect(listJournalPlaybooks(env)).toEqual([]);
      expect(listJournalPlaybooks(env, true)).toEqual([archived]);

      // Archiving again is idempotent: the existing archived row is returned unchanged.
      const archivedAgain = archiveJournalPlaybook(env, created.id, t3 + 5000);
      expect(archivedAgain).toEqual(archived);
      expect(listJournalPlaybooks(env, true)).toEqual([archived]);

      // Archived playbooks cannot be edited.
      expect(() => saveJournalPlaybook(env, { id: created.id, name: 'Nope', checklist: [] }, t3 + 6000))
        .toThrow('Archived playbooks cannot be edited');

      // Unknown ids and invalid inputs are rejected with clear errors.
      expect(() => saveJournalPlaybook(env, { id: 'pb-missing', name: 'X', checklist: [] }, t3)).toThrow('Playbook not found');
      expect(() => archiveJournalPlaybook(env, 'pb-missing', t3)).toThrow('Playbook not found');
      expect(() => archiveJournalPlaybook(env, '  ', t3)).toThrow('Playbook ID is required');
      expect(() => archiveJournalPlaybook(env, undefined as never, t3)).toThrow('Playbook ID is required');
      expect(() => saveJournalPlaybook(env, null, t3)).toThrow(/Invalid playbook: expected an object/);
      expect(() => saveJournalPlaybook(env, { name: '   ', checklist: [] }, t3)).toThrow(/name/);
      expect(() => saveJournalPlaybook(env, { name: 'X', checklist: 'not-array' }, t3)).toThrow(/checklist/);
      expect(() => saveJournalPlaybook(env, { name: 'X', checklist: ['a', 42] }, t3)).toThrow(/checklist items must be strings/);
      expect(listJournalPlaybooks(env, true)).toEqual([archived]);
    } finally {
      close();
    }
  });

  it('saves per-trade checklist snapshots with playbook versions, toggles and null playbooks', () => {
    const { env, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      const trade = roundTrip(env, { buyPrice: 9000, sellPrice: 9600, buyBar: 20261102, sellBar: 20261110, nowMs: 2000 });
      const usdBookId = listJournalBooks(env, NOW_MS).find(b => b.currency === 'USD')!.id;

      const playbook = saveJournalPlaybook(env, { name: 'Breakout', checklist: ['Setup', 'Risk'] }, NOW_MS);

      const t1 = NOW_MS + 100;
      const saved = saveJournalTradeChecklist(
        env,
        {
          bookId,
          tradeId: trade.id,
          playbookId: playbook.id,
          items: [
            { id: 'item-1', label: 'Setup', checked: true },
            { id: 'item-2', label: 'Risk', checked: false },
          ],
        },
        t1,
      );
      expect(saved).toEqual({
        tradeId: trade.id,
        bookId,
        playbookId: playbook.id,
        playbookVersion: 1,
        items: [
          { id: 'item-1', label: 'Setup', checked: true },
          { id: 'item-2', label: 'Risk', checked: false },
        ],
        updatedAt: t1,
      });

      const detail = getJournalBook(env, { bookId }, NOW_MS + 200);
      expect(detail.checklists).toEqual({ [trade.id]: saved });
      // A book with no checklists reports an empty map, not undefined.
      expect(getJournalBook(env, { bookId: usdBookId }, NOW_MS + 200).checklists).toEqual({});

      // Toggling persists, and after publishing a new playbook version the snapshot records it.
      const v2 = saveJournalPlaybook(
        env,
        { id: playbook.id, name: 'Breakout', checklist: ['Setup', 'Risk', 'Volume'] },
        NOW_MS + 300,
      );
      expect(v2.version).toBe(2);
      const t2 = NOW_MS + 400;
      const toggled = saveJournalTradeChecklist(
        env,
        {
          bookId,
          tradeId: trade.id,
          playbookId: playbook.id,
          items: [
            { id: 'item-1', label: 'Setup', checked: true },
            { id: 'item-2', label: 'Risk', checked: true },
          ],
        },
        t2,
      );
      expect(toggled).toMatchObject({ playbookId: playbook.id, playbookVersion: 2, updatedAt: t2 });
      expect(toggled.items.map(i => i.checked)).toEqual([true, true]);
      expect(getJournalBook(env, { bookId }, NOW_MS + 500).checklists![trade.id]).toEqual(toggled);

      // A checklist without a playbook is allowed; playbookVersion stays null.
      const t3 = NOW_MS + 600;
      const standalone = saveJournalTradeChecklist(
        env,
        {
          bookId,
          tradeId: trade.id,
          playbookId: null,
          items: [{ id: 'custom-1', label: 'Manual check', checked: false }],
        },
        t3,
      );
      expect(standalone).toMatchObject({ playbookId: null, playbookVersion: null, updatedAt: t3 });
      expect(standalone.items).toEqual([{ id: 'custom-1', label: 'Manual check', checked: false }]);
      expect(getJournalBook(env, { bookId }, NOW_MS + 700).checklists![trade.id]).toEqual(standalone);

      // Missing book/trade, cross-book references and invalid inputs are rejected.
      expect(() => saveJournalTradeChecklist(
        env,
        { bookId: 'no-such-book', tradeId: trade.id, playbookId: null, items: [] },
        t3 + 1,
      )).toThrow('Journal book not found');
      expect(() => saveJournalTradeChecklist(
        env,
        { bookId, tradeId: 'no-such-trade', playbookId: null, items: [] },
        t3 + 1,
      )).toThrow('Trade not found in book');
      expect(() => saveJournalTradeChecklist(
        env,
        { bookId: usdBookId, tradeId: trade.id, playbookId: null, items: [] },
        t3 + 1,
      )).toThrow('Trade not found in book');
      expect(() => saveJournalTradeChecklist(
        env,
        { bookId, tradeId: trade.id, playbookId: 'pb-missing', items: [] },
        t3 + 1,
      )).toThrow('Playbook not found');
      expect(() => saveJournalTradeChecklist(env, null, t3 + 1)).toThrow(/Invalid trade checklist: expected an object/);
      expect(() => saveJournalTradeChecklist(env, { tradeId: trade.id, playbookId: null, items: [] }, t3 + 1))
        .toThrow(/bookId/);
      expect(() => saveJournalTradeChecklist(env, { bookId, playbookId: null, items: [] }, t3 + 1))
        .toThrow(/tradeId/);
      expect(() => saveJournalTradeChecklist(
        env,
        { bookId, tradeId: trade.id, playbookId: null, items: [{ id: 'a', label: 'A', checked: 'yes' }] },
        t3 + 1,
      )).toThrow(/checked must be a boolean/);
      expect(() => saveJournalTradeChecklist(
        env,
        {
          bookId,
          tradeId: trade.id,
          playbookId: null,
          items: [
            { id: 'dup', label: 'A', checked: true },
            { id: 'dup', label: 'B', checked: false },
          ],
        },
        t3 + 1,
      )).toThrow(/duplicate item id/);
      // Rejected writes leave the last valid snapshot untouched.
      expect(getJournalBook(env, { bookId }, NOW_MS + 800).checklists![trade.id]).toEqual(standalone);
    } finally {
      close();
    }
  });

  it('allows checklist saves and reads for archived books at the service level', () => {
    const { env, close } = makeEnv();
    try {
      const bookId = enableIdrDayTrade(env);
      const trade = roundTrip(env, { buyPrice: 9000, sellPrice: 9600, buyBar: 20270104, sellBar: 20270108, nowMs: 2000 });
      const playbook = saveJournalPlaybook(env, { name: 'Breakout', checklist: ['Setup'] }, NOW_MS);
      const archivedAt = NOW_MS + 5000;
      archivePaperBook(env, bookId, archivedAt);

      const t = archivedAt + 100;
      const saved = saveJournalTradeChecklist(
        env,
        {
          bookId,
          tradeId: trade.id,
          playbookId: playbook.id,
          items: [{ id: 'item-1', label: 'Setup', checked: true }],
        },
        t,
      );
      expect(saved).toMatchObject({ bookId, tradeId: trade.id, playbookVersion: 1, updatedAt: t });
      const detail = getJournalBook(env, { bookId }, archivedAt + 200);
      expect(detail.book.status).toBe('archived');
      expect(detail.checklists).toEqual({ [trade.id]: saved });
    } finally {
      close();
    }
  });
});
