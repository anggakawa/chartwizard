import { describe, expect, it } from 'vitest';
import { DEFAULT_TRADE_METADATA } from '../../src/shared/trading/journal-meta';
import {
  DEFAULT_RULE_LAB_RULES,
  buildLeakLedger,
  buildWeeklyReview,
  simulateRuleLab,
} from '../../src/shared/trading/journal-insights';
import type { JournalTradeRow, TradeMetadata } from '../../src/shared/trading/journal-types';
import type { RuleLabRules } from '../../src/shared/trading/journal-v2-types';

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

describe('DEFAULT_RULE_LAB_RULES', () => {
  it('has every rule switched off', () => {
    expect(DEFAULT_RULE_LAB_RULES).toEqual({
      maxTradesPerDay: null,
      dailyLossLimitR: null,
      skipMistakes: [],
    });
  });
});

describe('buildLeakLedger', () => {
  it('returns an empty ledger when there are no trades or no mistakes', () => {
    expect(buildLeakLedger([])).toEqual([]);
    expect(buildLeakLedger([makeTrade({ id: 'a', netPnl: -500 })])).toEqual([]);
  });

  it('dedupes mistakes within a trade, aggregates P&L once, and sorts worst first', () => {
    const trades = [
      makeTrade({
        id: 't1',
        netPnl: -500,
        rMultiple: -1,
        meta: { mistakes: ['Chased Entry', 'chased entry', ' oversized ', 'OVERSIZED'] },
      }),
      makeTrade({
        id: 't2',
        netPnl: 300,
        rMultiple: 1.5,
        meta: { mistakes: ['chased entry', 'fomo'] },
      }),
      makeTrade({
        id: 't3',
        netPnl: -200,
        rMultiple: null,
        meta: { mistakes: ['  ', 'FOMO'] },
      }),
      makeTrade({ id: 't4', netPnl: -100, rMultiple: -0.5, meta: { mistakes: [] } }),
    ];

    const ledger = buildLeakLedger(trades);
    expect(ledger.map(row => row.key)).toEqual(['oversized', 'chased entry', 'fomo']);

    const byKey = new Map(ledger.map(row => [row.key, row]));
    // Repeated "oversized" tag on t1 must not double-count the -500 net P&L.
    expect(byKey.get('oversized')).toEqual({
      key: 'oversized',
      label: 'oversized',
      trades: 1,
      netPnl: -500,
      winRate: 0,
      avgR: -1,
      impact: 500,
    });
    // First-seen label is preserved even when a later trade uses lowercase.
    expect(byKey.get('chased entry')).toEqual({
      key: 'chased entry',
      label: 'Chased Entry',
      trades: 2,
      netPnl: -200,
      winRate: 50,
      avgR: 0.25,
      impact: 200,
    });
    // t3 has null R: excluded from avgR but still counted in trades and winRate.
    expect(byKey.get('fomo')).toEqual({
      key: 'fomo',
      label: 'fomo',
      trades: 2,
      netPnl: 100,
      winRate: 50,
      avgR: 1.5,
      impact: -100,
    });
  });

  it('breaks equal netPnl ties alphabetically by label and keeps zero impact positive', () => {
    const trades = [
      makeTrade({ id: 'a', netPnl: -50, rMultiple: 0, meta: { mistakes: ['beta'] } }),
      makeTrade({ id: 'b', netPnl: -50, rMultiple: 0, meta: { mistakes: ['Alpha'] } }),
      makeTrade({ id: 'c', netPnl: 0, rMultiple: null, meta: { mistakes: ['be'] } }),
    ];
    const ledger = buildLeakLedger(trades);
    // Alpha and beta tie at -50 net P&L and sort by label; be has net P&L 0 so it comes last.
    expect(ledger.map(row => row.label)).toEqual(['Alpha', 'beta', 'be']);
    expect(ledger[0].netPnl).toBe(-50);
    expect(ledger[1].netPnl).toBe(-50);
    expect(ledger[2].impact).toBe(0);
    expect(Object.is(ledger[2].impact, 0)).toBe(true);
    expect(ledger[2].avgR).toBeNull();
  });

  it('does not mutate the input trades or mistake arrays', () => {
    const trades = [
      makeTrade({ id: 'a', netPnl: -500, meta: { mistakes: [' fomo ', 'FOMO'] } }),
      makeTrade({ id: 'b', netPnl: 100, meta: { mistakes: ['fomo'] } }),
    ];
    const snapshot = JSON.stringify(trades);
    buildLeakLedger(trades);
    expect(JSON.stringify(trades)).toBe(snapshot);
  });
});

