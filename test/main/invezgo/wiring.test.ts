// The source choice end to end: the controller starts only the active source's run, the handlers store the choice and the key, and
// the readers follow the active source.
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { getCoverage, storeFlowPage } from '../../../src/main/db/arthara';
import { activeBrokersOn, activeCollectsFlow, activeReadyKey, activeSourceName, extraFlowKey } from '../../../src/main/invezgo/active';
import { INVEZGO_UNWANTED_MESSAGE } from '../../../src/main/invezgo/run';
import { readExtraSource, saveInvezgoKey, writeExtraSource, writeInvezgoSettings } from '../../../src/main/invezgo/settings';
import { doneDays } from '../../../src/main/invezgo/store';
import { createHandlers, type HandlerDeps } from '../../../src/main/ipc/handlers';
import { countingExact } from '../../../src/main/screener/flow-metrics';
import type { IdxInvoke } from '../../../src/shared/ipc';
import { makeAppEnv, type AppEnv } from '../../helpers/app-env';
import { fakeClient } from '../../helpers/fake-arthara-client';
import { fakeInvezgo, type FakeInvezgo } from '../../helpers/fake-invezgo-client';
import { fakeSafe } from '../../helpers/fake-safe';
import { NOW } from '../../helpers/sync-env';

const KEY = 'ivz_live_test_key';
const NOTICES = fileURLToPath(new URL('../../../THIRD_PARTY_NOTICES.md', import.meta.url));

let env: AppEnv;
afterEach(async () => {
  await env?.ctrl.whenIdle();
  env?.cleanup();
});

/** An Arthara client that counts its account reads: a run's first call. */
function countingArthara() {
  const client = fakeClient();
  const usage = client.usage;
  let n = 0;
  client.usage = () => { n++; return usage(); };
  return { client, usageCalls: () => n };
}
/** An Invezgo client whose account read waits for `release`, so a run can be held in flight. */
function gatedInvezgo() {
  const client = fakeInvezgo();
  const usage = client.usage;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  client.usage = async () => { await gate; return usage(); };
  return { client, release };
}
/** An environment with both clients. `invezgo`: Invezgo chosen, its key saved and daily collection on. */
function setup(o: { invezgo?: boolean; client?: FakeInvezgo; artharaKey?: string | null } = {}) {
  const arthara = countingArthara();
  const client = o.client ?? fakeInvezgo();
  env = makeAppEnv({ arthara: { client: arthara.client, key: o.artharaKey }, invezgo: client });
  if (o.invezgo) {
    writeExtraSource(env.db, 'invezgo');
    saveInvezgoKey(env.db, fakeSafe, KEY);
    writeInvezgoSettings(env.db, { mode: 'daily' });
  }
  return { arthara, client };
}
function handlers(): IdxInvoke {
  const license = { view: () => ({}), isPro: () => true, activate: vi.fn(), claim: vi.fn(), release: vi.fn(), refresh: vi.fn(), signOut: vi.fn() };
  return createHandlers({
    db: env.db, ax: env.ax, ctrl: env.ctrl, worker: env.worker, safe: fakeSafe, appVersion: '0.1.0', noticesFile: NOTICES, log: env.deps.log,
    dialogs: { saveFile: async () => null, openFile: async () => null, confirm: async () => false, openExternal: async () => {} },
    now: () => NOW, restart: () => {}, license, addon: { view: () => ({ enabled: false, state: 'none' }), serves: () => false }, update: { check: vi.fn(), install: vi.fn(), setAuto: vi.fn() },
    mcp: { setEnabled: vi.fn(async () => {}), lastUsed: () => null, snippets: { desktopConfig: '', codeCommand: '' } },
  } as unknown as HandlerDeps);
}
const tables = (): Record<string, number> => Object.fromEntries(
  ['broker_rows', 'flow_exact', 'coverage', 'invezgo_days', 'brokers'].map((t) => [t, env.ax!.prepare(`SELECT count(*) FROM ${t}`).pluck().get() as number]),
);

