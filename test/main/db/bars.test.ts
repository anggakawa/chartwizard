import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CorpAction, StoredBar } from '../../../src/shared/data-types';
import { addDaysYmd } from '../../../src/main/sync/dates';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import {
  avgTradedValue20,
  barAt,
  codeBarsSql,
  dayFactors,
  displayDate,
  getBars,
  getFinalBars,
  getFinalHistory,
  lastBarBefore,
  latestDate,
  replaceHistory,
  upsertBars,
  volumeRatio20,
} from '../../../src/main/db/bars';
import { actionDates, upsertCorpActions } from '../../../src/main/db/corp-actions';
import { ensureTicker, setUniverse } from '../../../src/main/db/tickers';
import type { LiveBar } from '../../../src/main/db/live';
import { replaceLiveBars } from '../../../src/main/db/live';

const sb = (code: string, date: number, close: number, o: Partial<StoredBar> = {}): StoredBar =>
  ({ code, date, open: close, high: close + 10, low: close - 10, close, adjClose: close, volume: 1000, suspect: false, ...o });
/** A row the database refuses (its primary-key date is NULL), for atomicity checks. */
const badRow = (code: string): StoredBar => sb(code, Number.NaN, 1);

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

describe('bars', () => {
  it('upsertBars overwrites by code and date; suspect round-trips as a boolean', () => {
    upsertBars(db, [sb('BBCA', 20261001, 100)]);
    upsertBars(db, [sb('BBCA', 20261001, 105, { suspect: true })]);
    expect(barAt(db, 'BBCA', 20261001)).toEqual(sb('BBCA', 20261001, 105, { suspect: true }));
    expect(barAt(db, 'BBCA', 20261002)).toBeNull();
    expect(db.prepare('SELECT suspect FROM bars_daily').pluck().all()).toEqual([1]);
  });

  it('upsertBars is all or nothing', () => {
    expect(() => upsertBars(db, [sb('BBCA', 20261001, 100), badRow('BBCA')])).toThrow();
    expect(getBars(db, 'BBCA', { adjusted: false })).toEqual([]);
  });

  it('replaceHistory drops bars missing from the new history', () => {
    upsertBars(db, [sb('BBCA', 20261001, 100), sb('BBCA', 20261002, 101), sb('TLKM', 20261001, 50)]);
    replaceHistory(db, 'BBCA', [sb('BBCA', 20261002, 99)]);
    expect(getBars(db, 'BBCA', { adjusted: false }).map((b) => b.t)).toEqual([20261002]);
    expect(getBars(db, 'TLKM', { adjusted: false })).toHaveLength(1);
  });

  it('replaceHistory keeps the old history when the new one cannot be stored', () => {
    upsertBars(db, [sb('BBCA', 20261001, 100), sb('BBCA', 20261002, 101)]);
    expect(() => replaceHistory(db, 'BBCA', [sb('BBCA', 20261003, 99), badRow('BBCA')])).toThrow();
    expect(getBars(db, 'BBCA', { adjusted: false }).map((b) => b.t)).toEqual([20261001, 20261002]);
  });

  it('getBars is ascending and scales o/h/l by adj_close/close unless raw is asked', () => {
    upsertBars(db, [sb('BBCA', 20261002, 100, { high: 110, low: 90, adjClose: 50 }), sb('BBCA', 20261001, 98)]);
    expect(getBars(db, 'BBCA', { adjusted: true })).toEqual([
      { t: 20261001, o: 98, h: 108, l: 88, c: 98, v: 1000 },
      { t: 20261002, o: 50, h: 55, l: 45, c: 50, v: 1000 },
    ]);
    expect(getBars(db, 'BBCA', { adjusted: false })[1]).toEqual({ t: 20261002, o: 100, h: 110, l: 90, c: 100, v: 1000 });
  });

  it('getBars leaves o/h/l alone when the stored close is not positive', () => {
    upsertBars(db, [sb('BBCA', 20261001, 0, { open: 4, high: 6, low: 3, adjClose: 5 })]);
    expect(getBars(db, 'BBCA', { adjusted: true })).toEqual([{ t: 20261001, o: 4, h: 6, l: 3, c: 5, v: 1000 }]);
  });

  it('getBars returns only the asked code, and nothing for an unknown one', () => {
    upsertBars(db, [sb('BBCA', 20261001, 100), sb('TLKM', 20261001, 50)]);
    expect(getBars(db, 'TLKM', { adjusted: true }).map((b) => b.c)).toEqual([50]);
    expect(getBars(db, 'NONE', { adjusted: true })).toEqual([]);
  });

  it('getFinalHistory gives the final adjusted bars and each bar\'s raw close × volume, without the live bar', () => {
    upsertBars(db, [sb('BBCA', 20261002, 100, { high: 110, low: 90, adjClose: 50, volume: 3000 }), sb('BBCA', 20261001, 98)]);
    replaceLiveBars(db, [{ code: 'BBCA', date: 20261005, open: 100, high: 101, low: 99, close: 100, adjClose: 100, volume: 10, asOf: 1000 }]);
    const h = getFinalHistory(db, 'BBCA');
    expect(h.bars).toEqual([
      { t: 20261001, o: 98, h: 108, l: 88, c: 98, v: 1000 },
      { t: 20261002, o: 50, h: 55, l: 45, c: 50, v: 3000 },
    ]);
    expect(h.tradedValue).toEqual([98000, 300000]);
    expect(getFinalBars(db, 'BBCA')).toEqual(h.bars);
    expect(getFinalHistory(db, 'NONE')).toEqual({ bars: [], tradedValue: [] });
  });

  it('latestDate follows JKSE.INDX and lastBarBefore finds the previous stored bar', () => {
    expect(latestDate(db)).toBeNull();
    upsertBars(db, [sb('JKSE.INDX', 20261008, 7000), sb('JKSE.INDX', 20261009, 7010), sb('BBCA', 20261006, 1), sb('BBCA', 20261012, 2)]);
    expect(latestDate(db)).toBe(20261009);
    expect(lastBarBefore(db, 'BBCA', 20261012)?.date).toBe(20261006);
    expect(lastBarBefore(db, 'BBCA', 20261006)).toBeNull();
  });
});

