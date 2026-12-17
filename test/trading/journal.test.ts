import { describe, expect, it } from 'vitest';
import { closePosition, createBook, placeOrder } from '../../src/shared/trading/engine';
import { DEFAULT_TRADE_METADATA } from '../../src/shared/trading/journal-meta';
import {
  buildJournalBookAnalytics,
  buildJournalBookSummary,
  buildTradeMetadataMap,
  journalTimeframeRange,
} from '../../src/shared/trading/journal';
import type {
  JournalBookAnalytics,
  JournalBreakdownRow,
  TradeMetadata,
} from '../../src/shared/trading/journal-types';
import { fromMinor } from '../../src/shared/trading/money';
import type {
  CreateBookInput,
  FeeSchedule,
  TradingBook,
  TradingPosition,
  TradingTrade,
} from '../../src/shared/trading/types';

function makeIds(prefix = 'j'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

const FEE_10_BPS: FeeSchedule = {
  id: 'custom-bps',
  label: '10 bps both sides',
  buyBps: 10,
  sellBps: 10,
  statutory: false,
  effectiveFrom: 20250101,
  source: 'test',
  verifiedAt: 'test',
};

function baseBook(overrides: Partial<CreateBookInput> = {}): TradingBook {
  return createBook(
    {
      id: 'journal-book',
      name: 'Journal Test Book',
      kind: 'paper',
      currency: 'IDR',
      startingCashMinor: 100_000_000,
      settlementPolicy: 'day-trade',
      feeSchedule: FEE_10_BPS,
      ...overrides,
    },
    { nowMs: 1_000 },
  );
}

function makeTrade(overrides: Partial<TradingTrade> & { id: string }): TradingTrade {
  return {
    bookId: 'journal-book',
    code: 'BBCA',
    side: 'long',
    status: 'closed',
    qty: 100,
    closedQty: 100,
    avgEntry: 1_000,
    avgExit: 1_100,
    entryTime: 20260101,
    exitTime: 20260102,
    entryNotionalMinor: 100_000,
    exitNotionalMinor: 110_000,
    entryFeesMinor: 0,
    exitFeesMinor: 0,
    grossPnlMinor: 10_000,
    feesMinor: 0,
    netPnlMinor: 10_000,
    returnPct: 10,
    exitReason: 'manual',
    initialStop: null,
    initialRiskMinor: null,
    rMultiple: null,
    lowestPrice: null,
    highestPrice: null,
    maeMinor: null,
    mfeMinor: null,
    ...overrides,
  };
}

function makePosition(overrides: Partial<TradingPosition> & { id: string }): TradingPosition {
  return {
    bookId: 'usd-book',
    code: 'AAPL',
    side: 'long',
    qty: 10,
    avgEntry: 10,
    sl: null,
    tp: null,
    openedAt: 20260101,
    lastEvalBarTime: 20260101,
    tradeId: `open-${overrides.id}`,
    initialStop: null,
    initialRiskMinor: null,
    entryFeesMinor: 0,
    costMinor: 0,
    lots: [],
    ...overrides,
  };
}

function breakdownMap(rows: readonly JournalBreakdownRow[]): Map<string, JournalBreakdownRow> {
  return new Map(rows.map(r => [r.key, r]));
}

type ExpectedRow = {
  key: string;
  label: string;
  trades: number;
  netPnl: number;
  winRate: number | null;
  expectancy: number | null;
  avgR: number | null;
};

function expectBreakdown(rows: readonly JournalBreakdownRow[], expected: ExpectedRow[]): void {
  expect(rows.map(r => ({ key: r.key, label: r.label, trades: r.trades, winRate: r.winRate }))).toEqual(
    expected.map(r => ({ key: r.key, label: r.label, trades: r.trades, winRate: r.winRate })),
  );
  const byKey = breakdownMap(rows);
  for (const exp of expected) {
    const row = byKey.get(exp.key);
    expect(row, `missing breakdown key ${exp.key}`).toBeDefined();
    expect(row!.netPnl, `${exp.key} netPnl`).toBeCloseTo(exp.netPnl, 9);
    if (exp.expectancy === null) expect(row!.expectancy, `${exp.key} expectancy`).toBeNull();
    else expect(row!.expectancy, `${exp.key} expectancy`).toBeCloseTo(exp.expectancy, 9);
    if (exp.avgR === null) expect(row!.avgR, `${exp.key} avgR`).toBeNull();
    else expect(row!.avgR, `${exp.key} avgR`).toBeCloseTo(exp.avgR, 9);
  }
}

describe('journalTimeframeRange', () => {
  it('returns inclusive WIB date-key ranges for all/today/30d/90d/ytd', () => {
    expect(journalTimeframeRange('all', 20260401)).toEqual({ fromDate: null, toDate: 20260401 });
    expect(journalTimeframeRange('today', 20260401)).toEqual({ fromDate: 20260401, toDate: 20260401 });
    // 30d: exit date strictly after 2026-03-02 -> earliest included day 2026-03-03.
    expect(journalTimeframeRange('30d', 20260401)).toEqual({ fromDate: 20260303, toDate: 20260401 });
    // 90d: exit date strictly after 2026-01-01 -> earliest included day 2026-01-02.
    expect(journalTimeframeRange('90d', 20260401)).toEqual({ fromDate: 20260102, toDate: 20260401 });
    expect(journalTimeframeRange('ytd', 20260401)).toEqual({ fromDate: 20260101, toDate: 20260401 });
  });

  it('handles cross-year, month-length and leap-year boundaries without wall clock', () => {
    // Jan 15 minus 30 days = Dec 16, strict > means Dec 17.
    expect(journalTimeframeRange('30d', 20260115).fromDate).toBe(20251217);
    expect(journalTimeframeRange('30d', 20260101).fromDate).toBe(20251203);
    // 2024 is a leap year: Mar 1 - 30 days = Jan 31 -> inclusive lower bound Feb 1.
    expect(journalTimeframeRange('30d', 20240301).fromDate).toBe(20240201);
    // 2025 is not a leap year: Mar 1 - 30 days = Jan 30 -> inclusive lower bound Jan 31.
    expect(journalTimeframeRange('30d', 20250301).fromDate).toBe(20250131);
    expect(journalTimeframeRange('90d', 20260115)).toEqual({ fromDate: 20251018, toDate: 20260115 });
    expect(journalTimeframeRange('ytd', 20260101)).toEqual({ fromDate: 20260101, toDate: 20260101 });
    expect(journalTimeframeRange('ytd', 20261231)).toEqual({ fromDate: 20260101, toDate: 20261231 });
  });

  it('rejects unknown timeframes', () => {
    expect(() => journalTimeframeRange('7d' as never, 20260401)).toThrow(/Invalid journal timeframe/);
  });
});

describe('buildJournalBookAnalytics', () => {
  it('empty book: zero/null KPIs, empty lists and currency-scaled equity', () => {
    const book = createBook(
      {
        id: 'empty-book',
        name: 'Empty USD',
        currency: 'USD',
        startingCashMinor: 100_000,
        settlementPolicy: 'instant',
      },
      { nowMs: 2_000 },
    );
    const analytics = buildJournalBookAnalytics(book, { asOfDate: 20260101 });

    expect(analytics.timeframe).toBe('all');
    expect(analytics.fromDate).toBeNull();
    expect(analytics.toDate).toBe(20260101);
    expect(analytics.kpi).toEqual({
      realizedPnl: 0,
      openPnl: 0,
      netPnl: 0,
      equity: 1_000,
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
    expect(analytics.trades).toEqual([]);
    expect(analytics.openPositions).toEqual([]);
    expect(analytics.equityCurve).toEqual([]);
    expect(analytics.calendar).toEqual([]);
    expect(analytics.bySymbol).toEqual([]);
    expect(analytics.bySide).toEqual([]);
    expect(analytics.byExitReason).toEqual([]);
    expect(analytics.bySetup).toEqual([]);
    expect(analytics.byMistake).toEqual([]);
    expect(analytics.byEmotion).toEqual([]);
    expect(analytics.byWeekday).toEqual([]);

    const summary = buildJournalBookSummary(book, { asOfDate: 20260101 });
    expect(summary).toMatchObject({
      id: 'empty-book',
      name: 'Empty USD',
      currency: 'USD',
      kind: 'paper',
      status: 'active',
      archivedAt: null,
      createdAt: 2_000,
      tradeCount: 0,
      openCount: 0,
      realizedPnl: 0,
      openPnl: 0,
      returnPct: 0,
      feeScheduleLabel: book.feeSchedule.label,
      rulebookVersion: book.rulebookVersion,
      board: book.board,
      settlementPolicy: 'instant',
    });
  });

  it('hand-checked engine fixture: fees/net, R, win rate, profit factor, expectancy, drawdown, marks and equity', () => {
    const ids = makeIds('je');
    let book = createBook(
      {
        id: 'engine-book',
        name: 'Engine Fixture',
        currency: 'IDR',
        startingCashMinor: 100_000_000,
        settlementPolicy: 'day-trade',
        feeSchedule: FEE_10_BPS,
      },
      { nowMs: 1 },
    );

    // Trade 1 (win): 1000 @ 9000, SL 8800 -> risk 200,000; exit 9300. Net 281,700; R = 1.4085.
    book = placeOrder(
      book,
      {
        code: 'BBCA',
        side: 'buy',
        orderType: 'market',
        qty: 1_000,
        price: 9_000,
        currentPrice: 9_000,
        barTime: 20261102,
        sl: 8_800,
        tp: 9_600,
      },
      { idGen: ids, nowMs: 1 },
    ).book;
    book = closePosition(book, { code: 'BBCA', price: 9_300, barTime: 20261103 }, { idGen: ids, nowMs: 2 }).book;

    // Trade 2 (loss): 500 @ 9200, SL 9000 -> risk 100,000; exit 9100. Net -59,150; R = -0.5915.
    book = placeOrder(
      book,
      {
        code: 'BBCA',
        side: 'buy',
        orderType: 'market',
        qty: 500,
        price: 9_200,
        currentPrice: 9_200,
        barTime: 20261104,
        sl: 9_000,
        tp: 9_500,
      },
      { idGen: ids, nowMs: 3 },
    ).book;
    book = closePosition(book, { code: 'BBCA', price: 9_100, barTime: 20261105 }, { idGen: ids, nowMs: 4 }).book;

    // Open position TLKM: 1000 @ 4000 with entry fee 4,000.
    book = placeOrder(
      book,
      {
        code: 'TLKM',
        side: 'buy',
        orderType: 'market',
        qty: 1_000,
        price: 4_000,
        currentPrice: 4_000,
        barTime: 20261106,
      },
      { idGen: ids, nowMs: 5 },
    ).book;

    expect(book.cashMinor).toBe(96_218_550);
    expect(book.trades.map(t => [t.status, t.netPnlMinor])).toEqual([
      ['closed', 281_700],
      ['closed', -59_150],
      ['open', 0],
    ]);

    const analytics = buildJournalBookAnalytics(book, {
      marks: { TLKM: 4_200 },
      asOfDate: 20261217,
    });

    const kpi = analytics.kpi;
    expect(kpi.realizedPnl).toBe(222_550);
    expect(kpi.openPnl).toBe(200_000);
    expect(kpi.netPnl).toBe(422_550);
    // Cash 96,218,550 + open long market value 1,000 x 4,200 = 4,200,000.
    expect(kpi.equity).toBe(100_418_550);
    expect(kpi.grossPnl).toBe(250_000);
    expect(kpi.fees).toBe(27_450);
    expect(kpi.tradeCount).toBe(2);
    expect(kpi.winCount).toBe(1);
    expect(kpi.lossCount).toBe(1);
    expect(kpi.winRate).toBe(50);
    expect(kpi.profitFactor).toBeCloseTo(281_700 / 59_150, 9);
    expect(kpi.avgWin).toBe(281_700);
    expect(kpi.avgLoss).toBe(-59_150);
    expect(kpi.expectancy).toBe(111_275);
    expect(kpi.avgR).toBeCloseTo(0.4085, 9);
    expect(kpi.expectancyR).toBeCloseTo(0.4085, 9);
    // Peak 100,281,700 after trade 1; trough 100,222,550 after trade 2; final equity 100,418,550 is above that peak.
    const expectedDrawdown = ((100_281_700 - 100_222_550) / 100_281_700) * 100;
    expect(kpi.maxDrawdownPct).toBeCloseTo(expectedDrawdown, 9);
    expect(kpi.avgHoldingDays).toBe(1);

    // Trades: newest exit first, only closed trades, metadata defaulted with matching ids.
    expect(analytics.trades.map(t => t.id)).toEqual([book.trades[1].id, book.trades[0].id]);
    const [lossRow, winRow] = analytics.trades;

    expect(winRow).toMatchObject({
      id: book.trades[0].id,
      bookId: 'engine-book',
      currency: 'IDR',
      code: 'BBCA',
      side: 'long',
      qty: 1_000,
      closedQty: 1_000,
      avgEntry: 9_000,
      avgExit: 9_300,
      entryTime: 20261102,
      exitTime: 20261103,
      holdingDays: 1,
      grossPnl: 300_000,
      fees: 18_300,
      netPnl: 281_700,
      returnPct: book.trades[0].returnPct,
      exitReason: 'manual',
    });
    expect(winRow.rMultiple).toBeCloseTo(1.4085, 9);
    expect(winRow.meta).toEqual(DEFAULT_TRADE_METADATA('engine-book', book.trades[0].id));

    expect(lossRow).toMatchObject({
      id: book.trades[1].id,
      bookId: 'engine-book',
      currency: 'IDR',
      code: 'BBCA',
      side: 'long',
      qty: 500,
      closedQty: 500,
      avgEntry: 9_200,
      avgExit: 9_100,
      entryTime: 20261104,
      exitTime: 20261105,
      holdingDays: 1,
      grossPnl: -50_000,
      fees: 9_150,
      netPnl: -59_150,
      returnPct: book.trades[1].returnPct,
      exitReason: 'manual',
    });
    expect(lossRow.rMultiple).toBeCloseTo(-0.5915, 9);
    expect(lossRow.meta).toEqual(DEFAULT_TRADE_METADATA('engine-book', book.trades[1].id));

    // Open position is marked to 4200 and never timeframe filtered.
    expect(analytics.openPositions).toEqual([
      {
        tradeId: book.trades[2].id,
        code: 'TLKM',
        side: 'long',
        qty: 1_000,
        avgEntry: 4_000,
        mark: 4_200,
        unrealizedPnl: 200_000,
        unrealizedPct: 5,
        sl: null,
        tp: null,
        openedAt: 20261106,
      },
    ]);

    // Missing mark falls back to avgEntry -> zero open P&L; equity = cash + position value at avgEntry.
    const noMark = buildJournalBookAnalytics(book, { asOfDate: 20261217 });
    expect(noMark.kpi.openPnl).toBe(0);
    expect(noMark.kpi.equity).toBe(100_218_550);
    expect(noMark.openPositions[0].mark).toBe(4_000);
    expect(noMark.openPositions[0].unrealizedPnl).toBe(0);
    expect(noMark.openPositions[0].unrealizedPct).toBe(0);

    // Equity curve: start point then chronological cumulative net.
    expect(analytics.equityCurve).toEqual([
      { tradeId: null, t: null, cumulativeNet: 0 },
      { tradeId: book.trades[0].id, t: 20261103, cumulativeNet: 281_700 },
      { tradeId: book.trades[1].id, t: 20261105, cumulativeNet: 222_550 },
    ]);

    // Calendar: one entry per WIB exit date with summed net and trade count.
    expect(analytics.calendar).toEqual([
      { date: 20261103, netPnl: 281_700, tradeCount: 1 },
      { date: 20261105, netPnl: -59_150, tradeCount: 1 },
    ]);

    expectBreakdown(analytics.bySymbol, [
      {
        key: 'BBCA',
        label: 'BBCA',
        trades: 2,
        netPnl: 222_550,
        winRate: 50,
        expectancy: 111_275,
        avgR: 0.4085,
      },
    ]);
    expectBreakdown(analytics.bySide, [
      { key: 'long', label: 'Long', trades: 2, netPnl: 222_550, winRate: 50, expectancy: 111_275, avgR: 0.4085 },
    ]);
    expectBreakdown(analytics.byExitReason, [
      { key: 'manual', label: 'Manual', trades: 2, netPnl: 222_550, winRate: 50, expectancy: 111_275, avgR: 0.4085 },
    ]);
    expectBreakdown(analytics.bySetup, [
      {
        key: '__unlabelled__',
        label: 'Unlabelled',
        trades: 2,
        netPnl: 222_550,
        winRate: 50,
        expectancy: 111_275,
        avgR: 0.4085,
      },
    ]);
    expect(analytics.byMistake).toEqual([]);
    expect(analytics.byEmotion).toEqual([]);
    // 2026-11-03 is Tuesday, 2026-11-05 is Thursday.
    expectBreakdown(analytics.byWeekday, [
      { key: 'tue', label: 'Tue', trades: 1, netPnl: 281_700, winRate: 100, expectancy: 281_700, avgR: 1.4085 },
      { key: 'thu', label: 'Thu', trades: 1, netPnl: -59_150, winRate: 0, expectancy: -59_150, avgR: -0.5915 },
    ]);

    // Summary mirrors all-time realized/open P&L and return percentage.
    const summary = buildJournalBookSummary(book, { marks: { TLKM: 4_200 }, asOfDate: 20261217 });
    expect(summary.id).toBe('engine-book');
    expect(summary.name).toBe('Engine Fixture');
    expect(summary.currency).toBe('IDR');
    expect(summary.kind).toBe('paper');
    expect(summary.status).toBe('active');
    expect(summary.tradeCount).toBe(2);
    expect(summary.openCount).toBe(1);
    expect(summary.realizedPnl).toBe(222_550);
    expect(summary.openPnl).toBe(200_000);
    expect(summary.returnPct).toBeCloseTo((422_550 / 100_000_000) * 100, 12);
    expect(summary.feeScheduleLabel).toBe('10 bps both sides');
    expect(summary.rulebookVersion).toBe(book.rulebookVersion);
    expect(summary.board).toBe(book.board);
    expect(summary.settlementPolicy).toBe('day-trade');
  });

  it('filters by WIB date keys at all/today/30d/90d/ytd boundaries and excludes future/open trades', () => {
    const trades: TradingTrade[] = [
      makeTrade({ id: 't-20251231', exitTime: 20251231, netPnlMinor: 10, grossPnlMinor: 10 }),
      makeTrade({ id: 't-20260101', exitTime: 20260101, netPnlMinor: 20, grossPnlMinor: 20 }),
      makeTrade({ id: 't-20260102', exitTime: 20260102, netPnlMinor: 30, grossPnlMinor: 30 }),
      makeTrade({ id: 't-20260302', exitTime: 20260302, netPnlMinor: 40, grossPnlMinor: 40 }),
      makeTrade({ id: 't-20260303', exitTime: 20260303, netPnlMinor: 50, grossPnlMinor: 50 }),
      makeTrade({ id: 't-20260401', entryTime: 20260331, exitTime: 202604010930, netPnlMinor: 60, grossPnlMinor: 60 }),
      makeTrade({ id: 't-20260402', exitTime: 20260402, netPnlMinor: 70, grossPnlMinor: 70 }),
      makeTrade({
        id: 't-open',
        status: 'open',
        closedQty: 0,
        exitTime: null,
        avgExit: null,
        netPnlMinor: 0,
        grossPnlMinor: 0,
      }),
      makeTrade({
        id: 't-open-with-pnl',
        status: 'open',
        closedQty: 0,
        exitTime: null,
        avgExit: null,
        netPnlMinor: 999_999,
        grossPnlMinor: 999_999,
      }),
    ];
    const book: TradingBook = { ...baseBook(), trades };

    const all = buildJournalBookAnalytics(book, { asOfDate: 20260401, timeframe: 'all' });
    expect(all.fromDate).toBeNull();
    expect(all.toDate).toBe(20260401);
    expect(all.trades.map(t => t.id)).toEqual([
      't-20260401',
      't-20260303',
      't-20260302',
      't-20260102',
      't-20260101',
      't-20251231',
    ]);
    expect(all.kpi.realizedPnl).toBe(210);
    expect(all.kpi.tradeCount).toBe(6);

    const today = buildJournalBookAnalytics(book, { asOfDate: 20260401, timeframe: 'today' });
    expect(today.timeframe).toBe('today');
    expect(today.fromDate).toBe(20260401);
    expect(today.toDate).toBe(20260401);
    expect(today.trades.map(t => t.id)).toEqual(['t-20260401']);
    expect(today.kpi.realizedPnl).toBe(60);
    expect(today.kpi.tradeCount).toBe(1);

    const d30 = buildJournalBookAnalytics(book, { asOfDate: 20260401, timeframe: '30d' });
    expect(d30.timeframe).toBe('30d');
    expect(d30.fromDate).toBe(20260303);
    expect(d30.trades.map(t => t.id)).toEqual(['t-20260401', 't-20260303']);
    expect(d30.kpi.realizedPnl).toBe(110);
    expect(d30.kpi.tradeCount).toBe(2);
    // Day key 2026-04-01 is derived from the minute key exitTime 202604010930.
    expect(d30.calendar).toEqual([
      { date: 20260303, netPnl: 50, tradeCount: 1 },
      { date: 20260401, netPnl: 60, tradeCount: 1 },
    ]);

    const d90 = buildJournalBookAnalytics(book, { asOfDate: 20260401, timeframe: '90d' });
    expect(d90.fromDate).toBe(20260102);
    expect(d90.trades.map(t => t.id)).toEqual(['t-20260401', 't-20260303', 't-20260302', 't-20260102']);
    expect(d90.kpi.realizedPnl).toBe(180);
    expect(d90.kpi.tradeCount).toBe(4);

    const ytd = buildJournalBookAnalytics(book, { asOfDate: 20260401, timeframe: 'ytd' });
    expect(ytd.fromDate).toBe(20260101);
    expect(ytd.trades.map(t => t.id)).toEqual([
      't-20260401',
      't-20260303',
      't-20260302',
      't-20260102',
      't-20260101',
    ]);
    expect(ytd.kpi.realizedPnl).toBe(200);
    expect(ytd.kpi.tradeCount).toBe(5);
  });

  it('groups calendar by WIB exit day, sums same-day P&L and keeps minute keys in chronological order', () => {
    const trades: TradingTrade[] = [
      makeTrade({ id: 't1', entryTime: 20260330, exitTime: 202604010930, netPnlMinor: 100, grossPnlMinor: 100 }),
      makeTrade({ id: 't2', entryTime: 20260331, exitTime: 20260401, netPnlMinor: 50, grossPnlMinor: 50 }),
      makeTrade({ id: 't3', entryTime: 20260402, exitTime: 202604031500, netPnlMinor: -30, grossPnlMinor: -30 }),
      makeTrade({ id: 't4', entryTime: 20260401, exitTime: 20260402, netPnlMinor: 0, grossPnlMinor: 0 }),
    ];
    const book: TradingBook = { ...baseBook(), trades };
    const analytics = buildJournalBookAnalytics(book, { asOfDate: 20260430 });

    expect(analytics.calendar).toEqual([
      { date: 20260401, netPnl: 150, tradeCount: 2 },
      { date: 20260402, netPnl: 0, tradeCount: 1 },
      { date: 20260403, netPnl: -30, tradeCount: 1 },
    ]);

    // Newest first: Apr 3 minute key, then Apr 2, then the two Apr 1 trades (minute key later than day key).
    expect(analytics.trades.map(t => t.id)).toEqual(['t3', 't4', 't1', 't2']);

    // Equity curve chronological: same-day day key precedes the minute key.
    expect(analytics.equityCurve).toEqual([
      { tradeId: null, t: null, cumulativeNet: 0 },
      { tradeId: 't2', t: 20260401, cumulativeNet: 50 },
      { tradeId: 't1', t: 202604010930, cumulativeNet: 150 },
      { tradeId: 't4', t: 20260402, cumulativeNet: 150 },
      { tradeId: 't3', t: 202604031500, cumulativeNet: 120 },
    ]);
    expect(analytics.kpi.realizedPnl).toBe(120);
  });

  it('computes holdingDays from WIB day keys (including minute keys) and averages non-null rows', () => {
    const trades: TradingTrade[] = [
      makeTrade({ id: 'multi-day', entryTime: 202611020915, exitTime: 202611040930 }),
      makeTrade({ id: 'same-day', entryTime: 20261105, exitTime: 202611050930 }),
      makeTrade({ id: 'late-entry', entryTime: 20261109, exitTime: 202611091530 }),
    ];
    const book: TradingBook = { ...baseBook(), trades };
    const analytics = buildJournalBookAnalytics(book, { asOfDate: 20261130 });
    const rowsById = new Map(analytics.trades.map(t => [t.id, t]));
    expect(rowsById.get('multi-day')!.holdingDays).toBe(2);
    expect(rowsById.get('same-day')!.holdingDays).toBe(0);
    expect(rowsById.get('late-entry')!.holdingDays).toBe(0);
    expect(analytics.kpi.avgHoldingDays).toBeCloseTo(2 / 3, 12);
  });

  it('handles wins, losses and breakeven: win rate, profit factor edge cases and expectancy', () => {
    const makeBook = (trades: TradingTrade[], startingCashMinor = 1_000): TradingBook => ({
      ...baseBook({ id: 'journal-book', startingCashMinor }),
      trades,
    });

    // Mixed: +100, -40, 0 -> breakeven counts in tradeCount/expectancy denominator only.
    const mixed = buildJournalBookAnalytics(
      makeBook([
        makeTrade({ id: 'w', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 10_000 }),
        makeTrade({ id: 'l', entryTime: 20260103, exitTime: 20260104, netPnlMinor: -4_000 }),
        makeTrade({ id: 'b', entryTime: 20260105, exitTime: 20260106, netPnlMinor: 0, grossPnlMinor: 0 }),
      ]),
      { asOfDate: 20260131 },
    );
    expect(mixed.kpi.tradeCount).toBe(3);
    expect(mixed.kpi.winCount).toBe(1);
    expect(mixed.kpi.lossCount).toBe(1);
    expect(mixed.kpi.winRate).toBeCloseTo(100 / 3, 12);
    expect(mixed.kpi.profitFactor).toBeCloseTo(2.5, 12);
    expect(mixed.kpi.avgWin).toBe(10_000);
    expect(mixed.kpi.avgLoss).toBe(-4_000);
    expect(mixed.kpi.expectancy).toBeCloseTo(2_000, 12);
    expect(mixed.kpi.realizedPnl).toBe(6_000);

    // Wins only: profit factor is Infinity, avgLoss null.
    const winsOnly = buildJournalBookAnalytics(
      makeBook([
        makeTrade({ id: 'w1', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 10_000 }),
        makeTrade({ id: 'w2', entryTime: 20260103, exitTime: 20260104, netPnlMinor: 5_000 }),
      ]),
      { asOfDate: 20260131 },
    );
    expect(winsOnly.kpi.profitFactor).toBe(Infinity);
    expect(winsOnly.kpi.avgLoss).toBeNull();
    expect(winsOnly.kpi.avgWin).toBe(7_500);
    expect(winsOnly.kpi.winRate).toBe(100);
    expect(winsOnly.kpi.expectancy).toBe(7_500);

    // Breakeven only: no wins or losses -> winRate 0, profitFactor/avgWin/avgLoss null.
    const breakevenOnly = buildJournalBookAnalytics(
      makeBook([makeTrade({ id: 'be', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 0, grossPnlMinor: 0 })]),
      { asOfDate: 20260131 },
    );
    expect(breakevenOnly.kpi.tradeCount).toBe(1);
    expect(breakevenOnly.kpi.winCount).toBe(0);
    expect(breakevenOnly.kpi.lossCount).toBe(0);
    expect(breakevenOnly.kpi.winRate).toBe(0);
    expect(breakevenOnly.kpi.profitFactor).toBeNull();
    expect(breakevenOnly.kpi.avgWin).toBeNull();
    expect(breakevenOnly.kpi.avgLoss).toBeNull();
    expect(breakevenOnly.kpi.expectancy).toBe(0);
  });

  it('computes maxDrawdownPct walking filtered trades chronologically from starting balance', () => {
    // Trades deliberately out of order in the book; chronological sequence: +100, -300, +50.
    const book: TradingBook = {
      ...baseBook({ startingCashMinor: 1_000 }),
      cashMinor: 850,
      trades: [
        makeTrade({ id: 'loss', entryTime: 20260102, exitTime: 20260103, netPnlMinor: -300, grossPnlMinor: -300 }),
        makeTrade({ id: 'win1', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 100, grossPnlMinor: 100 }),
        makeTrade({ id: 'win2', entryTime: 20260103, exitTime: 20260104, netPnlMinor: 50, grossPnlMinor: 50 }),
      ],
    };
    const analytics = buildJournalBookAnalytics(book, { asOfDate: 20260131 });
    expect(analytics.kpi.realizedPnl).toBe(-150);
    // Peak 1100 after win1, trough 800 after loss -> 300/1100; final equity 850 gives the same gap.
    expect(analytics.kpi.maxDrawdownPct).toBeCloseTo((300 / 1_100) * 100, 9);

    const summary = buildJournalBookSummary(book, { asOfDate: 20260131 });
    expect(summary.realizedPnl).toBe(-150);
    expect(summary.returnPct).toBeCloseTo(-15, 9);

    // Empty/no-loss book has zero drawdown.
    const noLoss = buildJournalBookAnalytics(
      { ...baseBook({ startingCashMinor: 1_000 }), cashMinor: 1_100, trades: [makeTrade({ id: 'w', exitTime: 20260102, netPnlMinor: 100, grossPnlMinor: 100 })] },
      { asOfDate: 20260131 },
    );
    expect(noLoss.kpi.maxDrawdownPct).toBe(0);
  });

  it('breaks down by setup, mistakes and emotions, expands multi-tag trades, aligns metadata ids and sorts', () => {
    const trades: TradingTrade[] = [
      makeTrade({
        id: 't-A',
        code: 'BBCA',
        side: 'long',
        entryTime: 20261102,
        exitTime: 20261103,
        netPnlMinor: 300,
        grossPnlMinor: 300,
        rMultiple: 1.5,
        exitReason: 'manual',
      }),
      makeTrade({
        id: 't-B',
        code: 'TLKM',
        side: 'short',
        entryTime: 20261103,
        exitTime: 20261104,
        netPnlMinor: -100,
        grossPnlMinor: -100,
        rMultiple: -1,
        exitReason: 'sl',
      }),
      makeTrade({
        id: 't-C',
        code: 'BBCA',
        side: 'long',
        entryTime: 20261104,
        exitTime: 20261105,
        netPnlMinor: 200,
        grossPnlMinor: 200,
        rMultiple: null,
        exitReason: 'tp',
      }),
      makeTrade({
        id: 't-D',
        code: 'ASII',
        side: 'long',
        entryTime: 20261105,
        exitTime: 20261106,
        netPnlMinor: 0,
        grossPnlMinor: 0,
        rMultiple: 0,
        exitReason: 'reverse',
      }),
      makeTrade({
        id: 't-E',
        code: 'TLKM',
        side: 'long',
        entryTime: 20261106,
        exitTime: 20261109,
        netPnlMinor: -50,
        grossPnlMinor: -50,
        rMultiple: null,
        exitReason: null,
      }),
    ];
    const book: TradingBook = { ...baseBook({ id: 'meta-book', startingCashMinor: 1_000_000 }), trades };

    const metaA: TradeMetadata = {
      ...DEFAULT_TRADE_METADATA('meta-book', 't-A', 100),
      setup: 'Breakout',
      thesis: 'flag break',
      notes: '',
      tags: ['tag1'],
      mistakes: ['chased entry', 'fomo'],
      emotions: ['greedy', 'impatient'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'A',
      reviewStatus: 'reviewed',
      reviewedAt: 500,
      updatedAt: 500,
    };
    const metaB: TradeMetadata = {
      ...DEFAULT_TRADE_METADATA('meta-book', 't-B', 100),
      setup: 'Breakout',
      mistakes: ['no stop'],
      emotions: ['fearful'],
    };
    const metaC: TradeMetadata = {
      ...DEFAULT_TRADE_METADATA('meta-book', 't-C', 100),
      setup: null,
      mistakes: [],
      emotions: ['calm'],
    };
    // Deliberately stale identity fields: analytics must align tradeId/bookId to the row.
    const metaE: TradeMetadata = {
      ...DEFAULT_TRADE_METADATA('other-book', 'stale', 100),
      setup: '  Pullback  ',
      mistakes: ['fomo'],
      emotions: [],
    };
    const metadata = buildTradeMetadataMap([metaA, metaB, metaC]);
    expect(metadata.get('t-A')).toBe(metaA);
    // Keyed under the real trade id while carrying stale identity fields.
    metadata.set('t-E', metaE);

    const analytics = buildJournalBookAnalytics(book, {
      asOfDate: 20261130,
      metadata,
    });
    const rowsById = new Map(analytics.trades.map(t => [t.id, t]));

    // Row meta: declared metadata is preserved with matching identity; missing row gets defaults.
    const rowA = rowsById.get('t-A')!;
    expect(rowA.meta).toMatchObject({
      tradeId: 't-A',
      bookId: 'meta-book',
      setup: 'Breakout',
      thesis: 'flag break',
      tags: ['tag1'],
      mistakes: ['chased entry', 'fomo'],
      emotions: ['greedy', 'impatient'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'A',
      reviewStatus: 'reviewed',
      reviewedAt: 500,
      createdAt: 100,
      updatedAt: 500,
    });
    const rowD = rowsById.get('t-D')!;
    expect(rowD.meta).toEqual(DEFAULT_TRADE_METADATA('meta-book', 't-D'));
    const rowE = rowsById.get('t-E')!;
    expect(rowE.meta.tradeId).toBe('t-E');
    expect(rowE.meta.bookId).toBe('meta-book');
    expect(rowE.meta.setup).toBe('  Pullback  ');

    // bySymbol: BBCA (+500) > ASII (0) > TLKM (-150).
    expectBreakdown(analytics.bySymbol, [
      { key: 'BBCA', label: 'BBCA', trades: 2, netPnl: 500, winRate: 100, expectancy: 250, avgR: 1.5 },
      { key: 'ASII', label: 'ASII', trades: 1, netPnl: 0, winRate: 0, expectancy: 0, avgR: 0 },
      { key: 'TLKM', label: 'TLKM', trades: 2, netPnl: -150, winRate: 0, expectancy: -75, avgR: -1 },
    ]);

    expectBreakdown(analytics.bySide, [
      { key: 'long', label: 'Long', trades: 4, netPnl: 450, winRate: 50, expectancy: 112.5, avgR: 0.75 },
      { key: 'short', label: 'Short', trades: 1, netPnl: -100, winRate: 0, expectancy: -100, avgR: -1 },
    ]);

    // Exit reasons include null -> key 'none' / label 'Unspecified'.
    expectBreakdown(analytics.byExitReason, [
      { key: 'manual', label: 'Manual', trades: 1, netPnl: 300, winRate: 100, expectancy: 300, avgR: 1.5 },
      { key: 'tp', label: 'Take profit', trades: 1, netPnl: 200, winRate: 100, expectancy: 200, avgR: null },
      { key: 'reverse', label: 'Reverse', trades: 1, netPnl: 0, winRate: 0, expectancy: 0, avgR: 0 },
      { key: 'none', label: 'Unspecified', trades: 1, netPnl: -50, winRate: 0, expectancy: -50, avgR: null },
      { key: 'sl', label: 'Stop loss', trades: 1, netPnl: -100, winRate: 0, expectancy: -100, avgR: -1 },
    ]);

    // bySetup: tie at 200 broken by label alphabetical: Breakout < Unlabelled; trimmed setup groups Pullback.
    expectBreakdown(analytics.bySetup, [
      { key: 'Breakout', label: 'Breakout', trades: 2, netPnl: 200, winRate: 50, expectancy: 100, avgR: 0.25 },
      { key: '__unlabelled__', label: 'Unlabelled', trades: 2, netPnl: 200, winRate: 50, expectancy: 100, avgR: 0 },
      { key: 'Pullback', label: 'Pullback', trades: 1, netPnl: -50, winRate: 0, expectancy: -50, avgR: null },
    ]);

    // Mistakes expand per tag: fomo counts both A (+300) and E (-50).
    expectBreakdown(analytics.byMistake, [
      { key: 'chased entry', label: 'chased entry', trades: 1, netPnl: 300, winRate: 100, expectancy: 300, avgR: 1.5 },
      { key: 'fomo', label: 'fomo', trades: 2, netPnl: 250, winRate: 50, expectancy: 125, avgR: 1.5 },
      { key: 'no stop', label: 'no stop', trades: 1, netPnl: -100, winRate: 0, expectancy: -100, avgR: -1 },
    ]);

    // Emotions expand per tag; tie at 300 broken alphabetically (greedy < impatient).
    expectBreakdown(analytics.byEmotion, [
      { key: 'greedy', label: 'greedy', trades: 1, netPnl: 300, winRate: 100, expectancy: 300, avgR: 1.5 },
      { key: 'impatient', label: 'impatient', trades: 1, netPnl: 300, winRate: 100, expectancy: 300, avgR: 1.5 },
      { key: 'calm', label: 'calm', trades: 1, netPnl: 200, winRate: 100, expectancy: 200, avgR: null },
      { key: 'fearful', label: 'fearful', trades: 1, netPnl: -100, winRate: 0, expectancy: -100, avgR: -1 },
    ]);

    // Weekdays: 2026-11-03 Tue (+300), 11-05 Thu (+200), 11-06 Fri (0), 11-09 Mon (-50), 11-04 Wed (-100).
    expectBreakdown(analytics.byWeekday, [
      { key: 'tue', label: 'Tue', trades: 1, netPnl: 300, winRate: 100, expectancy: 300, avgR: 1.5 },
      { key: 'thu', label: 'Thu', trades: 1, netPnl: 200, winRate: 100, expectancy: 200, avgR: null },
      { key: 'fri', label: 'Fri', trades: 1, netPnl: 0, winRate: 0, expectancy: 0, avgR: 0 },
      { key: 'mon', label: 'Mon', trades: 1, netPnl: -50, winRate: 0, expectancy: -50, avgR: null },
      { key: 'wed', label: 'Wed', trades: 1, netPnl: -100, winRate: 0, expectancy: -100, avgR: -1 },
    ]);
  });

  it('USD books expose major units, short marks and keep open positions outside timeframe filtering', () => {
    const longPos = makePosition({ id: 'pos-long', bookId: 'usd-book', code: 'AAPL', side: 'long', qty: 5, avgEntry: 10, tp: 15, tradeId: 'open-long' });
    const shortPos = makePosition({ id: 'pos-short', bookId: 'usd-book', code: 'TSLA', side: 'short', qty: 10, avgEntry: 20, sl: 22, tradeId: 'open-short' });
    const closed = makeTrade({
      id: 'usd-t1',
      bookId: 'usd-book',
      code: 'AAPL',
      entryTime: 20261201,
      exitTime: 20261202,
      grossPnlMinor: 13_000,
      feesMinor: 655,
      netPnlMinor: 12_345,
    });
    const book: TradingBook = {
      ...baseBook({ id: 'usd-book', name: 'USD Book', currency: 'USD', startingCashMinor: 100_000, settlementPolicy: 'instant' }),
      allowShort: true,
      cashMinor: 90_000,
      positions: [longPos, shortPos],
      trades: [closed],
    };

    const analytics = buildJournalBookAnalytics(book, {
      marks: { AAPL: 11, TSLA: 18 },
      asOfDate: 20261217,
    });
    // Long: (11-10)*5 = +5; short: -(18-20)*10 = +20.
    expect(analytics.kpi.openPnl).toBe(25);
    // Cash $900 + long market value $55 - short liability $180 = $775.
    expect(analytics.kpi.equity).toBe(775);
    expect(analytics.kpi.realizedPnl).toBe(123.45);
    expect(analytics.kpi.grossPnl).toBe(130);
    expect(analytics.kpi.fees).toBe(6.55);
    expect(analytics.kpi.netPnl).toBeCloseTo(148.45, 9);
    expect(analytics.kpi.tradeCount).toBe(1);
    expect(analytics.trades[0].currency).toBe('USD');
    expect(analytics.trades[0].netPnl).toBe(123.45);
    expect(analytics.trades[0].meta.bookId).toBe('usd-book');

    const positions = new Map(analytics.openPositions.map(p => [p.code, p]));
    expect(positions.get('AAPL')).toMatchObject({
      tradeId: 'open-long',
      side: 'long',
      qty: 5,
      avgEntry: 10,
      mark: 11,
      unrealizedPnl: 5,
      sl: null,
      tp: 15,
    });
    expect(positions.get('AAPL')!.unrealizedPct).toBeCloseTo(10, 12);
    expect(positions.get('TSLA')).toMatchObject({
      tradeId: 'open-short',
      side: 'short',
      qty: 10,
      avgEntry: 20,
      mark: 18,
      unrealizedPnl: 20,
      sl: 22,
      tp: null,
    });
    expect(positions.get('TSLA')!.unrealizedPct).toBeCloseTo(10, 12);

    // Short loses when mark rises.
    const jumped = buildJournalBookAnalytics(book, { marks: { TSLA: 25 }, asOfDate: 20261217 });
    expect(jumped.openPositions.find(p => p.code === 'TSLA')!.unrealizedPnl).toBe(-50);
    expect(jumped.openPositions.find(p => p.code === 'TSLA')!.unrealizedPct).toBeCloseTo(-25, 12);
    expect(jumped.openPositions.find(p => p.code === 'AAPL')!.mark).toBe(10); // missing mark fallback
    expect(jumped.openPositions.find(p => p.code === 'AAPL')!.unrealizedPnl).toBe(0);
    expect(jumped.kpi.openPnl).toBe(-50);

    // Timeframe before the closed trade's exit: no trades, but open positions / openPnl remain current.
    const early = buildJournalBookAnalytics(book, {
      marks: { AAPL: 11, TSLA: 18 },
      asOfDate: 20250101,
      timeframe: '30d',
    });
    expect(early.trades).toEqual([]);
    expect(early.kpi.realizedPnl).toBe(0);
    expect(early.openPositions).toHaveLength(2);
    expect(early.kpi.openPnl).toBe(25);
    expect(early.kpi.equity).toBe(775);

    const summary = buildJournalBookSummary(book, { marks: { AAPL: 11, TSLA: 18 }, asOfDate: 20261217 });
    expect(summary).toMatchObject({
      id: 'usd-book',
      currency: 'USD',
      kind: 'paper',
      status: 'active',
      tradeCount: 1,
      openCount: 2,
      realizedPnl: 123.45,
      openPnl: 25,
      settlementPolicy: 'instant',
    });
    expect(summary.returnPct).toBeCloseTo(((123.45 + 25) / 1_000) * 100, 9);
    expect(fromMinor(12_345, 'USD')).toBe(123.45);
  });

  it('preserves archived book metadata in summary and defaults zero-starting-cash returnPct to 0', () => {
    const book: TradingBook = {
      ...baseBook({ id: 'archived-book', startingCashMinor: 0, currency: 'IDR' }),
      status: 'archived',
      archivedAt: 4_000,
      trades: [makeTrade({ id: 'a1', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 500 })],
    };
    const summary = buildJournalBookSummary(book, { asOfDate: 20260131 });
    expect(summary.status).toBe('archived');
    expect(summary.archivedAt).toBe(4_000);
    expect(summary.tradeCount).toBe(1);
    expect(summary.realizedPnl).toBe(500);
    expect(summary.returnPct).toBe(0);
  });

  it('defaults timeframe to all and returns default metadata when a metadata map is omitted', () => {
    const book: TradingBook = {
      ...baseBook(),
      trades: [makeTrade({ id: 'only', entryTime: 20260101, exitTime: 20260102, netPnlMinor: 100 })],
    };
    const analytics: JournalBookAnalytics = buildJournalBookAnalytics(book, { asOfDate: 20260131 });
    expect(analytics.timeframe).toBe('all');
    expect(analytics.fromDate).toBeNull();
    expect(analytics.trades).toHaveLength(1);
    expect(analytics.trades[0].meta).toEqual(DEFAULT_TRADE_METADATA('journal-book', 'only'));
  });

  it('includes realized P&L from partial exits of still-open trades in realized totals and net P&L', () => {
    let book = createBook(
      {
        id: 'partial-book', name: 'Partial', currency: 'IDR', startingCashMinor: 1_000_000,
        settlementPolicy: 'day-trade', feeSchedule: FEE_10_BPS,
      },
      { nowMs: 1 },
    );
    book = placeOrder(book, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 200, price: 1_000, currentPrice: 1_000, barTime: 20261102,
    }, { idGen: makeIds('jp'), nowMs: 1 }).book;
    // Sell half at 1,100: open episode with realized profit, remaining 100 shares still open.
    book = closePosition(book, { code: 'BBCA', price: 1_100, barTime: 20261103, qty: 100 }, { idGen: makeIds('jp2'), nowMs: 2 }).book;
    expect(book.trades).toHaveLength(1);
    expect(book.trades[0]).toMatchObject({ status: 'open', qty: 200, closedQty: 100 });
    expect(book.positions[0].qty).toBe(100);

    const analytics = buildJournalBookAnalytics(book, { marks: { BBCA: 1_050 }, asOfDate: 20261103 });
    const kpi = analytics.kpi;
    expect(analytics.trades).toEqual([]); // still one open episode, not a closed row
    expect(kpi.tradeCount).toBe(0);
    expect(kpi.winRate).toBeNull();
    // Partial realized: gross 10,000; entry fee 100 + exit fee 110 = 210 fees; net 9,790.
    expect(kpi.realizedPnl).toBe(9_790);
    expect(kpi.grossPnl).toBe(10_000);
    expect(kpi.fees).toBe(210);
    // Remaining 100 shares marked at 1,050 -> +5,000 unrealized.
    expect(kpi.openPnl).toBe(5_000);
    expect(kpi.netPnl).toBe(14_790);
    // Cash after buy and partial sell: 1,000,000 - 200,200 + 110,000 - 110 = 909,690.
    // Equity = cash + 100 x 1,050 = 1,014,690.
    expect(kpi.equity).toBeCloseTo(fromMinor(book.cashMinor, 'IDR') + 105_000, 9);
    expect(kpi.equity).toBe(1_014_690);
    expect(analytics.equityCurve).toEqual([]);

    const summary = buildJournalBookSummary(book, { marks: { BBCA: 1_050 }, asOfDate: 20261103 });
    expect(summary).toMatchObject({ tradeCount: 0, openCount: 1, realizedPnl: 9_790, openPnl: 5_000 });
    expect(summary.returnPct).toBeCloseTo((14_790 / 1_000_000) * 100, 12);
  });

  it('does not apply all-time losses to a filtered timeframe drawdown when the window has no trades', () => {
    const book: TradingBook = {
      ...baseBook({ startingCashMinor: 1_000_000 }),
      cashMinor: 700_000,
      trades: [makeTrade({ id: 'jan-loss', exitTime: 20260115, grossPnlMinor: -300_000, netPnlMinor: -300_000 })],
    };
    const all = buildJournalBookAnalytics(book, { asOfDate: 20260415, timeframe: 'all' });
    expect(all.kpi.maxDrawdownPct).toBeCloseTo(30, 9);

    const d30 = buildJournalBookAnalytics(book, { asOfDate: 20260415, timeframe: '30d' });
    expect(d30.kpi.tradeCount).toBe(0);
    expect(d30.kpi.realizedPnl).toBe(0);
    expect(d30.kpi.maxDrawdownPct).toBe(0);
  });
});
