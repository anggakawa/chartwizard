import { describe, expect, it } from 'vitest';
import { DEFAULT_TRADE_METADATA } from '../../src/shared/trading/journal-meta';
import { buildJournalReport, journalTradesCsv } from '../../src/shared/trading/journal-export';
import type {
  JournalBookAnalytics,
  JournalBookDetail,
  JournalBookSummary,
  JournalKpi,
  JournalTradeRow,
  TradeMetadata,
} from '../../src/shared/trading/journal-types';

type TradeOverrides = Partial<Omit<JournalTradeRow, 'meta'>> & {
  id: string;
  meta?: Partial<TradeMetadata>;
};

function makeTrade(overrides: TradeOverrides): JournalTradeRow {
  const { meta, ...rest } = overrides;
  const base: JournalTradeRow = {
    id: overrides.id,
    bookId: 'book-1',
    currency: 'IDR',
    code: 'BBCA',
    side: 'long',
    qty: 100,
    closedQty: 100,
    avgEntry: 1000,
    avgExit: 1100,
    entryTime: 20260601,
    exitTime: 20260602,
    holdingDays: 1,
    grossPnl: 100_000,
    fees: 1_000,
    netPnl: 99_000,
    returnPct: 10,
    rMultiple: 2,
    mae: null,
    mfe: null,
    exitReason: 'manual',
    meta: { ...DEFAULT_TRADE_METADATA('book-1', overrides.id), ...(meta ?? {}) },
  };
  return {
    ...base,
    ...rest,
    meta: { ...base.meta, ...(meta ?? {}) },
  };
}

const HEADER =
  'Date,Code,Side,Qty,Entry,Exit,Gross PnL,Fees,Net PnL,Return %,R,Holding days,Exit reason,Setup,Thesis,Notes,Tags,Mistakes,Emotions,Confidence,Followed plan,Process grade,Review status';

const DISCLAIMER = 'This is a personal trading journal export, not investment advice.';

