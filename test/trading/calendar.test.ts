import { describe, expect, it } from 'vitest';
import {
  addIdxTradingDays,
  idxDateOfEpochMs,
  idxHolidaySource,
  idxSessionAtEpochMs,
  idxSettlementDate,
  isIdxContinuousSession,
  isIdxTradingDay,
  nextIdxTradingDay,
  sessionAt,
} from '../../src/shared/trading/calendar';
import { IDX_HOLIDAYS_2025, IDX_HOLIDAYS_2026, IDX_HOLIDAYS_META } from '../../src/shared/trading/rules/idx';

// August 2026: Mon 10, Tue 11, Thu 13, Fri 14, Sat 15, Sun 16, Mon 17 (Independence Day holiday),
// Tue 18, Wed 19, Thu 20.
const MON = 20260810;
const TUE = 20260811;
const THU = 20260813;
const FRI = 20260814;
const SAT = 20260815;
const SUN = 20260816;
const HOLIDAY_MON = 20260817;
const NEXT_TUE = 20260818;
const NEXT_WED = 20260819;
const NEXT_THU = 20260820;

function dateKeyOfUtcMs(ms: number): number {
  const dt = new Date(ms);
  return dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate();
}

function countTradingDays(year: number): number {
  let count = 0;
  for (let ms = Date.UTC(year, 0, 1); ms <= Date.UTC(year, 11, 31); ms += 86_400_000) {
    if (isIdxTradingDay(dateKeyOfUtcMs(ms))) count += 1;
  }
  return count;
}

function weekdayOf(date: number): number {
  return new Date(Date.UTC(Math.floor(date / 10000), Math.floor((date % 10000) / 100) - 1, date % 100)).getUTCDay();
}

/** UTC epoch milliseconds for a WIB (UTC+7) wall-clock time on a yyyymmdd date. */
function wibEpoch(date: number, hour: number, minute: number, second = 0): number {
  const y = Math.floor(date / 10000);
  const m = Math.floor((date % 10000) / 100);
  const d = date % 100;
  return Date.UTC(y, m - 1, d, hour - 7, minute, second);
}

describe('holiday data', () => {
  const all = [...IDX_HOLIDAYS_2025, ...IDX_HOLIDAYS_2026];

  it('covers 2025 and 2026 only (no invented 2027 dates)', () => {
    expect(IDX_HOLIDAYS_2025).toHaveLength(24);
    expect(IDX_HOLIDAYS_2026).toHaveLength(22);
    expect(IDX_HOLIDAYS_2025.every((d) => d >= 20250101 && d <= 20251231)).toBe(true);
    expect(IDX_HOLIDAYS_2026.every((d) => d >= 20260101 && d <= 20261231)).toBe(true);
    expect(all.some((d) => d >= 20270101)).toBe(false);
  });

  it('lists strictly ascending, unique weekday closures', () => {
    expect(new Set(all).size).toBe(all.length);
    const combined = [...all].sort((a, b) => a - b);
    expect(all).toEqual(combined);
    for (const date of all) {
      const day = weekdayOf(date);
      expect(day, `${date} should be a weekday`).toBeGreaterThanOrEqual(1);
      expect(day, `${date} should be a weekday`).toBeLessThanOrEqual(5);
      expect(isIdxTradingDay(date)).toBe(false);
    }
  });

  it('includes the key verified 2026 closures', () => {
    expect(IDX_HOLIDAYS_2026).toContain(20260101); // New Year's Day (Thu)
    expect(IDX_HOLIDAYS_2026).toContain(20260817); // Independence Day (Mon)
    expect(IDX_HOLIDAYS_2026).toContain(20260825); // Maulid Nabi (Tue)
    expect(IDX_HOLIDAYS_2026).toContain(20261225); // Christmas (Fri)
    expect(IDX_HOLIDAYS_2025).toContain(20250101);
    expect(IDX_HOLIDAYS_2025).toContain(20251225);
    expect(IDX_HOLIDAYS_2025).toContain(20251231);
    expect(IDX_HOLIDAYS_META.verifiedAt).toBe('2026-12-17');
  });

  it('matches the official IDX trading-day counts (239 in 2026)', () => {
    expect(countTradingDays(2026)).toBe(239);
    expect(countTradingDays(2025)).toBe(237);
  });
});

