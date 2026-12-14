import { describe, expect, it, vi } from 'vitest';
import { barAt, getBars } from '../../../src/main/db/bars';
import { lastRun, startRun } from '../../../src/main/db/sync-runs';
import { getSyncState, setSyncError } from '../../../src/main/db/sync-state';
import { enableFlow } from '../../../src/main/flow/settings';
import type { Log } from '../../../src/main/log';
import type { FlowSource } from '../../../src/shared/foreign-flow';
import type { SyncProgress } from '../../../src/main/sync/context';
import { isSyncRunning, runSync } from '../../../src/main/sync/run';
import { bulkRow, eodRow, makeEnv, NOW, symbolRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const listCalls = (env: Env) => env.fake.requests.filter((u) => u.pathname === '/api/exchange-symbol-list/JK').length;
const froms = (env: Env, symbol: string) => env.eod(symbol).map((u) => u.searchParams.get('from'));

it('the first run lists symbols, backfills and records the run', async () => {
  const env = makeEnv();
  const r = await runSync(env.deps);
  expect(r).toMatchObject({ status: 'ok', kind: 'backfill', apiCalls: 8, latestDate: 20261009, failures: [],
    updatedCodes: ['ASII', 'BBCA', 'JKSE.INDX', 'TLKM'] });
  expect(lastRun(env.db)).toMatchObject({ id: r.runId, kind: 'backfill', status: 'ok', apiCalls: 8, finished: '2026-10-12T11:00:00.000Z' });
});

it('the next trading day takes the bulk path for 301 calls', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  env.addTradingDay('2026-10-12');
  expect(await runSync(env.deps)).toMatchObject({ status: 'ok', kind: 'daily', apiCalls: 301, latestDate: 20261012 });
});

it('a refused foreign-flow step leaves the run as it would be without it', async () => {
  // Two identical environments, each after its first sync, then one new trading day and the feature on.
  const prepare = async () => {
    const env = makeEnv();
    await runSync(env.deps);
    enableFlow(env.db);
    env.addTradingDay('2026-10-12');
    return env;
  };
  const envA = await prepare();
  const envB = await prepare();
  const refusing: FlowSource = { day: async () => ({ kind: 'refused', status: 403 }) };
  const a = await runSync(envA.deps);
  const b = await runSync({ ...envB.deps, flow: refusing, sleep: async () => {} });
  expect([b.status, b.kind, b.failures, b.updatedCodes, b.apiCalls]).toEqual([a.status, a.kind, a.failures, a.updatedCodes, a.apiCalls]);
  expect(b.message).toBe(`${a.message}; foreign flow: refused by idx.co.id, 8 days still missing`);
  expect(lastRun(envB.db)).toMatchObject({ status: a.status, message: b.message });
});

it('a run that ended early has no foreign-flow part', async () => {
  const env = makeEnv();
  enableFlow(env.db);
  env.fake.override = () => new Response('Unauthorized', { status: 401 });
  const asked: number[] = [];
  const r = await runSync({ ...env.deps, flow: { day: async (d) => { asked.push(d); return { kind: 'empty' }; } }, sleep: async () => {} });
  expect(r.status).toBe('auth_error');
  expect(r.message).not.toContain('foreign flow');
  expect(asked).toEqual([]);
});

it('a second call while a run is in flight returns the same promise', async () => {
  const env = makeEnv();
  const a = runSync(env.deps);
  const b = runSync(env.deps);
  expect(b).toBe(a);
  expect(isSyncRunning()).toBe(true);
  await a;
  expect(isSyncRunning()).toBe(false);
  expect(listCalls(env)).toBe(1);
});

it('401 ends the run as auth_error without retrying or leaking the token', async () => {
  const env = makeEnv();
  env.fake.override = () => new Response('Unauthorized', { status: 401 });
  const r = await runSync(env.deps);
  expect(r.status).toBe('auth_error');
  expect(r.message).toBe('EODHD 401 on exchange-symbol-list/JK: token invalid or plan does not include this endpoint');
  expect(env.fake.requests).toHaveLength(1);
  expect(lastRun(env.db)).toMatchObject({ status: 'auth_error', apiCalls: 1 });
  expect(JSON.stringify([lastRun(env.db), env.logs])).not.toContain('SECRET123');
});