describe('avgTradedValue20', () => {
  it("averages raw close x volume over each stock's last 20 bars", () => {
    const dates = Array.from({ length: 25 }, (_, i) => 20260901 + i);
    upsertBars(db, dates.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, dates.map((d, i) => sb('BBCA', d, 100 + i, { adjClose: (100 + i) / 2 })));
    upsertBars(db, dates.slice(-3).map((d) => sb('TLKM', d, 200, { volume: 10 })));
    expect(avgTradedValue20(db)).toEqual(new Map([['BBCA', 114500], ['TLKM', 2000]]));
    expect(avgTradedValue20(db, 20260924).get('BBCA')).toBe(113500);
  });

  it('leaves out stocks with no bar on or after the 60th most recent index date', () => {
    const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(20260101, i));   // days[10] is the 60th most recent
    upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, [sb('OLDX', days[9], 100), sb('EDGE', days[10], 100)]);
    expect(avgTradedValue20(db)).toEqual(new Map([['EDGE', 100000]]));
  });

  it('measures the 60-date cutoff against the as-of date, not the latest bar', () => {
    const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(20260101, i));
    upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, [sb('OLDX', days[5], 100)]);
    expect(avgTradedValue20(db).has('OLDX')).toBe(false);
    expect(avgTradedValue20(db, days[40])).toEqual(new Map([['OLDX', 100000]]));
  });

  it('only counts bars inside the window when a stock has fewer than 20 of them', () => {
    const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(20260101, i));
    upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, [sb('MIXD', days[3], 1000), sb('MIXD', days[10], 100), sb('MIXD', days[11], 300)]);
    expect(avgTradedValue20(db)).toEqual(new Map([['MIXD', 200000]]));   // the days[3] bar predates the cutoff
  });

  it('is empty when there are no index bars at all', () => {
    upsertBars(db, [sb('BBCA', 20261001, 100)]);
    expect(avgTradedValue20(db)).toEqual(new Map());
    expect(avgTradedValue20(db, 20261001)).toEqual(new Map());
  });

  it('never lists the index itself', () => {
    upsertBars(db, [sb('JKSE.INDX', 20261001, 7000, { volume: 5 })]);
    expect(avgTradedValue20(db)).toEqual(new Map());
  });
});

