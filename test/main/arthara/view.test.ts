import { expect, it } from 'vitest';
import { saveArtharaKey } from '../../../src/main/arthara/settings';
import { artharaView } from '../../../src/main/arthara/view';
import { CLASSIFICATION_STAMP, openArtharaDb, setStamp, storeBrokerPage, storeFlowPage } from '../../../src/main/db/arthara';
import { openDb } from '../../../src/main/db/open';
import { ARTHARA_ATTEMPT_STAMP, ARTHARA_DEFAULTS, type ArtharaAccount, type ArtharaAttempt } from '../../../src/shared/arthara';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { fakeSafe } from '../../helpers/fake-safe';

/** 25 weekdays from Mon 2026-10-05. */
const DATES: number[] = [];
for (let d = new Date(Date.UTC(2026, 9, 5)); DATES.length < 25; d = new Date(d.getTime() + 864e5)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) DATES.push(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
}
const flat = (close: number, volume: number): Bar[] => DATES.map(t => ({ t, o: close, h: close, l: close, c: close, v: volume }));

const ACCOUNT: ArtharaAccount = {
  plan: 'Investor', batchMax: 3, historyYears: 3, market: { limit: 7500, remaining: 7000 },
  financials: { limit: 500, remaining: 500 }, macro: { limit: 500, remaining: 500 }, resetsAt: '2026-12-16T08:58:32Z',
};
const attempt = (o: Partial<ArtharaAttempt> = {}): ArtharaAttempt => ({
  at: 1, asOf: null, calls: 3, brokers: 2, flow: 0, historyLeft: 0, ended: 'done', message: 'done', ...o,
});
const cover = (ax: ReturnType<typeof openArtharaDb>, code: string, through: number): void =>
  storeBrokerPage(ax, [], [{ code, first: DATES[0], through }]);

it('is empty before a key and before a sync', () => {
  expect(artharaView({ db: openDb(':memory:'), ax: openArtharaDb(':memory:'), safe: fakeSafe, account: null })).toEqual({
    hasKey: false, keyMask: null, noticeAccepted: false, settings: ARTHARA_DEFAULTS, universe: 0, liquid: 0,
    estimates: { off: 0, open: 0, weekly: 0, liquidDaily: 0, daily: 0 },
    brokers: { stocks: 0, current: 0, through: null, historyLeft: 0 }, flow: { stocks: 0, current: 0, through: null },
    account: null, lastAttempt: null, classificationAt: null,
  });
});

it('reports when the IDX-IC classification was refreshed', () => {
  const ax = openArtharaDb(':memory:');
  setStamp(ax, CLASSIFICATION_STAMP, 20261116);
  expect(artharaView({ db: openDb(':memory:'), ax, safe: fakeSafe, account: null }).classificationAt).toBe(20261116);
});

it('masks the key and reports the agreement', () => {
  const db = openDb(':memory:');
  saveArtharaKey(db, fakeSafe, 'ak_live_abc1b2');
  const v = artharaView({ db, ax: openArtharaDb(':memory:'), safe: fakeSafe, account: ACCOUNT });
  expect(v).toMatchObject({ hasKey: true, keyMask: '••••••••c1b2', noticeAccepted: true, account: ACCOUNT });
  expect(JSON.stringify(v)).not.toContain('ak_live_abc1b2');
});

it('counts covered stocks, the current ones and the liquid ones short of history', () => {
  const db = openDb(':memory:');
  // 1e10, 1e9, 1e7 and 1e7 a session: two liquid at the default 1e9 threshold.
  seedTickers(db, { BIG: flat(100, 1e8), MID: flat(100, 1e7), SMALL: flat(10, 1e6), TINY: flat(10, 1e6) });
  const ax = openArtharaDb(':memory:');
  cover(ax, 'BIG', DATES[24]);
  cover(ax, 'MID', DATES[23]);
  cover(ax, 'SMALL', DATES[24]);
  setStamp(ax, ARTHARA_ATTEMPT_STAMP, attempt({ asOf: DATES[24], historyLeft: 1 }));
  const v = artharaView({ db, ax, safe: fakeSafe, account: null });
  expect(v.universe).toBe(4);
  expect(v.liquid).toBe(2);
  // Three stocks hold coverage; BIG and SMALL are through the newest as-of.
  expect(v.brokers).toEqual({ stocks: 3, current: 2, through: DATES[24], historyLeft: 1 });
  expect(v.lastAttempt).toEqual(attempt({ asOf: DATES[24], historyLeft: 1 }));
  expect(v.estimates.off).toBe(0);
  expect(v.estimates.open).toBe(0);
  expect(v.estimates.weekly).toBeGreaterThan(0);
  expect(v.estimates.daily).toBeGreaterThan(v.estimates.liquidDaily);
});

it('measures current against a run as-of newer than any coverage', () => {
  const db = openDb(':memory:');
  const ax = openArtharaDb(':memory:');
  cover(ax, 'BIG', DATES[23]);
  setStamp(ax, ARTHARA_ATTEMPT_STAMP, attempt({ asOf: DATES[24] }));
  expect(artharaView({ db, ax, safe: fakeSafe, account: null }).brokers).toEqual({ stocks: 1, current: 0, through: DATES[23], historyLeft: 0 });
});

it('ignores a stock that only holds a skip', () => {
  const db = openDb(':memory:');
  const ax = openArtharaDb(':memory:');
  ax.prepare(`INSERT INTO coverage (dataset, code, skip_until) VALUES ('brokers', 'GONE', 20261201)`).run();
  expect(artharaView({ db, ax, safe: fakeSafe, account: null }).brokers).toEqual({ stocks: 0, current: 0, through: null, historyLeft: 0 });
});

it('counts flow coverage in the view', () => {
  const ax = openArtharaDb(':memory:');
  storeFlowPage(ax, [], [{ code: 'BIG', first: DATES[0], through: DATES[24] }, { code: 'MID', first: DATES[0], through: DATES[23] },
    { code: 'SMALL', first: DATES[0], through: DATES[24] }]);
  expect(artharaView({ db: openDb(':memory:'), ax, safe: fakeSafe, account: null }).flow).toEqual({ stocks: 3, current: 2, through: DATES[24] });
});

it('the view has no flow before any is stored', () => {
  const ax = openArtharaDb(':memory:');
  storeBrokerPage(ax, [], [{ code: 'BIG', first: DATES[0], through: DATES[24] }]);
  expect(artharaView({ db: openDb(':memory:'), ax, safe: fakeSafe, account: null }).flow).toEqual({ stocks: 0, current: 0, through: null });
});

it('measures flow current against a run as-of newer than any flow coverage', () => {
  const ax = openArtharaDb(':memory:');
  storeFlowPage(ax, [], [{ code: 'BIG', first: DATES[0], through: DATES[23] }]);
  setStamp(ax, ARTHARA_ATTEMPT_STAMP, attempt({ asOf: DATES[24] }));
  expect(artharaView({ db: openDb(':memory:'), ax, safe: fakeSafe, account: null }).flow).toEqual({ stocks: 1, current: 0, through: DATES[23] });
});