describe('simulateRuleLab', () => {
  it('with default rules keeps every trade and matches baseline stats', () => {
    const trades = [
      makeTrade({ id: 'a', exitTime: 20260602, netPnl: 100, rMultiple: 1 }),
      makeTrade({ id: 'b', exitTime: 20260601, netPnl: -40, rMultiple: -1 }),
    ];
    const result = simulateRuleLab(trades, DEFAULT_RULE_LAB_RULES, 1000);

    expect(result.baseline).toEqual({
      trades: 2,
      netPnl: 60,
      winRate: 50,
      avgR: 0,
      maxDrawdownPct: 4,
    });
    expect(result.simulated).toEqual({
      trades: 2,
      netPnl: 60,
      winRate: 50,
      avgR: 0,
      maxDrawdownPct: 4,
      kept: 2,
      skipped: 0,
      deltaNetPnl: 0,
      deltaTrades: 0,
    });
    expect(result.skipped).toEqual([]);
    expect(result.rules).toEqual(DEFAULT_RULE_LAB_RULES);
  });

  it('caps trades per WIB day, resets counters on day change and computes drawdown', () => {
    const trades = [
      makeTrade({ id: 'd', code: 'DDDD', entryTime: 202606020800, exitTime: 202606020900, netPnl: -100, rMultiple: -1 }),
      makeTrade({ id: 'b', code: 'BBBB', entryTime: 202606010915, exitTime: 202606011100, netPnl: -50, rMultiple: -0.5 }),
      makeTrade({ id: 'a', code: 'AAAA', entryTime: 202606010900, exitTime: 202606011000, netPnl: 100, rMultiple: 1 }),
      makeTrade({ id: 'c', code: 'CCCC', entryTime: 202606010930, exitTime: 202606011200, netPnl: 200, rMultiple: 2 }),
    ];
    const rules: RuleLabRules = { maxTradesPerDay: 2, dailyLossLimitR: null, skipMistakes: [] };
    const result = simulateRuleLab(trades, rules, 1000);

    expect(result.skipped).toEqual([
      {
        tradeId: 'c',
        code: 'CCCC',
        reason: 'max-trades',
        detail: 'Daily max of 2 trades reached',
      },
    ]);
    expect(result.baseline.trades).toBe(4);
    expect(result.baseline.netPnl).toBe(150);
    expect(result.baseline.winRate).toBeCloseTo(50, 10);
    expect(result.baseline.avgR).toBeCloseTo(0.375, 10);
    expect(result.baseline.maxDrawdownPct).toBeCloseTo(8, 10);

    expect(result.simulated.trades).toBe(3);
    expect(result.simulated.kept).toBe(3);
    expect(result.simulated.skipped).toBe(1);
    expect(result.simulated.netPnl).toBe(-50);
    expect(result.simulated.winRate).toBeCloseTo((1 / 3) * 100, 10);
    expect(result.simulated.avgR).toBeCloseTo(-0.5 / 3, 10);
    expect(result.simulated.maxDrawdownPct).toBeCloseTo((150 / 1100) * 100, 10);
    expect(result.simulated.deltaNetPnl).toBe(-200);
    expect(result.simulated.deltaTrades).toBe(1);
  });

  it('applies mistake, max-trades and daily-loss rules in priority order across day rollovers', () => {
    const trades = [
      makeTrade({ id: 't6', entryTime: 202606021000, exitTime: 202606021100, netPnl: 100, rMultiple: 1 }),
      makeTrade({ id: 't1', entryTime: 202606010900, exitTime: 202606011000, netPnl: -100, rMultiple: -1 }),
      makeTrade({ id: 't4', entryTime: 202606010915, exitTime: 202606011130, netPnl: 200, rMultiple: 2 }),
      makeTrade({ id: 't2', entryTime: 202606010905, exitTime: 202606011030, netPnl: -150, rMultiple: -1.5, meta: { mistakes: ['fomo'] } }),
      makeTrade({ id: 't5', entryTime: 202606020800, exitTime: 202606021000, netPnl: -250, rMultiple: -2.5, meta: { mistakes: ['fomo'] } }),
      makeTrade({ id: 't3', entryTime: 202606010910, exitTime: 202606011100, netPnl: -100, rMultiple: -1, meta: { mistakes: ['Revenge trade'] } }),
    ];
    const rules: RuleLabRules = {
      maxTradesPerDay: 2,
      dailyLossLimitR: 2,
      skipMistakes: [' Revenge Trade ', '  Chased Entry  '],
    };
    const result = simulateRuleLab(trades, rules, 1000);

    expect(result.skipped).toEqual([
      { tradeId: 't3', code: 'BBCA', reason: 'mistake', detail: 'Mistake tag "Revenge Trade"' },
      { tradeId: 't4', code: 'BBCA', reason: 'max-trades', detail: 'Daily max of 2 trades reached' },
      { tradeId: 't6', code: 'BBCA', reason: 'daily-loss-limit', detail: 'Daily loss limit 2R reached' },
    ]);

    expect(result.baseline.trades).toBe(6);
    expect(result.baseline.netPnl).toBe(-300);
    expect(result.baseline.winRate).toBeCloseTo((2 / 6) * 100, 10);
    expect(result.baseline.avgR).toBeCloseTo(-0.5, 10);
    expect(result.baseline.maxDrawdownPct).toBeCloseTo(40, 10);

    // Kept: t1 (-100, -1R), t2 (-150, -1.5R), t5 (-250, -2.5R) on the next day.
    expect(result.simulated.trades).toBe(3);
    expect(result.simulated.kept).toBe(3);
    expect(result.simulated.skipped).toBe(3);
    expect(result.simulated.netPnl).toBe(-500);
    expect(result.simulated.winRate).toBe(0);
    expect(result.simulated.avgR).toBeCloseTo(-5 / 3, 10);
    expect(result.simulated.maxDrawdownPct).toBeCloseTo(50, 10);
    expect(result.simulated.deltaNetPnl).toBe(-200);
    expect(result.simulated.deltaTrades).toBe(3);
  });

  it('buckets days by entryTime (minute keys) and falls back to exitTime when entryTime is absent', () => {
    const trades = [
      makeTrade({ id: 'e', entryTime: 0, exitTime: 202606031000, netPnl: 50, rMultiple: 1 }),
      makeTrade({ id: 'b', entryTime: 202606011500, exitTime: 202606021000, netPnl: 20, rMultiple: 1 }),
      makeTrade({ id: 'd', entryTime: 0, exitTime: 202606030900, netPnl: 40, rMultiple: 1 }),
      makeTrade({ id: 'a', entryTime: 202606011400, exitTime: 202606020900, netPnl: 10, rMultiple: 1 }),
      makeTrade({ id: 'c', entryTime: 202606020900, exitTime: 202606021100, netPnl: 30, rMultiple: 1 }),
    ];
    const rules: RuleLabRules = { maxTradesPerDay: 1, dailyLossLimitR: null, skipMistakes: [] };
    const result = simulateRuleLab(trades, rules, 1000);

    expect(result.skipped.map(s => s.tradeId)).toEqual(['b', 'e']);
    expect(result.skipped.every(s => s.reason === 'max-trades')).toBe(true);
    expect(result.simulated.trades).toBe(3);
    expect(result.simulated.netPnl).toBe(80);
  });

  it('treats null R as 0 for the daily loss limit and ignores it in avgR', () => {
    const trades = [
      makeTrade({ id: 'x1', entryTime: 20260601, exitTime: 202606011000, netPnl: 50, rMultiple: null }),
      makeTrade({ id: 'x2', entryTime: 20260601, exitTime: 202606011030, netPnl: -100, rMultiple: -1 }),
      makeTrade({ id: 'x3', entryTime: 20260601, exitTime: 202606011100, netPnl: 50, rMultiple: 0.5 }),
      makeTrade({ id: 'x4', entryTime: 20260602, exitTime: 202606021000, netPnl: 20, rMultiple: null }),
    ];
    const rules: RuleLabRules = { maxTradesPerDay: null, dailyLossLimitR: 1, skipMistakes: [] };
    const result = simulateRuleLab(trades, rules, 1000);

    expect(result.skipped).toEqual([
      {
        tradeId: 'x3',
        code: 'BBCA',
        reason: 'daily-loss-limit',
        detail: 'Daily loss limit 1R reached',
      },
    ]);
    expect(result.simulated.trades).toBe(3);
    expect(result.simulated.netPnl).toBe(-30);
    expect(result.simulated.winRate).toBeCloseTo((2 / 3) * 100, 10);
    expect(result.simulated.avgR).toBe(-1);
  });

  it('handles empty trades and non-positive starting balances', () => {
    const empty = simulateRuleLab([], DEFAULT_RULE_LAB_RULES, 1000);
    expect(empty.baseline).toEqual({
      trades: 0,
      netPnl: 0,
      winRate: null,
      avgR: null,
      maxDrawdownPct: 0,
    });
    expect(empty.simulated).toEqual({
      trades: 0,
      netPnl: 0,
      winRate: null,
      avgR: null,
      maxDrawdownPct: 0,
      kept: 0,
      skipped: 0,
      deltaNetPnl: 0,
      deltaTrades: 0,
    });
    expect(empty.skipped).toEqual([]);

    const losing = [makeTrade({ id: 'a', exitTime: 20260601, netPnl: -100, rMultiple: -1 })];
    const zeroStart = simulateRuleLab(losing, DEFAULT_RULE_LAB_RULES, 0);
    expect(zeroStart.baseline.maxDrawdownPct).toBe(0);
    expect(zeroStart.simulated.maxDrawdownPct).toBe(0);
  });

  it('treats null, zero, negative and non-integer rule values as off', () => {
    const trades = [
      makeTrade({ id: 'a', entryTime: 20260601, exitTime: 202606011000, netPnl: -100, rMultiple: -3, meta: { mistakes: ['fomo'] } }),
      makeTrade({ id: 'b', entryTime: 20260601, exitTime: 202606011030, netPnl: -100, rMultiple: -3, meta: { mistakes: ['fomo'] } }),
      makeTrade({ id: 'c', entryTime: 20260601, exitTime: 202606011100, netPnl: -100, rMultiple: -3, meta: { mistakes: ['fomo'] } }),
    ];
    const offVariants: RuleLabRules[] = [
      { maxTradesPerDay: 0, dailyLossLimitR: 0, skipMistakes: [] },
      { maxTradesPerDay: -1, dailyLossLimitR: -2, skipMistakes: [] },
      { maxTradesPerDay: 2.5, dailyLossLimitR: Number.NaN, skipMistakes: [] },
      { maxTradesPerDay: null, dailyLossLimitR: null, skipMistakes: [] },
    ];
    for (const rules of offVariants) {
      const result = simulateRuleLab(trades, rules, 1000);
      expect(result.skipped).toEqual([]);
      expect(result.simulated.trades).toBe(3);
      expect(result.simulated.kept).toBe(3);
      expect(result.simulated.netPnl).toBe(-300);
    }
  });

  it('never mutates input trades, rules or mistake arrays', () => {
    const trades = [
      makeTrade({ id: 'b', entryTime: 20260601, exitTime: 202606021000, netPnl: -100, rMultiple: -1, meta: { mistakes: ['fomo'] } }),
      makeTrade({ id: 'a', entryTime: 20260601, exitTime: 202606011000, netPnl: 50, rMultiple: 1, meta: { mistakes: [] } }),
    ];
    const rules: RuleLabRules = { maxTradesPerDay: 1, dailyLossLimitR: 1, skipMistakes: ['fomo'] };
    const tradesSnapshot = JSON.stringify(trades);
    const rulesSnapshot = JSON.stringify(rules);

    const result = simulateRuleLab(trades, rules, 1000);
    expect(JSON.stringify(trades)).toBe(tradesSnapshot);
    expect(JSON.stringify(rules)).toBe(rulesSnapshot);
    expect(trades.map(t => t.id)).toEqual(['b', 'a']);
    expect(result.rules).not.toBe(rules);
    expect(result.rules.skipMistakes).not.toBe(rules.skipMistakes);
    expect(result.rules.skipMistakes).toEqual(['fomo']);
  });
});

