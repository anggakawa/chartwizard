import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../../../src/main/db/open';
import { openArtharaDb, storeFlowPage } from '../../../src/main/db/arthara';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { storeFlowDay } from '../../../src/main/db/foreign-flow';
import { chartFlow } from '../../../src/main/flow/chart';
import { disableFlow, enableFlow } from '../../../src/main/flow/settings';
import type { Bar } from '../../../src/shared/types';

const ISO = '2026-10-16T11:00:00.000Z';
const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  enableFlow(db);
  // Downloaded days: 10-05 (Mon), 10-06, 10-08. BBCA has rows on 10-05 and 10-08 only.
  storeFlowDay(db, 20261005, [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }], ISO);
  storeFlowDay(db, 20261006, [{ code: 'TLKM', buy: 1, sell: 1, avgPrice: 100 }], ISO);
  storeFlowDay(db, 20261008, [{ code: 'BBCA', buy: 0, sell: 2, avgPrice: 1000 }], ISO);
});
afterEach(() => { db.close(); });

const D = [bar(20261002), bar(20261005), bar(20261006), bar(20261007), bar(20261008), bar(20261012)];

describe('chartFlow', () => {
  it('daily: a point per downloaded day, zero where the stock has no row, none where the day is missing', () =>
    expect(chartFlow(db, null, 'BBCA', 'D', D)).toEqual({ state: 'ok', points: [
      { t: 20261005, net: 30000, est: true }, { t: 20261006, net: 0, est: true }, { t: 20261008, net: -2000, est: true }] }));
  it('weekly: sums the downloaded days of each bar and skips a week with none', () =>
    expect(chartFlow(db, null, 'BBCA', 'W', [bar(20260928), bar(20261005), bar(20261012)])).toEqual({ state: 'ok', points: [{ t: 20261005, net: 28000, est: true }] }));
  it('weekly: a bar that starts mid-week still gets its week', () =>
    expect(chartFlow(db, null, 'BBCA', 'W', [bar(20261006)])).toEqual({ state: 'ok', points: [{ t: 20261006, net: -2000, est: true }] }));
  it.each([['AAPL.US', 'D', 'notIdx'], ['JKSE.INDX', 'D', 'notIdx'], ['BBCA', '15m', 'intraday'], ['AAPL.US', '15m', 'notIdx']] as const)(
    '%s on %s is %s', (code, tf, state) => expect(chartFlow(db, null, code, tf, D)).toEqual({ state }));
  it('off when the feature is off', () => { disableFlow(db); expect(chartFlow(db, null, 'BBCA', 'D', D)).toEqual({ state: 'off' }); });
  it('ok with no points when nothing is downloaded for the bars', () =>
    expect(chartFlow(db, null, 'BBCA', 'D', [bar(20260901)])).toEqual({ state: 'ok', points: [] }));
  it('a day stored as empty gets no point on D and adds nothing on W', () => {
    storeFlowDay(db, 20261007, [], ISO);                                          // Wed of the week with data
    storeFlowDay(db, 20261013, [], ISO);                                          // the only stored day of the next week
    expect(chartFlow(db, null, 'BBCA', 'D', D)).toEqual({ state: 'ok', points: [
      { t: 20261005, net: 30000, est: true }, { t: 20261006, net: 0, est: true }, { t: 20261008, net: -2000, est: true }] });
    expect(chartFlow(db, null, 'BBCA', 'W', [bar(20261005), bar(20261012)])).toEqual({ state: 'ok', points: [{ t: 20261005, net: 28000, est: true }] });
  });
  it('no bars, no points', () => expect(chartFlow(db, null, 'BBCA', 'D', [])).toEqual({ state: 'ok', points: [] }));
});

