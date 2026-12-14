import { beforeEach, expect, it } from 'vitest';
import { barAt, getBars } from '../../../src/main/db/bars';
import { upsertCorpActions } from '../../../src/main/db/corp-actions';
import { erroredCodes, getSyncState, requireFullFetch } from '../../../src/main/db/sync-state';
import { universeCodes } from '../../../src/main/db/tickers';
import { backfillPending, fullFetch } from '../../../src/main/sync/backfill';
import { catchUp, catchUpOne } from '../../../src/main/sync/catchup';
import { createCtx } from '../../../src/main/sync/context';
import type { SyncProgress } from '../../../src/main/sync/context';
import { refreshSymbols } from '../../../src/main/sync/symbols';
import { backfilledEnv, eodRow, symbolRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

let env: Env;
beforeEach(async () => {
  env = await backfilledEnv();
});
const froms = (symbol: string) => env.eod(symbol).map((u) => u.searchParams.get('from'));
const suspectAt = (code: string, date: number) => barAt(env.db, code, date)?.suspect;

it('appends only rows after the last stored date, fetching from that date', async () => {
  env.addTradingDay('2026-10-12', { bulk: false });
  env.addTradingDay('2026-10-13', { bulk: false });
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA']);
  expect(froms('BBCA.JK')).toEqual(['2026-10-09']);
  expect(getBars(env.db, 'BBCA', { adjusted: false }).map((b) => b.t).slice(-3)).toEqual([20261009, 20261012, 20261013]);
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261013);
  expect(ctx.updated.has('BBCA')).toBe(true);
});

it('a changed adjustment factor on the overlap bar triggers a full refetch', async () => {
  for (const r of env.fake.data.history['BBCA.JK']) r.adjusted_close = (r.close as number) * 0.98; // dividend inside the gap
  env.addTradingDay('2026-10-12', { bulk: false });
  await catchUp(env.ctx(), ['BBCA']);
  expect(froms('BBCA.JK')).toEqual(['2026-10-09', '2015-01-01']);
  expect(barAt(env.db, 'BBCA', 20261001)?.adjClose).toBeCloseTo(7350, 6);
});

it('an adjustment factor that moved by less than the tolerance does not refetch', async () => {
  env.fake.data.history['BBCA.JK'][6].adjusted_close = (env.fake.data.history['BBCA.JK'][6].close as number) * (1 + 1e-7);
  env.addTradingDay('2026-10-12', { bulk: false });
  await catchUp(env.ctx(), ['BBCA']);
  expect(froms('BBCA.JK')).toEqual(['2026-10-09']);
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
});

it('a failed refetch after a factor change keeps the stored bars and leaves the ticker queued for a full fetch', async () => {
  for (const r of env.fake.data.history['BBCA.JK']) r.adjusted_close = (r.close as number) * 0.98;
  env.fake.override = (u) => (u.pathname === '/api/eod/BBCA.JK' && u.searchParams.get('from') === '2015-01-01' ? new Response('', { status: 503 }) : undefined);
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA']);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastFullFetch: null, error: 'EODHD 503 on eod/BBCA.JK after 5 tries' });
  expect(barAt(env.db, 'BBCA', 20261001)?.adjClose).toBe(7500); // the stored history is untouched
  expect(ctx.failed.has('BBCA')).toBe(true);
  // backfillPending owns it from here, so a later catch-up leaves it alone.
  env.fake.override = null;
  env.fake.requests.length = 0;
  await catchUp(env.ctx(), ['BBCA']);
  expect(env.fake.requests).toEqual([]);
});

it('a missing overlap row in the reply triggers a full refetch', async () => {
  // A zero-volume filler row is dropped by the cleaning, so the bar dated the last stored date does not come back.
  env.fake.data.history['BBCA.JK'][6].volume = 0;
  await catchUp(env.ctx(), ['BBCA']);
  expect(froms('BBCA.JK')).toEqual(['2026-10-09', '2015-01-01']);
});

