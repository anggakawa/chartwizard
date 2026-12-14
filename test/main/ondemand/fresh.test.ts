import { beforeEach, expect, it } from 'vitest';
import { getBars } from '../../../src/main/db/bars';
import type { Db } from '../../../src/main/db/open';
import { openDb } from '../../../src/main/db/open';
import { getSyncState } from '../../../src/main/db/sync-state';
import { upsertSymbols } from '../../../src/main/db/tickers';
import { CHECK_TTL_MS, createOnDemand, NEEDS_EODHD, RETRY_MS } from '../../../src/main/ondemand/fresh';
import type { OnDemandDeps } from '../../../src/main/ondemand/fresh';
import { createEodhdProvider } from '../../../src/main/providers/eodhd';
import { createFakeEodhd } from '../../helpers/fake-eodhd';
import type { FakeEodhd } from '../../helpers/fake-eodhd';
import { captureLog } from '../../helpers/log';
import { eodRow, TOKEN } from '../../helpers/sync-env';

/** 17:00 New York on Tuesday 2026-11-03: that day's US session is complete. */
const NOW = new Date('2026-11-03T22:00:00Z');
/** A day later: the 2026-11-04 session is complete and the hour since the first check has passed. */
const NEXT_DAY = new Date(NOW.getTime() + 24 * CHECK_TTL_MS);
const DATES = ['2026-10-28', '2026-10-29', '2026-10-30', '2026-11-02', '2026-11-03'];

let fake: FakeEodhd;
let db: Db;
let clock: Date;
let deps: OnDemandDeps;
let logs: string[];
let od: ReturnType<typeof createOnDemand>;

beforeEach(() => {
  fake = createFakeEodhd({
    symbols: [],
    history: { 'AAPL.US': DATES.map((date, i) => eodRow(date, 200 + i)) },
    bulk: {},
    splits: {},
    dividends: {},
  });
  db = openDb(':memory:');
  upsertSymbols(db, [{ code: 'AAPL.US', name: 'Apple Inc', type: 'Common Stock', isin: null }], NOW.toISOString(), 'US');
  const provider = createEodhdProvider({ token: TOKEN, fetch: fake.fetch, sleep: async () => {} });
  const captured = captureLog();
  logs = captured.lines;
  clock = NOW;
  deps = { db, now: () => clock, log: captured.log, provider: () => provider };
  od = createOnDemand(deps);
});

const eodRequests = (symbol: string) => fake.requests.filter((u) => u.pathname === `/api/eod/${symbol}`);
const froms = (symbol: string) => eodRequests(symbol).map((u) => u.searchParams.get('from'));
const dates = () => getBars(db, 'AAPL.US', { adjusted: false }).map((b) => b.t);

it('first open fetches the full history once', async () => {
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(eodRequests('AAPL.US')).toHaveLength(1);
  expect(eodRequests('AAPL.US')[0].searchParams.get('from')).toBe('2015-01-01');
  expect(dates()).toEqual([20261028, 20261029, 20261030, 20261102, 20261103]);
  expect(getSyncState(db, 'AAPL.US')?.lastFullFetch).not.toBeNull();
});

it('a second open within the hour makes no request', async () => {
  await od.ensureFresh('AAPL.US');
  clock = new Date(NOW.getTime() + CHECK_TTL_MS - 1);
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(eodRequests('AAPL.US')).toHaveLength(1);
});

it('two concurrent opens make one request, and the second waits for the first', async () => {
  const first = od.ensureFresh('AAPL.US');
  const second = od.ensureFresh('AAPL.US').then((notice) => ({ notice, stored: dates().length }));
  expect(await second).toEqual({ notice: null, stored: 5 });
  expect(await first).toBeNull();
  expect(eodRequests('AAPL.US')).toHaveLength(1);
});

it('two concurrent opens share a failure notice', async () => {
  fake.override = () => new Response('limit', { status: 402 });
  const [a, b] = await Promise.all([od.ensureFresh('AAPL.US'), od.ensureFresh('AAPL.US')]);
  expect(a).toMatch(/^Could not refresh AAPL: /);
  expect(b).toBe(a);
  expect(eodRequests('AAPL.US')).toHaveLength(1);
});

it('an up-to-date ticker checked over an hour ago makes no request', async () => {
  await od.ensureFresh('AAPL.US');
  clock = new Date(NOW.getTime() + CHECK_TTL_MS + 1); // still 2026-11-03 in New York
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(eodRequests('AAPL.US')).toHaveLength(1);
});

it('a behind ticker appends from its last date', async () => {
  await od.ensureFresh('AAPL.US');
  fake.data.history['AAPL.US'].push(eodRow('2026-11-04', 210));
  clock = NEXT_DAY;
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(froms('AAPL.US')).toEqual(['2015-01-01', '2026-11-03']);
  expect(dates().at(-1)).toBe(20261104);
  expect(getSyncState(db, 'AAPL.US')?.lastDate).toBe(20261104);
});

it('a moved adjustment factor refetches in full', async () => {
  await od.ensureFresh('AAPL.US');
  for (const r of fake.data.history['AAPL.US']) r.adjusted_close = (r.close as number) * 0.98; // dividend inside the gap
  fake.data.history['AAPL.US'].push(eodRow('2026-11-04', 210));
  clock = NEXT_DAY;
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(froms('AAPL.US')).toEqual(['2015-01-01', '2026-11-03', '2015-01-01']);
  expect(getBars(db, 'AAPL.US', { adjusted: true })[0].c).toBeCloseTo(200 * 0.98, 6);
});

