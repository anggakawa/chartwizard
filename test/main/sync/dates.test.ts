import { describe, expect, it } from 'vitest';
import { addDaysYmd, fromYmd, provisionalDate, toYmd, weekdaysBetween, wibDate } from '../../../src/main/sync/dates';

describe('sync dates', () => {
  it('converts between ISO dates and yyyymmdd', () => {
    expect(toYmd('2026-10-12')).toBe(20261012);
    expect(Number.isNaN(toYmd('12/10/2026'))).toBe(true);
    expect(fromYmd(20150101)).toBe('2015-01-01');
  });

  it('rejects anything that is not exactly YYYY-MM-DD', () => {
    for (const bad of ['', '2026-10-12T00:00:00', '2026-1-2', '20261012', ' 2026-10-12']) {
      expect(Number.isNaN(toYmd(bad)), bad).toBe(true);
    }
  });

  it('adds calendar days across month, year and leap boundaries', () => {
    expect(addDaysYmd(20261009, 1)).toBe(20261010);
    expect(addDaysYmd(20261231, 1)).toBe(20270101);
    expect(addDaysYmd(20240228, 1)).toBe(20240229);
  });

  it('adds zero and negative day counts', () => {
    expect(addDaysYmd(20261012, 0)).toBe(20261012);
    expect(addDaysYmd(20270101, -1)).toBe(20261231);
    expect(addDaysYmd(20240301, -1)).toBe(20240229);
  });

  it('weekdaysBetween lists the Monday-to-Friday dates strictly between two dates', () => {
    expect(weekdaysBetween(20261009, 20261012)).toEqual([]); // Friday to Monday
    expect(weekdaysBetween(20261009, 20261014)).toEqual([20261012, 20261013]);
    expect(weekdaysBetween(20261012, 20261013)).toEqual([]);
    expect(weekdaysBetween(20261231, 20270105)).toEqual([20270101, 20270104]); // across a year end and a weekend
    expect(weekdaysBetween(20261013, 20261013)).toEqual([]);
  });

  it('wibDate switches at 17:00 UTC', () => {
    expect(wibDate(new Date('2026-10-12T16:59:59Z'))).toBe(20261012);
    expect(wibDate(new Date('2026-10-12T17:00:00Z'))).toBe(20261013);
  });

  it('provisionalDate is the WIB date until 17:00 WIB, then null', () => {
    expect(provisionalDate(new Date('2026-10-12T09:59:59Z'))).toBe(20261012); // 16:59:59 WIB
    expect(provisionalDate(new Date('2026-10-12T10:00:00Z'))).toBeNull(); // 17:00 WIB
    expect(provisionalDate(new Date('2026-10-12T17:30:00Z'))).toBe(20261013); // 00:30 WIB the next day
  });
});
