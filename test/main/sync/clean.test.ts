import { describe, expect, it } from 'vitest';
import type { RawBar } from '../../../src/shared/data-types';
import { cleanIndexRows, cleanStockRows, markSuspect, normalizeRows, prepareRows } from '../../../src/main/sync/clean';

const bar = (date: number, close: number, o: Partial<RawBar> = {}): RawBar => ({
  code: 'X',
  date,
  open: close,
  high: close + 10,
  low: close - 10,
  close,
  adjClose: close,
  volume: 100,
  ...o,
});
const flat = (date: number, close: number): RawBar => bar(date, close, { high: close, low: close, volume: 0 });

describe('normalizeRows', () => {
  it('sorts ascending, keeps the last of a duplicated date and drops non-positive closes', () => {
    const out = normalizeRows([bar(20261006, 110), bar(20261002, 100), bar(20261001, 0), bar(20261006, 120), bar(20261003, -5)]);
    expect(out.map((r) => [r.date, r.close])).toEqual([[20261002, 100], [20261006, 120]]);
  });

  it('does not mutate its input', () => {
    const rows = [bar(20261006, 110), bar(20261002, 100)];
    normalizeRows(rows);
    expect(rows.map((r) => r.date)).toEqual([20261006, 20261002]);
  });
});

describe('cleanStockRows', () => {
  it('drops zero-volume and non-positive closes, sorts, and keeps the last duplicate', () => {
    const out = cleanStockRows([
      bar(20261005, 100, { volume: 0 }),
      bar(20261006, 110),
      bar(20261002, 100),
      bar(20261001, 0),
      bar(20261006, 120),
    ]);
    expect(out.map((r) => [r.date, r.close])).toEqual([[20261002, 100], [20261006, 120]]);
  });

  it('keeps a flat bar that traded: the holiday-copy rule is for the index only', () => {
    const traded = bar(20261002, 100, { high: 100, low: 100, volume: 5 });
    expect(cleanStockRows([bar(20261001, 100), traded])).toHaveLength(2);
  });
});

describe('cleanIndexRows', () => {
  it('drops only flat holiday copies, never zero-volume rows', () => {
    const out = cleanIndexRows([bar(20261001, 7010, { volume: 0 }), flat(20261002, 7010), flat(20261005, 7020), flat(20261006, 7020)], 7000);
    expect(out.map((r) => r.date)).toEqual([20261001, 20261005]);
    expect(cleanIndexRows([flat(20261007, 7010)], 7010)).toEqual([]);
  });

  it('keeps a flat first row when there is no previous close, and one that differs from it', () => {
    expect(cleanIndexRows([flat(20261001, 7010)], null)).toHaveLength(1);
    expect(cleanIndexRows([flat(20261001, 7011)], 7010)).toHaveLength(1);
  });

  it('compares with the previous kept close, so a dropped row does not move it', () => {
    // 7010 kept, the non-positive close is dropped, and the flat copy of 7010 is still a copy of the last kept close.
    const out = cleanIndexRows([bar(20261001, 7010), bar(20261002, 0, { high: 0, low: 0 }), flat(20261005, 7010)], null);
    expect(out.map((r) => r.date)).toEqual([20261001]);
  });

  it('drops non-positive closes, sorts and keeps the last duplicate like the stock rules', () => {
    const out = cleanIndexRows([bar(20261006, 7030, { volume: 0 }), bar(20261002, 0, { volume: 0 }), bar(20261001, 7010, { volume: 0 }), bar(20261006, 7040, { volume: 0 })], null);
    expect(out.map((r) => [r.date, r.close])).toEqual([[20261001, 7010], [20261006, 7040]]);
  });
});