it('402 (daily API limit reached) ends the run failed: no retry, no further request, no per-item failure', async () => {
  const env = makeEnv();
  // Enough extra stocks so the backfill has more codes than EODHD's pool (8) runs at once.
  for (const code of ['AAAA', 'BBBB', 'CCCC', 'DDDD', 'EEEE', 'FFFF', 'GGGG', 'HHHH']) {
    env.fake.data.symbols.push(symbolRow(code));
    env.fake.data.history[`${code}.JK`] = [eodRow('2026-10-09', 1000)];
  }
  env.fake.override = (u) => (u.pathname.startsWith('/api/eod/') ? new Response('Payment Required', { status: 402 }) : undefined);
  const r = await runSync(env.deps);
  expect(r).toMatchObject({ status: 'failed', kind: 'noop', apiCalls: 9, failures: [] });
  expect(r.message).toMatch(/^EODHD 402 on eod\/\S+: daily API limit reached; the sync will resume after the quota resets$/);
  // The symbol list and the eight histories already in flight, each tried once; the remaining codes are never requested.
  expect(env.fake.requests).toHaveLength(9);
  expect(env.db.prepare('SELECT COUNT(*) FROM sync_state WHERE error IS NOT NULL').pluck().get()).toBe(0);
  expect(lastRun(env.db)).toMatchObject({ status: 'failed', apiCalls: 9, message: r.message });
});

it('a network failure ends as network_error and the next run resumes the backfill', async () => {
  const env = makeEnv();
  env.fake.override = (u) => {
    if (u.pathname === '/api/eod/TLKM.JK') throw new TypeError('fetch failed');
    return undefined;
  };
  expect((await runSync(env.deps)).status).toBe('network_error');
  // The calls spent before the failure are recorded: symbols, three histories and five tries for TLKM.
  expect(lastRun(env.db)).toMatchObject({ status: 'network_error', apiCalls: 9 });
  env.fake.override = null;
  env.fake.requests.length = 0;
  expect((await runSync(env.deps)).status).toBe('ok');
  expect(froms(env, 'TLKM.JK')).toEqual(['2015-01-01']);
  expect(env.eod('BBCA.JK')).toHaveLength(0);
});

it('a run left running by a crash is marked interrupted', async () => {
  const env = makeEnv();
  const stale = startRun(env.db, '2026-10-12T10:00:00.000Z');
  await runSync(env.deps);
  expect(env.db.prepare('SELECT status, finished FROM sync_runs WHERE id = ?').get(stale))
    .toEqual({ status: 'interrupted', finished: '2026-10-12T11:00:00.000Z' });
});

it('a new listing in the bulk response is backfilled in the same run', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  env.fake.data.symbols.push(symbolRow('NEWC'));
  env.fake.data.history['NEWC.JK'] = [eodRow('2026-10-09', 1000), eodRow('2026-10-12', 1010)];
  env.addTradingDay('2026-10-12');
  env.fake.data.bulk['2026-10-12'].push(bulkRow('NEWC', '2026-10-12', 1010));
  env.fake.requests.length = 0;
  const r = await runSync(env.deps);
  expect(listCalls(env)).toBe(1);
  expect(froms(env, 'NEWC.JK')).toEqual(['2015-01-01']);
  expect(getBars(env.db, 'NEWC', { adjusted: false })).toHaveLength(2);
  expect(r.updatedCodes).toContain('NEWC');
});

it('a failed symbol refresh after the bulk update is one failed item: the run goes on and ends partial', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  env.addTradingDay('2026-10-12');
  env.fake.data.bulk['2026-10-12'].push(bulkRow('NEWC', '2026-10-12', 1010));
  env.fake.data.splits['2026-10-12'] = [{ code: 'TLKM', exchange: 'JK', date: '2026-10-12', split: '5.000000/1.000000' }];
  env.fake.override = (u) => (u.pathname === '/api/exchange-symbol-list/JK' ? new Response('', { status: 500 }) : undefined);
  const r = await runSync(env.deps);
  expect(r).toMatchObject({ status: 'partial', kind: 'daily', latestDate: 20261012,
    failures: ['symbols: EODHD 500 on exchange-symbol-list/JK after 5 tries'] });
  // 301 for the bulk date, 5 tries for the symbol list, then the split's refetch still runs.
  expect(lastRun(env.db)).toMatchObject({ status: 'partial', apiCalls: 307 });
  expect(getSyncState(env.db, 'TLKM')?.lastFullFetch).toBe(NOW.toISOString());
});