describe('which run starts', () => {
  it('is Arthara’s for an install that never chose: Invezgo is asked for nothing', async () => {
    const { arthara, client } = setup();
    saveInvezgoKey(env.db, fakeSafe, KEY);
    writeInvezgoSettings(env.db, { mode: 'daily' });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    await env.ctrl.whenIdle();
    expect(arthara.usageCalls()).toBe(1);
    expect(await env.ctrl.startInvezgo()).toBeNull();
    await env.ctrl.maybeExtra();
    expect([client.calls, client.asks.length, client.listCalls]).toEqual([0, 0, 0]);
    expect(env.ctrl.status()).toMatchObject({ extraSource: 'arthara', invezgo: { running: false, lastAttempt: null } });
  });

  it('is Invezgo’s once Invezgo is chosen: it stores the sessions and Arthara is asked for nothing', async () => {
    const { arthara, client } = setup({ invezgo: true });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    await env.ctrl.whenIdle();
    expect(arthara.usageCalls()).toBe(0);
    expect(await env.ctrl.startArthara()).toBeNull();
    const sessions = doneDays(env.ax!).size;
    expect(sessions).toBeGreaterThan(0);
    expect(client.calls).toBe(1 + sessions * 4);
    // The chain ran the newest session, then history: the last attempt is history's.
    expect(env.ctrl.status()).toMatchObject({ extraSource: 'invezgo', invezgo: { running: false, lastAttempt: { ended: 'done', sessions: sessions - 1, missing: 0 } } });
    expect(getCoverage(env.ax!, 'brokers', 'BBCA')?.through).toBe(20261009);
    // Each run that finished a session stored exact flow, so an open chart reloads.
    expect(env.ctrl.flowVersion()).toBe(2);
  });

  it('is none without an Invezgo key, and none before the notice is agreed', async () => {
    const { client } = setup();
    writeExtraSource(env.db, 'invezgo');
    writeInvezgoSettings(env.db, { mode: 'daily' });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    await env.ctrl.whenIdle();
    expect(await env.ctrl.startInvezgo()).toBeNull();
    expect(env.ctrl.invezgoClient()).toBeNull();
    expect(client.calls).toBe(0);
  });

  it('is one at a time, and a run of the source that was left ends at its next call', async () => {
    const g = gatedInvezgo();
    const { arthara } = setup({ invezgo: true, client: g.client });
    expect(await env.ctrl.syncNow()).toMatchObject({ status: 'ok' });
    expect(env.ctrl.status().invezgo.running).toBe(true);
    expect(await env.ctrl.startInvezgo()).toBeNull();          // one is in flight
    writeExtraSource(env.db, 'arthara');
    env.ctrl.invezgoChanged();
    expect(await env.ctrl.startArthara()).toBeNull();          // never beside the Invezgo run
    g.release();
    await env.ctrl.whenIdle();
    expect(env.ctrl.status().invezgo.lastAttempt).toMatchObject({ ended: 'stopped', message: INVEZGO_UNWANTED_MESSAGE, sessions: 0 });
    expect(await env.ctrl.startArthara()).not.toBeNull();      // once it ended, the active source's run starts
    expect(arthara.usageCalls()).toBe(1);
  });

  it('keeps the secrets of both sources out of the log', async () => {
    setup({ invezgo: true });
    env.ctrl.invezgoChanged();
    expect(env.secrets.at(-1)).toContain(KEY);
  });
});

describe('the 10-minute check under Invezgo', () => {
  it('starts a run while a session is missing, and is held back for the day by a run that failed', async () => {
    const failing = fakeInvezgo({ brokers: ['AA', 'BB', 'CC'], answer: () => { throw new Error('disk full'); } });
    setup({ invezgo: true, client: failing });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    expect(env.ctrl.status().invezgo.lastAttempt).toMatchObject({ ended: 'failed' });
    const asked = failing.asks.length;
    await env.ctrl.maybeExtra();
    await env.ctrl.whenIdle();
    expect(failing.asks.length).toBe(asked);                   // held back
    env.ctrl.invezgoChanged();                                 // a settings change releases it
    await env.ctrl.maybeExtra();
    await env.ctrl.whenIdle();
    expect(failing.asks.length).toBeGreaterThan(asked);
  });

  it('starts nothing once every session of the window is done', async () => {
    const { client } = setup({ invezgo: true });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const calls = client.calls;
    await env.ctrl.maybeExtra();
    await env.ctrl.whenIdle();
    expect(client.calls).toBe(calls);
  });
});

