import { beforeEach, describe, expect, it } from 'vitest';
import { flowExactRange, getCoverage, openArtharaDb, setStamp, storeBrokerPage, storeFlowPage } from '../../../src/main/db/arthara';
import { openDb, type Db } from '../../../src/main/db/open';
import { InvezgoError } from '../../../src/main/invezgo/client';
import { invezgoMissing, INVEZGO_UNWANTED_MESSAGE, lastInvezgoAttempt, runInvezgo, type InvezgoRunDeps } from '../../../src/main/invezgo/run';
import { writeInvezgoSettings } from '../../../src/main/invezgo/settings';
import { doneDays, finishSession, replaceInvezgoBrokers, stagedParts, stagePart } from '../../../src/main/invezgo/store';
import type { Log } from '../../../src/main/log';
import { INVEZGO_BROKERS_STAMP, type InvezgoProgress, type InvezgoSettings } from '../../../src/shared/invezgo';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { DATES, NOW, today } from '../../helpers/fake-arthara-client';
import { fakeInvezgo, partRow, type FakeInvezgo, type InvezgoAsk } from '../../helpers/fake-invezgo-client';

const UNIVERSE = ['BBCA', 'BBRI'];
const silent: Log = { info() {}, warn() {}, error() {} };
const NEWEST = DATES[29];
const iso = (d: number): string => `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6)}`;

/** A market whose two stocks trade every session of `dates`, collecting daily with the given settings. */
function market(settings: Partial<InvezgoSettings> = {}, dates: number[] = DATES): Db {
  const db = openDb(':memory:');
  const flat: Bar[] = dates.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1e6 }));
  seedTickers(db, { BBCA: flat, BBRI: flat });
  writeInvezgoSettings(db, { mode: 'daily', ...settings });
  return db;
}

let ax: Db;
beforeEach(() => {
  ax = openArtharaDb(':memory:');
});

const depsOf = (client: FakeInvezgo, db: Db, extra: Partial<InvezgoRunDeps> = {}): InvezgoRunDeps => ({
  client, ax, db, now: () => NOW, log: silent, wanted: () => true, ...extra,
});
/** The dates asked for, in order, each once. */
const datesAsked = (client: FakeInvezgo): number[] => [...new Set(client.asks.map((q) => q.date))];
/** Finishes `dates` as an earlier run would have, with the brokers CC and ZP. */
function alreadyDone(dates: number[]): void {
  replaceInvezgoBrokers(ax, [{ code: 'CC', name: 'CC' }, { code: 'ZP', name: 'ZP' }]);
  setStamp(ax, INVEZGO_BROKERS_STAMP, today);
  for (const date of dates) {
    for (const broker of ['CC', 'ZP']) {
      for (const side of ['f', 'd'] as const) stagePart(ax, { date, broker, desk: side === 'f' ? 1 : 0 }, [partRow({ broker, date, side })]);
    }
    finishSession(ax, { date, listed: new Set(UNIVERSE), universe: UNIVERSE, sessions: DATES, finishedAt: 'earlier' });
  }
}
const serverError = (): InvezgoError => new InvezgoError('server', 'Invezgo answered 503', { status: 503 });

describe('runInvezgo: when there is nothing to do', () => {
  it('is idle in mode off, without asking for anything but the account', async () => {
    const client = fakeInvezgo();
    const a = await runInvezgo(depsOf(client, market({ mode: 'off' })));
    expect(a).toMatchObject({ ended: 'idle', calls: 0, message: 'nothing to collect' });
    expect(client.listCalls).toBe(0);
  });

  it('is idle before the first sync', async () => {
    const db = openDb(':memory:');
    writeInvezgoSettings(db, { mode: 'daily' });
    expect((await runInvezgo(depsOf(fakeInvezgo(), db))).ended).toBe('idle');
  });

  it('is idle once every session of the window is done', async () => {
    alreadyDone(DATES.slice(10));
    const client = fakeInvezgo();
    expect(await runInvezgo(depsOf(client, market()))).toMatchObject({ ended: 'idle', calls: 0, missing: 0 });
  });

  it('stops on a blocked account', async () => {
    const a = await runInvezgo(depsOf(fakeInvezgo({ blocked: true }), market()));
    expect(a).toMatchObject({ ended: 'stopped', calls: 0, message: 'Invezgo has blocked this account' });
  });

  it('stores its attempt', async () => {
    const a = await runInvezgo(depsOf(fakeInvezgo(), market({ mode: 'off' })));
    expect(lastInvezgoAttempt(ax)).toEqual(a);
    expect(a.at).toBe(Math.floor(NOW.getTime() / 1000));
  });
});

