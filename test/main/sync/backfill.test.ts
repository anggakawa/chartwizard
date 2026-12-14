import { expect, it } from 'vitest';
import type { PatternHit } from '../../../src/shared/types';
import { getBars } from '../../../src/main/db/bars';
import { listPatterns, replaceTickerPatterns, staleTickers } from '../../../src/main/db/patterns';
import { getSyncState, pendingFullFetch, requireFullFetch } from '../../../src/main/db/sync-state';
import { universeCodes } from '../../../src/main/db/tickers';
import { ProviderError } from '../../../src/main/providers/types';
import { backfillPending } from '../../../src/main/sync/backfill';
import { createCtx, handleItemError } from '../../../src/main/sync/context';
import type { SyncProgress } from '../../../src/main/sync/context';
import { refreshSymbols } from '../../../src/main/sync/symbols';
import { backfilledEnv, eodRow, makeEnv, symbolRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const eodPaths = (env: Env) => env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/')).map((u) => u.pathname);

it('refreshSymbols stores every JK symbol plus JKSE.INDX and returns the added codes', async () => {
  const env = makeEnv();
  expect(await refreshSymbols(env.ctx())).toEqual(['BBCA', 'TLKM', 'ASII', 'XWAR']);
  expect(universeCodes(env.db)).toEqual(['JKSE.INDX', 'ASII', 'BBCA', 'TLKM']);
});

it('refreshSymbols reactivates a listed ticker and queues it for a full refetch', async () => {
  const env = await backfilledEnv();
  env.db.prepare("UPDATE tickers SET active = 0 WHERE code = 'TLKM'").run();
  await refreshSymbols(env.ctx());
  expect(universeCodes(env.db)).toContain('TLKM');
  expect(getSyncState(env.db, 'TLKM')?.lastFullFetch).toBeNull();
});

it('refreshSymbols reactivates a non-universe ticker without giving it a sync_state row', async () => {
  const env = await backfilledEnv();
  env.db.prepare("UPDATE tickers SET active = 0 WHERE code = 'XWAR'").run();
  await refreshSymbols(env.ctx());
  expect(getSyncState(env.db, 'XWAR')).toBeNull();
});

it('refreshSymbols drops the cached patterns of a ticker the symbol list no longer lists', async () => {
  const env = await backfilledEnv();
  const hit: PatternHit = {
    kind: 'classic',
    name: 'double-bottom',
    bias: 'bullish',
    status: 'confirmed',
    startIdx: 0,
    endIdx: 1,
    points: [{ idx: 0, price: 3000, role: 'start' }],
    score: 0.8,
  };
  replaceTickerPatterns(env.db, { code: 'TLKM', tf: 'D', engineVersion: 'v', computedThrough: 20261009, barDates: [20261008, 20261009], hits: [hit], liveAsOf: null });
  expect(listPatterns(env.db, 'D', 'v').map((p) => p.code)).toEqual(['TLKM']);
  env.fake.data.symbols = env.fake.data.symbols.filter((s) => s.Code !== 'TLKM');
  await refreshSymbols(env.ctx());
  expect(universeCodes(env.db)).not.toContain('TLKM');
  expect(listPatterns(env.db, 'D', 'v')).toEqual([]);
});

it('refreshSymbols warns and deactivates nothing when the symbol list looks truncated', async () => {
  const env = await backfilledEnv();
  env.fake.data.symbols = [symbolRow('BBCA')];
  await refreshSymbols(env.ctx());
  expect(universeCodes(env.db)).toEqual(['JKSE.INDX', 'ASII', 'BBCA', 'TLKM']);
  expect(env.logs).toEqual(['warn symbol list looks truncated (1 listed), so no ticker was deactivated']);
});

it('backfillPending fetches JKSE.INDX first, then every common stock from 2015-01-01', async () => {
  const env = makeEnv();
  const ctx = env.ctx();
  await refreshSymbols(ctx);
  expect(await backfillPending(ctx)).toBe(4);
  expect(eodPaths(env)).toEqual(['/api/eod/JKSE.INDX', '/api/eod/ASII.JK', '/api/eod/BBCA.JK', '/api/eod/TLKM.JK']);
  expect(env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/')).every((u) => u.searchParams.get('from') === '2015-01-01')).toBe(true);
  expect(getSyncState(env.db, 'BBCA')).toEqual({ code: 'BBCA', firstDate: 20261001, lastDate: 20261009, lastFullFetch: '2026-10-12T11:00:00.000Z', error: null, dormantSince: null });
  expect([...ctx.fullyFetched].sort()).toEqual(['ASII', 'BBCA', 'JKSE.INDX', 'TLKM']);
  expect(await backfillPending(env.ctx())).toBe(0);
});

it('backfill progress counts finished codes and the api calls made since the context was created', async () => {
  const env = makeEnv();
  await refreshSymbols(env.ctx());
  const events: SyncProgress[] = [];
  await backfillPending(createCtx({ ...env.deps, onProgress: (p) => events.push(p) }));
  expect(events.map((e) => e.done)).toEqual([1, 2, 3, 4]);
  expect(events.at(-1)).toEqual({ phase: 'backfill', done: 4, total: 4, apiCalls: 4 });
});

it('zero-volume rows are dropped for stocks and kept for JKSE.INDX', async () => {
  const env = makeEnv();
  env.fake.data.history['BBCA.JK'][3].volume = 0; // 2026-10-06 holiday filler
  await refreshSymbols(env.ctx());
  await backfillPending(env.ctx());
  expect(getBars(env.db, 'BBCA', { adjusted: false }).map((b) => b.t)).toEqual([20261001, 20261002, 20261005, 20261007, 20261008, 20261009]);
  expect(getBars(env.db, 'JKSE.INDX', { adjusted: false })).toHaveLength(7); // every index row has volume 0
});

it('a network failure aborts the backfill and the next call fetches only the remaining codes', async () => {
  const env = makeEnv();
  await refreshSymbols(env.ctx());
  env.fake.override = (u) => {
    if (u.pathname === '/api/eod/TLKM.JK') throw new TypeError('fetch failed');
    return undefined;
  };
  await expect(backfillPending(env.ctx())).rejects.toMatchObject({ kind: 'network' });
  env.fake.override = null;
  env.fake.requests.length = 0;
  expect(await backfillPending(env.ctx())).toBe(1);
  expect(eodPaths(env)).toEqual(['/api/eod/TLKM.JK']);
});

it('a 500 on one code records sync_state.error and the others complete', async () => {
  const env = makeEnv();
  const ctx = env.ctx();
  await refreshSymbols(ctx);
  env.fake.override = (u) => (u.pathname === '/api/eod/TLKM.JK' ? new Response('', { status: 500 }) : undefined);
  expect(await backfillPending(ctx)).toBe(3);
  expect(getSyncState(env.db, 'TLKM')).toMatchObject({ lastFullFetch: null, error: 'EODHD 500 on eod/TLKM.JK after 5 tries' });
  expect(ctx.failures).toEqual(['TLKM: EODHD 500 on eod/TLKM.JK after 5 tries']);
});

it('handleItemError rethrows anything that is not an http or format ProviderError', () => {
  const env = makeEnv();
  const ctx = env.ctx();
  expect(() => handleItemError(ctx, 'BBCA', new ProviderError('auth', 'EODHD 401'))).toThrow('EODHD 401');
  expect(() => handleItemError(ctx, 'BBCA', new Error('boom'))).toThrow('boom');
  expect(ctx.failures).toEqual([]);
  expect(getSyncState(env.db, 'BBCA')).toBeNull();
});

it('an empty history for a code that already has bars keeps them and records a failure', async () => {
  const env = await backfilledEnv();
  const ctx = env.ctx();
  requireFullFetch(env.db, 'BBCA');
  env.fake.data.history['BBCA.JK'] = [];
  await backfillPending(ctx);
  expect(getBars(env.db, 'BBCA', { adjusted: false })).toHaveLength(7);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastFullFetch: null, error: 'EODHD returned no rows for BBCA' });
  expect(ctx.failures).toHaveLength(1);
});

