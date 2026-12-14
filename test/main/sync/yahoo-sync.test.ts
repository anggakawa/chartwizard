// Whole sync runs against the fake Yahoo Finance: a provider with no bulk day, no market-wide corporate actions and no
// sectors, whose prices arrive split-adjusted.
import { afterEach, expect, it } from 'vitest';
import { getBars } from '../../../src/main/db/bars';
import { getSnapshotInfo, listSnapshot } from '../../../src/main/db/companies';
import { liveInfo } from '../../../src/main/db/live';
import { openDb, type Db } from '../../../src/main/db/open';
import { listTickers } from '../../../src/main/db/tickers';
import type { Log } from '../../../src/main/log';
import { createYahooProvider } from '../../../src/main/providers/yahoo';
import { refreshSnapshot } from '../../../src/main/sync/snapshot';
import { runSync } from '../../../src/main/sync/run';
import { INDEX_CODE } from '../../../src/shared/data-types';
import { createFakeYahoo, quoteRow, screenerRow, sessionTs, type YahooBar } from '../../helpers/fake-yahoo';

/** 18:00 WIB on Monday 2026-10-12: the session has closed. */
const NOW = new Date('2026-10-12T11:00:00.000Z');
const DATES = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];
const FIRST: Record<string, number> = { '^JKSE': 7000, 'BBCA.JK': 7500, 'TLKM.JK': 3000 };
const bar = (date: string, close: number): YahooBar => ({ date, open: close, high: close + 10, low: close - 10, close, volume: 1_000_000 });

let db: Db;
afterEach(() => db?.close());

function setup() {
  db = openDb(':memory:');
  const fake = createFakeYahoo({
    bars: Object.fromEntries(Object.entries(FIRST).map(([s, c]) => [s, DATES.map((d, i) => bar(d, c + 10 * i))])),
    splits: {},
    quotes: [screenerRow('BBCA'), screenerRow('TLKM')],
    live: {},
    noAdjClose: ['^JKSE'],
  });
  let now = NOW;
  const provider = createYahooProvider({ token: '', fetch: fake.fetch, sleep: async () => {}, now: () => now });
  const log: Log = { info: () => {}, warn: () => {}, error: () => {} };
  const deps = { db, provider, now: () => now, log };
  const addDay = (date: string, close: (symbol: string, last: number) => number = (_s, last) => last + 10) => {
    for (const [symbol, bars] of Object.entries(fake.data.bars)) bars.push(bar(date, close(symbol, bars.at(-1)!.close)));
  };
  return { fake, deps, addDay, setNow: (d: Date) => { now = d; } };
}

const closes = (code: string, adjusted = false) => getBars(db, code, { adjusted }).map(b => [b.t, b.c]);

it('a first sync backfills every listed stock and the index from the chart endpoint', async () => {
  const { fake, deps } = setup();
  expect(await runSync(deps)).toMatchObject({ status: 'ok', latestDate: 20261009 });
  expect(listTickers(db).filter(t => t.active).map(t => t.code).sort()).toEqual(['BBCA', INDEX_CODE, 'TLKM']);
  expect(closes('BBCA')).toEqual([[20261005, 7500], [20261006, 7510], [20261007, 7520], [20261008, 7530], [20261009, 7540]]);
  expect(closes(INDEX_CODE).at(-1)).toEqual([20261009, 7040]);
  // No bulk endpoint: the stocks and the index each have their own chart request.
  expect(new Set(fake.requests.filter(r => r.url.pathname.startsWith('/v8/')).map(r => r.url.pathname)))
    .toEqual(new Set(['/v8/finance/chart/BBCA.JK', '/v8/finance/chart/TLKM.JK', `/v8/finance/chart/${encodeURIComponent('^JKSE')}`]));
});

it('the next day\'s sync adds the new bars per ticker, and today\'s bar waits for the close', async () => {
  const { deps, addDay, setNow } = setup();
  await runSync(deps);
  addDay('2026-10-12');
  addDay('2026-10-13');
  // 10:00 WIB on the 13th: the 12th is final, the 13th still trading.
  setNow(new Date('2026-10-13T03:00:00.000Z'));
  expect(await runSync(deps)).toMatchObject({ status: 'ok', latestDate: 20261012 });
  expect(closes('TLKM').slice(-2)).toEqual([[20261009, 3040], [20261012, 3050]]);
  setNow(new Date('2026-10-13T11:00:00.000Z'));
  expect(await runSync(deps)).toMatchObject({ status: 'ok', latestDate: 20261013 });
  expect(closes('TLKM').at(-1)).toEqual([20261013, 3060]);
});

it('a split refetches the history: stored prices stay as traded and the adjusted series stays continuous', async () => {
  const { fake, deps, addDay, setNow } = setup();
  await runSync(deps);
  // A 5:1 split of BBCA from the 12th: it trades at a fifth of the price, and Yahoo re-adjusts every earlier bar.
  addDay('2026-10-12', (s, last) => (s === 'BBCA.JK' ? 1510 : last + 10));
  fake.data.splits['BBCA.JK'] = [{ date: '2026-10-12', numerator: 5, denominator: 1 }];
  setNow(new Date('2026-10-13T11:00:00.000Z'));
  expect(await runSync(deps)).toMatchObject({ status: 'ok', latestDate: 20261012 });
  expect(closes('BBCA')).toEqual([[20261005, 7500], [20261006, 7510], [20261007, 7520], [20261008, 7530], [20261009, 7540], [20261012, 1510]]);
  expect(closes('BBCA', true)).toEqual([[20261005, 1500], [20261006, 1502], [20261007, 1504], [20261008, 1506], [20261009, 1508], [20261012, 1510]]);
  // The refetched volume is split-adjusted, as EODHD's is.
  expect(getBars(db, 'BBCA', { adjusted: false })[0].v).toBe(5_000_000);
});

it('stores live bars from the quote endpoint during the session', async () => {
  const { fake, deps, setNow } = setup();
  await runSync(deps);
  const ts = sessionTs('2026-10-12') + 3 * 3600;     // 12:00 WIB
  fake.data.live = { 'BBCA.JK': quoteRow('BBCA.JK', ts, 7600), 'TLKM.JK': quoteRow('TLKM.JK', ts, 3100), '^JKSE': quoteRow('^JKSE', ts, 7100, { regularMarketVolume: 0 }) };
  setNow(new Date((ts + 60) * 1000));
  expect(await runSync(deps, { live: true })).toMatchObject({ status: 'ok' });
  expect(liveInfo(db)).toMatchObject({ date: 20261012, asOf: ts });
});

it('the company snapshot has market cap, EPS and dividend yield but no sectors', async () => {
  const { deps } = setup();
  expect(await refreshSnapshot({ ...deps, runId: 0 })).toBe('fetched');
  expect(getSnapshotInfo(db)).toMatchObject({ count: 2, error: null });
  expect(listSnapshot(db).map(s => [s.code, s.marketCap, s.sector])).toEqual([['BBCA', 1e14, null], ['TLKM', 1e14, null]]);
});