describe('runInvezgo: the order of sessions', () => {
  it('starts at the newest session and goes down to the start of the window when nothing is done', async () => {
    const client = fakeInvezgo();
    const a = await runInvezgo(depsOf(client, market()));
    expect(datesAsked(client)).toEqual(DATES.slice(10).reverse());
    expect(a).toMatchObject({ ended: 'done', sessions: 20, calls: 81, missing: 0, notReady: null, message: '20 sessions, 81 calls' });
    expect(client.asks.slice(0, 4)).toEqual([
      { broker: 'CC', date: NEWEST, side: 'f' }, { broker: 'CC', date: NEWEST, side: 'd' },
      { broker: 'ZP', date: NEWEST, side: 'f' }, { broker: 'ZP', date: NEWEST, side: 'd' },
    ]);
  });

  it('stores what it read: broker rows, exact flow and coverage of the whole run', async () => {
    await runInvezgo(depsOf(fakeInvezgo(), market()));
    const cov = getCoverage(ax, 'brokers', 'BBCA');
    expect([cov?.first, cov?.through]).toEqual([DATES[10], NEWEST]);
    expect(getCoverage(ax, 'flow', 'BBCA')?.through).toBe(NEWEST);
    expect(flowExactRange(ax, 'BBCA', NEWEST)).toEqual([{ date: NEWEST, buyVal: 2000, sellVal: 800 }]);
    expect(getCoverage(ax, 'brokers', 'BBRI')?.through).toBe(NEWEST); // covered: it did not trade
    expect(doneDays(ax).size).toBe(20);
  });

  it('goes up from the done run, oldest first, then down from it, newest first', async () => {
    alreadyDone([DATES[25], DATES[26]]);
    const client = fakeInvezgo();
    await runInvezgo(depsOf(client, market()));
    expect(datesAsked(client)).toEqual([DATES[27], DATES[28], DATES[29], ...DATES.slice(10, 25).reverse()]);
    expect(client.listCalls).toBe(0); // the list is fresh
  });

  it('never downloads a session every stock already holds', async () => {
    const span = UNIVERSE.map((code) => ({ code, first: DATES[20], through: NEWEST }));
    storeBrokerPage(ax, [], span);
    storeFlowPage(ax, [], span);
    const client = fakeInvezgo();
    const a = await runInvezgo(depsOf(client, market()));
    expect(datesAsked(client)).toEqual(DATES.slice(10, 20).reverse());
    expect(a.sessions).toBe(10);
    expect(getCoverage(ax, 'brokers', 'BBCA')?.first).toBe(DATES[10]);
  });

  it('never passes a session over: one that cannot be finished ends its direction', async () => {
    alreadyDone([DATES[25], DATES[26]]);
    const bad = (q: InvezgoAsk): boolean => q.date === DATES[28] && q.broker === 'ZP' && q.side === 'd';
    const client = fakeInvezgo({ answer: (q) => { if (bad(q)) throw serverError(); return [partRow(q)]; } });
    const a = await runInvezgo(depsOf(client, market()));
    expect(datesAsked(client)).toEqual([DATES[27], DATES[28], ...DATES.slice(10, 25).reverse()]);
    expect(a).toMatchObject({ ended: 'done', sessions: 16, missing: 2 });
    expect(doneDays(ax).has(DATES[28])).toBe(false);
    expect([...stagedParts(ax, DATES[28])].sort()).toEqual(['CC:0', 'CC:1', 'ZP:1']);
  });

  it('resumes a session from the parts an earlier run stored', async () => {
    alreadyDone([DATES[28]]);
    stagePart(ax, { date: NEWEST, broker: 'CC', desk: 1 }, [partRow({ broker: 'CC', date: NEWEST, side: 'f' })]);
    stagePart(ax, { date: NEWEST, broker: 'CC', desk: 0 }, []);
    const client = fakeInvezgo();
    await runInvezgo(depsOf(client, market({ history: 20 }), { now: () => NOW }));
    expect(client.asks.filter((q) => q.date === NEWEST)).toEqual([
      { broker: 'ZP', date: NEWEST, side: 'f' }, { broker: 'ZP', date: NEWEST, side: 'd' },
    ]);
    expect(doneDays(ax).has(NEWEST)).toBe(true);
  });

  it('leaves today’s session out before 18:30 WIB and asks for it after', async () => {
    const dates = [...DATES, today];
    alreadyDone(DATES.slice(11));
    const early = fakeInvezgo();
    expect(await runInvezgo(depsOf(early, market({}, dates), { now: () => new Date('2026-11-16T11:29:00Z') }))).toMatchObject({ ended: 'idle' });
    expect(invezgoMissing(market({}, dates), ax, new Date('2026-11-16T11:29:00Z'))).toEqual([]);
    const late = fakeInvezgo();
    await runInvezgo(depsOf(late, market({}, dates), { now: () => new Date('2026-11-16T11:30:00Z') }));
    expect(datesAsked(late)).toEqual([today]);
  });
});

