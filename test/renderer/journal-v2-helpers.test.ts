import { describe, expect, it } from 'vitest';
import type { Playbook, ReviewSuggestion, TradeChecklistItem } from '../../src/shared/trading/journal-v2-types';
import {
  addUniqueValue, checklistItemsFromPlaybook, filterPendingSuggestions, isSuggestionApplied,
  toggleChecklistItem, uniqueMistakeLabels,
} from '../../src/renderer/journal/helpers';

describe('checklist helpers', () => {
  const playbook: Playbook = {
    id: 'pb-1', name: 'Breakout', description: '', version: 2, createdAt: 0, updatedAt: 0, archivedAt: null,
    checklist: [
      { id: 'c1', label: 'Trend aligned' },
      { id: 'c2', label: 'Risk sized' },
    ],
  };

  it('snapshots playbook items as unchecked checklist items', () => {
    const draft = checklistItemsFromPlaybook(playbook);
    expect(draft).toEqual([
      { id: 'c1', label: 'Trend aligned', checked: false },
      { id: 'c2', label: 'Risk sized', checked: false },
    ]);
    // Fresh objects each time; mutating the snapshot does not touch the playbook.
    expect(draft).not.toBe(playbook.checklist);
  });

  it('toggles the item at the given index without mutating the input', () => {
    const draft: TradeChecklistItem[] = [
      { id: 'c1', label: 'A', checked: false },
      { id: 'c2', label: 'B', checked: true },
    ];
    const next = toggleChecklistItem(draft, 0);
    expect(next).toEqual([
      { id: 'c1', label: 'A', checked: true },
      { id: 'c2', label: 'B', checked: true },
    ]);
    expect(draft[0].checked).toBe(false);
    expect(next).not.toBe(draft);
    expect(toggleChecklistItem(draft, 9)).toEqual(draft);
    expect(toggleChecklistItem(draft, 9)).not.toBe(draft);
  });
});

describe('suggestion helpers', () => {
  const suggestion = (partial: Partial<ReviewSuggestion>): ReviewSuggestion => ({
    id: 'tag:intraday', kind: 'tag', value: 'intraday', label: 'Tag "intraday"',
    reason: 'Same day', evidence: 'Holding days: 0', confidence: 'high', ...partial,
  });

  it('adds unique trimmed values case-insensitively and respects the max length', () => {
    expect(addUniqueValue([], '  momentum  ')).toEqual(['momentum']);
    expect(addUniqueValue(['Momentum'], 'momentum')).toEqual(['Momentum']);
    expect(addUniqueValue(['a'], '   ')).toEqual(['a']);
    expect(addUniqueValue(['a', 'b'], 'c', 2)).toEqual(['a', 'b']);
    const original = ['a'];
    const next = addUniqueValue(original, 'b');
    expect(original).toEqual(['a']);
    expect(next).toEqual(['a', 'b']);
  });

  it('detects applied suggestions in the matching draft array only', () => {
    expect(isSuggestionApplied(suggestion({}), [], ['Intraday'])).toBe(true);
    expect(isSuggestionApplied(suggestion({}), ['intraday'], [])).toBe(false);
    expect(isSuggestionApplied(suggestion({ kind: 'mistake', value: 'no stop' }), ['No Stop'], [])).toBe(true);
    expect(isSuggestionApplied(suggestion({}), [], ['swing'])).toBe(false);
  });

  it('filters out suggestions already present in the draft', () => {
    const list = [
      suggestion({ id: 'tag:intraday', value: 'intraday' }),
      suggestion({ id: 'tag:manual exit', value: 'manual exit' }),
      suggestion({ id: 'mistake:no stop', kind: 'mistake', value: 'no stop' }),
    ];
    expect(filterPendingSuggestions(list, ['no stop'], ['intraday']).map(s => s.id))
      .toEqual(['tag:manual exit']);
  });
});

describe('uniqueMistakeLabels', () => {
  it('dedupes trimmed mistake labels case-insensitively and sorts them', () => {
    expect(uniqueMistakeLabels([
      { meta: { mistakes: ['fomo', ' Chased entry ', 'FOMO', ''] } },
      { meta: { mistakes: ['chased entry', 'no stop'] } },
      { meta: {} },
    ])).toEqual(['Chased entry', 'fomo', 'no stop']);
    expect(uniqueMistakeLabels([])).toEqual([]);
  });
});
