import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { openArtharaDb, storeFlowPage } from '../../../src/main/db/arthara';
import { upsertBars } from '../../../src/main/db/bars';
import { storeFlowDay } from '../../../src/main/db/foreign-flow';
import { replaceLiveBars } from '../../../src/main/db/live';
import { openDb, type Db } from '../../../src/main/db/open';
import { enableFlow } from '../../../src/main/flow/settings';
import {
  computeFlowMetrics, countingExact, loadFlowDays, NO_FLOW, screenerFlow, type FlowDays,
} from '../../../src/main/screener/flow-metrics';
import { INDEX_CODE } from '../../../src/shared/data-types';

const dates = Array.from({ length: 25 }, (_, i) => 20261001 + i);       // 25 consecutive "index dates", oldest first
const all = (): FlowDays => ({ dates, ok: new Set(dates) });
const nets = (m: Record<number, number>) => new Map(Object.entries(m).map(([d, v]) => [Number(d), v]));

describe('computeFlowMetrics', () => {
  it('off: every metric is null', () => expect(computeFlowMetrics(null, nets({}))).toEqual(NO_FLOW));
  it('sums the newest 1, 5 and 20 dates, counting a day without a row as zero', () =>
    expect(computeFlowMetrics(all(), nets({ 20261025: 100, 20261024: 50, 20261021: -30, 20261006: 7, 20261005: 999 })))
      .toEqual({ foreignNet1d: 100, foreignNet5d: 120, foreignNet20d: 127, foreignStreak: 2 }));
  it('a window with a missing day is null; a shorter window without it is not', () => {
    const days = { dates, ok: new Set(dates.filter(d => d !== 20261022)) };
    expect(computeFlowMetrics(days, nets({ 20261025: 100 }))).toMatchObject({ foreignNet1d: 100, foreignNet5d: null, foreignNet20d: null });
  });
  it('fewer index dates than a window: null', () =>
    expect(computeFlowMetrics({ dates: dates.slice(-3), ok: new Set(dates) }, nets({}))).toMatchObject({ foreignNet1d: 0, foreignNet5d: null }));
  it('a selling streak is negative and stops at a day of the other sign', () =>
    expect(computeFlowMetrics(all(), nets({ 20261025: -1, 20261024: -5, 20261023: -2, 20261022: 4 })).foreignStreak).toBe(-3));
  it('a streak stops at a zero day and at a missing day', () => {
    expect(computeFlowMetrics(all(), nets({ 20261025: 3, 20261023: 3 })).foreignStreak).toBe(1);
    const days = { dates, ok: new Set(dates.filter(d => d !== 20261024)) };
    expect(computeFlowMetrics(days, nets({ 20261025: 3, 20261024: 3, 20261023: 3 })).foreignStreak).toBe(1);
  });
  it('the streak is 0 on a flat newest day and null when the newest day is missing', () => {
    expect(computeFlowMetrics(all(), nets({ 20261024: 5 })).foreignStreak).toBe(0);
    expect(computeFlowMetrics({ dates, ok: new Set(dates.slice(0, -1)) }, nets({})).foreignStreak).toBeNull();
  });

  const last5 = dates.slice(-5);                                            // 20261021 … 20261025
  const ones = nets(Object.fromEntries(last5.map(d => [d, 1])));
  it('a covered session counts as known without an ok day', () =>
    expect(computeFlowMetrics({ dates: last5, ok: new Set() }, ones, { first: last5[0], through: last5[4] }))
      .toEqual({ foreignNet1d: 1, foreignNet5d: 5, foreignNet20d: null, foreignStreak: 5 }));
  it('a window is blank when a session is neither ok nor covered', () =>
    expect(computeFlowMetrics({ dates: last5, ok: new Set() }, ones, { first: last5[2], through: last5[4] }))
      .toMatchObject({ foreignNet1d: 1, foreignNet5d: null, foreignStreak: 3 }));
  it('ok days and coverage together fill a window', () =>
    expect(computeFlowMetrics(
      { dates: last5, ok: new Set(last5.slice(0, 2)) },
      nets({ 20261021: 1, 20261022: 2, 20261023: 3, 20261024: 4, 20261025: 5 }),
      { first: last5[2], through: last5[4] },
    ).foreignNet5d).toBe(15));
});

