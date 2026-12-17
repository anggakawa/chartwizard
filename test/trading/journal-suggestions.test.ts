import { describe, expect, it } from 'vitest';
import { DEFAULT_TRADE_METADATA } from '../../src/shared/trading/journal-meta';
import { buildTradeReviewSuggestions } from '../../src/shared/trading/journal-suggestions';
import type { JournalTradeRow, TradeMetadata } from '../../src/shared/trading/journal-types';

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
    holdingDays: 2,
    grossPnl: 100_000,
    fees: 1_000,
    netPnl: 99_000,
    returnPct: 10,
    rMultiple: 2,
    mae: null,
    mfe: null,
    exitReason: 'tp',
    meta: { ...DEFAULT_TRADE_METADATA('book-1', overrides.id), ...(meta ?? {}) },
  };
  return {
    ...base,
    ...rest,
    meta: { ...base.meta, ...(meta ?? {}) },
  };
}

describe('buildTradeReviewSuggestions', () => {
  it('returns all five evidence-based suggestions in preferred order', () => {
    const trade = makeTrade({
      id: 't1',
      rMultiple: null,
      mfe: 100,
      netPnl: -20,
      holdingDays: 0,
      exitReason: 'manual',
      meta: { setup: '  Breakout   Retest  ', tags: [], mistakes: [] },
    });
    const snapshot = JSON.stringify(trade);

    const suggestions = buildTradeReviewSuggestions(trade);
    expect(suggestions).toEqual([
      {
        id: 'mistake:no stop',
        kind: 'mistake',
        value: 'no stop',
        label: 'Tag "no stop"',
        reason: 'No initial stop was recorded for this trade.',
        evidence: 'R multiple unavailable',
        confidence: 'medium',
      },
      {
        id: 'mistake:early exit',
        kind: 'mistake',
        value: 'early exit',
        label: 'Tag "early exit"',
        reason: 'Realized less than half of the maximum favorable excursion.',
        evidence: 'MFE 100.00 vs net -20.00',
        confidence: 'medium',
      },
      {
        id: 'tag:intraday',
        kind: 'tag',
        value: 'intraday',
        label: 'Tag "intraday"',
        reason: 'Opened and closed on the same day.',
        evidence: 'Holding days: 0',
        confidence: 'high',
      },
      {
        id: 'tag:manual exit',
        kind: 'tag',
        value: 'manual exit',
        label: 'Tag "manual exit"',
        reason: 'Loss closed manually rather than by stop or target.',
        evidence: 'Manual exit, net -20.00',
        confidence: 'low',
      },
      {
        id: 'tag:breakout-retest',
        kind: 'tag',
        value: 'breakout-retest',
        label: 'Tag "breakout-retest"',
        reason: 'Use the setup name as a tag for consistent filtering.',
        evidence: 'Setup:   Breakout   Retest  ',
        confidence: 'medium',
      },
    ]);
    expect(suggestions.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(trade)).toBe(snapshot);
  });

  it('skips suggestions already present in meta arrays (case-insensitive, trimmed)', () => {
    const trade = makeTrade({
      id: 't2',
      rMultiple: null,
      mfe: 100,
      netPnl: -20,
      holdingDays: 0,
      exitReason: 'manual',
      meta: {
        setup: 'intraday',
        tags: [' Intraday ', 'MANUAL EXIT'],
        mistakes: ['No Stop', ' early exit '],
      },
    });
    expect(buildTradeReviewSuggestions(trade)).toEqual([]);
  });

  it('skips the setup tag when its slug collides with another suggested value', () => {
    const trade = makeTrade({
      id: 't3',
      rMultiple: 2,
      mfe: null,
      netPnl: 10,
      holdingDays: 0,
      exitReason: 'sl',
      meta: { setup: '  INTRADAY ', tags: [], mistakes: [] },
    });
    const suggestions = buildTradeReviewSuggestions(trade);
    expect(suggestions.map(s => ({ kind: s.kind, value: s.value }))).toEqual([
      { kind: 'tag', value: 'intraday' },
    ]);
  });

  it('normalizes the setup slug: lowercase, collapsed spaces and max 40 characters', () => {
    const longSetup = `${'A'.repeat(25)}   ${'B'.repeat(30)}`;
    const expectedSlug = `${'a'.repeat(25)}-${'b'.repeat(14)}`;
    expect(expectedSlug).toHaveLength(40);

    const trade = makeTrade({
      id: 't4',
      rMultiple: 2,
      mfe: null,
      netPnl: 10,
      holdingDays: 1,
      exitReason: 'tp',
      meta: { setup: longSetup, tags: [], mistakes: [] },
    });
    const suggestions = buildTradeReviewSuggestions(trade);
    expect(suggestions).toEqual([
      {
        id: `tag:${expectedSlug}`,
        kind: 'tag',
        value: expectedSlug,
        label: `Tag "${expectedSlug}"`,
        reason: 'Use the setup name as a tag for consistent filtering.',
        evidence: `Setup: ${longSetup}`,
        confidence: 'medium',
      },
    ]);
  });

  it('does not suggest a setup tag for blank or missing setups or a healthy trade', () => {
    for (const setup of [null, '', '   ']) {
      const trade = makeTrade({
        id: 't5',
        rMultiple: 2,
        mfe: null,
        netPnl: 50,
        holdingDays: 1,
        exitReason: 'tp',
        meta: { setup, tags: [], mistakes: [] },
      });
      expect(buildTradeReviewSuggestions(trade)).toEqual([]);
    }
  });

  it('only flags early exit when net P&L is strictly below half of a positive MFE', () => {
    const base = { id: 't6', rMultiple: 1, holdingDays: 2, exitReason: 'sl' as const, meta: { setup: null } };

    expect(buildTradeReviewSuggestions(makeTrade({ ...base, mfe: 100, netPnl: 50 }))).toEqual([]);
    expect(buildTradeReviewSuggestions(makeTrade({ ...base, mfe: 0, netPnl: -10 }))).toEqual([]);
    expect(buildTradeReviewSuggestions(makeTrade({ ...base, mfe: null, netPnl: -100 }))).toEqual([]);

    const suggestions = buildTradeReviewSuggestions(makeTrade({ ...base, mfe: 100, netPnl: 49.99 }));
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      kind: 'mistake',
      value: 'early exit',
      evidence: 'MFE 100.00 vs net 49.99',
    });
  });

  it('only flags manual exit on a losing trade, and treats R = 0 as a recorded stop', () => {
    const base = { id: 't7', rMultiple: 0, holdingDays: 2, meta: { setup: null } };

    expect(
      buildTradeReviewSuggestions(makeTrade({ ...base, exitReason: 'manual', netPnl: 0, mfe: null })),
    ).toEqual([]);
    expect(
      buildTradeReviewSuggestions(makeTrade({ ...base, exitReason: 'manual', netPnl: 10, mfe: null })),
    ).toEqual([]);
    expect(
      buildTradeReviewSuggestions(makeTrade({ ...base, exitReason: 'sl', netPnl: -20, mfe: null })),
    ).toEqual([]);

    const suggestions = buildTradeReviewSuggestions(
      makeTrade({ ...base, rMultiple: 1, exitReason: 'manual', netPnl: -20, mfe: null }),
    );
    expect(suggestions).toEqual([
      {
        id: 'tag:manual exit',
        kind: 'tag',
        value: 'manual exit',
        label: 'Tag "manual exit"',
        reason: 'Loss closed manually rather than by stop or target.',
        evidence: 'Manual exit, net -20.00',
        confidence: 'low',
      },
    ]);
  });

  it('keeps suggestions unique by kind + value and never exceeds five', () => {
    const trade = makeTrade({
      id: 't8',
      rMultiple: null,
      mfe: 100,
      netPnl: -20,
      holdingDays: 0,
      exitReason: 'manual',
      meta: { setup: 'Breakout', tags: [], mistakes: [] },
    });
    const suggestions = buildTradeReviewSuggestions(trade);
    expect(suggestions).toHaveLength(5);
    const keys = suggestions.map(s => `${s.kind}:${s.value}`);
    expect(new Set(keys).size).toBe(keys.length);
    const ids = suggestions.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(suggestions.every(s => s.kind === 'mistake' || s.kind === 'tag')).toBe(true);
  });
});
