import { describe, expect, it } from 'vitest';
import { getBars, latestDate } from '../../../src/main/db/bars';
import { liveFor } from '../../../src/main/db/live';
import { lastRun } from '../../../src/main/db/sync-runs';
import type { LiveQuote } from '../../../src/main/providers/types';
import { shouldAutoSync } from '../../../src/main/sync-trigger';
import type { SyncProgress } from '../../../src/main/sync/context';
import { liveGate, quoteToBar } from '../../../src/main/sync/live';
import { runSync } from '../../../src/main/sync/run';
import { BASE_DATES, backfilledEnv, eodRow, liveRow, makeEnv, NOW, symbolRow } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const today = 20261012;
const T = Date.parse('2026-10-12T06:27:00Z') / 1000;   // 13:27 WIB, Monday
const q = (over: Partial<LiveQuote> = {}): LiveQuote =>
  ({ code: 'BBCA', timestamp: T, open: 100, high: 110, low: 90, close: 105, volume: 1000, ...over });

describe('liveGate', () => {
  it.each([
    ['2026-10-12T01:59:00Z', null, 'closed'],      // 08:59 WIB
    ['2026-10-12T02:00:00Z', 20261009, 'open'],    // 09:00 WIB
    ['2026-10-12T11:00:00Z', 20261009, 'open'],    // 18:00 WIB, the final bars not stored yet
    ['2026-10-12T11:00:00Z', 20261012, 'final'],
    ['2026-10-10T05:00:00Z', 20261009, 'closed'],  // Saturday
    ['2026-10-11T23:30:00Z', 20261009, 'closed'],  // Sunday 23:30 UTC is Monday 06:30 WIB, before the open
  ] as const)('liveGate(%s, %s) is %s', (iso, latest, want) => {
    expect(liveGate(new Date(iso), latest)).toBe(want);
  });
});

describe('quoteToBar', () => {
  it("keeps today's quote and scales adj_close by the stored ratio", () => {
    expect(quoteToBar(q(), 0.5, today)).toEqual(
      { code: 'BBCA', date: today, open: 100, high: 110, low: 90, close: 105, adjClose: 52.5, volume: 1000, asOf: T });
  });

  it('dates a quote by Jakarta time', () => {
    expect(quoteToBar(q({ timestamp: Date.parse('2026-10-11T17:30:00Z') / 1000 }), 1, today)?.date).toBe(today);  // 00:30 WIB Monday
    expect(quoteToBar(q({ timestamp: Date.parse('2026-10-09T09:02:00Z') / 1000 }), 1, today)).toBeNull();         // Friday's close
  });

  it('drops zero-volume stocks but keeps the index', () => {
    expect(quoteToBar(q({ volume: 0 }), 1, today)).toBeNull();
    expect(quoteToBar(q({ code: 'JKSE.INDX', volume: 0 }), 1, today)).not.toBeNull();
  });

  it.each([{ close: Number.NaN }, { volume: Number.NaN }, { low: 0 }, { high: 100, close: 105 }, { low: 101 }])('drops a malformed quote %o', (over) => {
    expect(quoteToBar(q(over), 1, today)).toBeNull();
  });
});