describe('from the database', () => {
  let db: Db;
  beforeEach(() => { db = openDb(':memory:'); });
  afterEach(() => { db.close(); });

  const seedIndex = (ds: readonly number[]) =>
    upsertBars(db, ds.map(date => ({ code: INDEX_CODE, date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 0, suspect: false })));
  const five = [20261001, 20261002, 20261005, 20261006, 20261007];
  const row = [{ code: 'BBCA', buy: 1, sell: 0, avgPrice: 1 }];

  it('loadFlowDays is null while the feature is off', () => {
    seedIndex(five);
    expect(loadFlowDays(db, false)).toBeNull();
  });

  it('loadFlowDays is null only when neither source counts', () => {
    seedIndex(five);
    storeFlowDay(db, 20261006, row, '2026-10-06T11:00:00.000Z');                  // stored, but idx.co.id does not count
    expect(loadFlowDays(db, false)).toBeNull();
    const days = loadFlowDays(db, true)!;
    expect(days.dates).toEqual(five);
    expect(days.ok.size).toBe(0);
  });

  it('loadFlowDays ignores a live bar for a later date, and only `ok` days count as downloaded', () => {
    seedIndex(five);
    enableFlow(db);
    storeFlowDay(db, 20261006, row, '2026-10-06T11:00:00.000Z');
    storeFlowDay(db, 20261007, [], '2026-10-07T11:00:00.000Z');                     // an `empty` day
    replaceLiveBars(db, [{ code: INDEX_CODE, date: 20261008, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 0, asOf: 1000 }]);
    const days = loadFlowDays(db, false)!;
    expect(days.dates).toEqual(five);
    expect(days.dates.at(-1)).toBe(20261007);
    expect([...days.ok]).toEqual([20261006]);
  });

  it('screenerFlow: off with nothing downloaded counts every index date as missing', () => {
    seedIndex(five);
    expect(screenerFlow(db, null)).toEqual({ enabled: false, through: null, missing: 5, arthara: false });
  });

  it('screenerFlow: missing is over the newest 20 final dates and through is the newest `ok` day', () => {
    seedIndex(dates);
    enableFlow(db);
    storeFlowDay(db, 20261025, row, '2026-10-25T11:00:00.000Z');
    storeFlowDay(db, 20261024, row, '2026-10-24T11:00:00.000Z');
    storeFlowDay(db, 20261023, [], '2026-10-23T11:00:00.000Z');                     // empty: still missing
    expect(screenerFlow(db, null)).toEqual({ enabled: true, through: 20261025, missing: 18, arthara: false });
  });

  it('screenerFlow: with an empty universe no session is downloaded through Arthara', () => {
    seedIndex(five);
    const ax = openArtharaDb(':memory:');
    storeFlowPage(ax, [], [{ code: 'BBCA', first: five[0], through: five[4] }]);   // BBCA is not a universe stock here
    expect(screenerFlow(db, ax)).toEqual({ enabled: true, through: null, missing: 5, arthara: true });
    writeArtharaSettings(db, { flowMode: 'off' });
    expect(screenerFlow(db, ax)).toEqual({ enabled: false, through: null, missing: 5, arthara: false });
    ax.close();
  });

  it('screenerFlow: Arthara does not count while no stock has flow coverage, so the footnote is the off one', () => {
    seedIndex(five);
    const ax = openArtharaDb(':memory:');                                          // mode open (the default), no key, nothing stored
    expect(screenerFlow(db, ax)).toEqual({ enabled: false, through: null, missing: 5, arthara: false });
    expect(countingExact(db, ax)).toBeNull();
    storeFlowPage(ax, [], [{ code: 'BBCA', first: five[0], through: five[4] }]);
    expect(countingExact(db, ax)).toBe(ax);
    ax.close();
  });
});