it('a bulk date that is not published yet stores nothing and ends partial', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  env.addTradingDay('2026-10-12', { bulk: false });
  expect(await runSync(env.deps)).toMatchObject({ status: 'partial', kind: 'daily', apiCalls: 101, latestDate: 20261009,
    updatedCodes: [], failures: ['JKSE.INDX: bulk 2026-10-12: not yet available'],
    message: 'daily: 0 codes updated, data through 20261009; 1 failed, first: JKSE.INDX: bulk 2026-10-12: not yet available' });
});

it('a ticker an earlier run left with an error is caught up before the bulk update, which skips it', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  setSyncError(env.db, 'BBCA', 'EODHD 500 on eod/BBCA.JK after 5 tries');
  env.addTradingDay('2026-10-12');
  env.fake.requests.length = 0;
  expect(await runSync(env.deps)).toMatchObject({ status: 'ok', kind: 'daily', apiCalls: 302 });
  expect(froms(env, 'BBCA.JK')).toEqual(['2026-10-09']);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastDate: 20261012, error: null });
  expect(barAt(env.db, 'BBCA', 20261012)?.close).toBe(7570);
});

it('a failed corp-action refetch stays queued and succeeds on the next run', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  env.addTradingDay('2026-10-12');
  env.fake.data.splits['2026-10-12'] = [{ code: 'TLKM', exchange: 'JK', date: '2026-10-12', split: '5.000000/1.000000' }];
  env.fake.override = (u) => (u.pathname === '/api/eod/TLKM.JK' && u.searchParams.get('from') === '2015-01-01'
    ? new Response('', { status: 500 }) : undefined);
  const r1 = await runSync(env.deps);
  expect(r1.status).toBe('partial');
  expect(getSyncState(env.db, 'TLKM')).toMatchObject({ lastFullFetch: null, error: 'EODHD 500 on eod/TLKM.JK after 5 tries' });
  env.fake.override = null;
  expect((await runSync(env.deps)).status).toBe('ok');
  expect(getSyncState(env.db, 'TLKM')).toMatchObject({ lastFullFetch: '2026-10-12T11:00:00.000Z', error: null });
});

it('a split on D is refetched in the same run and the stored history takes the new adjustment', async () => {
  const env = makeEnv();
  await runSync(env.deps);
  for (const r of env.fake.data.history['TLKM.JK']) r.adjusted_close = (r.close as number) / 5;
  env.addTradingDay('2026-10-12', { close: { 'TLKM.JK': 614 } });
  env.fake.data.splits['2026-10-12'] = [{ code: 'TLKM', exchange: 'JK', date: '2026-10-12', split: '5.000000/1.000000' }];
  env.fake.requests.length = 0;
  expect((await runSync(env.deps)).status).toBe('ok');
  expect(froms(env, 'TLKM.JK')).toEqual(['2015-01-01']);
  expect(barAt(env.db, 'TLKM', 20261009)?.adjClose).toBe(612);
  expect(env.db.prepare("SELECT COUNT(*) AS n FROM bars_daily WHERE code = 'TLKM' AND suspect = 1").get()).toEqual({ n: 0 });
  expect(getSyncState(env.db, 'TLKM')?.lastFullFetch).toBe(NOW.toISOString());
});

