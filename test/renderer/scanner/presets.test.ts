import { describe, expect, it } from 'vitest';
import { DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER } from '../../../src/shared/scanner-filter';
import {
  BUILTIN_SCANNER_PRESETS, applyPreset, matchesPreset, parsePersistedState, parseSavedPresets, toPresetFilter,
} from '../../../src/renderer/scanner/presets';

describe('scanner presets', () => {
  it('built-in presets have unique ids and match themselves after applyPreset', () => {
    expect(new Set(BUILTIN_SCANNER_PRESETS.map(p => p.id)).size).toBe(BUILTIN_SCANNER_PRESETS.length);
    for (const p of BUILTIN_SCANNER_PRESETS) {
      const applied = applyPreset({ ...DEFAULT_SCANNER_FILTER, minAvgValue: 2e9 }, p.filter);
      expect(applied.minAvgValue).toBe(2e9); // preserves market liquidity floor
      expect(matchesPreset(applied, p.filter)).toBe(true);
    }
  });

  it('matchesPreset ignores liquidity floor and chip order differences', () => {
    const p = BUILTIN_SCANNER_PRESETS[0];
    const applied = applyPreset(DEFAULT_SCANNER_FILTER, p.filter);
    expect(matchesPreset({ ...applied, minAvgValue: 5e7, kinds: [...applied.kinds].reverse() }, p.filter)).toBe(true);
    expect(matchesPreset({ ...applied, minVolRatio: 0 }, p.filter)).toBe(false);
  });

  it('parseSavedPresets validates JSON, deduplicates ids, trims names, and drops corrupt entries', () => {
    const saved = [
      { id: 'c1', name: ' My Breakouts ', description: 'custom', filter: toPresetFilter(BUILTIN_SCANNER_PRESETS[0].filter) },
      { id: 'c1', name: 'Duplicate id', filter: toPresetFilter(DEFAULT_SCANNER_FILTER) },
      { id: '', name: 'Missing id', filter: {} },
      { id: 'c2', name: '   ', filter: {} },
      { id: 'c3', name: 'Bad filter', filter: null },
    ];
    const parsed = parseSavedPresets(JSON.stringify(saved));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 'c1', name: 'My Breakouts' });
    expect(parseSavedPresets('not json')).toEqual([]);
    expect(parseSavedPresets(null)).toEqual([]);
  });

  it('parsePersistedState round-trips valid state and safely falls back on invalid fields', () => {
    const raw = JSON.stringify({
      filter: { ...toPresetFilter(BUILTIN_SCANNER_PRESETS[1].filter), minScore: 0.6 },
      floors: { IDX: 2.5e9, US: -10, CC: 5e6 },
      watchlistOnly: true,
      groupByStock: true,
    });
    const parsed = parsePersistedState(raw)!;
    expect(parsed.watchlistOnly).toBe(true);
    expect(parsed.groupByStock).toBe(true);
    expect(parsed.filter.minScore).toBe(0.6);
    expect(parsed.filter.trendDirs).toEqual(['up']);
    expect(parsed.floors).toEqual({ IDX: 2.5e9, US: DEFAULT_MIN_AVG_VALUE.US, CC: 5e6 });
    expect(parsePersistedState('{bad')).toBeNull();
  });
});