describe('the handlers', () => {
  it('show Invezgo’s settings, what a session costs and nothing of the key but its mask', async () => {
    setup();
    const h = handlers();
    expect(await h.getSettings()).toMatchObject({
      extraSource: 'arthara',
      invezgo: {
        hasKey: false, keyMask: null, noticeAccepted: false, settings: { mode: 'off', history: 20, reserve: 2000 }, brokers: 0,
        perSession: 190, monthly: 3990, historyCost: { 20: 3800, 60: 11400, 250: 47500, 480: 91200 },
        stored: { sessions: 0, through: null }, account: null, lastAttempt: null,
      },
    });
    const v = await h.saveInvezgoKey(`  ${KEY} `);
    expect(v.invezgo).toMatchObject({ hasKey: true, keyMask: '••••••••_key', noticeAccepted: true, account: { plan: 'ADVANCE', remaining: 50000 } });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect((await h.clearInvezgoKey()).invezgo).toMatchObject({ hasKey: false, account: null, noticeAccepted: true });
  });

  it('store the source and leave every table as it was', async () => {
    setup({ invezgo: true });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const before = tables();
    expect(before.broker_rows).toBeGreaterThan(0);
    const h = handlers();
    expect((await h.setExtraSource('arthara')).extraSource).toBe('arthara');
    expect(readExtraSource(env.db)).toBe('arthara');
    expect(tables()).toEqual(before);
    expect((await h.setExtraSource('invezgo')).extraSource).toBe('invezgo');
    expect(tables()).toEqual(before);
    await expect(h.setExtraSource('both' as never)).rejects.toThrow('The extra data source is Arthara or Invezgo.');
  });

  it('validate Invezgo settings and refresh the account', async () => {
    setup({ invezgo: true });
    const h = handlers();
    expect((await h.setInvezgoSettings({ history: 480, reserve: 500 })).invezgo?.settings).toEqual({ mode: 'daily', history: 480, reserve: 500 });
    await expect(h.setInvezgoSettings({ history: 750 as never })).rejects.toThrow('History is 20, 60, 250, 480 sessions.');
    expect((await h.refreshInvezgoAccount()).invezgo?.account).toMatchObject({ limit: 50000 });
    await h.clearInvezgoKey();
    await expect(h.refreshInvezgoAccount()).rejects.toThrow('Save an Invezgo API key first.');
  });

  it('answer the Brokers panel by the active source’s key and mode, and ask Arthara for nothing under Invezgo', async () => {
    const { arthara } = setup({ invezgo: true, artharaKey: 'ak_live_test' });
    await env.ctrl.syncNow();
    await env.ctrl.whenIdle();
    const h = handlers();
    const req = { code: 'BBCA', window: 1 as const, desk: 'all' as const };
    expect((await h.getBrokerSummary(req)).state).toBe('ok');
    expect(arthara.client.summaryCalls).toHaveLength(0);      // on demand has no client under Invezgo
    await h.setInvezgoSettings({ mode: 'off' });
    expect(await h.getBrokerSummary(req)).toEqual({ state: 'off', notice: null });
    await h.setInvezgoSettings({ mode: 'daily' });
    await h.clearInvezgoKey();
    expect(await h.getBrokerSummary(req)).toEqual({ state: 'noKey', notice: null });  // Arthara's key does not count
  });
});

describe('the readers', () => {
  it('follow the active source', () => {
    setup({ artharaKey: 'ak_live_test' });
    expect([activeSourceName(env.db), activeBrokersOn(env.db), activeCollectsFlow(env.db), activeReadyKey(env.db, fakeSafe)])
      .toEqual(['Arthara', true, true, 'ak_live_test']);
    writeExtraSource(env.db, 'invezgo');
    expect([activeSourceName(env.db), activeBrokersOn(env.db), activeCollectsFlow(env.db), activeReadyKey(env.db, fakeSafe)])
      .toEqual(['Invezgo', false, false, null]);
    saveInvezgoKey(env.db, fakeSafe, KEY);
    writeInvezgoSettings(env.db, { mode: 'daily' });
    expect([activeBrokersOn(env.db), activeCollectsFlow(env.db), activeReadyKey(env.db, fakeSafe)]).toEqual([true, true, KEY]);
  });

  it('give the add-on the sentinel only while it serves', () => {
    writeExtraSource(env.db, 'artharaAddon');
    expect([activeSourceName(env.db), activeBrokersOn(env.db), activeCollectsFlow(env.db)]).toEqual(['Arthara live (add-on)', true, true]);
    expect(activeReadyKey(env.db, fakeSafe)).toBeNull();
    expect(activeReadyKey(env.db, fakeSafe, false)).toBeNull();
    expect(activeReadyKey(env.db, fakeSafe, true)).toBe('addon');
    // A relay blip: the view says unreachable, serves() holds the last decisive answer, and the reader follows serves().
    const blip = { view: () => ({ state: 'unreachable' as const }), serves: () => true };
    expect(activeReadyKey(env.db, fakeSafe, blip.serves())).toBe('addon');
    expect(extraFlowKey(env.db)).toBe('artharaAddon:addon');
  });

  it('count stored exact flow only while the active source collects it', () => {
    setup();
    const ax = env.ax!;
    storeFlowPage(ax, [], [{ code: 'BBCA', first: 20261001, through: 20261009 }]);
    expect(countingExact(env.db, ax)).toBe(ax);                // Arthara, flow mode `open`
    writeArtharaSettings(env.db, { flowMode: 'off' });
    expect(countingExact(env.db, ax)).toBeNull();
    writeExtraSource(env.db, 'invezgo');
    expect(countingExact(env.db, ax)).toBeNull();              // Invezgo, mode `off`
    writeInvezgoSettings(env.db, { mode: 'daily' });
    expect(countingExact(env.db, ax)).toBe(ax);                // whatever Arthara's flow mode is
    expect(countingExact(env.db, null)).toBeNull();
  });
});
