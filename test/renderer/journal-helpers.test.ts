import { describe, expect, it } from 'vitest';
import type { JournalBookSummary, JournalCalendarDay } from '../../src/shared/trading/journal-types';
import {
  DEFAULT_JOURNAL_FILTERS, addMonths, buildMonthGrid, calendarDayTotals, filterJournalTrades, fmtJournalPct,
  fmtJournalR, fmtJournalRatio, formatJournalBarTime, formatJournalDate, formatMonthLabel, heatLevel, monthKeyOf,
  pickDefaultBookId, setupSuggestions, slugifyChip, type JournalTradeFilters,
} from '../../src/renderer/journal/helpers';

describe('journal date formatting (WIB wall-clock keys)', () => {
  it('formats day keys as dd MMM yyyy', () => {
    expect(formatJournalDate(20261009)).toBe('09 Oct 2026');
    expect(formatJournalDate(20261231)).toBe('31 Dec 2026');
    expect(formatJournalDate(20270101)).toBe('01 Jan 2027');
  });

  it('uses the day part of intraday minute keys and does not shift across midnight', () => {
    // The key already encodes WIB wall-clock time, so the machine zone must not matter.
    expect(formatJournalDate(202612312359)).toBe('31 Dec 2026');
    expect(formatJournalDate(202701010005)).toBe('01 Jan 2027');
    expect(formatJournalBarTime(202612312359)).toBe('31 Dec 2026 23:59');
    expect(formatJournalBarTime(202701010005)).toBe('01 Jan 2027 00:05');
    expect(formatJournalBarTime(202610090935)).toBe('09 Oct 2026 09:35');
  });

  it('returns an em dash for null and invalid keys', () => {
    expect(formatJournalDate(null)).toBe('—');
    expect(formatJournalBarTime(null)).toBe('—');
    expect(formatJournalDate(NaN)).toBe('—');
    expect(formatJournalDate(20261301)).toBe('—');
    expect(formatJournalBarTime(20260001)).toBe('—');
  });

  it('formats day-only bar times without a clock', () => {
    expect(formatJournalBarTime(20261009)).toBe('09 Oct 2026');
  });
});

describe('filterJournalTrades', () => {
  type Row = {
    id: string;
    code: string;
    side: 'long' | 'short';
    netPnl: number;
    exitTime?: number | null;
    meta: { reviewStatus: 'unreviewed' | 'reviewed' };
  };
  const trades: Row[] = [
    // a exits on 16 Dec at 10:00 WIB (minute key); b on 16 Dec as a day key; c on 17 Dec; d on 15 Dec.
    { id: 'a', code: 'REGB', side: 'long', netPnl: 1500, exitTime: 202612161000, meta: { reviewStatus: 'reviewed' } },
    { id: 'b', code: 'BBCA', side: 'long', netPnl: -500, exitTime: 20261216, meta: { reviewStatus: 'unreviewed' } },
    { id: 'c', code: 'US:aapl', side: 'short', netPnl: 0, exitTime: 202612170930, meta: { reviewStatus: 'unreviewed' } },
    { id: 'd', code: 'REGB-W', side: 'short', netPnl: -100, exitTime: 20261215, meta: { reviewStatus: 'reviewed' } },
  ];
  const run = (partial: Partial<JournalTradeFilters>) =>
    filterJournalTrades(trades, { ...DEFAULT_JOURNAL_FILTERS, ...partial }).map(t => t.id);

  it('returns everything with default filters, preserving order', () => {
    expect(run({})).toEqual(['a', 'b', 'c', 'd']);
  });

  it('searches ticker substrings case-insensitively and trims whitespace', () => {
    expect(run({ search: 'regb' })).toEqual(['a', 'd']);
    expect(run({ search: '  AaPl ' })).toEqual(['c']);
    expect(run({ search: 'zzz' })).toEqual([]);
    expect(run({ search: '   ' })).toEqual(['a', 'b', 'c', 'd']);
  });

  it('filters by side', () => {
    expect(run({ side: 'long' })).toEqual(['a', 'b']);
    expect(run({ side: 'short' })).toEqual(['c', 'd']);
  });

  it('treats wins as netPnl > 0 and losses as netPnl < 0, excluding breakeven from both', () => {
    expect(run({ result: 'wins' })).toEqual(['a']);
    expect(run({ result: 'losses' })).toEqual(['b', 'd']);
  });

  it('filters by review status', () => {
    expect(run({ review: 'reviewed' })).toEqual(['a', 'd']);
    expect(run({ review: 'unreviewed' })).toEqual(['b', 'c']);
  });

  it('combines filters', () => {
    expect(run({ search: 'regb', side: 'short' })).toEqual(['d']);
    expect(run({ side: 'long', result: 'losses', review: 'unreviewed' })).toEqual(['b']);
    expect(run({ side: 'short', result: 'wins', review: 'reviewed' })).toEqual([]);
  });

  it('filters by WIB exit day, using the day part of minute keys', () => {
    expect(run({ day: 20261216 })).toEqual(['a', 'b']);
    expect(run({ day: 20261217 })).toEqual(['c']);
    expect(run({ day: 20261215 })).toEqual(['d']);
    expect(run({ day: 20261218 })).toEqual([]);
    expect(run({ day: null })).toEqual(['a', 'b', 'c', 'd']);
  });

  it('excludes trades with no exit time when a day filter is active', () => {
    const rows: Row[] = [
      ...trades,
      { id: 'open', code: 'LIVB', side: 'long', netPnl: 10, exitTime: null, meta: { reviewStatus: 'unreviewed' } },
      { id: 'missing', code: 'LIVB', side: 'long', netPnl: 10, meta: { reviewStatus: 'unreviewed' } },
    ];
    expect(filterJournalTrades(rows, { ...DEFAULT_JOURNAL_FILTERS, day: 20261216 }).map(t => t.id)).toEqual(['a', 'b']);
    expect(filterJournalTrades(rows, DEFAULT_JOURNAL_FILTERS).map(t => t.id)).toEqual(['a', 'b', 'c', 'd', 'open', 'missing']);
  });

  it('combines the day filter with search, side, result and review', () => {
    expect(run({ day: 20261216, search: 'regb' })).toEqual(['a']);
    expect(run({ day: 20261216, side: 'long', result: 'wins' })).toEqual(['a']);
    expect(run({ day: 20261216, side: 'long', result: 'losses', review: 'unreviewed' })).toEqual(['b']);
    expect(run({ day: 20261217, side: 'long' })).toEqual([]);
  });
});