describe('journalTradesCsv', () => {
  it('emits the exact header and CRLF terminator for an empty list', () => {
    expect(journalTradesCsv([])).toBe(`${HEADER}\r\n`);
  });

  it('escapes commas, quotes and newlines and maps all trade/meta fields', () => {
    const rows = [
      makeTrade({
        id: 't1',
        code: 'BBCA',
        side: 'long',
        qty: 100,
        avgEntry: 1000,
        avgExit: 1010.5,
        entryTime: 20260602,
        exitTime: 202606021430,
        holdingDays: 0,
        grossPnl: 1050,
        fees: 5.5,
        netPnl: 1044.5,
        returnPct: 1.05,
        rMultiple: 2.25,
        exitReason: 'manual',
        meta: {
          setup: 'Breakout, "Retest"',
          thesis: 'Line1\nLine2',
          notes: 'Note with "quotes" and, comma',
          tags: ['intraday', 'breakout'],
          mistakes: ['fomo', 'chased entry'],
          emotions: ['calm'],
          confidence: 4,
          followedPlan: true,
          processGrade: 'A',
          reviewStatus: 'reviewed',
        },
      }),
      makeTrade({
        id: 't2',
        code: 'BBRI',
        side: 'short',
        qty: 200,
        avgEntry: 500,
        avgExit: null,
        entryTime: 202606011000,
        exitTime: null,
        holdingDays: null,
        grossPnl: -100,
        fees: 2,
        netPnl: -102,
        returnPct: -1.5,
        rMultiple: null,
        exitReason: null,
        meta: {
          setup: null,
          thesis: '',
          notes: '',
          tags: [],
          mistakes: [],
          emotions: [],
          confidence: null,
          followedPlan: false,
          processGrade: null,
          reviewStatus: 'unreviewed',
        },
      }),
    ];

    const expectedRow1 =
      '202606021430,BBCA,long,100,1000,1010.5,1050,5.5,1044.5,1.05,2.25,0,manual,' +
      '"Breakout, ""Retest""","Line1\nLine2","Note with ""quotes"" and, comma",' +
      'intraday; breakout,fomo; chased entry,calm,4,Yes,A,reviewed';
    const expectedRow2 =
      '202606011000,BBRI,short,200,500,,-100,2,-102,-1.5,,,,,,,,,,,No,,unreviewed';
    expect(journalTradesCsv(rows)).toBe(`${HEADER}\r\n${expectedRow1}\r\n${expectedRow2}\r\n`);
  });

  it('escapes quotes and commas inside the joined tag/mistake/emotion lists', () => {
    const row = makeTrade({
      id: 't3',
      code: 'TLKM',
      meta: {
        tags: ['a,b', 'c"d'],
        mistakes: ['x\ny'],
        emotions: ['calm'],
        setup: null,
        followedPlan: null,
      },
    });
    const csv = journalTradesCsv([row]);
    expect(csv).toContain(',"a,b; c""d","x\ny",calm,,');
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});

function computeKpi(trades: readonly JournalTradeRow[]): JournalKpi {
  let realizedPnl = 0;
  let grossPnl = 0;
  let fees = 0;
  let winCount = 0;
  let lossCount = 0;
  let winSum = 0;
  let lossAbs = 0;
  let rSum = 0;
  let rCount = 0;
  let holdSum = 0;
  let holdCount = 0;
  for (const t of trades) {
    realizedPnl += t.netPnl;
    grossPnl += t.grossPnl;
    fees += t.fees;
    if (t.netPnl > 0) {
      winCount += 1;
      winSum += t.netPnl;
    } else if (t.netPnl < 0) {
      lossCount += 1;
      lossAbs += Math.abs(t.netPnl);
    }
    if (t.rMultiple !== null) {
      rSum += t.rMultiple;
      rCount += 1;
    }
    if (t.holdingDays !== null) {
      holdSum += t.holdingDays;
      holdCount += 1;
    }
  }
  const tradeCount = trades.length;
  const avgR = rCount > 0 ? rSum / rCount : null;
  return {
    realizedPnl,
    openPnl: 0,
    netPnl: realizedPnl,
    equity: 10_000 + realizedPnl,
    grossPnl,
    fees,
    tradeCount,
    winCount,
    lossCount,
    winRate: tradeCount > 0 ? (winCount / tradeCount) * 100 : null,
    profitFactor:
      tradeCount === 0
        ? null
        : lossCount > 0
          ? winSum / lossAbs
          : winCount > 0
            ? Infinity
            : null,
    avgWin: winCount > 0 ? winSum / winCount : null,
    avgLoss: lossCount > 0 ? -lossAbs / lossCount : null,
    expectancy: tradeCount > 0 ? realizedPnl / tradeCount : null,
    avgR,
    expectancyR: avgR,
    maxDrawdownPct: 0,
    avgHoldingDays: holdCount > 0 ? holdSum / holdCount : null,
  };
}

const BASE_BOOK: JournalBookSummary = {
  id: 'book-secret-id',
  name: 'Secret Alpha Book',
  currency: 'IDR',
  kind: 'paper',
  status: 'active',
  archivedAt: null,
  createdAt: 1767225600000,
  startingBalance: 10_000,
  tradeCount: 0,
  openCount: 0,
  realizedPnl: 0,
  openPnl: 0,
  returnPct: 0,
  feeScheduleLabel: 'Standard 0.15%',
  rulebookVersion: 'idx-2026-12-17',
  board: 'main',
  settlementPolicy: 'cash-t2',
};

function makeDetail(
  trades: JournalTradeRow[],
  opts: { kpi?: Partial<JournalKpi>; book?: Partial<JournalBookSummary> } = {},
): JournalBookDetail {
  const kpi: JournalKpi = { ...computeKpi(trades), ...(opts.kpi ?? {}) };
  const book: JournalBookSummary = {
    ...BASE_BOOK,
    tradeCount: trades.length,
    realizedPnl: kpi.realizedPnl,
    ...(opts.book ?? {}),
  };
  const analytics: JournalBookAnalytics = {
    timeframe: 'all',
    fromDate: null,
    toDate: 20260615,
    kpi,
    trades,
    openPositions: [],
    equityCurve: [],
    calendar: [],
    bySymbol: [],
    bySide: [],
    byExitReason: [],
    bySetup: [],
    byMistake: [],
    byEmotion: [],
    byWeekday: [],
  };
  return { book, analytics, asOfDate: 20260615 };
}

function fixtureTrades(): JournalTradeRow[] {
  return [
    makeTrade({
      id: 'trade-id-aaa',
      code: 'BBCA',
      side: 'long',
      qty: 100,
      avgEntry: 1000,
      avgExit: 1050,
      entryTime: 202606071000,
      exitTime: 202606101000,
      holdingDays: 3,
      grossPnl: 510,
      fees: 10,
      netPnl: 500,
      returnPct: 5,
      rMultiple: 2,
      mae: -50,
      mfe: 700,
      exitReason: 'tp',
      meta: {
        setup: 'SETUP_MARKER',
        thesis: 'THESIS_MARKER',
        notes: 'NOTES_MARKER',
        tags: ['breakout-tag'],
        mistakes: ['fomo'],
        emotions: ['calm'],
        confidence: 4,
        followedPlan: true,
        processGrade: 'A',
        reviewStatus: 'reviewed',
        reviewedAt: 1781150000000,
        createdAt: 1780800000000,
        updatedAt: 1781150000000,
      },
    }),
    makeTrade({
      id: 'trade-id-bbb',
      code: 'BBRI',
      side: 'short',
      qty: 200,
      avgEntry: 500,
      avgExit: 502,
      entryTime: 202606121000,
      exitTime: 202606121400,
      holdingDays: 0,
      grossPnl: -190,
      fees: 10,
      netPnl: -200,
      returnPct: -2,
      rMultiple: -1,
      mae: null,
      mfe: 30,
      exitReason: 'manual',
      meta: {
        setup: null,
        thesis: '',
        notes: '',
        tags: [],
        mistakes: ['revenge trade'],
        emotions: ['impatient'],
        confidence: null,
        followedPlan: false,
        processGrade: 'C',
        reviewStatus: 'unreviewed',
        reviewedAt: null,
        createdAt: 1781250000000,
        updatedAt: 1781250000000,
      },
    }),
  ];
}

function fixtureDetail(): JournalBookDetail {
  return makeDetail(fixtureTrades(), { kpi: { maxDrawdownPct: 4.25 } });
}

describe('buildJournalReport — public preset', () => {
  it('anonymizes trades and omits book identity, tickers, money, notes and raw tags', () => {
    const report = buildJournalReport(fixtureDetail(), 'public', '2026-06-15T00:00:00Z');

    // Header and KPI table.
    expect(report).toContain('# Trading Journal Report — Public');
    expect(report).toContain('Generated: 2026-06-15T00:00:00Z');
    expect(report).toContain('As of: 20260615');
    expect(report).toContain('| Trades | 2 |');
    expect(report).toContain('| Win rate | 50.00% |');
    expect(report).toContain('| Avg R | 0.50 |');
    expect(report).toContain('| Expectancy R | 0.50 |');
    expect(report).toContain('| Profit factor | 2.50 |');
    expect(report).toContain('| Max drawdown % | 4.25% |');
    expect(report).not.toContain('| Net P&L |');
    expect(report).not.toContain('| Gross P&L |');
    expect(report).not.toContain('| Fees |');
    expect(report).not.toContain('IDR');

    // Anonymized trade rows.
    expect(report).toContain('### Trade 1');
    expect(report).toContain('### Trade 2');
    expect(report).toContain('- Side: long');
    expect(report).toContain('- Return: 5.00%');
    expect(report).toContain('- R: 2.00');
    expect(report).toContain('- Holding days: 3');
    expect(report).toContain('- Exit reason: tp');
    expect(report).toContain('- Review status: reviewed');
    expect(report).toContain('- Side: short');
    expect(report).toContain('- Return: -2.00%');
    expect(report).toContain('- R: -1.00');
    expect(report).toContain('- Holding days: 0');
    expect(report).toContain('- Exit reason: manual');
    expect(report).toContain('- Review status: unreviewed');

    // Top leaks: labels/counts/R only, no currency and no impact column.
    expect(report).toContain('| Mistake | Trades | Win rate | Avg R |');
    expect(report).toContain('| revenge trade | 1 | 0.00% | -1.00 |');
    expect(report).toContain('| fomo | 1 | 100.00% | 2.00 |');
    expect(report).not.toContain('Impact');
    expect(report).not.toContain('500.00');
    expect(report).not.toContain('200.00');
    expect(report).not.toContain('300.00');

    // Sensitive identifiers/content absent.
    for (const hidden of [
      'Secret Alpha Book',
      'book-secret-id',
      'BBCA',
      'BBRI',
      'SETUP_MARKER',
      'THESIS_MARKER',
      'NOTES_MARKER',
      'breakout-tag',
      'trade-id-aaa',
      'trade-id-bbb',
      'calm',
      'impatient',
    ]) {
      expect(report, `public report leaks ${hidden}`).not.toContain(hidden);
    }

    expect(report.endsWith(DISCLAIMER)).toBe(true);
  });

  it('omits the Generated line when generatedAt is undefined and is deterministic', () => {
    const detail = fixtureDetail();
    const first = buildJournalReport(detail, 'public');
    const second = buildJournalReport(detail, 'public');
    expect(first).not.toContain('Generated:');
    expect(first).toContain('As of: 20260615');
    expect(first).toBe(second);
  });

  it('escapes pipes and collapses newlines in leak table cells', () => {
    const detail = makeDetail([
      makeTrade({
        id: 'p1',
        netPnl: 100,
        grossPnl: 100,
        fees: 0,
        returnPct: 1,
        rMultiple: 1,
        meta: { mistakes: ['bad | leak\nline'], reviewStatus: 'reviewed' },
      }),
    ]);
    const report = buildJournalReport(detail, 'public');
    expect(report).toContain('| bad \\| leak line | 1 | 100.00% | 1.00 |');
    expect(report).not.toContain('bad | leak');
  });
});

describe('buildJournalReport — coach preset', () => {
  it('includes book name, currency, tickers, money, and trade metadata without ids', () => {
    const report = buildJournalReport(fixtureDetail(), 'coach', '2026-06-15T00:00:00Z');

    expect(report).toContain('# Secret Alpha Book — Coach Report');
    expect(report).toContain('Generated: 2026-06-15T00:00:00Z');
    expect(report).toContain('- Name: Secret Alpha Book');
    expect(report).toContain('- Currency: IDR');
    expect(report).toContain('- Tickers: BBCA, BBRI');

    expect(report).toContain('| Net P&L | IDR 300.00 |');
    expect(report).toContain('| Gross P&L | IDR 320.00 |');
    expect(report).toContain('| Fees | IDR 20.00 |');
    expect(report).toContain('| Expectancy / trade | IDR 150.00 |');
    expect(report).toContain('| Trades | 2 |');
    expect(report).toContain('| Win rate | 50.00% |');
    expect(report).toContain('| Avg R | 0.50 |');
    expect(report).toContain('| Profit factor | 2.50 |');
    expect(report).toContain('| Max drawdown % | 4.25% |');

    // Leak table includes money and impact for coaches.
    expect(report).toContain('| Mistake | Trades | Net P&L | Win rate | Avg R | Impact |');
    expect(report).toContain('| revenge trade | 1 | IDR -200.00 | 0.00% | -1.00 | IDR 200.00 |');
    expect(report).toContain('| fomo | 1 | IDR 500.00 | 100.00% | 2.00 | IDR -500.00 |');

    // Trades are numbered, not identified by raw id.
    expect(report).toContain('### Trade 1');
    expect(report).toContain('### Trade 2');
    expect(report).not.toContain('### Trade 1 —');
    expect(report).toContain('- Code: BBCA');
    expect(report).toContain('- Gross P&L: IDR 510.00');
    expect(report).toContain('- Fees: IDR 10.00');
    expect(report).toContain('- Net P&L: IDR 500.00');
    expect(report).toContain('- Return: 5.00%');
    expect(report).toContain('- R: 2.00');
    expect(report).toContain('- Setup: SETUP_MARKER');
    expect(report).toContain('- Tags: breakout-tag');
    expect(report).toContain('- Mistakes: fomo');
    expect(report).toContain('- Emotions: calm');
    expect(report).toContain('- Thesis: THESIS_MARKER');
    expect(report).toContain('- Notes: NOTES_MARKER');
    expect(report).toContain('- Code: BBRI');
    expect(report).toContain('- Net P&L: IDR -200.00');
    expect(report).toContain('- Mistakes: revenge trade');
    expect(report).toContain('- Emotions: impatient');
    expect(report).toContain('- Followed plan: No');
    expect(report).toContain('- Process grade: C');
    expect(report).toContain('- Review status: unreviewed');

    // Internal identifiers stay out.
    expect(report).not.toContain('book-secret-id');
    expect(report).not.toContain('trade-id-aaa');
    expect(report).not.toContain('trade-id-bbb');
    expect(report).not.toContain('Meta trade ID');
    expect(report.endsWith(DISCLAIMER)).toBe(true);
  });
});

describe('buildJournalReport — full preset', () => {
  it('includes book id/name, raw trade ids and full metadata', () => {
    const report = buildJournalReport(fixtureDetail(), 'full', '2026-06-15T00:00:00Z');

    expect(report).toContain('# Secret Alpha Book — Full Journal Report');
    expect(report).toContain('- Book ID: book-secret-id');
    expect(report).toContain('- Name: Secret Alpha Book');
    expect(report).toContain('- Currency: IDR');
    expect(report).toContain('- Tickers: BBCA, BBRI');
    expect(report).toContain('- Rulebook version: idx-2026-12-17');

    expect(report).toContain('### Trade 1 — trade-id-aaa');
    expect(report).toContain('### Trade 2 — trade-id-bbb');
    expect(report).toContain('- Trade ID: trade-id-aaa');
    expect(report).toContain('- Entry time: 202606071000');
    expect(report).toContain('- Exit time: 202606101000');
    expect(report).toContain('- Closed qty: 100');
    expect(report).toContain('- MAE: IDR -50.00');
    expect(report).toContain('- MFE: IDR 700.00');
    expect(report).toContain('- Setup: SETUP_MARKER');
    expect(report).toContain('- Tags: breakout-tag');
    expect(report).toContain('- Mistakes: fomo');
    expect(report).toContain('- Emotions: calm');
    expect(report).toContain('- Confidence: 4');
    expect(report).toContain('- Followed plan: Yes');
    expect(report).toContain('- Process grade: A');
    expect(report).toContain('- Review status: reviewed');
    expect(report).toContain('- Reviewed at: 1781150000000');
    expect(report).toContain('- Meta trade ID: trade-id-aaa');
    expect(report).toContain('- Created at: 1780800000000');
    expect(report).toContain('- Updated at: 1781150000000');
    expect(report).toContain('- Thesis: THESIS_MARKER');
    expect(report).toContain('- Notes: NOTES_MARKER');
    expect(report).toContain('- Trade ID: trade-id-bbb');
    expect(report).toContain('- Reviewed at: —');
    expect(report).toContain('- MAE: —');
    expect(report.endsWith(DISCLAIMER)).toBe(true);
  });
});

describe('buildJournalReport — shared edge cases', () => {
  it('renders empty books in every preset', () => {
    const detail = makeDetail([]);
    for (const preset of ['public', 'coach', 'full'] as const) {
      const report = buildJournalReport(detail, preset);
      expect(report).toContain('| Trades | 0 |');
      expect(report).toContain('| Win rate | — |');
      expect(report).toContain('| Avg R | — |');
      expect(report).toContain('| Expectancy R | — |');
      expect(report).toContain('| Profit factor | — |');
      expect(report).toContain('| Max drawdown % | 0.00% |');
      expect(report).toContain('No mistakes tagged on closed trades.');
      expect(report).toContain('No closed trades.');
      expect(report).not.toContain('Generated:');
      expect(report.endsWith(DISCLAIMER)).toBe(true);
    }
    const publicReport = buildJournalReport(detail, 'public');
    expect(publicReport).not.toContain('Secret Alpha Book');
    expect(publicReport).not.toContain('IDR');
  });

  it('shows infinite profit factor as ∞', () => {
    const detail = makeDetail([
      makeTrade({
        id: 'w1',
        grossPnl: 100,
        fees: 0,
        netPnl: 100,
        returnPct: 1,
        rMultiple: 1,
        meta: { reviewStatus: 'reviewed' },
      }),
    ]);
    for (const preset of ['public', 'coach', 'full'] as const) {
      expect(buildJournalReport(detail, preset)).toContain('| Profit factor | ∞ |');
    }
  });
});