it('a missing stored overlap bar triggers a full refetch', async () => {
  env.db.prepare("DELETE FROM bars_daily WHERE code = 'BBCA' AND date = 20261009").run();
  await catchUp(env.ctx(), ['BBCA']);
  expect(froms('BBCA.JK')).toEqual(['2026-10-09', '2015-01-01']);
  expect(barAt(env.db, 'BBCA', 20261009)).not.toBeNull();
});

it('a failure records sync_state.error and a later catch-up clears it', async () => {
  env.addTradingDay('2026-10-12', { bulk: false });
  env.fake.override = (u) => (u.pathname === '/api/eod/BBCA.JK' ? new Response('', { status: 503 }) : undefined);
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA', 'TLKM']);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastDate: 20261009, error: 'EODHD 503 on eod/BBCA.JK after 5 tries' });
  expect(getSyncState(env.db, 'TLKM')?.lastDate).toBe(20261012);
  expect(erroredCodes(env.db, universeCodes(env.db))).toEqual(['BBCA']);
  expect(ctx.failures).toEqual(['BBCA: EODHD 503 on eod/BBCA.JK after 5 tries']);
  env.fake.override = null;
  await catchUp(env.ctx(), erroredCodes(env.db, universeCodes(env.db)));
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastDate: 20261012, error: null });
});

it('a successful catch-up with nothing new still clears an earlier error', async () => {
  env.fake.override = (u) => (u.pathname === '/api/eod/BBCA.JK' ? new Response('', { status: 503 }) : undefined);
  await catchUp(env.ctx(), ['BBCA']);
  expect(getSyncState(env.db, 'BBCA')?.error).not.toBeNull();
  env.fake.override = null;
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA']);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastDate: 20261009, error: null });
  expect(ctx.updated.has('BBCA')).toBe(false);
});

it('a network failure ends the catch-up instead of being recorded per code', async () => {
  env.addTradingDay('2026-10-12', { bulk: false });
  env.fake.override = (u) => {
    if (u.pathname === '/api/eod/TLKM.JK') throw new TypeError('fetch failed');
    return undefined;
  };
  await expect(catchUp(env.ctx(), ['BBCA', 'TLKM'])).rejects.toMatchObject({ kind: 'network' });
  expect(getSyncState(env.db, 'TLKM')).toMatchObject({ lastDate: 20261009, error: null });
});

it('a ticker with no stored bars catches up from 2015-01-01', async () => {
  env.fake.data.symbols.push(symbolRow('NEWC'));
  env.fake.data.history['NEWC.JK'] = [];
  await refreshSymbols(env.ctx());
  await backfillPending(env.ctx());
  expect(getSyncState(env.db, 'NEWC')).toMatchObject({ lastDate: null, error: null });
  env.fake.data.history['NEWC.JK'].push(eodRow('2026-10-12', 1000));
  await catchUp(env.ctx(), ['NEWC']);
  expect(froms('NEWC.JK')).toEqual(['2015-01-01', '2015-01-01']);
  expect(getBars(env.db, 'NEWC', { adjusted: false })).toHaveLength(1);
});

it('a catch-up before 17:00 WIB leaves out the bar dated today', async () => {
  env.addTradingDay('2026-10-12', { bulk: false });
  env.addTradingDay('2026-10-13', { bulk: false });
  env.deps.now = () => new Date('2026-10-13T03:00:00Z'); // 10:00 WIB on 2026-10-13
  await catchUp(env.ctx(), ['BBCA']);
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
  expect(barAt(env.db, 'BBCA', 20261013)).toBeNull();
});

it('skips JKSE.INDX and codes already fully fetched or failed in this run', async () => {
  const ctx = env.ctx();
  ctx.fullyFetched.add('BBCA');
  ctx.failed.add('TLKM');
  await catchUp(ctx, ['JKSE.INDX', 'ASII', 'BBCA', 'TLKM']);
  expect(env.fake.requests.map((u) => u.pathname)).toEqual(['/api/eod/ASII.JK']);
});