it('a row still forming in New York is not stored', async () => {
  fake.data.history['AAPL.US'].push(eodRow('2026-11-04', 210));
  clock = new Date('2026-11-04T15:00:00Z'); // Wed 10:00 New York
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(dates().at(-1)).toBe(20261103);
});

it('a quota error keeps stored bars and returns the notice', async () => {
  await od.ensureFresh('AAPL.US');
  fake.data.history['AAPL.US'].push(eodRow('2026-11-04', 210));
  clock = NEXT_DAY;
  fake.override = () => new Response('limit', { status: 402 });
  const notice = await od.ensureFresh('AAPL.US');
  expect(notice).toMatch(/^Could not refresh AAPL: /);
  expect(notice).toContain('daily API limit reached');
  expect(dates()).toEqual([20261028, 20261029, 20261030, 20261102, 20261103]);
  expect(getSyncState(db, 'AAPL.US')?.error).not.toBeNull();
  expect(logs.at(-1)).toMatch(/^warn AAPL\.US: .*daily API limit reached.*1 API call/);
});

it('a failure notice is repeated within the hour without a request, and cleared by a later success', async () => {
  fake.override = () => new Response('limit', { status: 402 });
  const notice = await od.ensureFresh('AAPL.US');
  expect(notice).toMatch(/^Could not refresh AAPL: /);
  expect(getSyncState(db, 'AAPL.US')?.error).toContain('daily API limit reached');
  clock = new Date(NOW.getTime() + CHECK_TTL_MS - 1);
  expect(await od.ensureFresh('AAPL.US')).toBe(notice);
  expect(eodRequests('AAPL.US')).toHaveLength(1);
  fake.override = null;
  clock = new Date(NOW.getTime() + CHECK_TTL_MS + 1);
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(eodRequests('AAPL.US')).toHaveLength(2);
  expect(getSyncState(db, 'AAPL.US')?.error).toBeNull();
  clock = new Date(NOW.getTime() + CHECK_TTL_MS + 2);
  expect(await od.ensureFresh('AAPL.US')).toBeNull(); // throttled again, and the old notice is gone
  expect(eodRequests('AAPL.US')).toHaveLength(2);
});

it('a network failure is caught as well', async () => {
  fake.override = () => {
    throw new Error('socket hang up');
  };
  expect(await od.ensureFresh('AAPL.US')).toMatch(/^Could not refresh AAPL: EODHD network error/);
});

it('a network failure is retried after two minutes, repeating its notice until then', async () => {
  fake.override = () => {
    throw new Error('socket hang up');
  };
  const notice = await od.ensureFresh('AAPL.US');
  expect(notice).toMatch(/^Could not refresh AAPL: EODHD network error/);
  const failed = fake.requests.length;
  fake.override = null;
  clock = new Date(NOW.getTime() + 60_000);
  expect(await od.ensureFresh('AAPL.US')).toBe(notice);
  expect(fake.requests).toHaveLength(failed);
  clock = new Date(NOW.getTime() + RETRY_MS);
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(dates()).toEqual([20261028, 20261029, 20261030, 20261102, 20261103]);
});

it('an auth failure is retried after two minutes', async () => {
  fake.override = () => new Response('Unauthenticated', { status: 401 });
  expect(await od.ensureFresh('AAPL.US')).toMatch(/^Could not refresh AAPL: .*token invalid/);
  fake.override = null;
  clock = new Date(NOW.getTime() + RETRY_MS);
  expect(await od.ensureFresh('AAPL.US')).toBeNull();
  expect(dates()).toHaveLength(5);
});

it('a quota failure is not retried after two minutes', async () => {
  fake.override = () => new Response('limit', { status: 402 });
  const notice = await od.ensureFresh('AAPL.US');
  fake.override = null;
  clock = new Date(NOW.getTime() + RETRY_MS);
  expect(await od.ensureFresh('AAPL.US')).toBe(notice);
  expect(eodRequests('AAPL.US')).toHaveLength(1);
});

it('a failed error write still returns the notice', async () => {
  const busy = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') {
        return (sql: string) => {
          if (sql.includes('DO UPDATE SET error')) throw new Error('SQLITE_BUSY: database is locked');
          return target.prepare(sql);
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  fake.override = () => new Response('limit', { status: 402 });
  const locked = createOnDemand({ ...deps, db: busy });
  expect(await locked.ensureFresh('AAPL.US')).toMatch(/^Could not refresh AAPL: .*daily API limit reached/);
  expect(logs.some((l) => /^warn AAPL\.US: could not record the error: SQLITE_BUSY/.test(l))).toBe(true);
});

it('different codes are checked independently', async () => {
  fake.data.history['BTC-USD.CC'] = [eodRow('2026-11-01', 70000), eodRow('2026-11-02', 71000)];
  await Promise.all([od.ensureFresh('AAPL.US'), od.ensureFresh('BTC-USD.CC')]);
  expect(eodRequests('AAPL.US')).toHaveLength(1);
  expect(eodRequests('BTC-USD.CC')).toHaveLength(1);
  expect(getBars(db, 'BTC-USD.CC', { adjusted: false })).toHaveLength(2);
});

it('without EODHD it requests nothing and says why', async () => {
  const off = createOnDemand({ ...deps, provider: () => null });
  expect(await off.ensureFresh('AAPL.US')).toBe(NEEDS_EODHD);
  expect(fake.requests).toHaveLength(0);
});

it('ignores IDX codes', async () => {
  expect(await od.ensureFresh('BBCA')).toBeNull();
  expect(await od.ensureFresh('JKSE.INDX')).toBeNull();
  expect(fake.requests).toHaveLength(0);
});
