import { beforeEach, expect, it, vi } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { flowDayStatuses, storeFlowDay } from '../../../src/main/db/foreign-flow';
import { replaceLiveBars } from '../../../src/main/db/live';
import { getSetting } from '../../../src/main/db/settings';
import { disableFlow, enableFlow, flowView } from '../../../src/main/flow/settings';
import { KEYS } from '../../../src/main/settings-keys';
import type { SyncOptions } from '../../../src/main/sync/context';
import { addDaysYmd } from '../../../src/main/sync/dates';
import { flowUpdate } from '../../../src/main/sync/flow';
import { INDEX_CODE } from '../../../src/shared/data-types';
import type { FlowDayResult, FlowSource } from '../../../src/shared/foreign-flow';
import { backfilledEnv, NOW } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const DATES = [20261001, 20261002, 20261005, 20261006, 20261007, 20261008, 20261009];

let env: Env;
let asked: number[];
let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;
const some: FlowDayResult = { kind: 'rows', rows: [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }] };
const fake = (answer: (date: number) => FlowDayResult): FlowSource => ({
  day: async (d) => {
    asked.push(d);
    return answer(d);
  },
});
const run = async (src: FlowSource | undefined, opts?: SyncOptions) => {
  env.deps.flow = src;
  env.deps.sleep = sleep;
  const ctx = env.ctx(opts);
  await flowUpdate(ctx);
  return ctx;
};
const indexBar = (date: number) => ({ code: INDEX_CODE, date, open: 7000, high: 7010, low: 6990, close: 7000, adjClose: 7000, volume: 0, suspect: false });

beforeEach(async () => {
  env = await backfilledEnv();
  enableFlow(env.db);
  asked = [];
  sleep = vi.fn(async () => {});
});

it('does nothing when off, without a source, or for a codes-limited run', async () => {
  disableFlow(env.db);
  await run(fake(() => some));
  enableFlow(env.db);
  await run(undefined);
  await run(fake(() => some), { codes: ['BBCA'] });
  expect(asked).toEqual([]);
  expect(getSetting(env.db, KEYS.flowAttempt)).toBeNull();
});

it('asks newest first, pausing between requests and not after the last', async () => {
  const progress: string[] = [];
  env.deps.onProgress = (p) => progress.push(`${p.phase} ${p.done}/${p.total}`);
  const ctx = await run(fake(() => some));
  expect(asked).toEqual([20261009, 20261008, 20261007, 20261006, 20261005, 20261002, 20261001]);
  expect(sleep).toHaveBeenCalledTimes(6);
  expect(sleep).toHaveBeenCalledWith(3000);
  expect(ctx.flowNote).toBe('foreign flow: 7 days stored');
  expect(progress).toEqual(['flow 1/7', 'flow 2/7', 'flow 3/7', 'flow 4/7', 'flow 5/7', 'flow 6/7', 'flow 7/7']);
  expect(flowView(env.db)).toMatchObject({ stored: 7, wanted: 7, through: 20261009, lastAttempt: { outcome: 'ok', stored: 7, message: 'stored 7 days', at: Math.floor(NOW.getTime() / 1000) } });
});

it('says 1 day for a single day', async () => {
  storeAllBut(20261009);
  const ctx = await run(fake(() => some));
  expect(ctx.flowNote).toBe('foreign flow: 1 day stored');
  expect(flowView(env.db).lastAttempt?.message).toBe('stored 1 day');
});

it('asks for at most 15 days a run', async () => {
  const extra: number[] = [];
  for (let d = 20261012; extra.length < 20; d = addDaysYmd(d, 1)) {
    const weekday = new Date(Date.UTC(Math.floor(d / 10000), (Math.floor(d / 100) % 100) - 1, d % 100)).getUTCDay();
    if (weekday !== 0 && weekday !== 6) extra.push(d);
  }
  upsertBars(env.db, extra.map(indexBar));
  enableFlow(env.db);
  await run(fake(() => some));
  expect(asked).toHaveLength(15);
  expect(asked[0]).toBeGreaterThan(asked[14]);
});