it('a refetched history that starts after the stored first bar keeps the stored bars and stays queued', async () => {
  const env = await backfilledEnv();
  const ctx = env.ctx();
  requireFullFetch(env.db, 'BBCA');
  const full = env.fake.data.history['BBCA.JK'];
  env.fake.data.history['BBCA.JK'] = full.slice(2); // a short but valid reply that starts at 2026-10-05
  expect(await backfillPending(ctx)).toBe(0);
  expect(getBars(env.db, 'BBCA', { adjusted: false })).toHaveLength(7);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({
    firstDate: 20261001,
    lastFullFetch: null,
    error: 'EODHD history for BBCA starts at 2026-10-05, after the stored first bar 2026-10-01',
  });
  expect(ctx.failures).toEqual(['BBCA: EODHD history for BBCA starts at 2026-10-05, after the stored first bar 2026-10-01']);
  expect(pendingFullFetch(env.db, universeCodes(env.db))).toEqual(['BBCA']);

  env.fake.data.history['BBCA.JK'] = [eodRow('2026-09-30', 7490), ...full]; // starting earlier is fine
  expect(await backfillPending(env.ctx())).toBe(1);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ firstDate: 20260930, error: null });
});

it("a full refetch drops the ticker's cached patterns so it is scanned again", async () => {
  const env = await backfilledEnv();
  replaceTickerPatterns(env.db, { code: 'BBCA', tf: 'D', engineVersion: 'v', computedThrough: 20261009, barDates: [20261009], hits: [], liveAsOf: null });
  expect(staleTickers(env.db, 'D', 'v')).not.toContain('BBCA');
  requireFullFetch(env.db, 'BBCA');
  await backfillPending(env.ctx());
  expect(staleTickers(env.db, 'D', 'v')).toContain('BBCA');
});

it('a backfill before 17:00 WIB leaves out the bar dated today', async () => {
  const env = makeEnv();
  env.deps.now = () => new Date('2026-10-09T03:00:00Z'); // 10:00 WIB on 2026-10-09
  await refreshSymbols(env.ctx());
  await backfillPending(env.ctx());
  expect(getSyncState(env.db, 'BBCA')?.lastDate).toBe(20261008);
  expect(getSyncState(env.db, 'JKSE.INDX')?.lastDate).toBe(20261008);
});
