import { describe, expect, it } from 'vitest';
import {
  PLAYBOOK_LIMITS,
  checklistItemsFromLabels,
  normalizePlaybookInput,
  normalizeTradeChecklistInput,
} from '../../src/shared/trading/journal-playbooks';

describe('normalizePlaybookInput', () => {
  it('rejects non-object inputs', () => {
    for (const bad of [null, undefined, 'x', 42, true, [], new Date()]) {
      expect(() => normalizePlaybookInput(bad)).toThrow(/expected an object/);
    }
  });

  it('trims the name and requires it to be non-empty and at most 80 chars', () => {
    expect(normalizePlaybookInput({ name: '  Breakout  ', checklist: [] }).name).toBe('Breakout');
    expect(() => normalizePlaybookInput({ name: '   ', checklist: [] })).toThrow(/name/);
    expect(() => normalizePlaybookInput({ name: 123, checklist: [] })).toThrow(/name/);
    expect(() => normalizePlaybookInput({ name: 'a'.repeat(80), checklist: [] })).not.toThrow();
    expect(() => normalizePlaybookInput({ name: 'a'.repeat(81), checklist: [] })).toThrow(/at most 80/);
    // Surrounding whitespace does not count toward the length limit.
    expect(() => normalizePlaybookInput({ name: `  ${'a'.repeat(80)}  `, checklist: [] })).not.toThrow();
    expect(() => normalizePlaybookInput({ checklist: [] })).toThrow(/name/);
  });

  it('defaults description to empty string and validates type and length', () => {
    expect(normalizePlaybookInput({ name: 'P', checklist: [] }).description).toBe('');
    expect(
      normalizePlaybookInput({ name: 'P', description: undefined, checklist: [] }).description,
    ).toBe('');
    expect(normalizePlaybookInput({ name: 'P', description: '  hi  ', checklist: [] }).description).toBe(
      '  hi  ',
    );
    expect(
      normalizePlaybookInput({ name: 'P', description: 'd'.repeat(500), checklist: [] }).description,
    ).toHaveLength(500);
    expect(() =>
      normalizePlaybookInput({ name: 'P', description: 'd'.repeat(501), checklist: [] }),
    ).toThrow(/at most 500/);
    expect(() => normalizePlaybookInput({ name: 'P', description: 5, checklist: [] })).toThrow(
      /description/,
    );
    expect(() => normalizePlaybookInput({ name: 'P', description: null, checklist: [] })).toThrow(
      /description/,
    );
  });

  it('requires checklist to be an array of strings and normalizes items', () => {
    expect(() => normalizePlaybookInput({ name: 'P' })).toThrow(/checklist/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: 'x' })).toThrow(/checklist/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: {} })).toThrow(/checklist/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: ['ok', 3] })).toThrow(/strings/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: [{ label: 'ok' }] })).toThrow(
      /strings/,
    );

    const out = normalizePlaybookInput({
      name: 'P',
      checklist: ['  Entry on volume  ', '', '   ', 'entry on volume', 'Plan', 'plan', 'Exit'],
    });
    expect(out.checklist).toEqual(['Entry on volume', 'Plan', 'Exit']);
  });

  it('enforces per-item and total checklist limits', () => {
    expect(() =>
      normalizePlaybookInput({ name: 'P', checklist: ['a'.repeat(160)] }),
    ).not.toThrow();
    expect(() =>
      normalizePlaybookInput({ name: 'P', checklist: ['a'.repeat(161)] }),
    ).toThrow(/at most 160/);

    const twenty = Array.from({ length: 20 }, (_, i) => `item ${i}`);
    expect(normalizePlaybookInput({ name: 'P', checklist: twenty }).checklist).toHaveLength(20);
    // Duplicates are dropped before counting, so 21 raw items with a duplicate still fits.
    expect(
      normalizePlaybookInput({ name: 'P', checklist: [...twenty, 'ITEM 0'] }).checklist,
    ).toHaveLength(20);
    expect(() =>
      normalizePlaybookInput({ name: 'P', checklist: [...twenty, 'item 20'] }),
    ).toThrow(/at most 20/);
  });

  it('omits an absent id and validates a present id', () => {
    expect('id' in normalizePlaybookInput({ name: 'P', checklist: [] })).toBe(false);
    expect('id' in normalizePlaybookInput({ name: 'P', checklist: [], id: undefined })).toBe(false);
    expect(normalizePlaybookInput({ name: 'P', checklist: [], id: '  pb-1  ' }).id).toBe('pb-1');
    expect(() => normalizePlaybookInput({ name: 'P', checklist: [], id: '' })).toThrow(/id/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: [], id: '   ' })).toThrow(/id/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: [], id: 7 })).toThrow(/id/);
    expect(() => normalizePlaybookInput({ name: 'P', checklist: [], id: null })).toThrow(/id/);
    expect(() =>
      normalizePlaybookInput({ name: 'P', checklist: [], id: 'a'.repeat(64) }),
    ).not.toThrow();
    expect(() =>
      normalizePlaybookInput({ name: 'P', checklist: [], id: 'a'.repeat(65) }),
    ).toThrow(/at most 64/);
  });

  it('ignores unknown properties', () => {
    const out = normalizePlaybookInput({
      name: 'P',
      checklist: ['x'],
      extra: 'ignored',
    } as unknown);
    expect(out).toEqual({ name: 'P', description: '', checklist: ['x'] });
  });

  it('allows an empty checklist', () => {
    expect(normalizePlaybookInput({ name: 'P', checklist: [] }).checklist).toEqual([]);
  });
});