it('leaves a code queued for a full fetch, or without a sync_state row, to backfillPending', async () => {
  requireFullFetch(env.db, 'TLKM');
  await catchUp(env.ctx(), ['TLKM', 'XWAR']);
  expect(env.fake.requests).toEqual([]);
});

it('marks a fresh bar suspect when its adjusted close jumps from the last stored bar, unless a corp action explains it', async () => {
  env.addTradingDay('2026-10-12', { bulk: false, close: { 'BBCA.JK': 20000, 'TLKM.JK': 20000 } }); // BBCA 7560 -> 20000, TLKM 3060 -> 20000
  upsertCorpActions(env.db, [{ code: 'TLKM', date: 20261012, type: 'split', value: '1:5' }]);
  await catchUp(env.ctx(), ['BBCA', 'TLKM']);
  expect(suspectAt('BBCA', 20261012)).toBe(true);
  expect(suspectAt('TLKM', 20261012)).toBe(false);
  expect(suspectAt('BBCA', 20261009)).toBe(false);
});

it('reports catchup progress per finished code', async () => {
  const events: SyncProgress[] = [];
  await catchUp(createCtx({ ...env.deps, onProgress: (p) => events.push(p) }), ['JKSE.INDX', 'ASII', 'BBCA']);
  expect(events.map(({ phase, done, total }) => ({ phase, done, total }))).toEqual([
    { phase: 'catchup', done: 1, total: 2 },
    { phase: 'catchup', done: 2, total: 2 },
  ]);
  expect(events.at(-1)?.apiCalls).toBe(2);
});

const PRE_CLOSE = new Date('2026-10-12T03:00:00.000Z'); // 10:00 WIB on 2026-10-12: the session may still be open

it('fullFetch drops a row dated today before the close, unless the provisional rule says otherwise', async () => {
  env.fake.data.history['BBCA.JK'].push(eodRow('2026-10-12', 9000));
  env.deps.now = () => PRE_CLOSE;
  await fullFetch(env.ctx(), 'BBCA');
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261009);
  await fullFetch(env.ctx({ provisional: () => null }), 'BBCA');
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
});

it('catchUpOne drops a row dated today before the close, unless the provisional rule says otherwise', async () => {
  env.addTradingDay('2026-10-12', { bulk: false });
  env.deps.now = () => PRE_CLOSE;
  await catchUpOne(env.ctx(), 'BBCA');
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261009);
  await catchUpOne(env.ctx({ provisional: () => null }), 'BBCA');
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261012);
});

it.each(['GSPC.INDX', 'BTC-USD.CC'])('fullFetch and catchUpOne keep a zero-volume row of the benchmark %s, as for an index', async (code) => {
  env.fake.data.history[code] = [
    eodRow('2026-10-01', 100),
    eodRow('2026-10-02', 110, { volume: 0 }),
    eodRow('2026-10-05', 120),
  ];
  await fullFetch(env.ctx(), code);
  expect(getBars(env.db, code, { adjusted: false }).map((b) => b.t)).toEqual([20261001, 20261002, 20261005]);
  env.fake.data.history[code].push(eodRow('2026-10-06', 130, { volume: 0 }), eodRow('2026-10-07', 140));
  await catchUpOne(env.ctx(), code);
  expect(getBars(env.db, code, { adjusted: false }).map((b) => b.t)).toEqual([20261001, 20261002, 20261005, 20261006, 20261007]);
});

it('catchUp still skips JKSE.INDX only: a benchmark of another market is caught up', async () => {
  env.fake.data.history['GSPC.INDX'] = [eodRow('2026-10-01', 100)];
  await fullFetch(env.ctx(), 'GSPC.INDX');
  env.fake.requests.length = 0;
  env.fake.data.history['GSPC.INDX'].push(eodRow('2026-10-02', 110));
  await catchUp(env.ctx(), ['JKSE.INDX', 'GSPC.INDX']);
  expect(env.eod('JKSE.INDX')).toEqual([]);
  expect(env.eod('GSPC.INDX')).toHaveLength(1);
});