describe('isIdxTradingDay', () => {
  it('is true on ordinary weekdays', () => {
    expect(isIdxTradingDay(MON)).toBe(true);
    expect(isIdxTradingDay(TUE)).toBe(true);
    expect(isIdxTradingDay(THU)).toBe(true);
    expect(isIdxTradingDay(FRI)).toBe(true);
    expect(isIdxTradingDay(NEXT_TUE)).toBe(true);
    expect(isIdxTradingDay(20260102)).toBe(true); // Friday after New Year
    expect(isIdxTradingDay(20261230)).toBe(true); // Wednesday before year-end holiday
  });

  it('is false on weekends', () => {
    expect(isIdxTradingDay(SAT)).toBe(false);
    expect(isIdxTradingDay(SUN)).toBe(false);
  });

  it('is false on IDX holidays', () => {
    expect(isIdxTradingDay(20260101)).toBe(false); // New Year 2026 (Thu)
    expect(isIdxTradingDay(HOLIDAY_MON)).toBe(false); // Independence Day 2026 (Mon)
    expect(isIdxTradingDay(20261225)).toBe(false); // Christmas 2026 (Fri)
    expect(isIdxTradingDay(20251231)).toBe(false); // Year-end 2025 (Wed)
    expect(isIdxTradingDay(20260616)).toBe(false); // Islamic New Year 2026 (Tue)
  });

  it('rejects invalid date keys instead of silently producing NaN', () => {
    expect(() => isIdxTradingDay(20260230)).toThrow(RangeError);
    expect(() => isIdxTradingDay(20261301)).toThrow(RangeError);
    expect(() => isIdxTradingDay(2026081)).toThrow(RangeError);
    expect(() => isIdxTradingDay(Number.NaN)).toThrow(RangeError);
  });
});

describe('nextIdxTradingDay / addIdxTradingDays', () => {
  it('skips weekends and the 2026-08-17 holiday', () => {
    expect(nextIdxTradingDay(FRI)).toBe(NEXT_TUE); // Fri -> Mon holiday -> Tue
    expect(nextIdxTradingDay(HOLIDAY_MON)).toBe(NEXT_TUE);
    expect(nextIdxTradingDay(THU)).toBe(FRI);
    expect(nextIdxTradingDay(SAT)).toBe(NEXT_TUE); // weekend start
    expect(nextIdxTradingDay(SUN)).toBe(NEXT_TUE);
    expect(nextIdxTradingDay(20260101)).toBe(20260102); // New Year 2026 -> Fri 2 Jan
  });

  it('advances n trading days, defaulting to 1', () => {
    expect(nextIdxTradingDay(FRI, 2)).toBe(NEXT_WED);
    expect(nextIdxTradingDay(FRI, 3)).toBe(NEXT_THU);
    expect(nextIdxTradingDay(FRI, 1)).toBe(NEXT_TUE);
    expect(addIdxTradingDays(FRI, 2)).toBe(NEXT_WED);
    expect(addIdxTradingDays(20260101, 1)).toBe(20260102);
  });

  it('n = 0 returns the first trading day on or after the date', () => {
    expect(nextIdxTradingDay(MON, 0)).toBe(MON);
    expect(nextIdxTradingDay(FRI, 0)).toBe(FRI);
    expect(nextIdxTradingDay(SAT, 0)).toBe(NEXT_TUE);
    expect(nextIdxTradingDay(HOLIDAY_MON, 0)).toBe(NEXT_TUE);
    expect(addIdxTradingDays(SAT, 0)).toBe(NEXT_TUE);
    expect(addIdxTradingDays(HOLIDAY_MON, 0)).toBe(NEXT_TUE);
  });

  it('steps backwards symmetrically for negative n', () => {
    expect(addIdxTradingDays(NEXT_TUE, -1)).toBe(FRI);
    expect(addIdxTradingDays(NEXT_WED, -2)).toBe(FRI);
    expect(addIdxTradingDays(MON, -1)).toBe(20260807); // previous Friday (7 Aug 2026)
  });
});