describe('month keys and calendar grids', () => {
  it('derives month keys and adds months across year boundaries', () => {
    expect(monthKeyOf(20261217)).toBe(202612);
    expect(monthKeyOf(20270101)).toBe(202701);
    expect(monthKeyOf(202612312359)).toBe(202612);
    expect(addMonths(202612, 1)).toBe(202701);
    expect(addMonths(202601, -1)).toBe(202512);
    expect(addMonths(202606, 12)).toBe(202706);
    expect(addMonths(202606, -18)).toBe(202412);
    expect(addMonths(202612, 0)).toBe(202612);
    expect(formatMonthLabel(202612)).toBe('December 2026');
    expect(formatMonthLabel(202701)).toBe('January 2027');
  });

  it('builds a Monday-first grid with leading and trailing nulls', () => {
    // 1 Dec 2026 is a Tuesday: one leading blank, 31 days, three trailing blanks (35 cells).
    const dec = buildMonthGrid(202612);
    expect(dec).toHaveLength(35);
    expect(dec[0]).toBeNull();
    expect(dec[1]).toBe(20261201);
    expect(dec[31]).toBe(20261231);
    expect(dec.slice(32)).toEqual([null, null, null]);
    expect(dec.filter((d): d is number => d !== null)).toHaveLength(31);
  });

  it('handles leap years and months starting on Monday', () => {
    // 1 Feb 2024 is a Thursday: three leading blanks, 29 days, three trailing blanks (35 cells).
    const leap = buildMonthGrid(202402);
    expect(leap).toHaveLength(35);
    expect(leap.slice(0, 3)).toEqual([null, null, null]);
    expect(leap[3]).toBe(20240201);
    expect(leap).toContain(20240229);
    expect(leap[31]).toBe(20240229);
    expect(leap.filter((d): d is number => d !== null)).toHaveLength(29);

    // 1 Feb 2021 is a Monday: no leading blanks and exactly four weeks.
    const feb21 = buildMonthGrid(202102);
    expect(feb21).toHaveLength(28);
    expect(feb21[0]).toBe(20210201);
    expect(feb21[27]).toBe(20210228);
    expect(feb21.every(d => d !== null)).toBe(true);

    // 1 Feb 2023 is a Wednesday: two leading blanks, 28 days → 35 cells with five trailing blanks.
    const feb23 = buildMonthGrid(202302);
    expect(feb23).toHaveLength(35);
    expect(feb23.slice(0, 2)).toEqual([null, null]);
    expect(feb23[2]).toBe(20230201);
    expect(feb23.slice(30)).toEqual([null, null, null, null, null]);
  });

  it('keeps grids non-leap aware for century rules and rejects bad months', () => {
    // 2000 is a leap year (divisible by 400), 1900 is not; 2100 is not.
    expect(buildMonthGrid(200002)).toContain(20000229);
    expect(buildMonthGrid(202302)).not.toContain(20230229);
    expect(buildMonthGrid(202313)).toEqual([]);
  });

  it('limits calendar day totals to the requested month keyed by date', () => {
    const days: JournalCalendarDay[] = [
      { date: 20261130, netPnl: -200, tradeCount: 1 },
      { date: 20261201, netPnl: 500, tradeCount: 2 },
      { date: 20261215, netPnl: -100, tradeCount: 1 },
      { date: 20270102, netPnl: 900, tradeCount: 1 },
    ];
    const dec = calendarDayTotals(202612, days);
    expect([...dec.keys()]).toEqual([20261201, 20261215]);
    expect(dec.get(20261201)).toEqual({ date: 20261201, netPnl: 500, tradeCount: 2 });
    expect(dec.has(20261130)).toBe(false);
    expect(dec.has(20270102)).toBe(false);
    expect(calendarDayTotals(202703, days).size).toBe(0);
  });
});

