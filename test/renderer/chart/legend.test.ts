import { expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import { groupMoveTo, indicatorSummary, legendAt, legendIndex, splitLegendRows } from '../../../src/renderer/chart/legend';

const bars: Bar[] = [
  { t: 20261008, o: 9500, h: 9650, l: 9450, c: 9600, v: 12_345_678 },
  { t: 20261009, o: 9600, h: 9700, l: 9300, c: 9350, v: 1_250_000_000 },
];

it('shows the hovered bar with thousands separators and its change against the previous close', () => {
  expect(legendAt(bars, 1)).toEqual({
    date: '2026-10-09', o: '9,600', h: '9,700', l: '9,300', c: '9,350', change: '−250 (−2.60%)', barUp: false, changeUp: false,
    vol: '1.25B',
  });
});

it('the first bar changes against its own open', () => {
  expect(legendAt(bars, 0)).toMatchObject({ change: '+100 (+1.05%)', barUp: true, changeUp: true, vol: '12.35M' });
});

it('falls back to the last bar off the series, and to nothing without bars', () => {
  expect(legendAt(bars, null)?.date).toBe('2026-10-09');
  expect(legendAt(bars, 7)?.date).toBe('2026-10-09');
  expect(legendAt(bars, -3)?.date).toBe('2026-10-09');
  expect(legendAt([], null)).toBeNull();
});

it('legendIndex picks the hovered bar, or the last one off the bars', () => {
  expect([legendIndex(10, 3), legendIndex(10, null), legendIndex(10, 10), legendIndex(10, -1)]).toEqual([3, 9, 9, 9]);
});

const M = [202611091545, 202611100900, 202611101140, 202611101145, 202611101330].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
const D = [20261106, 20261109, 20261110].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
it('shows the time of a minute bar', () => expect(legendAt(M, 2)!.date).toBe('2026-11-10 11:40'));

const row = (uid: string, placement: 'price' | 'volume' | 'pane') => ({ inst: { uid }, def: { placement } });

it('keeps price and volume rows top-left and gives each indicator pane its own row at that pane, top to bottom', () => {
  const rows = [row('rsi', 'pane'), row('ma', 'price'), row('vol', 'volume'), row('macd', 'pane'), row('obv', 'pane')];
  const split = splitLegendRows(rows, new Map([['rsi', 420], ['macd', 560], ['obv', 690]]));
  expect(split.main.map(r => r.row.inst.uid)).toEqual(['ma', 'vol']);
  expect(split.main.map(r => r.index)).toEqual([1, 2]);
  expect(split.panes.map(r => [r.row.inst.uid, r.index, r.top])).toEqual([['rsi', 0, 420], ['macd', 3, 560], ['obv', 4, 690]]);
});

it('leaves a pane indicator top-left until its pane has been measured', () => {
  const split = splitLegendRows([row('rsi', 'pane'), row('ma', 'price')], new Map());
  expect(split.main.map(r => r.row.inst.uid)).toEqual(['rsi', 'ma']);
  expect(split.panes).toEqual([]);
});

it('turns a move inside one group into the move of the whole list that gives the group that order', () => {
  const all = ['rsi', 'ma', 'vol', 'macd', 'obv'];
  // The panes group is rsi, macd, obv. RSI dragged into the gap after MACD lands right after MACD in the whole list.
  expect(groupMoveTo(['rsi', 'macd', 'obv'], all, 0, 2)).toBe(3);
  // OBV dragged to the first gap lands where RSI was, before it.
  expect(groupMoveTo(['rsi', 'macd', 'obv'], all, 2, 0)).toBe(0);
  // Dropped back where it was: no move.
  expect(groupMoveTo(['rsi', 'macd', 'obv'], all, 1, 1)).toBeNull();
  expect(groupMoveTo(['rsi', 'macd', 'obv'], all, 1, 2)).toBeNull();
  // The price group ma, vol: vol up one.
  expect(groupMoveTo(['ma', 'vol'], all, 1, 0)).toBe(1);
});

it('indicatorSummary groups MAs (including MMA lines) into MA (N) and names other overlays concisely', () => {
  const ind = (id: string, short: string, maLines = 0) => ({
    inst: { id, hidden: false },
    def: { short },
    out: maLines > 0 ? { lines: Array.from({ length: maLines }, () => ({ ma: { type: 'SMA', period: 20 } })) } : null,
  });
  expect(indicatorSummary([ind('mma', 'MMA', 4), ind('autoChannel', 'Trend Channel')])).toBe('MA (4), Channel');
  expect(indicatorSummary([ind('sma', 'SMA'), ind('ema', 'EMA'), ind('sma', 'SMA'), ind('autoChannel', 'Trend Channel')])).toBe('MA (3), Channel');
  expect(indicatorSummary([ind('bb', 'BB')], 2)).toBe('BB, Compare (2)');
  expect(indicatorSummary([])).toBe('None');
});