describe('markSuspect', () => {
  it('flags high < low and adjusted moves beyond 50% without a corp action', () => {
    const rows = [bar(1, 100), bar(2, 100, { high: 90, low: 95 }), bar(3, 151), bar(4, 75.5), bar(5, 400)];
    expect(markSuspect(rows, null, new Set([5])).map((r) => r.suspect)).toEqual([false, true, true, false, false]);
    expect(markSuspect([bar(6, 151)], 100, new Set()).map((r) => r.suspect)).toEqual([true]);
  });

  it('keeps every row unchanged apart from the suspect flag', () => {
    const rows = [bar(1, 100), bar(2, 300)];
    expect(markSuspect(rows, null, new Set())).toEqual([{ ...rows[0], suspect: false }, { ...rows[1], suspect: true }]);
  });

  it('judges the move on adjClose, not on close', () => {
    // A split day: the raw close halves twice over but the adjusted series is smooth.
    const split = [bar(1, 1000, { adjClose: 100 }), bar(2, 250, { adjClose: 101 })];
    expect(markSuspect(split, null, new Set()).map((r) => r.suspect)).toEqual([false, false]);
    // The raw close is flat while the adjusted close jumps.
    const jump = [bar(1, 100, { adjClose: 100 }), bar(2, 100, { adjClose: 200 })];
    expect(markSuspect(jump, null, new Set()).map((r) => r.suspect)).toEqual([false, true]);
  });

  it('compares each row with the previous row even when that row was suspect', () => {
    expect(markSuspect([bar(1, 100), bar(2, 151), bar(3, 152)], null, new Set()).map((r) => r.suspect)).toEqual([false, true, false]);
  });

  it('measures the first row against prevAdjClose and applies the 50% bound symmetrically', () => {
    expect(markSuspect([bar(1, 150)], 100, new Set()).map((r) => r.suspect)).toEqual([false]);
    expect(markSuspect([bar(1, 49)], 100, new Set()).map((r) => r.suspect)).toEqual([true]);
  });

  it('never flags a move from a missing or non-positive previous adjClose', () => {
    expect(markSuspect([bar(1, 500)], null, new Set()).map((r) => r.suspect)).toEqual([false]);
    expect(markSuspect([bar(1, 500)], 0, new Set()).map((r) => r.suspect)).toEqual([false]);
    expect(markSuspect([bar(1, 100, { adjClose: 0 }), bar(2, 100)], null, new Set()).map((r) => r.suspect)).toEqual([false, false]);
  });

  it('flags high < low even on a corp action date', () => {
    expect(markSuspect([bar(1, 100, { high: 90, low: 95 })], null, new Set([1])).map((r) => r.suspect)).toEqual([true]);
  });
});

describe('prepareRows', () => {
  const BEFORE_CLOSE = new Date('2026-10-12T09:00:00Z'); // 16:00 WIB on 2026-10-12
  const AFTER_CLOSE = new Date('2026-10-12T10:00:00Z'); // 17:00 WIB
  const opts = { prevAdjClose: null, actionDates: new Set<number>() };

  it('cleans, drops the provisional day and marks suspect rows, in that order', () => {
    const rows = [bar(20261012, 101), bar(20261009, 300, { volume: 0 }), bar(20261008, 101), bar(20261007, 100)];
    const out = prepareRows(rows, 'stock', { ...opts, now: BEFORE_CLOSE });
    // The zero-volume 300 and today's provisional bar are gone, so they cannot make 101 look like a jump.
    expect(out.map((r) => [r.date, r.suspect])).toEqual([[20261007, false], [20261008, false]]);
  });

  it('keeps today once the session has closed', () => {
    const out = prepareRows([bar(20261012, 101), bar(20261009, 100)], 'stock', { ...opts, now: AFTER_CLOSE });
    expect(out.map((r) => r.date)).toEqual([20261009, 20261012]);
  });

  it('applies the index rules to the index', () => {
    const rows = [bar(20261008, 7010, { volume: 0 }), flat(20261009, 7010)];
    const out = prepareRows(rows, 'index', { ...opts, now: AFTER_CLOSE, prevClose: 7000 });
    expect(out.map((r) => r.date)).toEqual([20261008]);
    // The same zero-volume rows are all dropped for a stock.
    expect(prepareRows(rows, 'stock', { ...opts, now: AFTER_CLOSE })).toEqual([]);
  });

  it('takes the provisional-date rule as an option, defaulting to the WIB one', () => {
    const rows = [bar(20261012, 101), bar(20261009, 100)];
    expect(prepareRows(rows, 'stock', { ...opts, now: AFTER_CLOSE, provisional: () => 20261012 }).map((r) => r.date)).toEqual([20261009]);
    expect(prepareRows(rows, 'stock', { ...opts, now: BEFORE_CLOSE, provisional: () => null }).map((r) => r.date)).toEqual([20261009, 20261012]);
    expect(prepareRows(rows, 'stock', { ...opts, now: BEFORE_CLOSE }).map((r) => r.date)).toEqual([20261009]);
  });

  it('passes prevAdjClose and the corp action dates to the suspect rule', () => {
    const rows = [bar(20261008, 300)];
    expect(prepareRows(rows, 'stock', { now: AFTER_CLOSE, prevAdjClose: 100, actionDates: new Set() })[0]?.suspect).toBe(true);
    expect(prepareRows(rows, 'stock', { now: AFTER_CLOSE, prevAdjClose: 100, actionDates: new Set([20261008]) })[0]?.suspect).toBe(false);
  });
});
