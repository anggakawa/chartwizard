import { beforeEach, describe, expect, it, vi } from 'vitest';
import { barAt, getBars, latestDate } from '../../../src/main/db/bars';
import { actionDates } from '../../../src/main/db/corp-actions';
import { erroredCodes, getSyncState, requireFullFetch, setSyncError } from '../../../src/main/db/sync-state';
import { universeCodes } from '../../../src/main/db/tickers';
import { backfillPending } from '../../../src/main/sync/backfill';
import { catchUp } from '../../../src/main/sync/catchup';
import { CALENDAR_PROBE_CODE } from '../../../src/main/sync/config';
import { dailyUpdate } from '../../../src/main/sync/daily';
import { backfilledEnv, bulkRow, eodRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

let env: Env;
beforeEach(async () => {
  env = await backfilledEnv();
});
const bulkReqs = (type: string | null) =>
  env.fake.requests.filter((u) => u.pathname === '/api/eod-bulk-last-day/JK' && u.searchParams.get('type') === type);
const froms = (symbol: string) => env.eod(symbol).map((u) => u.searchParams.get('from'));
const dates = (code: string) => getBars(env.db, code, { adjusted: false }).map((b) => b.t);
const DAYS = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-19',
  '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-26'];

it('one missing date takes the bulk path: 1 discovery call plus 300 for bulk, splits and dividends', async () => {
  env.addTradingDay('2026-10-12');
  env.fake.data.bulk['2026-10-12'] = env.fake.data.bulk['2026-10-12'].map((r) => (r.code === 'ASII' ? { ...r, volume: 0 } : r));
  const before = env.provider.callsUsed;
  const ctx = env.ctx();
  expect(await dailyUpdate(ctx)).toEqual({ path: 'bulk', newCodes: [] });
  expect(env.provider.callsUsed - before).toBe(301);
  expect(froms('JKSE.INDX')).toEqual(['2026-10-10']);
  expect(env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/'))).toHaveLength(1);
  expect([bulkReqs(null), bulkReqs('splits'), bulkReqs('dividends')].map((r) => r.length)).toEqual([1, 1, 1]);
  expect(barAt(env.db, 'BBCA', 20261012)).toMatchObject({ close: 7570, suspect: false });
  expect(barAt(env.db, 'ASII', 20261012)).toBeNull();
  expect(getSyncState(env.db, 'ASII')?.lastDate).toBe(20261009); // a dropped zero-volume row moves nothing
  expect(ctx.updated.has('ASII')).toBe(false);
  expect(latestDate(env.db)).toBe(20261012);
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
});

it('a ticker whose per-ticker fetch failed is not advanced by the bulk path; catchUp later fills the gap', async () => {
  env.addTradingDay('2026-10-12');
  setSyncError(env.db, 'BBCA', 'EODHD 503 on eod/BBCA.JK after 5 tries');
  await dailyUpdate(env.ctx());
  expect(barAt(env.db, 'BBCA', 20261012)).toBeNull();
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261009);
  await catchUp(env.ctx(), erroredCodes(env.db, universeCodes(env.db)));
  expect(froms('BBCA.JK')).toEqual(['2026-10-09']);
  expect(barAt(env.db, 'BBCA', 20261012)).not.toBeNull();
  expect(getSyncState(env.db, 'BBCA')?.error).toBeNull();
});

it('a ticker whose last_date lags the index is caught up from its own last_date instead of taking the bulk row', async () => {
  // A full-fetch reply that ended two trading days early leaves BBCA at 2026-10-07 while the rest reach 2026-10-09.
  const full = env.fake.data.history['BBCA.JK'];
  env.fake.data.history['BBCA.JK'] = full.slice(0, 5);
  requireFullFetch(env.db, 'BBCA');
  await backfillPending(env.ctx());
  env.fake.data.history['BBCA.JK'] = full;
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261007);
  env.addTradingDay('2026-10-12');
  env.fake.requests.length = 0;
  const before = env.provider.callsUsed;
  const ctx = env.ctx();
  expect(await dailyUpdate(ctx)).toEqual({ path: 'bulk', newCodes: [] });
  expect(froms('BBCA.JK')).toEqual(['2026-10-07']);
  expect(dates('BBCA')).toEqual([20261001, 20261002, 20261005, 20261006, 20261007, 20261008, 20261009, 20261012]);
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
  expect(ctx.updated.has('BBCA')).toBe(true);
  expect(env.eod('TLKM.JK')).toHaveLength(0);
  expect(barAt(env.db, 'TLKM', 20261012)).toMatchObject({ close: 3070 });
  expect(env.provider.callsUsed - before).toBe(302);
});