// ---- Arthara's exact figures ----
describe('chartFlow with Arthara', () => {
  let ax: Db;
  beforeEach(() => { ax = openArtharaDb(':memory:'); });
  afterEach(() => { ax.close(); });

  /** The idx.co.id days 11-02..11-06, each with an estimate of 100 for BBCA (buy 1 at 100). */
  const idxDays = (): void => {
    for (const d of [20261102, 20261103, 20261104, 20261105, 20261106]) storeFlowDay(db, d, [{ code: 'BBCA', buy: 1, sell: 0, avgPrice: 100 }], ISO);
  };
  /** Exact flow for BBCA: covered 11-03..11-05 with one row on 11-04 (buy 9, sell 4). */
  const exact = (): void => storeFlowPage(ax, [{ code: 'BBCA', date: 20261104, buyVal: 9, sellVal: 4 }], [{ code: 'BBCA', first: 20261103, through: 20261105 }]);
  const W = [20261102, 20261103, 20261104, 20261105, 20261106].map(bar);

  it('is unchanged with no Arthara database and with the flow mode off', () => {
    idxDays(); exact();
    const today = chartFlow(db, null, 'BBCA', 'D', W);
    expect(today).toEqual({ state: 'ok', points: [20261102, 20261103, 20261104, 20261105, 20261106].map(t => ({ t, net: 100, est: true })) });
    writeArtharaSettings(db, { flowMode: 'off' });
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual(today);
  });
  it('reads exact flow inside the coverage and the estimate outside it', () => {
    idxDays(); exact();
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'ok', points: [
      { t: 20261102, net: 100, est: true }, { t: 20261103, net: 0, est: false }, { t: 20261104, net: 5, est: false },
      { t: 20261105, net: 0, est: false }, { t: 20261106, net: 100, est: true },
    ] });
  });
  it('a covered session is known even when idx.co.id has no day for it', () => {
    disableFlow(db); exact();
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'ok', points: [
      { t: 20261103, net: 0, est: false }, { t: 20261104, net: 5, est: false }, { t: 20261105, net: 0, est: false }] });
  });
  it('a session outside the coverage is a gap when idx.co.id is off', () => {
    disableFlow(db); exact();
    const points = chartFlow(db, ax, 'BBCA', 'D', W);
    expect(points).toMatchObject({ state: 'ok' });
    expect(points.state === 'ok' && points.points.map(p => p.t)).not.toContain(20261102);
    expect(points.state === 'ok' && points.points.map(p => p.t)).not.toContain(20261106);
  });
  it('is off only when neither source counts', () => {
    disableFlow(db); writeArtharaSettings(db, { flowMode: 'off' });
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'off' });
    expect(chartFlow(db, null, 'BBCA', 'D', W)).toEqual({ state: 'off' });
    writeArtharaSettings(db, { flowMode: 'open' });
    // Arthara counts once some stock's flow is stored, though not this one's.
    storeFlowPage(ax, [], [{ code: 'TLKM', first: 20261103, through: 20261105 }]);
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'ok', points: [] });
  });
  it('is off as before Arthara when no stock has flow coverage, whatever the mode', () => {
    disableFlow(db);                                                     // the default mode is open; no key is stored
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'off' });
    storeFlowPage(ax, [], [{ code: 'TLKM', first: 20261103, through: 20261105 }]);
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toEqual({ state: 'ok', points: [] });
  });
  it('stored coverage counts with the key removed', () => {
    disableFlow(db); exact();   // no key is stored in this database at all
    expect(chartFlow(db, ax, 'BBCA', 'D', W)).toMatchObject({ state: 'ok', points: [{ t: 20261103 }, { t: 20261104 }, { t: 20261105 }] });
  });
  it('a stock with no coverage reads the estimate only', () => {
    idxDays(); exact();
    expect(chartFlow(db, ax, 'TLKM', 'D', W)).toEqual({ state: 'ok', points: W.map(b => ({ t: b.t, net: 0, est: true })) });
  });
  it('a weekly bar sums exact and estimated days and is marked an estimate', () => {
    idxDays(); exact();
    // 11-02 and 11-06 are estimates of 100, 11-04 exact 5.
    expect(chartFlow(db, ax, 'BBCA', 'W', [bar(20261102)])).toEqual({ state: 'ok', points: [{ t: 20261102, net: 205, est: true }] });
    // Every known day of the week exact: idx.co.id off, coverage holds the week.
    disableFlow(db);
    storeFlowPage(ax, [{ code: 'TLKM', date: 20261104, buyVal: 5, sellVal: 0 }], [{ code: 'TLKM', first: 20261102, through: 20261106 }]);
    expect(chartFlow(db, ax, 'TLKM', 'W', [bar(20261102)])).toEqual({ state: 'ok', points: [{ t: 20261102, net: 5, est: false }] });
  });
  it('a weekly bar with no known day has no point', () => {
    disableFlow(db); exact();
    expect(chartFlow(db, ax, 'BBCA', 'W', [bar(20261026), bar(20261102)])).toEqual({ state: 'ok', points: [{ t: 20261102, net: 5, est: false }] });
  });
});
