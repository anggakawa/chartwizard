import { beforeEach, expect, it } from 'vitest';
import { setSetting } from '../../../src/main/db/settings';
import { erroredCodes, getSyncState, pendingFullFetch, requireFullFetch } from '../../../src/main/db/sync-state';
import { universeCodes } from '../../../src/main/db/tickers';
import { backfillPending } from '../../../src/main/sync/backfill';
import { catchUp } from '../../../src/main/sync/catchup';
import { dailyUpdate } from '../../../src/main/sync/daily';
import { runSync } from '../../../src/main/sync/run';
import { backfilledEnv, eodRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

// The stored bars end on 2026-10-09; these dates are measured from there.
const LATER = new Date('2026-11-20T11:00:00.000Z'); // 42 days without a bar: past DORMANT_AFTER_DAYS
const RECHECK = new Date('2026-12-21T11:00:00.000Z'); // 31 days after LATER: past DORMANT_RECHECK_DAYS

let env: Env;
beforeEach(async () => {
  env = await backfilledEnv();
});
const at = (d: Date) => {
  env.deps.now = () => d;
};
const gone = (code: string) => (u: URL) => (u.pathname === `/api/eod/${code}.JK` ? new Response('', { status: 404 }) : undefined);

it('a stock without a bar for over 30 days whose fetch fails is marked dormant, not failed', async () => {
  at(LATER);
  env.fake.override = gone('BBCA');
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA']);
  expect(ctx.failures).toEqual([]);
  expect(ctx.dormant).toEqual(['BBCA']);
  expect(ctx.failed.has('BBCA')).toBe(true);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ dormantSince: LATER.toISOString(), lastDate: 20261009 });
  expect(getSyncState(env.db, 'BBCA')?.error).not.toBeNull();
});

it('a recent stock whose fetch fails is still a failure', async () => {
  env.fake.override = gone('BBCA');
  const ctx = env.ctx();
  await catchUp(ctx, ['BBCA']);
  expect(ctx.failures).toHaveLength(1);
  expect(ctx.dormant).toEqual([]);
  expect(getSyncState(env.db, 'BBCA')?.dormantSince).toBeNull();
});

it('an empty history for a delisted stock queued for a full fetch makes it dormant', async () => {
  at(LATER);
  requireFullFetch(env.db, 'BBCA');
  env.fake.data.history['BBCA.JK'] = [];
  const ctx = env.ctx();
  await backfillPending(ctx);
  expect(ctx.failures).toEqual([]);
  expect(ctx.dormant).toEqual(['BBCA']);
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastFullFetch: null, dormantSince: LATER.toISOString() });
});

it('a dormant stock is left alone for 30 days, then checked once', async () => {
  at(LATER);
  env.fake.override = gone('BBCA');
  await catchUp(env.ctx(), ['BBCA']);
  env.fake.requests.length = 0;

  // Within the 30 days: no catch-up, no backfill, no request.
  at(new Date('2026-12-01T11:00:00.000Z'));
  expect(erroredCodes(env.db, universeCodes(env.db), env.deps.now())).toEqual([]);
  requireFullFetch(env.db, 'BBCA');
  expect(pendingFullFetch(env.db, universeCodes(env.db), env.deps.now())).toEqual([]);
  const quiet = env.ctx();
  await catchUp(quiet, ['BBCA']);
  await backfillPending(quiet);
  expect(env.fake.requests).toEqual([]);

  // After 30 days it is tried again; another failure keeps it dormant from that check on, still not a failure.
  at(RECHECK);
  const ctx = env.ctx();
  await backfillPending(ctx);
  expect(env.eod('BBCA.JK')).toHaveLength(1);
  expect(ctx.failures).toEqual([]);
  expect(getSyncState(env.db, 'BBCA')?.dormantSince).toBe(RECHECK.toISOString());
});

it('a dormant stock that trades again wakes up on a successful check', async () => {
  at(LATER);
  env.fake.override = gone('BBCA');
  await catchUp(env.ctx(), ['BBCA']);
  env.fake.override = null;
  env.fake.data.history['BBCA.JK'].push(eodRow('2026-12-18', 7700));

  at(RECHECK);
  const ctx = env.ctx();
  await catchUp(ctx, erroredCodes(env.db, universeCodes(env.db), env.deps.now()));
  expect(getSyncState(env.db, 'BBCA')).toMatchObject({ lastDate: 20261218, error: null, dormantSince: null });
  expect(ctx.dormant).toEqual([]);
});

it('a traded bulk row for a dormant stock wakes it before the 30 days are up', async () => {
  at(LATER);
  env.fake.override = gone('BBCA');
  await catchUp(env.ctx(), ['BBCA']);
  env.fake.override = null;
  // One new date, stored from the bulk endpoint; its BBCA row traded.
  env.addTradingDay('2026-11-20');
  expect(await dailyUpdate(env.ctx())).toMatchObject({ path: 'bulk' });
  expect(getSyncState(env.db, 'BBCA')?.dormantSince).toBeNull();
  expect(erroredCodes(env.db, universeCodes(env.db), env.deps.now())).toEqual(['BBCA']);
});

it('a run whose only trouble is dormant stocks is ok and says so', async () => {
  at(LATER);
  env.fake.override = gone('BBCA');
  // A failure recorded earlier puts BBCA on the catch-up list of the run.
  await catchUp(env.ctx(), ['BBCA']);
  env.db.prepare("UPDATE sync_state SET dormant_since = NULL WHERE code = 'BBCA'").run();
  // The weekly US membership refresh is not due, as in the other run tests.
  setSetting(env.db, 'universe.US.at', LATER.toISOString());
  const r = await runSync(env.deps);
  expect(r.failures).toEqual([]);
  expect(r.status).toBe('ok');
  expect(r.message).toContain('1 dormant, checked again in 30 days: BBCA (no bars since 2026-10-09)');
});