describe('idxSettlementDate (T+2)', () => {
  it('trade Friday 2026-08-14 settles Wednesday 2026-08-19 across the weekend and Independence Day', () => {
    expect(idxSettlementDate(FRI)).toBe(NEXT_WED);
    // Explicit step check: Tue 18 is T+1 (Mon 17 is a holiday), Wed 19 is T+2.
    expect(nextIdxTradingDay(FRI, 1)).toBe(NEXT_TUE);
    expect(nextIdxTradingDay(FRI, 2)).toBe(NEXT_WED);
  });

  it('trade Thursday 2026-08-13 settles Tuesday 2026-08-18', () => {
    expect(idxSettlementDate(THU)).toBe(NEXT_TUE);
  });

  it('supports custom settlement horizons in trading days', () => {
    expect(idxSettlementDate(FRI, 0)).toBe(FRI);
    expect(idxSettlementDate(FRI, 1)).toBe(NEXT_TUE);
    expect(idxSettlementDate(FRI, 3)).toBe(NEXT_THU);
  });

  it('counts from the next trading day when the trade date is a holiday', () => {
    expect(idxSettlementDate(20260101, 1)).toBe(20260102);
    expect(idxSettlementDate(20260101)).toBe(20260105); // Fri 2 Jan +1, Mon 5 Jan +2
  });
});

describe('sessionAt - Monday to Thursday timetable', () => {
  it.each<[number, string]>([
    [0, 'closed'],
    [524, 'closed'], // 08:44
    [525, 'pre-open'], // 08:45
    [539, 'pre-open'], // 08:59
    [540, 'session-1'], // 09:00
    [719, 'session-1'], // 11:59
    [720, 'closed'], // 12:00 lunch break
    [809, 'closed'], // 13:29
    [810, 'session-2'], // 13:30
    [949, 'session-2'], // 15:49
    [950, 'pre-closing'], // 15:50
    [961, 'pre-closing'], // 16:01
    [962, 'post-trading'], // 16:02
    [974, 'post-trading'], // 16:14
    [975, 'closed'], // 16:15
    [1439, 'closed'], // 23:59
  ])('Monday minute %i is %s', (minute, expected) => {
    expect(sessionAt(MON, minute)).toBe(expected);
  });

  it('uses the Monday-Thursday timetable on Tuesday and Thursday', () => {
    expect(sessionAt(TUE, 540)).toBe('session-1');
    expect(sessionAt(TUE, 810)).toBe('session-2');
    expect(sessionAt(THU, 690)).toBe('session-1'); // 11:30 still session-1 on Thu
    expect(sessionAt(THU, 720)).toBe('closed');
    expect(sessionAt(THU, 840)).toBe('session-2');
  });
});

describe('sessionAt - Friday timetable', () => {
  it.each<[number, string]>([
    [524, 'closed'],
    [525, 'pre-open'], // 08:45
    [539, 'pre-open'], // 08:59
    [540, 'session-1'], // 09:00
    [689, 'session-1'], // 11:29
    [690, 'closed'], // 11:30 Friday break
    [839, 'closed'], // 13:59
    [840, 'session-2'], // 14:00
    [949, 'session-2'], // 15:49
    [950, 'pre-closing'], // 15:50
    [961, 'pre-closing'], // 16:01
    [962, 'post-trading'], // 16:02
    [974, 'post-trading'], // 16:14
    [975, 'closed'], // 16:15
  ])('Friday minute %i is %s', (minute, expected) => {
    expect(sessionAt(FRI, minute)).toBe(expected);
  });
});

describe('sessionAt - non-trading days and bad minutes', () => {
  it('is always closed on weekends and IDX holidays', () => {
    for (const minute of [539, 540, 600, 810, 900, 960, 970]) {
      expect(sessionAt(SAT, minute)).toBe('closed');
      expect(sessionAt(SUN, minute)).toBe('closed');
      expect(sessionAt(HOLIDAY_MON, minute)).toBe('closed');
      expect(sessionAt(20260101, minute)).toBe('closed');
      expect(sessionAt(20261225, minute)).toBe('closed');
    }
  });

  it('is closed outside 0..1439', () => {
    expect(sessionAt(MON, -1)).toBe('closed');
    expect(sessionAt(MON, 1440)).toBe('closed');
    expect(sessionAt(MON, 2000)).toBe('closed');
    expect(sessionAt(MON, Number.NaN)).toBe('closed');
  });
});

