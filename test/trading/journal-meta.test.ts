import { describe, expect, it } from 'vitest';
import {
  applyTradeMetadataPatch,
  DEFAULT_TRADE_METADATA,
  normalizeTradeMetadataPatch,
  TRADE_META_LIMITS,
} from '../../src/shared/trading/journal-meta';
import type { TradeMetadata } from '../../src/shared/trading/journal-types';

function existingMeta(overrides: Partial<TradeMetadata> = {}): TradeMetadata {
  return {
    ...DEFAULT_TRADE_METADATA('book-1', 'trade-1', 1_000),
    ...overrides,
  };
}

describe('DEFAULT_TRADE_METADATA', () => {
  it('returns neutral defaults with zero timestamps when nowMs is omitted', () => {
    const meta = DEFAULT_TRADE_METADATA('book-1', 'trade-1');
    expect(meta).toEqual({
      tradeId: 'trade-1',
      bookId: 'book-1',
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
  });

  it('uses nowMs for createdAt/updatedAt and returns fresh arrays each call', () => {
    const a = DEFAULT_TRADE_METADATA('b', 't', 1234);
    const b = DEFAULT_TRADE_METADATA('b', 't', 1234);
    expect(a.createdAt).toBe(1234);
    expect(a.updatedAt).toBe(1234);
    a.tags.push('x');
    expect(b.tags).toEqual([]);
  });
});

describe('normalizeTradeMetadataPatch', () => {
  it('accepts an empty object and unknown keys are ignored', () => {
    expect(normalizeTradeMetadataPatch({})).toEqual({});
    expect(
      normalizeTradeMetadataPatch({ unknown: 'ignored', tradeId: 'hack', bookId: 'hack', setup: '  Breakout  ' }),
    ).toEqual({ setup: 'Breakout' });
  });

  it('treats undefined known fields as absent', () => {
    expect(normalizeTradeMetadataPatch({ setup: undefined, thesis: undefined, tags: undefined })).toEqual({});
  });

  it('rejects non-object patches', () => {
    for (const bad of [null, undefined, [], 'setup', 42, true, () => ({})]) {
      expect(() => normalizeTradeMetadataPatch(bad)).toThrow(/Invalid trade metadata patch/);
    }
  });

  it('normalizes setup: trims, empty becomes null, null allowed, length cap enforced', () => {
    expect(normalizeTradeMetadataPatch({ setup: '  Breakout  ' })).toEqual({ setup: 'Breakout' });
    expect(normalizeTradeMetadataPatch({ setup: '' })).toEqual({ setup: null });
    expect(normalizeTradeMetadataPatch({ setup: '   ' })).toEqual({ setup: null });
    expect(normalizeTradeMetadataPatch({ setup: null })).toEqual({ setup: null });
    expect(normalizeTradeMetadataPatch({ setup: 'a'.repeat(80) })).toEqual({ setup: 'a'.repeat(80) });
    expect(() => normalizeTradeMetadataPatch({ setup: 'a'.repeat(81) })).toThrow(/setup/);
    expect(() => normalizeTradeMetadataPatch({ setup: ' ' + 'a'.repeat(80) + ' ' })).not.toThrow();
    expect(() => normalizeTradeMetadataPatch({ setup: 123 })).toThrow(/setup/);
  });

  it('validates thesis and notes as strings up to 20,000 chars without trimming', () => {
    expect(TRADE_META_LIMITS.textMaxChars).toBe(20_000);
    const padded = '  thesis text  ';
    expect(normalizeTradeMetadataPatch({ thesis: padded, notes: '  notes  ' })).toEqual({
      thesis: padded,
      notes: '  notes  ',
    });
    expect(normalizeTradeMetadataPatch({ thesis: 'a'.repeat(20_000) })).toEqual({ thesis: 'a'.repeat(20_000) });
    expect(normalizeTradeMetadataPatch({ notes: 'a'.repeat(20_000) })).toEqual({ notes: 'a'.repeat(20_000) });
    expect(() => normalizeTradeMetadataPatch({ thesis: 'a'.repeat(20_001) })).toThrow(/thesis/);
    expect(() => normalizeTradeMetadataPatch({ notes: 'a'.repeat(20_001) })).toThrow(/notes/);
    expect(() => normalizeTradeMetadataPatch({ thesis: 1 })).toThrow(/thesis/);
    expect(() => normalizeTradeMetadataPatch({ notes: null })).toThrow(/notes/);
  });

  it('normalizes string lists: trims, drops empties, dedupes case-insensitively, enforces limits', () => {
    for (const field of ['tags', 'mistakes', 'emotions'] as const) {
      expect(
        normalizeTradeMetadataPatch({ [field]: ['  Foo ', 'foo', '', '   ', 'BAR', 'bar', 'Baz'] }),
      ).toEqual({ [field]: ['Foo', 'BAR', 'Baz'] });

      const twenty = Array.from({ length: 20 }, (_, i) => `item-${i}`);
      expect(normalizeTradeMetadataPatch({ [field]: twenty })).toEqual({ [field]: twenty });
      expect(() =>
        normalizeTradeMetadataPatch({ [field]: [...twenty, 'item-20'] }),
      ).toThrow(new RegExp(field));
      // Dedupe happens before the item-count limit: 25 raw entries collapse to 20 unique items.
      expect(normalizeTradeMetadataPatch({ [field]: [...twenty, 'ITEM-0', ...Array(4).fill('item-1')] })).toEqual({
        [field]: twenty,
      });

      expect(normalizeTradeMetadataPatch({ [field]: ['x'.repeat(40)] })).toEqual({
        [field]: ['x'.repeat(40)],
      });
      expect(() => normalizeTradeMetadataPatch({ [field]: ['x'.repeat(41)] })).toThrow(new RegExp(field));
      expect(() => normalizeTradeMetadataPatch({ [field]: 'not-array' })).toThrow(new RegExp(field));
      expect(() => normalizeTradeMetadataPatch({ [field]: [1] })).toThrow(new RegExp(field));
      expect(() => normalizeTradeMetadataPatch({ [field]: null })).toThrow(new RegExp(field));
      expect(normalizeTradeMetadataPatch({ [field]: [] })).toEqual({ [field]: [] });
    }
  });

  it('validates confidence as integer 1..5 or null', () => {
    for (const value of [1, 2, 3, 4, 5, null]) {
      expect(normalizeTradeMetadataPatch({ confidence: value })).toEqual({ confidence: value });
    }
    for (const bad of [0, 6, -1, 1.5, NaN, Infinity, '3', true]) {
      expect(() => normalizeTradeMetadataPatch({ confidence: bad })).toThrow(/confidence/);
    }
  });

  it('validates followedPlan as boolean or null', () => {
    for (const value of [true, false, null]) {
      expect(normalizeTradeMetadataPatch({ followedPlan: value })).toEqual({ followedPlan: value });
    }
    for (const bad of ['true', 1, 0, {}]) {
      expect(() => normalizeTradeMetadataPatch({ followedPlan: bad })).toThrow(/followedPlan/);
    }
  });

  it('validates processGrade as A/B/C/D or null', () => {
    for (const value of ['A', 'B', 'C', 'D', null] as const) {
      expect(normalizeTradeMetadataPatch({ processGrade: value })).toEqual({ processGrade: value });
    }
    for (const bad of ['a', 'E', '', 1, undefined]) {
      if (bad === undefined) continue;
      expect(() => normalizeTradeMetadataPatch({ processGrade: bad })).toThrow(/processGrade/);
    }
  });

  it('validates reviewStatus as unreviewed or reviewed', () => {
    for (const value of ['unreviewed', 'reviewed'] as const) {
      expect(normalizeTradeMetadataPatch({ reviewStatus: value })).toEqual({ reviewStatus: value });
    }
    for (const bad of ['done', '', null, 1, 'Reviewed']) {
      expect(() => normalizeTradeMetadataPatch({ reviewStatus: bad })).toThrow(/reviewStatus/);
    }
  });

  it('normalizes a full valid patch', () => {
    const patch = {
      setup: ' Pullback ',
      thesis: 't',
      notes: 'n',
      tags: [' A ', 'a', 'B'],
      mistakes: [' fomo '],
      emotions: ['calm'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'B',
      reviewStatus: 'reviewed',
    } as const;
    expect(normalizeTradeMetadataPatch(patch)).toEqual({
      setup: 'Pullback',
      thesis: 't',
      notes: 'n',
      tags: ['A', 'B'],
      mistakes: ['fomo'],
      emotions: ['calm'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'B',
      reviewStatus: 'reviewed',
    });
  });
});

describe('applyTradeMetadataPatch', () => {
  it('applies fields, copies arrays, preserves identity/createdAt and updates updatedAt', () => {
    const existing = existingMeta({
      setup: 'Old',
      thesis: 'old thesis',
      notes: 'old notes',
      tags: ['old'],
      mistakes: ['m'],
      emotions: ['e'],
      confidence: 2,
      followedPlan: false,
      processGrade: 'C',
      createdAt: 100,
      updatedAt: 200,
    });
    const tags = ['new-a', 'new-b'];
    const applied = applyTradeMetadataPatch(
      existing,
      {
        setup: 'New',
        thesis: 'new thesis',
        notes: 'new notes',
        tags,
        mistakes: ['fomo'],
        emotions: ['calm'],
        confidence: 5,
        followedPlan: true,
        processGrade: 'A',
      },
      999,
    );

    expect(applied).toEqual({
      tradeId: 'trade-1',
      bookId: 'book-1',
      setup: 'New',
      thesis: 'new thesis',
      notes: 'new notes',
      tags: ['new-a', 'new-b'],
      mistakes: ['fomo'],
      emotions: ['calm'],
      confidence: 5,
      followedPlan: true,
      processGrade: 'A',
      reviewStatus: 'unreviewed',
      reviewedAt: null,
      createdAt: 100,
      updatedAt: 999,
    });
    // Pure: existing untouched, and returned arrays are not shared with the patch.
    expect(existing.setup).toBe('Old');
    expect(existing.tags).toEqual(['old']);
    expect(existing.updatedAt).toBe(200);
    tags.push('mutated-later');
    expect(applied.tags).toEqual(['new-a', 'new-b']);
  });

  it('allows clearing nullable fields via patch values of null/false/0-ish values', () => {
    const existing = existingMeta({
      setup: 'Setup',
      confidence: 3,
      followedPlan: true,
      processGrade: 'A',
    });
    const applied = applyTradeMetadataPatch(
      existing,
      { setup: null, confidence: null, followedPlan: null, processGrade: null, tags: [], mistakes: [], emotions: [] },
      500,
    );
    expect(applied.setup).toBeNull();
    expect(applied.confidence).toBeNull();
    expect(applied.followedPlan).toBeNull();
    expect(applied.processGrade).toBeNull();
    expect(applied.tags).toEqual([]);
    expect(applied.mistakes).toEqual([]);
    expect(applied.emotions).toEqual([]);
  });

  it('sets reviewedAt when transitioning unreviewed -> reviewed', () => {
    const existing = existingMeta({ reviewStatus: 'unreviewed', reviewedAt: null });
    const applied = applyTradeMetadataPatch(existing, { reviewStatus: 'reviewed' }, 5_000);
    expect(applied.reviewStatus).toBe('reviewed');
    expect(applied.reviewedAt).toBe(5_000);
    expect(applied.updatedAt).toBe(5_000);
    expect(applied.createdAt).toBe(1_000);
  });

  it('preserves reviewedAt when already reviewed and patched reviewed again (or other fields)', () => {
    const existing = existingMeta({ reviewStatus: 'reviewed', reviewedAt: 4_000, updatedAt: 4_000 });
    const reapplied = applyTradeMetadataPatch(existing, { reviewStatus: 'reviewed' }, 9_000);
    expect(reapplied.reviewStatus).toBe('reviewed');
    expect(reapplied.reviewedAt).toBe(4_000);
    expect(reapplied.updatedAt).toBe(9_000);

    const otherField = applyTradeMetadataPatch(existing, { notes: 'follow up' }, 9_500);
    expect(otherField.reviewStatus).toBe('reviewed');
    expect(otherField.reviewedAt).toBe(4_000);
    expect(otherField.updatedAt).toBe(9_500);
  });

  it('fills reviewedAt with nowMs if already reviewed but reviewedAt was null', () => {
    const existing = existingMeta({ reviewStatus: 'reviewed', reviewedAt: null });
    const applied = applyTradeMetadataPatch(existing, { reviewStatus: 'reviewed' }, 7_000);
    expect(applied.reviewedAt).toBe(7_000);
  });

  it('clears reviewedAt when transitioning reviewed -> unreviewed', () => {
    const existing = existingMeta({ reviewStatus: 'reviewed', reviewedAt: 4_000 });
    const applied = applyTradeMetadataPatch(existing, { reviewStatus: 'unreviewed' }, 6_000);
    expect(applied.reviewStatus).toBe('unreviewed');
    expect(applied.reviewedAt).toBeNull();
    expect(applied.updatedAt).toBe(6_000);
  });

  it('keeps review state untouched when reviewStatus is not in the patch', () => {
    const unreviewed = existingMeta({ reviewStatus: 'unreviewed', reviewedAt: null });
    const stillUnreviewed = applyTradeMetadataPatch(unreviewed, { setup: 'X' }, 2_000);
    expect(stillUnreviewed.reviewStatus).toBe('unreviewed');
    expect(stillUnreviewed.reviewedAt).toBeNull();

    const reviewed = existingMeta({ reviewStatus: 'reviewed', reviewedAt: 1_500 });
    const stillReviewed = applyTradeMetadataPatch(reviewed, { setup: 'Y' }, 2_000);
    expect(stillReviewed.reviewStatus).toBe('reviewed');
    expect(stillReviewed.reviewedAt).toBe(1_500);
  });

  it('empty patch only bumps updatedAt', () => {
    const existing = existingMeta({ setup: 'Keep', createdAt: 100, updatedAt: 200, reviewStatus: 'reviewed', reviewedAt: 150 });
    const applied = applyTradeMetadataPatch(existing, {}, 300);
    expect(applied).toEqual({ ...existing, updatedAt: 300 });
    expect(applied).not.toBe(existing);
  });
});