describe('buildWeeklyReview', () => {
  it('reviews the 7-day window ending at asOfDate by WIB exit day', () => {
    const trades = [
      makeTrade({ id: 'out-before', exitTime: 202606082359, netPnl: -9999, rMultiple: -5, meta: { mistakes: ['oversized'] } }),
      makeTrade({ id: 'w1', exitTime: 202606090900, netPnl: -800, rMultiple: -2, currency: 'IDR', meta: { mistakes: ['fomo'], reviewStatus: 'reviewed' } }),
      makeTrade({ id: 'w2', exitTime: 202606121000, netPnl: 300, rMultiple: 1.5, meta: { mistakes: ['fomo'], reviewStatus: 'unreviewed' } }),
      makeTrade({ id: 'w3', exitTime: 202606151430, netPnl: 100, rMultiple: 1, meta: { mistakes: [], reviewStatus: 'unreviewed' } }),
      makeTrade({ id: 'out-after', exitTime: 202606160001, netPnl: 9999, rMultiple: 5, meta: { mistakes: ['oversized'] } }),
      makeTrade({ id: 'out-null', exitTime: null, netPnl: 5000, rMultiple: 1, meta: { mistakes: ['oversized'] } }),
    ];
    const snapshot = JSON.stringify(trades);
    const review = buildWeeklyReview(trades, 20260615);

    expect(review.fromDate).toBe(20260609);
    expect(review.toDate).toBe(20260615);
    expect(review.trades).toBe(3);
    expect(review.netPnl).toBe(-400);
    expect(review.winRate).toBeCloseTo((2 / 3) * 100, 10);
    expect(review.avgR).toBeCloseTo(0.5 / 3, 10);
    expect(review.bestTrade?.id).toBe('w2');
    expect(review.worstTrade?.id).toBe('w1');
    expect(review.topLeak).toEqual({
      key: 'fomo',
      label: 'fomo',
      trades: 2,
      netPnl: -500,
      winRate: 50,
      avgR: -0.25,
      impact: 500,
    });
    expect(review.unreviewedCount).toBe(2);
    expect(review.suggestion).toBe(
      'Top leak "fomo" cost IDR 500 across 2 trades. Consider sizing down or skipping trades tagged "fomo".',
    );
    expect(JSON.stringify(trades)).toBe(snapshot);
  });

  it('suggests planning the next session when there are no closed trades in the window', () => {
    const review = buildWeeklyReview(
      [makeTrade({ id: 'old', exitTime: 20260608, netPnl: -500 })],
      20260615,
    );
    expect(review.fromDate).toBe(20260609);
    expect(review.toDate).toBe(20260615);
    expect(review.trades).toBe(0);
    expect(review.netPnl).toBe(0);
    expect(review.winRate).toBeNull();
    expect(review.avgR).toBeNull();
    expect(review.bestTrade).toBeNull();
    expect(review.worstTrade).toBeNull();
    expect(review.topLeak).toBeNull();
    expect(review.unreviewedCount).toBe(0);
    expect(review.suggestion).toBe(
      'No closed trades in this 7-day window. Use the time to plan the next session.',
    );
  });

  it('asks for reviews and tagging when there is no leak and trades are unreviewed', () => {
    const review = buildWeeklyReview(
      [
        makeTrade({ id: 'a', exitTime: 20260105, netPnl: 100, rMultiple: 1, meta: { reviewStatus: 'unreviewed' } }),
        makeTrade({ id: 'b', exitTime: 20260106, netPnl: -50, rMultiple: -0.5, meta: { reviewStatus: 'reviewed' } }),
      ],
      20260110,
    );
    expect(review.fromDate).toBe(20260104);
    expect(review.trades).toBe(2);
    expect(review.topLeak).toBeNull();
    expect(review.unreviewedCount).toBe(1);
    expect(review.suggestion).toBe(
      'Review 1 unreviewed trade and tag mistakes and setups so patterns are easier to spot.',
    );
  });

  it('encourages continuing the process when everything is reviewed and leak-free', () => {
    const one = buildWeeklyReview(
      [makeTrade({ id: 'a', exitTime: 20260105, netPnl: 100, rMultiple: 1, meta: { reviewStatus: 'reviewed' } })],
      20260110,
    );
    expect(one.topLeak).toBeNull();
    expect(one.unreviewedCount).toBe(0);
    expect(one.suggestion).toBe('All 1 trade is reviewed. Keep following your process.');

    const two = buildWeeklyReview(
      [
        makeTrade({ id: 'a', exitTime: 20260105, netPnl: 100, rMultiple: 1, meta: { reviewStatus: 'reviewed' } }),
        makeTrade({ id: 'b', exitTime: 20260106, netPnl: -50, rMultiple: -0.5, meta: { reviewStatus: 'reviewed' } }),
      ],
      20260110,
    );
    expect(two.unreviewedCount).toBe(0);
    expect(two.suggestion).toBe('All 2 trades are reviewed. Keep following your process.');
  });

  it('breaks best/worst ties to the first trade in input order', () => {
    const review = buildWeeklyReview(
      [
        makeTrade({ id: 'a', exitTime: 20260105, netPnl: 50, rMultiple: 1, meta: { reviewStatus: 'reviewed' } }),
        makeTrade({ id: 'b', exitTime: 20260106, netPnl: 50, rMultiple: 1, meta: { reviewStatus: 'reviewed' } }),
        makeTrade({ id: 'c', exitTime: 20260107, netPnl: 100, rMultiple: 2, meta: { reviewStatus: 'reviewed' } }),
      ],
      20260110,
    );
    expect(review.bestTrade?.id).toBe('c');
    expect(review.worstTrade?.id).toBe('a');
  });

  it('uses the first window trade currency in the leak suggestion', () => {
    const review = buildWeeklyReview(
      [
        makeTrade({ id: 'a', exitTime: 20260105, netPnl: -120, rMultiple: -1, currency: 'USD', meta: { mistakes: ['oversized'], reviewStatus: 'reviewed' } }),
      ],
      20260110,
    );
    expect(review.topLeak?.impact).toBe(120);
    expect(review.suggestion).toBe(
      'Top leak "oversized" cost USD 120 across 1 trade. Consider sizing down or skipping trades tagged "oversized".',
    );
  });

  it('handles month and year rollovers in the 7-day window', () => {
    const march = buildWeeklyReview([], 20260301);
    expect(march.fromDate).toBe(20260223);
    expect(march.toDate).toBe(20260301);

    const jan = buildWeeklyReview([], 20260101);
    expect(jan.fromDate).toBe(20251226);
    expect(jan.toDate).toBe(20260101);
  });
});
