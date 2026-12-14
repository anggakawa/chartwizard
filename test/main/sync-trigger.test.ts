import { expect, it } from 'vitest';
import { AUTO_SYNC_CHECK_MS, AUTO_SYNC_RETRY_MS, DEFAULT_AUTO_SYNC_TIME, parseHhMm, shouldAutoSync, wibClock, type AutoSyncInput } from '../../src/main/sync-trigger';

const BASE: AutoSyncInput = { now: new Date('2026-10-12T10:00:00Z') /* Mon 17:00 WIB */, autoTime: '17:00', latestDate: 20261009,
  lastAutoAt: null, lastRunStatus: 'ok', hasToken: true, syncing: false };

it('exposes the schedule constants', () => {
  expect(DEFAULT_AUTO_SYNC_TIME).toBe('17:00');
  expect(AUTO_SYNC_CHECK_MS).toBe(600_000);
  expect(AUTO_SYNC_RETRY_MS).toBe(3_600_000);
});
it('parseHhMm accepts 24-hour HH:MM only', () => {
  expect(parseHhMm('17:00')).toBe(1020); expect(parseHhMm('09:05')).toBe(545);
  expect(parseHhMm('24:00')).toBeNull(); expect(parseHhMm('7:00')).toBeNull(); expect(parseHhMm('soon')).toBeNull();
});
it('wibClock reads the Jakarta wall clock from UTC', () => {
  expect(wibClock(new Date('2026-10-12T10:00:00Z'))).toEqual({ date: 20261012, weekday: 1, minutes: 1020 });
  expect(wibClock(new Date('2026-10-16T17:30:00Z'))).toEqual({ date: 20261017, weekday: 6, minutes: 30 });
});
it('fires on a weekday at or after the auto-sync time when that WIB date is not stored', () => {
  expect(shouldAutoSync(BASE)).toBe(true);
  expect(shouldAutoSync({ ...BASE, latestDate: null, lastRunStatus: null })).toBe(true);
  expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-12T09:59:59Z') })).toBe(false);
  expect(shouldAutoSync({ ...BASE, latestDate: 20261012 })).toBe(false);
});
it('uses WIB regardless of the machine time zone', () => {
  expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-16T17:30:00Z') })).toBe(false);   // Friday in UTC, Saturday 00:30 WIB
  expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-17T11:00:00Z') })).toBe(false);   // Saturday 18:00 WIB
});
it('gives the same answers whatever the process time zone is', () => {
  const saved = process.env.TZ;
  try {
    for (const tz of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      process.env.TZ = tz;
      expect(wibClock(new Date('2026-10-12T10:00:00Z')), tz).toEqual({ date: 20261012, weekday: 1, minutes: 1020 });
      expect(wibClock(new Date('2026-10-16T17:30:00Z')), tz).toEqual({ date: 20261017, weekday: 6, minutes: 30 });
      expect(shouldAutoSync(BASE), tz).toBe(true);
      expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-17T11:00:00Z') }), tz).toBe(false);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});
it('runs on a Friday and never on a Sunday', () => {
  expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-16T10:00:00Z') })).toBe(true);    // Friday 17:00 WIB
  expect(shouldAutoSync({ ...BASE, now: new Date('2026-10-18T10:00:00Z') })).toBe(false);   // Sunday 17:00 WIB
});
it('an auto-sync time before the close waits for 17:00 WIB', () => {
  expect(shouldAutoSync({ ...BASE, autoTime: '16:00', now: new Date('2026-10-12T09:30:00Z') })).toBe(false);   // 16:30 WIB
  expect(shouldAutoSync({ ...BASE, autoTime: '09:00' })).toBe(true);                                           // 17:00 WIB
});
it('retries at most once an hour while the date is still missing (a holiday, or EODHD publishing late)', () => {
  expect(shouldAutoSync({ ...BASE, lastAutoAt: new Date('2026-10-12T09:01:00Z') })).toBe(false);   // 59 min ago
  expect(shouldAutoSync({ ...BASE, lastAutoAt: new Date('2026-10-12T09:00:00Z') })).toBe(true);    // 60 min ago
});
it('never runs without a token, during a sync, or after a 401/403 until a manual sync', () => {
  expect(shouldAutoSync({ ...BASE, hasToken: false })).toBe(false);
  expect(shouldAutoSync({ ...BASE, syncing: true })).toBe(false);
  expect(shouldAutoSync({ ...BASE, lastRunStatus: 'auth_error' })).toBe(false);
  expect(shouldAutoSync({ ...BASE, lastRunStatus: 'network_error' })).toBe(true);
});
it('honours a custom time and falls back to 17:00 for a missing or invalid one', () => {
  expect(shouldAutoSync({ ...BASE, autoTime: '18:30' })).toBe(false);
  expect(shouldAutoSync({ ...BASE, autoTime: '18:30', now: new Date('2026-10-12T11:30:00Z') })).toBe(true);   // 18:30 WIB
  expect(shouldAutoSync({ ...BASE, autoTime: 'soon' })).toBe(true);
  expect(shouldAutoSync({ ...BASE, autoTime: null })).toBe(true);
});