describe('volumeRatio20', () => {
  const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(20260101, i));      // days[10] is the 60th most recent
  const last = days[69];
  beforeEach(() => upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 }))));

  it("is the latest bar's volume over the average of the 20 bars before it", () => {
    upsertBars(db, days.slice(-25).map((d, i) => sb('SPKE', d, 100, { volume: i === 24 ? 3000 : i < 4 ? 99999 : 1000 })));
    expect(volumeRatio20(db)).toEqual(new Map([['SPKE', 3]]));                     // the four heavy days are 21+ bars back
    expect(volumeRatio20(db, days[68]).get('SPKE')).toBeCloseTo(1000 / ((99999 + 19 * 1000) / 20), 12);
  });

  it('leaves out a stock with no bar on the as-of date, fewer than 20 earlier bars, or no earlier volume', () => {
    upsertBars(db, days.slice(-25, -1).map((d) => sb('STAL', d, 100)));             // stopped a day early
    upsertBars(db, days.slice(-20).map((d) => sb('SHRT', d, 100)));                 // 19 bars before the last
    upsertBars(db, days.slice(-21).map((d, i) => sb('ZERO', d, 100, { volume: i === 20 ? 500 : 0 })));
    upsertBars(db, days.slice(-21).map((d) => sb('FULL', d, 100)));
    expect(volumeRatio20(db)).toEqual(new Map([['FULL', 1]]));
  });

  it('counts only earlier bars inside the 60-index-date window', () => {
    // 19 bars in the window plus one before it: not enough, though the stock has 20 earlier bars in all.
    upsertBars(db, [sb('GAPS', days[5], 100), ...days.slice(-20).map((d) => sb('GAPS', d, 100))]);
    expect(volumeRatio20(db).has('GAPS')).toBe(false);
    expect(volumeRatio20(db, last).has('GAPS')).toBe(false);
  });

  it('is empty without index bars, and never lists the index itself', () => {
    expect(volumeRatio20(db).has('JKSE.INDX')).toBe(false);
    db.prepare('DELETE FROM bars_daily').run();
    upsertBars(db, days.slice(-21).map((d) => sb('FULL', d, 100)));
    expect(volumeRatio20(db)).toEqual(new Map());
  });
});