describe('heatLevel', () => {
  it('returns 0 for no magnitude', () => {
    expect(heatLevel(0, 100)).toBe(0);
    expect(heatLevel(50, 0)).toBe(0);
    expect(heatLevel(50, -10)).toBe(0);
    expect(heatLevel(NaN, 100)).toBe(0);
  });

  it('buckets absolute magnitude into four intensities', () => {
    expect(heatLevel(10, 100)).toBe(1);
    expect(heatLevel(25, 100)).toBe(1);
    expect(heatLevel(26, 100)).toBe(2);
    expect(heatLevel(50, 100)).toBe(2);
    expect(heatLevel(51, 100)).toBe(3);
    expect(heatLevel(75, 100)).toBe(3);
    expect(heatLevel(76, 100)).toBe(4);
    expect(heatLevel(100, 100)).toBe(4);
    expect(heatLevel(250, 100)).toBe(4);
  });

  it('is sign-aware: losses get the same intensity bucket as equal-sized wins', () => {
    expect(heatLevel(-10, 100)).toBe(heatLevel(10, 100));
    expect(heatLevel(-60, 100)).toBe(3);
    expect(heatLevel(-100, 100)).toBe(4);
  });
});

describe('setup suggestions and chip slugs', () => {
  it('collects unique trimmed setups sorted case-insensitively', () => {
    expect(setupSuggestions([
      { meta: { setup: ' breakout ' } },
      { meta: { setup: null } },
      { meta: { setup: 'VWAP reclaim' } },
      { meta: { setup: 'Breakout' } },
      { meta: { setup: '' } },
      { meta: { setup: '  ' } },
      { meta: { setup: 'Flag' } },
    ])).toEqual(['breakout', 'Flag', 'VWAP reclaim']);
    expect(setupSuggestions([])).toEqual([]);
  });

  it('slugifies chip labels for test ids', () => {
    expect(slugifyChip('chased entry')).toBe('chased-entry');
    expect(slugifyChip('  Early Exit!  ')).toBe('early-exit');
    expect(slugifyChip('averaged  down')).toBe('averaged-down');
    expect(slugifyChip('FOMO')).toBe('fomo');
    expect(slugifyChip('no stop')).toBe('no-stop');
  });
});

describe('default book selection', () => {
  const book = (id: string, status: 'active' | 'archived', currency: 'IDR' | 'USD'): JournalBookSummary => ({
    id, name: id, currency, kind: 'paper', status, archivedAt: null, createdAt: 0, startingBalance: 0,
    tradeCount: 0, openCount: 0, realizedPnl: 0, openPnl: 0, returnPct: 0,
    feeScheduleLabel: 'fees', rulebookVersion: '1', board: 'main', settlementPolicy: 'instant',
  });

  it('prefers active IDR → first active → first archived → first book', () => {
    expect(pickDefaultBookId([
      book('us-active', 'active', 'USD'),
      book('old-idr', 'archived', 'IDR'),
      book('idr-active', 'active', 'IDR'),
    ])).toBe('idr-active');

    expect(pickDefaultBookId([
      book('old', 'archived', 'USD'),
      book('us-active', 'active', 'USD'),
      book('us-active-2', 'active', 'USD'),
    ])).toBe('us-active');

    expect(pickDefaultBookId([
      book('old-idr', 'archived', 'IDR'),
      book('old-us', 'archived', 'USD'),
    ])).toBe('old-idr');

    expect(pickDefaultBookId([])).toBeNull();
  });
});

describe('KPI number formatting', () => {
  it('formats percentages, ratios and R multiples with null and infinity fallbacks', () => {
    expect(fmtJournalPct(66.666, 1)).toBe('66.7%');
    expect(fmtJournalPct(0)).toBe('0.0%');
    expect(fmtJournalPct(null)).toBe('—');
    expect(fmtJournalPct(Infinity)).toBe('∞');
    expect(fmtJournalRatio(2.345)).toBe('2.35');
    expect(fmtJournalRatio(0)).toBe('0.00');
    expect(fmtJournalRatio(null)).toBe('—');
    expect(fmtJournalRatio(Infinity)).toBe('∞');
    expect(fmtJournalR(1.5)).toBe('+1.50R');
    expect(fmtJournalR(-0.75)).toBe('−0.75R');
    expect(fmtJournalR(0)).toBe('0.00R');
    expect(fmtJournalR(null)).toBe('—');
    expect(fmtJournalR(Infinity)).toBe('∞');
    expect(fmtJournalR(-Infinity)).toBe('−∞');
  });
});