describe('runInvezgo: a session that is not published', () => {
  const brokers = ['AA', 'BB', 'CC'];

  it('gives up on it after five empty parts, and the newest gives way to the one before it', async () => {
    const client = fakeInvezgo({ brokers, answer: (q) => (q.date === NEWEST ? [] : [partRow(q)]) });
    const a = await runInvezgo(depsOf(client, market()));
    expect(client.asks.filter((q) => q.date === NEWEST)).toHaveLength(5);
    expect(stagedParts(ax, NEWEST).size).toBe(0);
    expect(a).toMatchObject({ ended: 'done', sessions: 19, missing: 1, notReady: NEWEST });
    expect(a.message).toBe(`19 sessions, 120 calls; ${iso(NEWEST)} is not published yet`);
  });

  it('is asked again by a later run', async () => {
    let published = false;
    const client = fakeInvezgo({ brokers, answer: (q) => (q.date === NEWEST && !published ? [] : [partRow(q)]) });
    const db = market();
    await runInvezgo(depsOf(client, db));
    published = true;
    const a = await runInvezgo(depsOf(client, db));
    expect(a).toMatchObject({ ended: 'done', sessions: 1, calls: 6, missing: 0, notReady: null });
    expect(doneDays(ax).has(NEWEST)).toBe(true);
  });

  it('ends the upward direction, and says so when nothing else was finished', async () => {
    alreadyDone(DATES.slice(10, 29));
    const client = fakeInvezgo({ answer: () => [] });
    const a = await runInvezgo(depsOf(client, market()));
    // Two brokers are four parts: a session whose every part is empty is not published either.
    expect(client.asks).toHaveLength(4);
    expect(a).toMatchObject({ ended: 'done', sessions: 0, notReady: NEWEST, message: `${iso(NEWEST)} is not published yet` });
    expect(stagedParts(ax, NEWEST).size).toBe(0);
  });

  it('does not walk the whole window when every session answers empty', async () => {
    const client = fakeInvezgo({ brokers, answer: () => [] });
    const a = await runInvezgo(depsOf(client, market()));
    expect(datesAsked(client)).toEqual([NEWEST, DATES[28]]);
    expect(a).toMatchObject({ ended: 'done', sessions: 0, calls: 11 });
  });
});