it('turning the feature off during the step stops the requests, and the attempt records what was stored', async () => {
  const ctx = await run(fake(() => {
    if (asked.length === 2) disableFlow(env.db);
    return some;
  }));
  expect(asked).toEqual([20261009, 20261008]);
  expect(ctx.flowNote).toBe('foreign flow: 2 days stored');
  expect(flowView(env.db)).toMatchObject({ enabled: false, stored: 2, lastAttempt: { outcome: 'ok', stored: 2, message: 'stored 2 days' } });
});

it('turning the feature off during the pause stops the next request', async () => {
  sleep.mockImplementation(async () => { disableFlow(env.db); });
  const ctx = await run(fake(() => some));
  expect(asked).toEqual([20261009]);
  expect(ctx.flowNote).toBe('foreign flow: 1 day stored');
});

it('a refusal ends the loop and keeps what was stored', async () => {
  const ctx = await run(fake((d) => (d === 20261007 ? { kind: 'refused', status: 403 } : some)));
  expect(asked).toEqual([20261009, 20261008, 20261007]);
  expect(ctx.flowNote).toBe('foreign flow: refused by idx.co.id, 5 days still missing');
  expect(flowView(env.db).lastAttempt).toMatchObject({ outcome: 'refused', stored: 2, message: 'refused by idx.co.id (HTTP 403)' });
  expect(ctx.failures).toEqual([]);
});

it('a failure ends the loop the same way', async () => {
  const ctx = await run(fake(() => ({ kind: 'failed', message: 'HTTP 500' })));
  expect(asked).toEqual([20261009]);
  expect(ctx.flowNote).toBe('foreign flow: HTTP 500, 7 days still missing');
  expect(flowView(env.db).lastAttempt).toMatchObject({ outcome: 'failed', stored: 0, message: 'HTTP 500' });
});

it('a source that throws is a failure, not a throw', async () => {
  const ctx = await run({
    day: async () => {
      throw new Error('boom');
    },
  });
  expect(ctx.flowNote).toBe('foreign flow: boom, 7 days still missing');
  expect(ctx.failures).toEqual([]);
  expect(flowView(env.db).lastAttempt).toMatchObject({ outcome: 'failed', message: 'boom' });
});

it('a recent empty day is asked for again; an old one is stored as empty', async () => {
  // Today is 2026-10-12: 10-05 and later are recent.
  await run(fake(() => ({ kind: 'empty' })));
  expect(flowDayStatuses(env.db, 0)).toEqual(new Map([[20261002, 'empty'], [20261001, 'empty']]));
  asked.length = 0;
  await run(fake(() => ({ kind: 'empty' })));
  expect(asked).toEqual([20261009, 20261008, 20261007, 20261006, 20261005]);
});

it('a run where nothing is published yet says so', async () => {
  storeAllBut(20261009);
  const ctx = await run(fake(() => ({ kind: 'empty' })));
  expect(ctx.flowNote).toBe('foreign flow: not published yet');
  expect(flowView(env.db).lastAttempt).toMatchObject({ outcome: 'ok', stored: 0, message: 'not published yet' });
});

it('with every day stored it is idle and asks nothing', async () => {
  await run(fake(() => some));
  asked.length = 0;
  const ctx = await run(fake(() => some));
  expect(asked).toEqual([]);
  expect(ctx.flowNote).toBeNull();
  expect(flowView(env.db).lastAttempt).toMatchObject({ outcome: 'idle', stored: 0, message: 'nothing to download' });
});

it('a live bar for today does not make today a wanted day', async () => {
  replaceLiveBars(env.db, [{ code: INDEX_CODE, date: 20261012, open: 7000, high: 7010, low: 6990, close: 7000, adjClose: 7000, volume: 0, asOf: 1_791_800_000 }]);
  await run(fake(() => some));
  expect(asked).not.toContain(20261012);
});

function storeAllBut(skip: number): void {
  for (const d of DATES) if (d !== skip) storeFlowDay(env.db, d, some.kind === 'rows' ? some.rows : [], env.deps.now().toISOString());
}
