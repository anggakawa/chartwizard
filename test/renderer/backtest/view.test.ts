import { expect, it } from 'vitest';
import type { BacktestStat } from '../../../src/shared/backtest';
import { DEFAULT_STAT_SORT, OUTCOME_LABEL, coverageLine, fmtPct, fmtRate, limitLine, parseMinScore, sortStats } from '../../../src/renderer/backtest/view';

const idle = { running: false, done: 0, total: 0 };

/** A stat row with every number zero unless given. */
const stat = (s: Partial<BacktestStat> & { name: string }): BacktestStat => ({
  status: 'breakout', bias: 'bullish', signals: 0, winRate: 0, median: 0, mean: 0, excess: null, raced: 0, targetRate: null, invalidatedRate: null, ...s,
});

it('coverageLine says how far the backtest runs, how far a build has got, or that none is built yet', () => {
  expect(coverageLine({ built: 918, total: 918, through: 20261112 }, idle)).toBe('Backtest through 2026-11-12 · 918 stocks');
  expect(coverageLine({ built: 300, total: 918, through: 20261112 }, { running: true, done: 312, total: 918 }))
    .toBe('Building 312 of 918 stocks. The numbers cover the stocks done so far.');
  expect(coverageLine({ built: 0, total: 918, through: null }, idle)).toBe('No backtest yet. It builds after the next sync.');
  expect(coverageLine({ built: 0, total: 918, through: null }, { running: true, done: 0, total: 918 }))
    .toBe('The backtest is being built. This takes a while the first time.');
  expect(coverageLine(null, idle)).toBe('');
});

it('parseMinScore takes a number from 0 to 1; an empty box is no floor; anything else is null', () => {
  expect(parseMinScore('0.5')).toBe(0.5);
  expect(parseMinScore(' 1 ')).toBe(1);
  expect(parseMinScore('0')).toBe(0);
  expect(parseMinScore('')).toBe(0);
  expect(parseMinScore('   ')).toBe(0);
  expect(parseMinScore('.')).toBeNull();
  expect(parseMinScore('0.')).toBe(0);
  expect(parseMinScore('-')).toBeNull();
  expect(parseMinScore('1.5')).toBeNull();
  expect(parseMinScore('-0.1')).toBeNull();
  expect(parseMinScore('abc')).toBeNull();
  expect(parseMinScore('Infinity')).toBeNull();
});

it('fmtPct shows one decimal with an optional sign, and fmtRate a whole percent', () => {
  expect(fmtPct(0.031)).toBe('3.1%');
  expect(fmtPct(0.031, true)).toBe('+3.1%');
  expect(fmtPct(-0.012, true)).toBe('−1.2%');
  expect(fmtPct(-0.012)).toBe('−1.2%');
  expect(fmtPct(0, true)).toBe('0.0%');
  expect(fmtPct(null)).toBe('—');
  expect(fmtRate(0.5612)).toBe('56%');
  expect(fmtRate(null)).toBe('—');
});

it('sortStats sorts by any column and keeps nulls last', () => {
  const a = stat({ name: 'bull_flag', signals: 40, targetRate: 0.5 });
  const b = stat({ name: 'ascending_triangle', signals: 120, targetRate: null });
  const c = stat({ name: 'double_bottom', signals: 12, targetRate: 0.2 });
  const rows = [a, b, c];
  expect(sortStats(rows, { key: 'targetRate', dir: 'desc' })).toEqual([a, c, b]);
  expect(sortStats(rows, { key: 'targetRate', dir: 'asc' })).toEqual([c, a, b]);
  expect(DEFAULT_STAT_SORT).toEqual({ key: 'signals', dir: 'desc' });
  expect(sortStats(rows, DEFAULT_STAT_SORT)).toEqual([b, a, c]);
  expect(sortStats(rows, { key: 'name', dir: 'asc' })).toEqual([b, a, c]);
  expect(sortStats(rows, { key: 'name', dir: 'desc' })).toEqual([c, a, b]);
  expect(rows).toEqual([a, b, c]);   // the input keeps its order
});

it('OUTCOME_LABEL names every outcome, with a dash for none', () => {
  expect(OUTCOME_LABEL).toEqual({ target: 'Target', invalidated: 'Invalidated', neither: 'Neither', skipped: 'Skipped', open: 'Open', pending: 'Pending', none: '—' });
});

it('limitLine says how many of the occurrences are shown when not all are', () => {
  expect(limitLine(1234, 500)).toBe('Showing the newest 500 of 1,234.');
  expect(limitLine(40, 40)).toBeNull();
});