it('a ticker missing from one bulk day is caught up per ticker instead of skipping that day', async () => {
  env.addTradingDay('2026-10-12');
  env.addTradingDay('2026-10-13');
  env.fake.data.bulk['2026-10-12'] = env.fake.data.bulk['2026-10-12'].filter((r) => r.code !== 'ASII');
  expect((await dailyUpdate(env.ctx())).path).toBe('bulk');
  expect(froms('ASII.JK')).toEqual(['2026-10-09']);
  expect(dates('ASII').slice(-3)).toEqual([20261009, 20261012, 20261013]);
  expect(env.eod('BBCA.JK')).toHaveLength(0);
  expect(latestDate(env.db)).toBe(20261013);
});

it('a ticker already ahead of the index cursor takes the bulk row without a per-ticker call', async () => {
  env.addTradingDay('2026-10-12');
  await dailyUpdate(env.ctx({ codes: ['BBCA'] }));
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
  env.fake.requests.length = 0;
  const before = env.provider.callsUsed;
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: [] });
  expect(env.provider.callsUsed - before).toBe(301);
  expect(env.eod('BBCA.JK')).toHaveLength(0);
  expect(latestDate(env.db)).toBe(20261012);
});

it('a 5xx on the discovery call is recorded on JKSE.INDX and the update returns none', async () => {
  env.addTradingDay('2026-10-12');
  env.fake.override = (u) => (u.pathname === '/api/eod/JKSE.INDX' ? new Response('', { status: 500 }) : undefined);
  const ctx = env.ctx();
  expect(await dailyUpdate(ctx)).toEqual({ path: 'none', newCodes: [] });
  expect(ctx.failures).toEqual(['JKSE.INDX: discovery: EODHD 500 on eod/JKSE.INDX after 5 tries']);
  expect(getSyncState(env.db, 'JKSE.INDX')?.error).toBe('discovery: EODHD 500 on eod/JKSE.INDX after 5 tries');
  expect(bulkReqs(null)).toHaveLength(0);
});

it('before 17:00 WIB the JKSE.INDX row dated today is ignored', async () => {
  env.addTradingDay('2026-10-12');
  env.deps.now = () => new Date('2026-10-12T03:00:00Z'); // 10:00 WIB
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'none', newCodes: [] });
  expect(latestDate(env.db)).toBe(20261009);
  expect(bulkReqs(null)).toHaveLength(0);
});

it('a split on D is stored, exempts that move from suspect, and queues a full refetch', async () => {
  env.addTradingDay('2026-10-12', { close: { 'TLKM.JK': 612, 'BBCA.JK': 12100 } });
  env.fake.data.splits['2026-10-12'] = [{ code: 'TLKM', exchange: 'JK', date: '2026-10-12', split: '5.000000/1.000000' }];
  await dailyUpdate(env.ctx());
  expect(actionDates(env.db, 'TLKM')).toEqual(new Set([20261012]));
  expect(getSyncState(env.db, 'TLKM')?.lastFullFetch).toBeNull();
  expect(barAt(env.db, 'TLKM', 20261012)?.suspect).toBe(false);
  expect(barAt(env.db, 'BBCA', 20261012)?.suspect).toBe(true);
});

it('bulk rows dated an earlier day mean D is not yet published: nothing is written and the cursor stays', async () => {
  env.addTradingDay('2026-10-12');
  const ready = env.fake.data.bulk['2026-10-12'];
  env.fake.data.bulk['2026-10-12'] = ready.map((r) => ({ ...r, date: '2026-10-09' }));
  const ctx = env.ctx();
  await dailyUpdate(ctx);
  expect(latestDate(env.db)).toBe(20261009);
  expect(barAt(env.db, 'BBCA', 20261012)).toBeNull();
  expect(bulkReqs('splits')).toHaveLength(0);
  expect(ctx.failures).toEqual(['JKSE.INDX: bulk 2026-10-12: not yet available']);
  expect(getSyncState(env.db, 'JKSE.INDX')?.error).toBe('bulk 2026-10-12: not yet available');
  env.fake.data.bulk['2026-10-12'] = ready;
  await dailyUpdate(env.ctx());
  expect(latestDate(env.db)).toBe(20261012);
  expect(getSyncState(env.db, 'JKSE.INDX')?.error).toBeNull();
});