describe('checklistItemsFromLabels', () => {
  it('assigns deterministic ids and trims labels', () => {
    expect(checklistItemsFromLabels(['  First  ', 'Second', '   Third'])).toEqual([
      { id: 'item-1', label: 'First' },
      { id: 'item-2', label: 'Second' },
      { id: 'item-3', label: 'Third' },
    ]);
  });

  it('returns an empty list for no labels', () => {
    expect(checklistItemsFromLabels([])).toEqual([]);
  });

  it('preserves input order and does not mutate labels', () => {
    const labels = [' b ', 'a'];
    const items = checklistItemsFromLabels(labels);
    expect(items.map((i) => i.id)).toEqual(['item-1', 'item-2']);
    expect(items.map((i) => i.label)).toEqual(['b', 'a']);
    expect(labels).toEqual([' b ', 'a']);
    expect(PLAYBOOK_LIMITS.checklistMaxItems).toBe(20);
  });
});

describe('normalizeTradeChecklistInput', () => {
  const validItem = { id: 'item-1', label: 'Risk defined', checked: true };

  it('rejects non-object inputs', () => {
    for (const bad of [null, undefined, 'x', 42, [], new Date()]) {
      expect(() => normalizeTradeChecklistInput(bad)).toThrow(/expected an object/);
    }
  });

  it('requires trimmed non-empty bookId and tradeId', () => {
    const out = normalizeTradeChecklistInput({
      bookId: '  book-1 ',
      tradeId: '  trade-1 ',
      playbookId: null,
      items: [],
    });
    expect(out).toEqual({ bookId: 'book-1', tradeId: 'trade-1', playbookId: null, items: [] });

    expect(() =>
      normalizeTradeChecklistInput({ tradeId: 't', playbookId: null, items: [] }),
    ).toThrow(/bookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: '  ', tradeId: 't', playbookId: null, items: [] }),
    ).toThrow(/bookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 1, tradeId: 't', playbookId: null, items: [] }),
    ).toThrow(/bookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', playbookId: null, items: [] }),
    ).toThrow(/tradeId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: '', playbookId: null, items: [] }),
    ).toThrow(/tradeId/);
  });

  it('accepts null or non-empty trimmed playbookId and rejects other values', () => {
    expect(
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: '  pb-1  ',
        items: [],
      }).playbookId,
    ).toBe('pb-1');
    expect(
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: null, items: [] })
        .playbookId,
    ).toBeNull();
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: '', items: [] }),
    ).toThrow(/playbookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: '  ', items: [] }),
    ).toThrow(/playbookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: 3, items: [] }),
    ).toThrow(/playbookId/);
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', items: [] }),
    ).toThrow(/playbookId/);
  });

  it('validates items array shape, max 50 items, and per-item fields', () => {
    expect(() =>
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: null }),
    ).toThrow(/items/);
    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: 'nope',
      }),
    ).toThrow(/items/);

    const fifty = Array.from({ length: 50 }, (_, i) => ({
      id: `item-${i}`,
      label: `Label ${i}`,
      checked: i % 2 === 0,
    }));
    expect(
      normalizeTradeChecklistInput({ bookId: 'b', tradeId: 't', playbookId: null, items: fifty })
        .items,
    ).toHaveLength(50);
    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: [...fifty, { id: 'item-50', label: 'Extra', checked: false }],
      }),
    ).toThrow(/at most 50/);
  });

  it('trims item id/label, requires boolean checked, and normalizes items', () => {
    const out = normalizeTradeChecklistInput({
      bookId: 'b',
      tradeId: 't',
      playbookId: null,
      items: [
        { id: '  item-1 ', label: '  Risk defined ', checked: false },
        { id: 'item-2', label: 'Plan written', checked: true },
      ],
    });
    expect(out.items).toEqual([
      { id: 'item-1', label: 'Risk defined', checked: false },
      { id: 'item-2', label: 'Plan written', checked: true },
    ]);

    const badItems: unknown[] = [
      null,
      'item',
      [],
      { id: '', label: 'x', checked: true },
      { id: '  ', label: 'x', checked: true },
      { id: 1, label: 'x', checked: true },
      { id: 'i', label: '', checked: true },
      { id: 'i', label: 2, checked: true },
      { id: 'i', label: 'x', checked: 'true' },
      { id: 'i', label: 'x', checked: 1 },
      { id: 'i', label: 'x' },
    ];
    for (const bad of badItems) {
      expect(() =>
        normalizeTradeChecklistInput({
          bookId: 'b',
          tradeId: 't',
          playbookId: null,
          items: [bad],
        }),
      ).toThrow(/items\[0\]/);
    }

    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: [{ id: 'a'.repeat(161), label: 'x', checked: true }],
      }),
    ).toThrow(/at most 160/);
    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: [{ id: 'i', label: 'a'.repeat(161), checked: true }],
      }),
    ).toThrow(/at most 160/);
    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: [
          { id: 'a'.repeat(160), label: 'b'.repeat(160), checked: true },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects duplicate item ids (including after trimming) and allows unknown keys', () => {
    expect(() =>
      normalizeTradeChecklistInput({
        bookId: 'b',
        tradeId: 't',
        playbookId: null,
        items: [
          { id: 'item-1', label: 'A', checked: true },
          { id: ' item-1 ', label: 'B', checked: false },
        ],
      }),
    ).toThrow(/duplicate item id/);

    const out = normalizeTradeChecklistInput({
      bookId: 'b',
      tradeId: 't',
      playbookId: null,
      items: [{ ...validItem, extra: true }],
    });
    expect(out.items).toEqual([validItem]);
  });

  it('does not mutate raw input arrays/objects', () => {
    const items = [{ id: ' item-1 ', label: ' Risk ', checked: true }];
    const raw = { bookId: ' b ', tradeId: ' t ', playbookId: ' pb ', items };
    const out = normalizeTradeChecklistInput(raw);
    out.items[0].label = 'Changed';
    expect(items[0].label).toBe(' Risk ');
    expect(raw.bookId).toBe(' b ');
  });
});
