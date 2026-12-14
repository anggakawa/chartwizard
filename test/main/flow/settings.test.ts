import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { flowRange, storeFlowDay } from '../../../src/main/db/foreign-flow';
import { openDb, type Db } from '../../../src/main/db/open';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { disableFlow, enableFlow, ensureFlowStart, flowView, isFlowOn, recordFlowAttempt } from '../../../src/main/flow/settings';
import { KEYS } from '../../../src/main/settings-keys';
import { FLOW_NOTICE_VERSION } from '../../../src/shared/data-notice';
import { INDEX_CODE } from '../../../src/shared/data-types';

const ISO = '2026-10-16T11:00:00.000Z';
const rows = [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }];
const dateOf = (i: number): number => 20260101 + i;        // distinct, ascending; not real calendar dates

let db: Db;
beforeEach(() => { db = openDb(':memory:'); });
afterEach(() => { db.close(); });

/** Final index bars for `count` dates starting at `dateOf(from)`; returns every date seeded. */
function seedIndex(count: number, from = 0): number[] {
  const dates = Array.from({ length: count }, (_, i) => dateOf(from + i));
  upsertBars(db, dates.map(date => ({ code: INDEX_CODE, date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 0, suspect: false })));
  return dates;
}

describe('foreign flow settings', () => {
  it('is off by default', () => expect(isFlowOn(db)).toBe(false));

  it('enabling agrees to the notice, turns on, and starts at the 60th-newest index date', () => {
    const dates = seedIndex(70);
    enableFlow(db);
    expect(isFlowOn(db)).toBe(true);
    expect(getSetting(db, KEYS.flowNotice)).toBe(FLOW_NOTICE_VERSION);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(dates[10]);
  });

  it('with fewer than 60 index dates the start is the oldest', () => {
    const dates = seedIndex(7);
    enableFlow(db);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(dates[0]);
  });

  it('with no index date the start is left unset, and ensureFlowStart sets it later', () => {
    enableFlow(db);
    expect(getSetting(db, KEYS.flowStart)).toBeNull();
    expect(ensureFlowStart(db)).toBeNull();
    const dates = seedIndex(3);
    expect(ensureFlowStart(db)).toBe(dates[0]);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(dates[0]);
  });

  it('ensureFlowStart keeps a stored start date', () => {
    seedIndex(70);
    setSetting(db, KEYS.flowStart, '20250101');
    expect(ensureFlowStart(db)).toBe(20250101);
  });

  it('enabling again resets an older start date', () => {
    const first = seedIndex(7);
    enableFlow(db);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(first[0]);
    const all = [...first, ...seedIndex(30, 7)];
    enableFlow(db);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(all[0]);
    seedIndex(40, 37);
    enableFlow(db);
    expect(Number(getSetting(db, KEYS.flowStart))).toBe(dateOf(77 - 60));
  });

  it('disabling keeps the stored days', () => {
    const dates = seedIndex(3);
    enableFlow(db); storeFlowDay(db, dates[0], rows, ISO); disableFlow(db);
    expect(isFlowOn(db)).toBe(false);
    expect(flowRange(db, 'BBCA', 0)).toHaveLength(1);
    expect(getSetting(db, KEYS.flowNotice)).toBe(FLOW_NOTICE_VERSION);
    expect(getSetting(db, KEYS.flowStart)).toBe(String(dates[0]));
  });

  it('an outdated notice version reads as off', () => {
    enableFlow(db);
    setSetting(db, KEYS.flowNotice, '0');
    expect(isFlowOn(db)).toBe(false);
  });

  it('the view counts wanted and stored days', () => {
    const dates = seedIndex(7);
    enableFlow(db);
    storeFlowDay(db, dates[5], rows, ISO);
    storeFlowDay(db, dates[6], rows, ISO);
    storeFlowDay(db, dates[1], [], ISO);
    expect(flowView(db)).toEqual({ enabled: true, stored: 3, wanted: 7, through: dates[6], lastAttempt: null });
  });

  it('the view with no start date has nothing wanted', () => {
    expect(flowView(db)).toEqual({ enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null });
  });

  it('the view carries the last attempt', () => {
    const attempt = { at: 1_790_000_000, outcome: 'refused' as const, stored: 2, message: 'refused by idx.co.id' };
    recordFlowAttempt(db, attempt);
    expect(flowView(db).lastAttempt).toEqual(attempt);
  });
});
