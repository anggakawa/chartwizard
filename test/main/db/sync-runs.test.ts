import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import { callsUsedToday, finishRun, lastRun, markInterruptedRuns, startRun } from '../../../src/main/db/sync-runs';

const ISO = '2026-10-12T11:00:00.000Z';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('startRun and finishRun', () => {
  it('write one sync_runs row', () => {
    const id = startRun(db, ISO);
    expect(lastRun(db)).toEqual({ id, kind: 'sync', started: ISO, finished: null, apiCalls: 0, status: 'running', message: null });
    finishRun(db, id, { kind: 'daily', finishedIso: '2026-10-12T11:05:00.000Z', apiCalls: 301, status: 'ok', message: 'daily: 3 codes updated' });
    expect(lastRun(db)).toEqual({
      id,
      kind: 'daily',
      started: ISO,
      finished: '2026-10-12T11:05:00.000Z',
      apiCalls: 301,
      status: 'ok',
      message: 'daily: 3 codes updated',
    });
    expect(db.prepare('SELECT COUNT(*) FROM sync_runs').pluck().get()).toBe(1);
  });

  it('finishRun touches only the run it is given', () => {
    const first = startRun(db, '2026-10-12T10:00:00.000Z');
    const second = startRun(db, ISO);
    finishRun(db, first, { kind: 'backfill', finishedIso: ISO, apiCalls: 7, status: 'partial', message: 'm' });
    expect(lastRun(db)).toMatchObject({ id: second, status: 'running', finished: null, apiCalls: 0 });
  });
});

describe('lastRun', () => {
  it('is null before any run', () => {
    expect(lastRun(db)).toBeNull();
  });

  it('returns the most recently started row', () => {
    startRun(db, '2026-10-12T10:00:00.000Z');
    const id = startRun(db, ISO);
    expect(lastRun(db)?.id).toBe(id);
  });
});

describe('markInterruptedRuns', () => {
  it('closes rows left running', () => {
    const id = startRun(db, '2026-10-12T10:00:00.000Z');
    expect(markInterruptedRuns(db, ISO)).toBe(1);
    expect(lastRun(db)).toMatchObject({ id, status: 'interrupted', finished: ISO });
  });

  it('leaves finished runs alone and counts only what it closed', () => {
    const done = startRun(db, '2026-10-12T08:00:00.000Z');
    finishRun(db, done, { kind: 'daily', finishedIso: '2026-10-12T08:05:00.000Z', apiCalls: 4, status: 'failed', message: 'boom' });
    startRun(db, '2026-10-12T09:00:00.000Z');
    startRun(db, '2026-10-12T10:00:00.000Z');
    expect(markInterruptedRuns(db, ISO)).toBe(2);
    expect(markInterruptedRuns(db, ISO)).toBe(0);
    const rows = db.prepare('SELECT id, status, finished, message FROM sync_runs ORDER BY id').all();
    expect(rows).toEqual([
      { id: done, status: 'failed', finished: '2026-10-12T08:05:00.000Z', message: 'boom' },
      { id: done + 1, status: 'interrupted', finished: ISO, message: null },
      { id: done + 2, status: 'interrupted', finished: ISO, message: null },
    ]);
  });
});

describe('callsUsedToday', () => {
  const record = (started: string, calls: number): void =>
    finishRun(db, startRun(db, started), { kind: 'daily', finishedIso: started, apiCalls: calls, status: 'ok', message: '' });

  it('sums runs started on the current WIB date', () => {
    record('2026-10-12T16:59:00.000Z', 300);
    record('2026-10-12T17:00:00.000Z', 5);
    record('2026-10-13T09:00:00.000Z', 301);
    expect(callsUsedToday(db, new Date('2026-10-13T10:00:00.000Z'))).toBe(306);
  });

  it('excludes runs started once the next WIB day has begun', () => {
    record('2026-10-13T16:59:59.999Z', 2);
    record('2026-10-13T17:00:00.000Z', 400);
    expect(callsUsedToday(db, new Date('2026-10-13T10:00:00.000Z'))).toBe(2);
  });

  it('uses the WIB date of now, not the UTC date', () => {
    record('2026-10-12T17:30:00.000Z', 9);
    record('2026-10-13T01:00:00.000Z', 1);
    // 2026-10-12T18:00Z is 01:00 WIB on the 13th, while its UTC date is still the 12th.
    expect(callsUsedToday(db, new Date('2026-10-12T18:00:00.000Z'))).toBe(10);
  });

  it('counts runs that are still running', () => {
    startRun(db, '2026-10-13T03:00:00.000Z');
    record('2026-10-13T04:00:00.000Z', 12);
    expect(callsUsedToday(db, new Date('2026-10-13T10:00:00.000Z'))).toBe(12);
  });

  it('is zero without runs today', () => {
    expect(callsUsedToday(db, new Date('2026-10-13T10:00:00.000Z'))).toBe(0);
    record('2026-10-12T05:00:00.000Z', 50);
    expect(callsUsedToday(db, new Date('2026-10-13T10:00:00.000Z'))).toBe(0);
  });
});