describe('runInvezgo: failures and endings', () => {
  it('stores a part Invezgo refuses with a 4xx as empty, so the session still finishes', async () => {
    const refused = new InvezgoError('refused', 'unknown broker', { status: 422 });
    const client = fakeInvezgo({ answer: (q) => { if (q.broker === 'ZP') throw refused; return [partRow(q)]; } });
    const a = await runInvezgo(depsOf(client, market()));
    expect(a).toMatchObject({ ended: 'done', sessions: 20, missing: 0 });
    expect(flowExactRange(ax, 'BBCA', NEWEST)).toEqual([{ date: NEWEST, buyVal: 1000, sellVal: 400 }]);
  });

  it('fails after five failed calls in a row', async () => {
    const client = fakeInvezgo({ brokers: ['AA', 'BB', 'CC'], answer: () => { throw serverError(); } });
    const a = await runInvezgo(depsOf(client, market()));
    expect(a).toMatchObject({ ended: 'failed', sessions: 0, message: 'Invezgo answered 503' });
    expect(client.asks).toHaveLength(5);
  });

  it('ends a direction, not the run, on fewer failed calls, keeping no part of them', async () => {
    const client = fakeInvezgo({ answer: (q) => { if (q.date === NEWEST) throw serverError(); return [partRow(q)]; } });
    const a = await runInvezgo(depsOf(client, market()));
    expect(a).toMatchObject({ ended: 'done', sessions: 0, calls: 1, missing: 20 });
    expect(stagedParts(ax, NEWEST).size).toBe(0);
  });

  it('does not count failures that a success came between', async () => {
    const client = fakeInvezgo({ answer: (q, n) => { if (n % 2 === 0) throw serverError(); return [partRow(q)]; } });
    expect((await runInvezgo(depsOf(client, market()))).ended).toBe('done');
  });

  it('stops on a stop error', async () => {
    const client = fakeInvezgo({ answer: (_q, n) => { if (n === 3) throw new InvezgoError('invalid_key', 'key revoked', { status: 401, stop: true }); return []; } });
    expect(await runInvezgo(depsOf(client, market()))).toMatchObject({ ended: 'stopped', message: 'key revoked' });
  });

  it('fails at once on an error that is not Invezgo’s', async () => {
    const client = fakeInvezgo({ answer: () => { throw new Error('disk full'); } });
    expect(await runInvezgo(depsOf(client, market()))).toMatchObject({ ended: 'failed', message: 'disk full' });
    expect(client.asks).toHaveLength(1);
  });

  it('stops at the reserve', async () => {
    const client = fakeInvezgo({ remaining: 2003 });
    const a = await runInvezgo(depsOf(client, market({ reserve: 2000 })));
    expect(a).toMatchObject({ ended: 'reserve', calls: 3, sessions: 0, message: 'stopped at the reserve, 20 sessions still missing' });
  });

  it('stops at the cap of a run', async () => {
    const brokers = Array.from({ length: 60 }, (_, i) => `B${String(i).padStart(2, '0')}`);
    const client = fakeInvezgo({ brokers });
    const a = await runInvezgo(depsOf(client, market()));
    expect(a).toMatchObject({ ended: 'cap', calls: 2000, sessions: 16, message: 'stopped at 2000 calls, 4 sessions still missing' });
  });

  it('stops when the source, the key or the mode changes mid-run', async () => {
    const client = fakeInvezgo();
    const a = await runInvezgo(depsOf(client, market(), { wanted: () => client.calls < 6 }));
    expect(a).toMatchObject({ ended: 'stopped', calls: 6, sessions: 1, message: INVEZGO_UNWANTED_MESSAGE });
  });

  it('reports its progress in sessions', async () => {
    const seen: InvezgoProgress[] = [];
    await runInvezgo(depsOf(fakeInvezgo(), market(), { onProgress: (p) => seen.push(p) }));
    expect(seen[0]).toEqual({ calls: 1, done: 0, total: 20 });
    // The calls move with every read, so a session in progress does not look stuck.
    expect(seen.slice(1, 5)).toEqual([2, 3, 4, 5].map(calls => ({ calls, done: 0, total: 20 })));
    expect(seen.at(-1)).toEqual({ calls: 81, done: 20, total: 20 });
  });
});

describe('runInvezgo: the broker list', () => {
  it('reads it again once it is older than 30 days', async () => {
    alreadyDone([DATES[28]]);
    setStamp(ax, INVEZGO_BROKERS_STAMP, 20261016);
    const client = fakeInvezgo({ brokers: ['CC', 'ZP', 'NEW'] });
    await runInvezgo(depsOf(client, market()));
    expect(client.listCalls).toBe(1);
    expect(client.asks.some((q) => q.broker === 'NEW')).toBe(true);
  });

  it('keeps the stored list when the read fails', async () => {
    alreadyDone([DATES[28]]);
    setStamp(ax, INVEZGO_BROKERS_STAMP, 20261001);
    const client = fakeInvezgo({ brokers: () => Promise.reject(serverError()) });
    expect((await runInvezgo(depsOf(client, market()))).ended).toBe('done');
    expect(doneDays(ax).has(NEWEST)).toBe(true);
  });

  it('fails without any list', async () => {
    const client = fakeInvezgo({ brokers: () => Promise.reject(serverError()) });
    expect(await runInvezgo(depsOf(client, market()))).toMatchObject({ ended: 'failed', message: 'Invezgo listed no brokers' });
  });

  it('asks the brokers that traded most first', async () => {
    alreadyDone([DATES[28]]);
    ax.prepare("UPDATE broker_rows SET buy_val = 9e9 WHERE broker = 'ZP'").run();
    const client = fakeInvezgo();
    await runInvezgo(depsOf(client, market()));
    expect(client.asks[0].broker).toBe('ZP');
  });
});