describe('the live update in a sync run', () => {
  const MIDDAY = new Date('2026-10-12T06:42:00Z');   // 13:42 WIB, Monday
  const liveRows = (env: Env) => env.db.prepare('SELECT code, as_of AS asOf FROM bars_live ORDER BY code').all();
  const realTime = (env: Env) => env.fake.requests.filter((u) => u.pathname.startsWith('/api/real-time/'));
  /** A quote at `ts` for every symbol the fake has a history for, 5 above its last close. */
  const quoteAll = (env: Env, ts = T) => {
    env.fake.data.live = Object.fromEntries(Object.entries(env.fake.data.history).map(([symbol, rows]) =>
      [symbol, [liveRow(symbol, ts, Number(rows.at(-1)?.close) + 5, symbol === 'JKSE.INDX' ? { volume: 0 } : {})]]));
  };
  /** A backfilled env with 22 more stocks, so the universe (the index and 25 stocks) takes two batches. */
  const bigEnv = async (): Promise<Env> => {
    const env = makeEnv();
    for (let i = 0; i < 22; i++) {
      const code = `S${String(i).padStart(3, '0')}`;
      env.fake.data.symbols.push(symbolRow(code));
      env.fake.data.history[`${code}.JK`] = BASE_DATES.map((date) => eodRow(date, 1000));
    }
    await runSync(env.deps);
    env.fake.requests.length = 0;
    return env;
  };
  const midday = (env: Env) => {
    env.deps.now = () => MIDDAY;
    quoteAll(env);
  };

  it('a manual run mid-session stores live bars and says so', async () => {
    const env = await backfilledEnv();
    midday(env);
    const r = await runSync(env.deps, { live: true });
    expect(r).toMatchObject({ status: 'ok', kind: 'live', apiCalls: 1 + 4 + 2, message: 'live: 3 codes at 13:27 WIB, data through 20261009' });
    expect(getBars(env.db, 'BBCA', { adjusted: false }).at(-1)).toMatchObject({ t: 20261012, c: 7565 });
    expect(latestDate(env.db)).toBe(20261009);
    expect(lastRun(env.db)).toMatchObject({ kind: 'live', status: 'ok' });
  });

  it('an automatic run never requests live quotes', async () => {
    const env = await backfilledEnv();
    midday(env);
    expect((await runSync(env.deps)).kind).toBe('noop');
    expect(realTime(env)).toEqual([]);
    expect(liveRows(env)).toEqual([]);
  });

  it('splits the universe into batches of 20 and reports progress per batch', async () => {
    const env = await bigEnv();
    midday(env);
    const progress: SyncProgress[] = [];
    const r = await runSync({ ...env.deps, onProgress: (p) => progress.push(p) }, { live: true });
    expect(realTime(env).map((u) => [u.pathname, u.searchParams.get('s')?.split(',').length])).toEqual([
      ['/api/real-time/JKSE.INDX', 19], ['/api/real-time/S017.JK', 5],
    ]);
    expect(r).toMatchObject({ status: 'ok', apiCalls: 1 + 26 });
    expect(progress.filter((p) => p.phase === 'live').map((p) => [p.done, p.total])).toEqual([[1, 2], [2, 2]]);
  });

  it('a failed batch keeps the others and ends partial', async () => {
    const env = await bigEnv();
    midday(env);
    let first = true;
    env.fake.override = (u) => {
      if (!u.pathname.startsWith('/api/real-time/') || !first) return undefined;
      first = false;
      return new Response('Bad Request', { status: 400 });
    };
    const r = await runSync(env.deps, { live: true });
    expect(r.status).toBe('partial');
    expect(r.failures).toEqual(['live JKSE.INDX: EODHD 400 on real-time']);
    expect(liveRows(env)).toHaveLength(6);   // the second batch's six stocks
  });

  it('a 403 stores nothing, keeps the previous rows and does not block auto-sync', async () => {
    const env = await bigEnv();
    midday(env);
    await runSync(env.deps, { live: true });
    const before = liveRows(env);
    env.fake.requests.length = 0;
    env.fake.override = (u) => (u.pathname.startsWith('/api/real-time/') ? new Response('Forbidden', { status: 403 }) : undefined);
    const r = await runSync(env.deps, { live: true });
    expect(r).toMatchObject({ status: 'partial', failures: ['live: EODHD 403 on real-time: live quotes unavailable on this plan'] });
    expect(realTime(env)).toHaveLength(1);
    expect(liveRows(env)).toEqual(before);
    expect(lastRun(env.db)?.status).toBe('partial');
  });

  it('a quota error leaves the previous live rows', async () => {
    const env = await backfilledEnv();
    midday(env);
    await runSync(env.deps, { live: true });
    const before = liveRows(env);
    env.fake.override = (u) => (u.pathname.startsWith('/api/real-time/') ? new Response('Payment Required', { status: 402 }) : undefined);
    expect((await runSync(env.deps, { live: true })).status).toBe('failed');
    expect(liveRows(env)).toEqual(before);
  });

  it('a code missing from the response gets no bar and no failure', async () => {
    const env = await backfilledEnv();
    midday(env);
    delete env.fake.data.live?.['TLKM.JK'];
    const r = await runSync(env.deps, { live: true });
    expect(r).toMatchObject({ status: 'ok', message: 'live: 2 codes at 13:27 WIB, data through 20261009' });
    expect(liveFor(env.db, 'TLKM')).toBeNull();
  });

  it('a code quoted twice keeps its newest quote instead of failing the run', async () => {
    const env = await backfilledEnv();
    midday(env);
    env.fake.data.live?.['BBCA.JK'].push(liveRow('BBCA.JK', T + 60, 7600));
    const r = await runSync(env.deps, { live: true });
    expect(r).toMatchObject({ status: 'ok', message: 'live: 3 codes at 13:28 WIB, data through 20261009' });
    expect(liveFor(env.db, 'BBCA')).toEqual({ date: 20261012, asOf: T + 60 });
  });

  it('a weekday holiday stores nothing and says no live session', async () => {
    const env = await backfilledEnv();
    env.deps.now = () => MIDDAY;
    quoteAll(env, Date.parse('2026-10-09T09:02:00Z') / 1000);   // EODHD still quotes Friday's close
    const r = await runSync(env.deps, { live: true });
    expect(r).toMatchObject({ status: 'ok', kind: 'noop', message: 'noop: 0 codes updated, data through 20261009; no live session' });
    expect(liveRows(env)).toEqual([]);
  });

  it('before 09:00 WIB a manual run makes no live request and says no live session', async () => {
    const env = await backfilledEnv();
    quoteAll(env);
    env.deps.now = () => new Date('2026-10-12T01:30:00Z');
    expect((await runSync(env.deps, { live: true })).message).toBe('noop: 0 codes updated, data through 20261009; no live session');
    expect(realTime(env)).toEqual([]);
  });

  it('the end-of-day sync replaces live bars, and the history equals a run without them', async () => {
    const a = await backfilledEnv();
    midday(a);
    await runSync(a.deps, { live: true });
    a.addTradingDay('2026-10-12');
    a.deps.now = () => NOW;
    expect((await runSync(a.deps)).kind).toBe('daily');
    expect(liveRows(a)).toEqual([]);

    const b = await backfilledEnv();
    b.addTradingDay('2026-10-12');
    await runSync(b.deps);
    const all = (env: Env) => env.db.prepare('SELECT * FROM bars_daily ORDER BY code, date').all();
    expect(all(a)).toEqual(all(b));
  });

  it('auto-sync after the close keeps live bars while EODHD is late', async () => {
    const env = await backfilledEnv();
    midday(env);
    await runSync(env.deps, { live: true });
    env.fake.requests.length = 0;
    env.deps.now = () => NOW;   // 18:00 WIB, no history row for 2026-10-12 yet
    expect((await runSync(env.deps)).kind).toBe('noop');
    expect(liveRows(env)).toHaveLength(4);
    expect(realTime(env)).toEqual([]);
    expect(shouldAutoSync({ now: NOW, autoTime: '17:00', latestDate: latestDate(env.db), lastAutoAt: null, lastRunStatus: 'ok', hasToken: true, syncing: false }))
      .toBe(true);
  });
});