it('an empty bulk day with later index dates switches to the per-ticker path', async () => {
  env.addTradingDay('2026-10-12');
  env.addTradingDay('2026-10-13');
  env.fake.data.bulk['2026-10-12'] = env.fake.data.bulk['2026-10-12'].map((r) => ({ ...r, date: '2026-10-09' }));
  const ctx = env.ctx();
  expect(await dailyUpdate(ctx)).toEqual({ path: 'gap', newCodes: [] });
  expect(latestDate(env.db)).toBe(20261013);
  expect(barAt(env.db, 'BBCA', 20261012)).not.toBeNull();
  expect(ctx.failures).toEqual([]);
});

it('a bulk date failing after 5 tries stops the loop at that date', async () => {
  env.addTradingDay('2026-10-12');
  env.addTradingDay('2026-10-13');
  env.fake.override = (u) =>
    u.pathname === '/api/eod-bulk-last-day/JK' && !u.searchParams.has('type') && u.searchParams.get('date') === '2026-10-13'
      ? new Response('', { status: 500 })
      : undefined;
  const ctx = env.ctx();
  await dailyUpdate(ctx);
  expect(latestDate(env.db)).toBe(20261012);
  expect(barAt(env.db, 'BBCA', 20261013)).toBeNull();
  expect(ctx.failures).toEqual(['JKSE.INDX: bulk 2026-10-13: EODHD 500 on eod-bulk-last-day/JK 2026-10-13 after 5 tries']);
});

it('codes unknown to tickers come back as new listings and are not written; non-universe codes are ignored', async () => {
  env.addTradingDay('2026-10-12');
  env.fake.data.bulk['2026-10-12'].push(bulkRow('NEWC', '2026-10-12', 1000), bulkRow('XWAR', '2026-10-12', 50));
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: ['NEWC'] });
  expect(barAt(env.db, 'NEWC', 20261012)).toBeNull();
  expect(barAt(env.db, 'XWAR', 20261012)).toBeNull();
});

it('a new listing seen on several bulk dates is reported once, in first-seen order', async () => {
  env.addTradingDay('2026-10-12');
  env.addTradingDay('2026-10-13');
  env.fake.data.bulk['2026-10-12'].push(bulkRow('NEWB', '2026-10-12', 900), bulkRow('NEWA', '2026-10-12', 800));
  env.fake.data.bulk['2026-10-13'].push(bulkRow('NEWA', '2026-10-13', 810), bulkRow('NEWB', '2026-10-13', 910));
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: ['NEWB', 'NEWA'] });
});

it('discovery keeps only index rows after the stored cursor, even from a reply that ignores `from`', async () => {
  env.addTradingDay('2026-10-12');
  env.fake.override = (u) => (u.pathname === '/api/eod/JKSE.INDX' ? Response.json(env.fake.data.history['JKSE.INDX']) : undefined);
  const before = env.provider.callsUsed;
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: [] });
  expect(env.provider.callsUsed - before).toBe(301);
  expect(latestDate(env.db)).toBe(20261012);
});

it('a flat JKSE.INDX holiday copy after the cursor is not a new trading date', async () => {
  env.fake.data.history['JKSE.INDX'].push(eodRow('2026-10-12', 7060, { high: 7060, low: 7060, volume: 0 }));
  const before = env.provider.callsUsed;
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'none', newCodes: [] });
  expect(env.provider.callsUsed - before).toBe(1);
  expect(latestDate(env.db)).toBe(20261009);
});

it('the first new JKSE.INDX bar is checked for a suspect move against the stored index bar', async () => {
  env.addTradingDay('2026-10-12', { close: { 'JKSE.INDX': 20000 } });
  await dailyUpdate(env.ctx());
  expect(barAt(env.db, 'JKSE.INDX', 20261012)?.suspect).toBe(true);
});