describe('liquidity per market', () => {
  const AT = '2026-10-12T11:00:00.000Z';
  const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(20260101, i));      // days[10] is the 60th most recent
  const last = days[69];
  /** A benchmark on `days`, plus a US universe of AAPL.US, a US row outside it, a crypto universe of BTC-USD.CC and ETH-USD.CC, and IDX's BBCA. */
  beforeEach(() => {
    ensureTicker(db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, AT);
    for (const code of ['AAPL.US', 'MSFT.US']) ensureTicker(db, { code, name: code, type: 'Common Stock', market: 'US' }, AT);
    for (const code of ['BTC-USD.CC', 'ETH-USD.CC']) ensureTicker(db, { code, name: code, type: 'Currency', market: 'CC' }, AT);
    setUniverse(db, 'US', ['AAPL.US'], AT);
    setUniverse(db, 'CC', ['BTC-USD.CC', 'ETH-USD.CC'], AT);
    upsertBars(db, days.map((d) => sb('GSPC.INDX', d, 5000, { volume: 0 })));
    upsertBars(db, days.map((d) => sb('BTC-USD.CC', d, 60000, { volume: 2 })));
  });

  it('US counts its window on GSPC.INDX dates and lists only its members', () => {
    upsertBars(db, days.slice(-25).map((d) => sb('AAPL.US', d, 200)));
    upsertBars(db, days.slice(-25).map((d) => sb('MSFT.US', d, 300)));                 // a US row that is not a member
    upsertBars(db, [sb('JKSE.INDX', last, 7000)]);                                     // another market's index is no part of it
    expect(avgTradedValue20(db, undefined, 'US')).toEqual(new Map([['AAPL.US', 200000]]));
    expect(volumeRatio20(db, undefined, 'US')).toEqual(new Map([['AAPL.US', 1]]));
    expect(displayDate(db, 'US')).toBe(last);
    expect(latestDate(db, 'US')).toBe(last);
    expect(latestDate(db)).toBe(last);                                                 // JKSE.INDX has the one bar
  });

  it('US leaves out a member with no bar since the 60th most recent GSPC.INDX date, and defaults the as-of date to GSPC.INDX\'s newest', () => {
    upsertBars(db, [sb('AAPL.US', days[9], 200)]);
    expect(avgTradedValue20(db, undefined, 'US')).toEqual(new Map());
    expect(avgTradedValue20(db, days[40], 'US')).toEqual(new Map([['AAPL.US', 200000]]));
    expect(avgTradedValue20(db, undefined, 'IDX')).toEqual(new Map());                 // IDX has no benchmark bars here
  });

  it('crypto lists BTC-USD.CC as a member, since it is the benchmark and a member at once', () => {
    upsertBars(db, days.slice(-25).map((d) => sb('ETH-USD.CC', d, 3000)));
    expect(avgTradedValue20(db, undefined, 'CC')).toEqual(new Map([['BTC-USD.CC', 2], ['ETH-USD.CC', 1000]]));   // volume is in dollars already
    expect(volumeRatio20(db, undefined, 'CC').get('BTC-USD.CC')).toBe(1);
  });

  it('crypto traded value is the dollar volume, never price times dollars', () => {
    const btcVolumes = days.map((_, i) => (i % 2 === 0 ? 3e10 : 5e10));
    upsertBars(db, days.map((d, i) => sb('BTC-USD.CC', d, 77_775, { volume: btcVolumes[i] })));
    ensureTicker(db, { code: 'SHIB-USD.CC', name: 'SHIB-USD', type: 'Currency', market: 'CC' }, AT);
    setUniverse(db, 'CC', ['BTC-USD.CC', 'ETH-USD.CC', 'SHIB-USD.CC'], AT);
    upsertBars(db, days.slice(-25).map((d) => sb('SHIB-USD.CC', d, 0.00001234, { volume: 2e8 })));
    const values = avgTradedValue20(db, undefined, 'CC');
    expect(values.get('BTC-USD.CC')).toBeCloseTo(4e10, 0);
    expect(values.get('SHIB-USD.CC')).toBeCloseTo(2e8, 0);
    upsertBars(db, days.slice(-25).map((d) => sb('AAPL.US', d, 200, { volume: 5e7 })));
    expect(avgTradedValue20(db, undefined, 'US').get('AAPL.US')).toBe(200 * 5e7);                  // US still multiplies
  });

  it('IDX maps are the same with US and crypto bars present', () => {
    upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, days.slice(-25).map((d) => sb('BBCA', d, 100)));
    const before = [avgTradedValue20(db), volumeRatio20(db)];
    upsertBars(db, days.slice(-25).map((d) => sb('AAPL.US', d, 200)));
    upsertBars(db, days.slice(-25).map((d) => sb('ETH-USD.CC', d, 3000)));
    expect(before[0]).toEqual(new Map([['BBCA', 100000]]));
    expect(before[1]).toEqual(new Map([['BBCA', 1]]));
    expect([avgTradedValue20(db), volumeRatio20(db)]).toEqual(before);
    expect([avgTradedValue20(db, undefined, 'IDX'), volumeRatio20(db, last, 'IDX')]).toEqual(before);
  });
});

