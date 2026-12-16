import { describe, expect, it } from 'vitest';
import type { ScannerRow } from '../../../src/shared/ipc';
import { DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, filterScanner } from '../../../src/shared/scanner-filter';
import {
  BUILTIN_SCANNER_PRESETS, applyPreset, applyPresetView, matchesPreset, parsePersistedState, parseSavedPresets, toPresetFilter,
  type ScannerView,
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

describe('the Scalp preset', () => {
  const scalp = BUILTIN_SCANNER_PRESETS.find(p => p.id === 'scalp')!;
  const row = (dir: 'up' | 'down' | 'flat', bias: 'bullish' | 'bearish', status: 'forming' | 'confirmed' | 'breakout' | 'failed', volRatio20: number) => ({
    code: 'BBCA', name: 'BBCA', tf: '1h', startDate: 202612150900, endDate: 202612151000, avgValue20: 5e10, volRatio20,
    trend: { dir }, lastClose: 1000, hit: { name: 'Bullish marubozu', kind: 'candle', bias, status, score: 0.3, points: [], startIdx: 0, endIdx: 0 },
  }) as unknown as ScannerRow;
  const admits = (r: ScannerRow): boolean => filterScanner([r], applyPreset(DEFAULT_SCANNER_FILTER, scalp.filter)).length === 1;

  it('admits bullish confirmed and breakout setups of stocks in an uptrend only', () => {
    expect(admits(row('up', 'bullish', 'confirmed', 1))).toBe(true);
    expect(admits(row('up', 'bullish', 'breakout', 1))).toBe(true);
    expect(admits(row('down', 'bullish', 'confirmed', 1))).toBe(false);
    expect(admits(row('flat', 'bullish', 'confirmed', 1))).toBe(false);
    expect(admits(row('up', 'bearish', 'confirmed', 1))).toBe(false);
    expect(admits(row('up', 'bullish', 'forming', 1))).toBe(false);
    expect(admits(row('up', 'bullish', 'failed', 1))).toBe(false);
  });
  it('keeps a stock whose volume today is still small, as it is for every stock early in the session', () => {
    expect(admits(row('up', 'bullish', 'confirmed', 0.1))).toBe(true);
  });

  const START: ScannerView = { idxFloor: 1e9, intradayFloor: 5e9, groupByStock: false, sort: { key: 'score', dir: 'desc' } };
  it('raises both IDX floors to Rp20B, shows one hit a stock and puts the newest first', () => {
    expect(applyPresetView(START, null, scalp.view)).toEqual({
      next: { idxFloor: 2e10, intradayFloor: 2e10, groupByStock: true, sort: { key: 'endDate', dir: 'desc' } }, before: START,
    });
  });
  it('never lowers a floor the user set higher', () => {
    expect(applyPresetView({ ...START, idxFloor: 5e10 }, null, scalp.view).next).toMatchObject({ idxFloor: 5e10, intradayFloor: 2e10 });
  });
  it('a preset without a view puts back what Scalp changed, also after Scalp was pressed twice', () => {
    const once = applyPresetView(START, null, scalp.view);
    const twice = applyPresetView(once.next, once.before, scalp.view);
    expect(twice).toEqual(once);
    expect(applyPresetView(twice.next, twice.before, undefined)).toEqual({ next: START, before: null });
  });
  it('a preset without a view changes nothing when there is nothing to put back', () => {
    expect(applyPresetView(START, null, undefined)).toEqual({ next: START, before: null });
  });
});