it('an inactive common stock in the bulk response is reported for a symbol refresh, not written', async () => {
  env.db.prepare("UPDATE tickers SET active = 0 WHERE code = 'TLKM'").run();
  env.addTradingDay('2026-10-12');
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: ['TLKM'] });
  expect(barAt(env.db, 'TLKM', 20261012)).toBeNull();
});

it("more than 10 missing dates uses per-ticker history from each ticker's last stored date", async () => {
  for (const d of DAYS) env.addTradingDay(d, { bulk: false });
  const before = env.provider.callsUsed;
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'gap', newCodes: [] });
  expect(bulkReqs(null)).toHaveLength(0);
  for (const s of ['ASII.JK', 'BBCA.JK', 'TLKM.JK']) expect(froms(s)).toEqual(['2026-10-09']);
  expect(env.provider.callsUsed - before).toBe(4);
  expect(latestDate(env.db)).toBe(20261026);
  expect(getBars(env.db, 'BBCA', { adjusted: false })).toHaveLength(18);
});

it('exactly 10 missing dates still uses the bulk path', async () => {
  for (const d of DAYS.slice(0, 10)) env.addTradingDay(d);
  expect((await dailyUpdate(env.ctx())).path).toBe('bulk');
  expect(bulkReqs(null)).toHaveLength(10);
  expect(latestDate(env.db)).toBe(20261023);
});

it('a provider without bulk (bulkDay returns null) falls back to the per-ticker path', async () => {
  env.addTradingDay('2026-10-12');
  vi.spyOn(env.provider, 'bulkDay').mockResolvedValue(null);
  expect((await dailyUpdate(env.ctx())).path).toBe('gap');
  expect(latestDate(env.db)).toBe(20261012);
  expect(barAt(env.db, 'BBCA', 20261012)).not.toBeNull();
});

it('no new JKSE.INDX date costs one call and writes nothing', async () => {
  const before = env.provider.callsUsed;
  expect(await dailyUpdate(env.ctx())).toEqual({ path: 'none', newCodes: [] });
  expect(env.provider.callsUsed - before).toBe(1);
});

it('the codes option skips discovery and catches up only those codes', async () => {
  env.addTradingDay('2026-10-12');
  expect(await dailyUpdate(env.ctx({ codes: ['BBCA'] }))).toEqual({ path: 'gap', newCodes: [] });
  expect(env.fake.requests.map((u) => u.pathname)).toEqual(['/api/eod/BBCA.JK']);
  expect(latestDate(env.db)).toBe(20261009);
});