describe('corp actions', () => {
  it('upsert by code, date and type', () => {
    upsertCorpActions(db, [{ code: 'BBCA', date: 20211013, type: 'split', value: '5.000000/1.000000' }]);
    upsertCorpActions(db, [
      { code: 'BBCA', date: 20211013, type: 'split', value: '5/1' },
      { code: 'BBCA', date: 20261012, type: 'dividend', value: '55' },
    ]);
    expect(actionDates(db, 'BBCA')).toEqual(new Set([20211013, 20261012]));
    expect(db.prepare('SELECT COUNT(*) AS n FROM corp_actions').get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT value FROM corp_actions WHERE type = 'split'").pluck().get()).toBe('5/1');
  });

  it('a split and a dividend on the same day are two actions but one date', () => {
    const actions: CorpAction[] = [
      { code: 'TLKM', date: 20260601, type: 'split', value: '2/1' },
      { code: 'TLKM', date: 20260601, type: 'dividend', value: '10' },
    ];
    upsertCorpActions(db, actions);
    expect(db.prepare('SELECT COUNT(*) AS n FROM corp_actions').get()).toEqual({ n: 2 });
    expect(actionDates(db, 'TLKM')).toEqual(new Set([20260601]));
  });

  it('actionDates is per code and empty for a code without actions', () => {
    upsertCorpActions(db, [{ code: 'BBCA', date: 20211013, type: 'split', value: '5/1' }]);
    expect(actionDates(db, 'TLKM')).toEqual(new Set());
  });
});

describe('live bars through bars_all', () => {
  const days = Array.from({ length: 25 }, (_, i) => addDaysYmd(20260901, i));
  const live = (code: string, date: number, close: number): LiveBar =>
    ({ code, date, open: close, high: close + 10, low: close - 10, close, adjClose: close / 2, volume: 3000, asOf: 1 });
  beforeEach(() => {
    upsertBars(db, days.map((d) => sb('JKSE.INDX', d, 7000, { volume: 0 })));
    upsertBars(db, days.map((d) => sb('BBCA', d, 100, { adjClose: 50 })));
    replaceLiveBars(db, [live('JKSE.INDX', 20261012, 7100), live('BBCA', 20261012, 104)]);
  });

  it('getBars ends with the live bar, adjusted by its stored ratio', () => {
    expect(getBars(db, 'BBCA', { adjusted: false }).at(-1)).toMatchObject({ t: 20261012, c: 104 });
    expect(getBars(db, 'BBCA', { adjusted: true }).at(-1)).toMatchObject({ t: 20261012, o: 52, c: 52 });
  });

  it('displayDate sees the live index bar; latestDate does not', () => {
    expect(displayDate(db)).toBe(20261012);
    expect(latestDate(db)).toBe(days[24]);
  });

  it('volumeRatio20 and avgTradedValue20 default to the live date', () => {
    expect(volumeRatio20(db)).toEqual(new Map([['BBCA', 3]]));
    expect(avgTradedValue20(db).get('BBCA')).toBeCloseTo((104 * 3000 + 19 * 100 * 1000) / 20, 8);
  });

  it('a final bar wins over a live bar with the same date', () => {
    upsertBars(db, [sb('BBCA', 20261012, 200)]);
    expect(getBars(db, 'BBCA', { adjusted: false }).at(-1)).toMatchObject({ t: 20261012, c: 200 });
  });
});

describe('codeBarsSql', () => {
  const plan = (sql: string, params: Record<string, unknown>) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params) as { detail: string }[]).map((r) => r.detail).join('\n');

  it('merges the final and live primary-key ranges in date order, with no sort', () => {
    const cols = ['date', 'close', 'adj_close AS adjClose', 'volume', 'suspect'];
    for (const sql of [codeBarsSql(cols, { order: 'ASC' }), codeBarsSql(cols, { order: 'DESC', limit: true }), codeBarsSql(cols, { order: 'DESC', range: true, limit: true })]) {
      expect(plan(sql, { code: 'BBCA', limit: 5, from: 1, to: 2 })).not.toMatch(/TEMP B-TREE/);
    }
  });

  it('returns what bars_all shows: a live bar only where no final bar has its date, and 0 for its suspect flag', () => {
    upsertBars(db, [sb('BBCA', 20261009, 100, { suspect: true }), sb('BBCA', 20261012, 200)]);
    replaceLiveBars(db, [{ code: 'BBCA', date: 20261012, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 1, asOf: 1 }]);
    const sql = codeBarsSql(['date', 'close', 'suspect'], { order: 'DESC', limit: true });
    expect(db.prepare(sql).all({ code: 'BBCA', limit: 5 })).toEqual([{ date: 20261012, close: 200, suspect: 0 }, { date: 20261009, close: 100, suspect: 1 }]);
    db.prepare('DELETE FROM bars_daily WHERE date = 20261012').run();
    expect(db.prepare(sql).all({ code: 'BBCA', limit: 5 })).toEqual([{ date: 20261012, close: 1, suspect: 0 }, { date: 20261009, close: 100, suspect: 1 }]);
  });
});

describe('dayFactors', () => {
  it('lists adj_close / close from a date on, skipping a zero close', () => {
    upsertBars(db, [
      sb('BBCA', 20261105, 100, { adjClose: 50 }),
      sb('BBCA', 20261106, 0, { adjClose: 0 }),
      sb('BBCA', 20261109, 200),
      sb('TLKM', 20261109, 100, { adjClose: 10 }),
    ]);
    expect(dayFactors(db, 'BBCA', 20261106)).toEqual([{ date: 20261109, factor: 1 }]);
    expect(dayFactors(db, 'BBCA', 20261101)).toEqual([{ date: 20261105, factor: 0.5 }, { date: 20261109, factor: 1 }]);
    expect(dayFactors(db, 'NONE', 20261101)).toEqual([]);
    // A NULL adj_close would become a NaN price, so that day has no factor.
    db.prepare('UPDATE bars_daily SET adj_close = NULL WHERE code = ? AND date = ?').run('BBCA', 20261105);
    expect(dayFactors(db, 'BBCA', 20261101)).toEqual([{ date: 20261109, factor: 1 }]);
  });
});