describe('isIdxContinuousSession', () => {
  it('is true only during session-1 and session-2', () => {
    expect(isIdxContinuousSession(MON, 539)).toBe(false); // pre-open
    expect(isIdxContinuousSession(MON, 540)).toBe(true); // session-1 open
    expect(isIdxContinuousSession(MON, 719)).toBe(true);
    expect(isIdxContinuousSession(MON, 720)).toBe(false); // lunch
    expect(isIdxContinuousSession(MON, 810)).toBe(true); // session-2 open
    expect(isIdxContinuousSession(MON, 949)).toBe(true);
    expect(isIdxContinuousSession(MON, 950)).toBe(false); // pre-closing
    expect(isIdxContinuousSession(MON, 962)).toBe(false); // post-trading
  });

  it('follows the Friday timetable', () => {
    expect(isIdxContinuousSession(FRI, 540)).toBe(true);
    expect(isIdxContinuousSession(FRI, 689)).toBe(true);
    expect(isIdxContinuousSession(FRI, 690)).toBe(false);
    expect(isIdxContinuousSession(FRI, 839)).toBe(false);
    expect(isIdxContinuousSession(FRI, 840)).toBe(true);
    expect(isIdxContinuousSession(FRI, 949)).toBe(true);
    expect(isIdxContinuousSession(FRI, 950)).toBe(false);
  });

  it('is false on weekends and holidays', () => {
    expect(isIdxContinuousSession(SAT, 600)).toBe(false);
    expect(isIdxContinuousSession(SUN, 600)).toBe(false);
    expect(isIdxContinuousSession(HOLIDAY_MON, 540)).toBe(false);
    expect(isIdxContinuousSession(HOLIDAY_MON, 810)).toBe(false);
  });
});

describe('WIB epoch conversion', () => {
  it('maps epoch milliseconds to the WIB calendar date', () => {
    expect(idxDateOfEpochMs(Date.UTC(2026, 7, 10, 2, 0, 0))).toBe(20260810); // 09:00 WIB Mon
    expect(idxDateOfEpochMs(Date.UTC(2026, 7, 13, 17, 30, 0))).toBe(20260814); // 00:30 WIB Fri
    expect(idxDateOfEpochMs(Date.UTC(2026, 7, 14, 16, 59, 59))).toBe(20260814); // 23:59:59 WIB Fri
    expect(idxDateOfEpochMs(Date.UTC(2026, 7, 14, 17, 0, 0))).toBe(20260815); // 00:00 WIB Sat
    expect(idxDateOfEpochMs(wibEpoch(20260101, 0, 0))).toBe(20260101);
    expect(idxDateOfEpochMs(wibEpoch(20261231, 23, 59))).toBe(20261231);
  });

  it('returns date, WIB minute of day and session', () => {
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 10, 2, 0, 0))).toEqual({
      date: 20260810,
      minuteOfDay: 540,
      session: 'session-1',
    });
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 10, 1, 59, 0))).toEqual({
      date: 20260810,
      minuteOfDay: 539,
      session: 'pre-open',
    });
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 14, 7, 0, 0))).toEqual({
      date: 20260814,
      minuteOfDay: 840,
      session: 'session-2',
    });
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 14, 9, 0, 0))).toEqual({
      date: 20260814,
      minuteOfDay: 960,
      session: 'pre-closing',
    });
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 13, 17, 30, 0))).toEqual({
      date: 20260814,
      minuteOfDay: 30,
      session: 'closed',
    });
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 14, 17, 0, 0))).toEqual({
      date: 20260815,
      minuteOfDay: 0,
      session: 'closed',
    });
    // Monday 2026-08-17 10:00 WIB is Independence Day -> closed despite being a weekday morning.
    expect(idxSessionAtEpochMs(Date.UTC(2026, 7, 17, 3, 0, 0))).toEqual({
      date: 20260817,
      minuteOfDay: 600,
      session: 'closed',
    });
    // Market close boundary: Fri 16:15 WIB is closed, 16:14 WIB is post-trading.
    expect(idxSessionAtEpochMs(wibEpoch(FRI, 16, 14)).session).toBe('post-trading');
    expect(idxSessionAtEpochMs(wibEpoch(FRI, 16, 15)).session).toBe('closed');
  });
});

describe('idxHolidaySource', () => {
  it('exposes the holiday data source metadata', () => {
    expect(idxHolidaySource()).toBe(IDX_HOLIDAYS_META.source);
    expect(idxHolidaySource()).toMatch(/^https:\/\//);
  });
});