it('the codes option backfills only those codes and then catches them up per ticker', async () => {
  const env = makeEnv();
  expect(await runSync(env.deps, { codes: ['BBCA'] })).toMatchObject({ status: 'ok', kind: 'backfill', apiCalls: 3 });
  expect(env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/')).map((u) => u.pathname))
    .toEqual(['/api/eod/JKSE.INDX', '/api/eod/BBCA.JK']);
  env.addTradingDay('2026-10-12');
  expect(await runSync(env.deps, { codes: ['BBCA'] })).toMatchObject({ status: 'ok', kind: 'gap', apiCalls: 1, latestDate: 20261009 });
  expect(getBars(env.db, 'BBCA', { adjusted: false }).at(-1)?.t).toBe(20261012);
});

it('progress events carry phase, counts and api calls', async () => {
  const env = makeEnv();
  const events: SyncProgress[] = [];
  const r = await runSync({ ...env.deps, onProgress: (p) => events.push(p) });
  expect(events).toContainEqual(expect.objectContaining({ phase: 'backfill', done: 4, total: 4 }));
  expect(events.every((e) => e.apiCalls <= r.apiCalls)).toBe(true);
});

it('an unexpected error ends the run as failed and releases the lock', async () => {
  const env = makeEnv();
  const spy = vi.spyOn(env.provider, 'listSymbols').mockRejectedValue(new Error('boom'));
  expect(await runSync(env.deps)).toMatchObject({ status: 'failed', message: 'boom' });
  expect(isSyncRunning()).toBe(false);
  spy.mockRestore();
  expect((await runSync(env.deps)).status).toBe('ok');
});

describe('a sync_runs write that fails is reported in the result, never thrown', () => {
  const refuse = (env: Env, op: 'INSERT' | 'UPDATE', message: string) =>
    env.db.exec(`CREATE TRIGGER refuse BEFORE ${op} ON sync_runs BEGIN SELECT RAISE(ABORT, '${message}'); END`);

  it.each([
    ['closing a stale run', (env: Env) => {
      startRun(env.db, '2026-10-12T10:00:00.000Z');
      refuse(env, 'UPDATE', 'database is locked');
    }, 'database is locked'],
    ['opening the run', (env: Env) => refuse(env, 'INSERT', 'database or disk is full'), 'database or disk is full'],
  ])('%s: the run ends failed before any request', async (_name, setup, message) => {
    const env = makeEnv();
    setup(env);
    await expect(runSync(env.deps)).resolves.toMatchObject({ runId: 0, status: 'failed', kind: 'noop', apiCalls: 0, message });
    expect(isSyncRunning()).toBe(false);
    expect(env.fake.requests).toHaveLength(0);
  });

  it('closing the run: the stored data stays, the result says failed and the next run marks it interrupted', async () => {
    const env = makeEnv();
    refuse(env, 'UPDATE', 'database or disk is full');
    const r = await runSync(env.deps);
    expect(r).toMatchObject({ status: 'failed', kind: 'backfill', apiCalls: 8, latestDate: 20261009,
      message: 'backfill: 4 codes updated, data through 20261009; could not record the run: database or disk is full' });
    expect(r.runId).toBeGreaterThan(0);
    env.db.exec('DROP TRIGGER refuse');
    expect((await runSync(env.deps)).status).toBe('ok');
    expect(env.db.prepare('SELECT status FROM sync_runs WHERE id = ?').get(r.runId)).toEqual({ status: 'interrupted' });
  });

  it('closing the run after a run-ending error: the error keeps its own status', async () => {
    const env = makeEnv();
    env.fake.override = () => new Response('Unauthorized', { status: 401 });
    refuse(env, 'UPDATE', 'database or disk is full');
    expect(await runSync(env.deps)).toMatchObject({ status: 'auth_error', message: 'EODHD 401 on exchange-symbol-list/JK: '
      + 'token invalid or plan does not include this endpoint; could not record the run: database or disk is full' });
  });
});

describe('a logger that throws cannot change the outcome', () => {
  const fail = (): never => {
    throw new Error('EBUSY: resource busy or locked, open idx-chart.log');
  };
  const broken: Log = { info: fail, warn: fail, error: fail };

  it('a clean run stays ok', async () => {
    const env = makeEnv();
    expect(await runSync({ ...env.deps, log: broken })).toMatchObject({ status: 'ok', kind: 'backfill', apiCalls: 8 });
    expect(lastRun(env.db)?.status).toBe('ok');
  });

  it('a run-ending error keeps its own status and message', async () => {
    const env = makeEnv();
    env.fake.override = () => new Response('Unauthorized', { status: 401 });
    expect(await runSync({ ...env.deps, log: broken })).toMatchObject({ status: 'auth_error',
      message: 'EODHD 401 on exchange-symbol-list/JK: token invalid or plan does not include this endpoint' });
    expect(lastRun(env.db)?.status).toBe('auth_error');
  });

  it('a per-item failure stays partial', async () => {
    const env = makeEnv();
    env.fake.override = (u) => (u.pathname === '/api/eod/TLKM.JK' ? new Response('', { status: 500 }) : undefined);
    expect(await runSync({ ...env.deps, log: broken })).toMatchObject({ status: 'partial',
      failures: ['TLKM: EODHD 500 on eod/TLKM.JK after 5 tries'] });
  });
});
