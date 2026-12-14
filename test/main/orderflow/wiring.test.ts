// Order flow end to end: the chain's order, what starts it, the 10-minute check, the daily need, the handlers and on demand.
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stateOf, storedCount, storedDays } from '../../../src/main/db/orderflow';
import { setSetting } from '../../../src/main/db/settings';
import { saveInvezgoKey, writeExtraSource, writeInvezgoSettings } from '../../../src/main/invezgo/settings';
import { doneDays } from '../../../src/main/invezgo/store';
import { createHandlers, type HandlerDeps } from '../../../src/main/ipc/handlers';
import { dailyNeed, resetDate } from '../../../src/main/orderflow/plan';
import { writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import { shouldStartOrderflow } from '../../../src/main/orderflow/trigger';
import { KEYS } from '../../../src/main/settings-keys';
import type { IdxInvoke } from '../../../src/shared/ipc';
import type { InvezgoEnd } from '../../../src/shared/invezgo';
import type { OrderflowAttempt, OrderflowPart } from '../../../src/shared/orderflow';
import { makeAppEnv, type AppEnv } from '../../helpers/app-env';
import { fakeClient } from '../../helpers/fake-arthara-client';
import { fakeInvezgo, partRow, type FakeInvezgo } from '../../helpers/fake-invezgo-client';
import { fakeSafe } from '../../helpers/fake-safe';
import { NOW } from '../../helpers/sync-env';

const KEY = 'ivz_live_test_key';
const NOTICES = fileURLToPath(new URL('../../../THIRD_PARTY_NOTICES.md', import.meta.url));
/** The sync of the test environment stores 2026-10-01 to 2026-10-09; the newest session is the 9th. */
const NEWEST = 20261009;

let env: AppEnv;
afterEach(async () => {
  await env?.ctrl.whenIdle();
  env?.cleanup();
});

/** An environment with a saved Invezgo key. `source`: the extra-data source; `flow`: order flow daily; `broker`: Invezgo's broker collection daily. */
function setup(o: { source?: 'arthara' | 'invezgo'; flow?: boolean; broker?: boolean; client?: FakeInvezgo; key?: boolean } = {}) {
  const arthara = fakeClient();
  const usage = arthara.usage;
  let artharaRuns = 0;
  arthara.usage = () => { artharaRuns++; return usage(); };
  const client = o.client ?? fakeInvezgo();
  env = makeAppEnv({ arthara: { client: arthara }, invezgo: client });
  if (o.key !== false) saveInvezgoKey(env.db, fakeSafe, KEY);
  if (o.source === 'invezgo') writeExtraSource(env.db, 'invezgo');
  if (o.broker) writeInvezgoSettings(env.db, { mode: 'daily' });
  if (o.flow !== false) writeOrderflowSettings(env.db, { mode: 'daily' });
  return { client, artharaRuns: () => artharaRuns };
}
function handlerDeps() {
  const license = { view: () => ({}), isPro: () => true, activate: vi.fn(), claim: vi.fn(), release: vi.fn(), refresh: vi.fn(), signOut: vi.fn() };
  return {
    db: env.db, ax: env.ax, of: env.of, ctrl: env.ctrl, worker: env.worker, safe: fakeSafe, appVersion: '0.1.0', noticesFile: NOTICES, log: env.deps.log,
    dialogs: { saveFile: async () => null, openFile: async () => null, confirm: async () => false, openExternal: async () => {} },
    now: () => NOW, restart: () => {}, license, addon: { view: () => ({ enabled: false, state: 'none' }), serves: () => false }, update: { check: vi.fn(), install: vi.fn(), setAuto: vi.fn() },
    mcp: { setEnabled: vi.fn(async () => {}), lastUsed: () => null, snippets: { desktopConfig: '', codeCommand: '' } },
  };
}
function handlers(): IdxInvoke {
  return createHandlers(handlerDeps() as unknown as HandlerDeps);
}

describe('the chain of extra-data runs', () => {
  it('reads the newest session of both before the history of either, and order-flow history before broker history', async () => {
    const order: string[] = [];
    const note = (what: string): void => { if (order.at(-1) !== what) order.push(what); };
    const client = fakeInvezgo({
      answer: (q) => { note(q.date === NEWEST ? 'broker newest' : 'broker history'); return [partRow(q)]; },
      orderflow: (q) => note(q.date === NEWEST ? 'flow newest' : 'flow history'),
    });
    setup({ source: 'invezgo', broker: true, client });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    await env.ctrl.whenIdle();
    expect(order).toEqual(['broker newest', 'flow newest', 'flow history', 'broker history']);
    expect(doneDays(env.ax!).size).toBe(7);
    expect(storedCount(env.of!)).toMatchObject({ stockSessions: 21, stocks: 3, first: 20261001, through: NEWEST });
    expect(env.ctrl.status().orderflow).toMatchObject({ running: false, part: null, lastAttempt: { part: 'history', ended: 'done' }, version: 2 });
  // Today's live order flow moves a counter of its own, which the tabs' fingerprint (App's `tabStatusKey`) does not read.
  const before = env.ctrl.status();
  expect(before.orderflowLive).toBe(0);
  env.ctrl.orderflowLive();
  const after = env.ctrl.status();
  expect(after.orderflowLive).toBe(1);
  expect(after.orderflow.version).toBe(before.orderflow.version);
  expect(after.orderflow.lastAttempt).toEqual(before.orderflow.lastAttempt);
  });

  it('collects order flow with Arthara as the source: after Arthara’s run, and no broker read goes to Invezgo', async () => {
    const { client, artharaRuns } = setup({ source: 'arthara' });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    await env.ctrl.whenIdle();
    expect(artharaRuns()).toBe(1);
    expect(client.asks).toHaveLength(0);
    expect(client.listCalls).toBe(0);
    expect(storedCount(env.of!).stockSessions).toBe(21);
  });

  it('makes no request with order flow off, and none without a key', async () => {
    const off = setup({ flow: false });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(await env.ctrl.startOrderflow('newest')).toBeNull();
    expect(off.client.calls).toBe(0);
    env.cleanup();
    const noKey = setup({ key: false });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(noKey.client.calls).toBe(0);
    expect(storedCount(env.of!).stockSessions).toBe(0);
  });

  it('starts no Invezgo order-flow run when the order-flow source is the add-on, even with a key saved', async () => {
    const { client } = setup();
    setSetting(env.db, KEYS.orderflowSource, 'artharaAddon');
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(await env.ctrl.startOrderflow('newest')).toBeNull();
    expect(await env.ctrl.startOrderflow('history')).toBeNull();
    expect(client.calls).toBe(0);
    expect(storedCount(env.of!).stockSessions).toBe(0);
  });

  it('ends at a run that stopped at the reserve: history is not started', async () => {
    const client = fakeInvezgo({ remaining: 2005 });
    setup({ client });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(env.ctrl.status().orderflow.lastAttempt).toMatchObject({ part: 'newest', ended: 'reserve', stored: 1 });
    expect(client.ofAsks.every((q) => q.date === NEWEST)).toBe(true);
  });

  it('is released by a settings change after a run that held the check back', async () => {
    const client = fakeInvezgo({ remaining: 2005 });
    setup({ client });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const calls = client.calls;
    await env.ctrl.maybeExtra();
    await env.ctrl.whenIdle();
    expect(client.calls).toBe(calls);            // held back for the day by `reserve`
    writeInvezgoSettings(env.db, { reserve: 0 });
    env.ctrl.orderflowChanged();
    await env.ctrl.maybeExtra();
    await env.ctrl.whenIdle();
    expect(client.calls).toBeGreaterThan(calls);
  });
});

describe('shouldStartOrderflow', () => {
  const secs = (d: Date): number => Math.floor(d.getTime() / 1000);
  const ago = (minutes: number): number => secs(NOW) - minutes * 60;
  const attempt = (part: OrderflowPart, ended: InvezgoEnd, at: number, notReady: number | null = null): OrderflowAttempt =>
    ({ at, part, calls: 0, stored: 0, missing: 0, oldest: null, notReady, ended, message: '' });
  const base = { now: NOW, ready: true, mode: 'daily' as const, source: 'invezgo' as const, running: false, missing: { newest: 3, history: 10, session: NEWEST }, last: null, clearedAt: null };

  it('starts while something is still to read, and not otherwise', () => {
    expect(shouldStartOrderflow(base)).toBe(true);
    expect(shouldStartOrderflow({ ...base, missing: { newest: 0, history: 0, session: NEWEST } })).toBe(false);
    for (const patch of [{ ready: false }, { mode: 'off' as const }, { running: true }]) expect(shouldStartOrderflow({ ...base, ...patch })).toBe(false);
  });

  it('Invezgo order-flow run does not start when the order-flow source is artharaAddon', () => {
    expect(shouldStartOrderflow({ ...base, source: 'artharaAddon' })).toBe(false);
    expect(shouldStartOrderflow({ ...base, source: 'invezgo' })).toBe(true);
  });

  it.each(['failed', 'stopped', 'reserve'] as const)('is held back for the day by a newest part that ended %s', (ended) => {
    expect(shouldStartOrderflow({ ...base, last: attempt('newest', ended, ago(60)) })).toBe(false);
    expect(shouldStartOrderflow({ ...base, last: attempt('newest', ended, ago(26 * 60)) })).toBe(true);
  });

  it('holds only history back after a history part that ended at the reserve: the evening’s session is still read', () => {
    const last = attempt('history', 'reserve', ago(60));
    expect(shouldStartOrderflow({ ...base, last })).toBe(true);
    expect(shouldStartOrderflow({ ...base, last, missing: { newest: 0, history: 10, session: NEWEST } })).toBe(false);
  });

  it('follows a run that ended at the cap or done with more to read', () => {
    expect(shouldStartOrderflow({ ...base, last: attempt('history', 'cap', ago(1)), missing: { newest: 0, history: 10, session: NEWEST } })).toBe(true);
  });

  it('waits 30 minutes before asking again for a session that was not published', () => {
    const only = { newest: 3, history: 0, session: NEWEST };
    expect(shouldStartOrderflow({ ...base, missing: only, last: attempt('newest', 'done', ago(29), NEWEST) })).toBe(false);
    expect(shouldStartOrderflow({ ...base, missing: only, last: attempt('newest', 'done', ago(30), NEWEST) })).toBe(true);
    // History can still be read meanwhile.
    expect(shouldStartOrderflow({ ...base, last: attempt('newest', 'done', ago(5), NEWEST) })).toBe(true);
  });

  it('is released by a change of the key or a setting after the attempt', () => {
    const last = attempt('newest', 'stopped', ago(10));
    expect(shouldStartOrderflow({ ...base, last, clearedAt: ago(5) })).toBe(true);
    expect(shouldStartOrderflow({ ...base, last, clearedAt: ago(15) })).toBe(false);
  });
});

describe('the daily need', () => {
  it('reads the reset date as Invezgo wrote it', () => {
    expect(resetDate('2026-12-20T08:07:18.798Z')).toBe(20261220);
    expect(resetDate('soon')).toBeNull();
  });

  it('is what the daily sessions cost on the weekdays left before the quota resets', async () => {
    setup({ source: 'invezgo', broker: true });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    // Monday 12 October 2026, 18:00 WIB: today's session is still to come, and four weekdays follow before the reset on the 17th.
    // A day is 3 stocks × 3 reads, plus 2 reads for each of 95 brokers.
    expect(dailyNeed(env.db, 95, NOW, '2026-10-17T08:00:00.000Z')).toBe((9 + 190) * 5);
    writeExtraSource(env.db, 'arthara');
    expect(dailyNeed(env.db, 95, NOW, '2026-10-17T08:00:00.000Z')).toBe(9 * 5);
    setSetting(env.db, KEYS.orderflowSource, 'artharaAddon');
    expect(dailyNeed(env.db, 95, NOW, '2026-10-17T08:00:00.000Z')).toBe(0);
    setSetting(env.db, KEYS.orderflowSource, 'invezgo');
    writeOrderflowSettings(env.db, { mode: 'off' });
    expect(dailyNeed(env.db, 95, NOW, '2026-10-17T08:00:00.000Z')).toBe(0);
  });
});

describe('the handlers', () => {
  it('show the collection, what it costs and what is stored', async () => {
    setup();
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const h = handlers();
    expect((await h.getSettings()).orderflow).toMatchObject({
      settings: { mode: 'daily', liquidCount: 150 }, collection: 3, watchlist: 0, universe: 3, monthly: 189, historyLeft: 0, historyCost: 0,
      stored: { stockSessions: 21, stocks: 3, first: 20261001, through: NEWEST }, floor: null, lastAttempt: { ended: 'done' },
    });
    expect((await h.setOrderflowSettings({ liquidCount: 0 })).orderflow).toMatchObject({ collection: 0, universe: 3, monthly: 0 });
    await expect(h.setOrderflowSettings({ liquidCount: 7 as never })).rejects.toThrow('The most traded stocks to collect are 0, 50, 150, 300.');
    await expect(h.setOrderflowSettings({ mode: 'weekly' as never })).rejects.toThrow('That is not an order flow collection mode.');
    expect(storedCount(env.of!).stockSessions).toBe(21);      // a smaller collection deletes nothing
  });

  it('pick the source: the add-on only with its switch on, turning order flow on; Invezgo turns it on too; Off turns it off', async () => {
    setup({ flow: false });
    const h = handlers();
    expect((await h.getSettings()).orderflow).toMatchObject({ settings: { mode: 'off' }, source: 'invezgo' });
    await expect(h.setOrderflowSource('artharaAddon')).rejects.toThrow('The Arthara add-on is not available.');
    await expect(h.setOrderflowSource('both' as never)).rejects.toThrow('Order flow comes from Invezgo or the Arthara add-on.');
    setSetting(env.db, KEYS.artharaAddonEnabled, '1');
    const on = createHandlers({ ...handlerDeps(), addon: { view: () => ({ enabled: true, state: 'active' }), serves: () => true } } as unknown as HandlerDeps);
    expect((await on.setOrderflowSource('artharaAddon')).orderflow).toMatchObject({ settings: { mode: 'daily' }, source: 'artharaAddon' });
    expect((await on.setOrderflowSettings({ mode: 'off' })).orderflow).toMatchObject({ settings: { mode: 'off' }, source: 'artharaAddon' });
    expect((await on.setOrderflowSource('invezgo')).orderflow).toMatchObject({ settings: { mode: 'daily' }, source: 'invezgo' });
  });

  it('give a chart its order flow', async () => {
    setup();
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const p = await handlers().loadChart({ code: 'BBCA', tf: 'D', adjusted: false });
    expect(p.orderflow.state).toBe('ok');
    if (p.orderflow.state !== 'ok') return;
    expect(p.orderflow.bars).toHaveLength(7);
    expect(p.orderflow.bars.at(-1)).toEqual({ t: NEWEST, buy: 700, sell: 200 });
    expect(p.orderflow.levels).toHaveLength(7);
    expect((await handlers().loadChart({ code: 'JKSE.INDX', tf: 'D', adjusted: false })).orderflow).toEqual({ state: 'notIdx', fetching: false });
  });

  it('bring a stock outside the collection in when its chart opens, once', async () => {
    const { client } = setup();
    writeOrderflowSettings(env.db, { liquidCount: 0 });
    setSetting(env.db, KEYS.watchlist, '[]');
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(client.calls).toBe(0);                             // the collection is empty
    const h = handlers();
    expect((await h.loadChart({ code: 'TLKM', tf: 'D', adjusted: false })).orderflow).toEqual({ state: 'none', fetching: true });
    await env.ctrl.whenIdle();
    expect(storedDays(env.of!, 'TLKM')).toHaveLength(7);
    expect(client.calls).toBe(21);
    expect(env.ctrl.status().orderflow.version).toBe(7);      // a push per stored session, so the open chart reloads
    expect((await h.loadChart({ code: 'TLKM', tf: 'D', adjusted: false })).orderflow).toMatchObject({ state: 'ok', fetching: false });
    await env.ctrl.whenIdle();
    expect(client.calls).toBe(21);
    expect(stateOf(env.of!, 'BBCA', NEWEST)).toBeNull();      // only the stock that was opened
  });

  it('show order flow as off, and fetch nothing, while it is off', async () => {
    const { client } = setup({ flow: false });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect((await handlers().loadChart({ code: 'BBCA', tf: 'D', adjusted: false })).orderflow).toEqual({ state: 'off', fetching: false });
    await env.ctrl.whenIdle();
    expect(client.calls).toBe(0);
  });
});