describe('a weekday that the new JKSE.INDX rows skip', () => {
  /** EODHD's JKSE.INDX history lacks a few real sessions (2020-03-24 and 2020-05-29). */
  const dropIndexDay = (date: string) => {
    env.fake.data.history['JKSE.INDX'] = env.fake.data.history['JKSE.INDX'].filter((r) => r.date !== date);
  };
  const eodCalls = () => env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/'))
    .map((u) => `${u.pathname.slice('/api/eod/'.length)} ${u.searchParams.get('from')}`);
  const bulkDates = () => bulkReqs(null).map((u) => u.searchParams.get('date'));

  it('that the stocks traded sends every ticker down the per-ticker path, so the hole is filled', async () => {
    expect(CALENDAR_PROBE_CODE).toBe('BBCA');
    for (const d of ['2026-10-12', '2026-10-13', '2026-10-14']) env.addTradingDay(d);
    dropIndexDay('2026-10-13');
    const before = env.provider.callsUsed;
    const ctx = env.ctx();
    expect(await dailyUpdate(ctx)).toEqual({ path: 'gap', newCodes: [] });
    // Discovery, one probe from the skipped weekday, then every stock from its own last date.
    expect(eodCalls()).toEqual(['JKSE.INDX 2026-10-10', 'BBCA.JK 2026-10-13', 'ASII.JK 2026-10-09', 'BBCA.JK 2026-10-09', 'TLKM.JK 2026-10-09']);
    expect(bulkReqs(null)).toHaveLength(0);
    expect(env.provider.callsUsed - before).toBe(5);
    expect(dates('BBCA').slice(-4)).toEqual([20261009, 20261012, 20261013, 20261014]);
    expect(barAt(env.db, 'ASII', 20261013)).toMatchObject({ close: 5080 });
    expect(dates('JKSE.INDX').slice(-3)).toEqual([20261009, 20261012, 20261014]);
    expect(latestDate(env.db)).toBe(20261014);
    expect(ctx.failures).toEqual([]);
    expect(env.logs.filter((line) => line.startsWith('warn '))).toEqual(
      ['warn JKSE.INDX lacks 2026-10-13, which BBCA traded: every ticker is caught up per ticker']);
    expect(await dailyUpdate(env.ctx())).toEqual({ path: 'none', newCodes: [] });
  });

  it('past GAP_BULK_MAX dates the per-ticker path is taken without a probe', async () => {
    for (const d of [...DAYS, '2026-10-27']) env.addTradingDay(d, { bulk: false });
    dropIndexDay('2026-10-14');
    const before = env.provider.callsUsed;
    expect(await dailyUpdate(env.ctx())).toEqual({ path: 'gap', newCodes: [] });
    expect(eodCalls()).toEqual(['JKSE.INDX 2026-10-10', 'ASII.JK 2026-10-09', 'BBCA.JK 2026-10-09', 'TLKM.JK 2026-10-09']);
    expect(env.provider.callsUsed - before).toBe(4);
    expect(dates('BBCA')).toContain(20261014);
  });

  it('that the stocks did not trade either is a holiday: the bulk path runs, for one extra call', async () => {
    // Monday 2026-10-12 is skipped between the cursor (Friday) and the first new row; BBCA's zero-volume filler row is no session.
    env.fake.data.history['BBCA.JK'].push(eodRow('2026-10-12', 7560, { volume: 0 }));
    env.addTradingDay('2026-10-13');
    dropIndexDay('2026-10-12');
    const before = env.provider.callsUsed;
    expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: [] });
    expect(eodCalls()).toEqual(['JKSE.INDX 2026-10-10', 'BBCA.JK 2026-10-12']);
    expect(env.provider.callsUsed - before).toBe(302);
    expect(bulkDates()).toEqual(['2026-10-13']);
    expect(dates('BBCA').slice(-2)).toEqual([20261009, 20261013]);
    expect(latestDate(env.db)).toBe(20261013);
  });

  it('a probe that fails as an item logs one warning and the run keeps the index-only calendar', async () => {
    for (const d of ['2026-10-12', '2026-10-13', '2026-10-14']) env.addTradingDay(d);
    dropIndexDay('2026-10-13');
    env.fake.override = (u) => (u.pathname === '/api/eod/BBCA.JK' ? new Response('Ticker Not Found.', { status: 404 }) : undefined);
    const before = env.provider.callsUsed;
    const ctx = env.ctx();
    expect(await dailyUpdate(ctx)).toEqual({ path: 'bulk', newCodes: [] });
    expect(env.logs.filter((line) => line.startsWith('warn '))).toEqual(['warn calendar probe failed: EODHD 404 on eod/BBCA.JK']);
    expect(ctx.failures).toEqual([]);
    expect(env.provider.callsUsed - before).toBe(602);
    expect(bulkDates()).toEqual(['2026-10-12', '2026-10-14']);
    expect(latestDate(env.db)).toBe(20261014);
  });

  it('a probe that fails with a run-ending error ends the update before any bulk request', async () => {
    for (const d of ['2026-10-12', '2026-10-13', '2026-10-14']) env.addTradingDay(d);
    dropIndexDay('2026-10-13');
    env.fake.override = (u) => (u.pathname === '/api/eod/BBCA.JK' ? new Response('', { status: 402 }) : undefined);
    await expect(dailyUpdate(env.ctx())).rejects.toMatchObject({ kind: 'quota' });
    expect(bulkReqs(null)).toHaveLength(0);
    expect(latestDate(env.db)).toBe(20261009);
  });

  it('no probe without a skipped weekday up to the newest new index date, whatever the clock says', async () => {
    env.addTradingDay('2026-10-12');
    env.addTradingDay('2026-10-13');
    // 18:00 WIB on Friday 2026-10-16: the index has not published Wednesday to Friday yet, and those days are not looked at.
    env.deps.now = () => new Date('2026-10-16T11:00:00Z');
    const before = env.provider.callsUsed;
    expect(await dailyUpdate(env.ctx())).toEqual({ path: 'bulk', newCodes: [] });
    expect(eodCalls()).toEqual(['JKSE.INDX 2026-10-10']);
    expect(env.provider.callsUsed - before).toBe(601);
  });
});
