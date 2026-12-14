import { beforeEach, describe, expect, it } from 'vitest';
import { openOrderflowDb, stateOf, storedCodes, storedCount, storedDays, storeStockSession, storeStockState, storeStreamSession, timeRows, tradeRows } from '../../../src/main/db/orderflow';
import { openDb, type Db } from '../../../src/main/db/open';
import { setSetting } from '../../../src/main/db/settings';
import { InvezgoError } from '../../../src/main/invezgo/client';
import { writeInvezgoSettings } from '../../../src/main/invezgo/settings';
import type { Log } from '../../../src/main/log';
import { collection, floorOf, orderflowMissing, snapshotCollection } from '../../../src/main/orderflow/plan';
import { lastOrderflowAttempt, ORDERFLOW_UNWANTED_MESSAGE, runOrderflow, type OrderflowRunDeps } from '../../../src/main/orderflow/run';
import { writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import { KEYS } from '../../../src/main/settings-keys';
import type { OrderflowProgress, OrderflowSettings } from '../../../src/shared/orderflow';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { DATES, NOW } from '../../helpers/fake-arthara-client';
import { fakeInvezgo, OF_TRADE, type FakeInvezgo, type OfAsk } from '../../helpers/fake-invezgo-client';

const silent: Log = { info() {}, warn() {}, error() {} };
const NEWEST = DATES[29];
const iso = (d: number): string => `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6)}`;

/** A market whose stocks trade `volumes[code]` shares at a close of 1,000 every session; `quiet` lists `[code, date]` pairs with no volume. */
function market(volumes: Record<string, number>, settings: Partial<OrderflowSettings> = {}, quiet: [string, number][] = []): Db {
  const db = openDb(':memory:');
  const series = Object.fromEntries(Object.entries(volumes).map(([code, v]) => [
    code, DATES.map((t): Bar => ({ t, o: 1000, h: 1000, l: 1000, c: 1000, v: quiet.some(([c, d]) => c === code && d === t) ? 0 : v })),
  ]));
  seedTickers(db, series);
  writeOrderflowSettings(db, { mode: 'daily', ...settings });
  return db;
}
/** BBCA trades most, then BBRI, then TLKM. */
const THREE = { BBCA: 3e6, BBRI: 2e6, TLKM: 1e6 };

let of: Db;
beforeEach(() => {
  of = openOrderflowDb(':memory:');
});
const depsOf = (client: FakeInvezgo, db: Db, extra: Partial<OrderflowRunDeps> = {}): OrderflowRunDeps => ({
  client, of, db, now: () => NOW, log: silent, wanted: () => true, ...extra,
});
const gone = (): InvezgoError => new InvezgoError('gone', 'Price table data is not available', { status: 503 });
const outage = (): InvezgoError => new InvezgoError('server', 'Invezgo answered 503', { status: 503 });
const asked = (client: FakeInvezgo): string[] => client.ofAsks.map((q) => `${q.code}:${q.date}:${q.read}`);
const stockSessions = (client: FakeInvezgo): string[] => client.ofAsks.filter((q) => q.read === 'time').map((q) => `${q.code}:${q.date}`);

describe('the collection', () => {
  it('is the watchlist’s IDX stocks first, then the most traded, each once', () => {
    const db = market(THREE);
    setSetting(db, KEYS.watchlist, JSON.stringify(['TLKM', 'AAPL', 'JKSE.INDX', 'TLKM']));
    expect(collection(db)).toEqual({ codes: ['TLKM', 'BBCA', 'BBRI'], watchlist: 1 });
  });

  it('takes only as many of the most traded as the liquid count, and the watchlist beside them', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`S${String(i).padStart(3, '0')}`, 1e6 * (100 - i)]));
    const db = market(many, { liquidCount: 50 });
    setSetting(db, KEYS.watchlist, JSON.stringify(['S059', 'S000']));
    const c = collection(db);
    expect(c.watchlist).toBe(2);
    expect(c.codes).toHaveLength(51);                 // S000 is among the 50 most traded
    expect(c.codes.slice(0, 3)).toEqual(['S059', 'S000', 'S001']);
    expect(collection(market(many, { liquidCount: 0 })).codes).toEqual([]);
  });

  it('snapshotCollection takes every active IDX stock regardless of liquidCount, watchlist first', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`S${String(i).padStart(3, '0')}`, 1e6 * (100 - i)]));
    const db = market(many, { liquidCount: 0 });
    setSetting(db, KEYS.watchlist, JSON.stringify(['S059', 'AAPL', 'JKSE.INDX', 'S000']));
    const c = snapshotCollection(db);
    expect(c.watchlist).toBe(2);
    expect(c.codes).toHaveLength(60);
    expect(c.codes.slice(0, 3)).toEqual(['S059', 'S000', 'S001']);
    expect(c.codes.at(-1)).toBe('S058');
  });
});

describe('runOrderflow: when there is nothing to do', () => {
  it('is idle with order flow off, before the first sync and with an empty collection, asking for nothing', async () => {
    const client = fakeInvezgo();
    for (const db of [market(THREE, { mode: 'off' }), openDb(':memory:'), market(THREE, { liquidCount: 0 })]) {
      expect(await runOrderflow(depsOf(client, db), 'newest')).toMatchObject({ ended: 'idle', calls: 0, message: 'nothing to collect' });
    }
    expect(client.ofAsks).toHaveLength(0);
  });

  it('is idle once the newest session is stored, and stops on a blocked account', async () => {
    const db = market(THREE);
    await runOrderflow(depsOf(fakeInvezgo(), db), 'newest');
    expect((await runOrderflow(depsOf(fakeInvezgo(), db), 'newest')).ended).toBe('idle');
    of = openOrderflowDb(':memory:');
    const a = await runOrderflow(depsOf(fakeInvezgo({ blocked: true }), market(THREE)), 'newest');
    expect(a).toMatchObject({ ended: 'stopped', message: 'Invezgo has blocked this account' });
  });
});

describe('runOrderflow: the newest session', () => {
  it('reads three times a stock, watchlist first then by traded value, and only the newest session', async () => {
    const db = market(THREE);
    setSetting(db, KEYS.watchlist, JSON.stringify(['TLKM']));
    const client = fakeInvezgo();
    const a = await runOrderflow(depsOf(client, db), 'newest');
    const calls = asked(client);
    // Watchlist (TLKM) starts first, then BBCA before BBRI by traded value, each running time -> price -> trades.
    expect(calls.filter((x) => x.endsWith(':time'))).toEqual(['TLKM', 'BBCA', 'BBRI'].map((c) => `${c}:${NEWEST}:time`));
    for (const c of ['TLKM', 'BBCA', 'BBRI']) {
      expect(calls.filter((x) => x.startsWith(`${c}:`))).toEqual(['time', 'price', 'trades'].map((r) => `${c}:${NEWEST}:${r}`));
    }
    expect(a).toMatchObject({ part: 'newest', ended: 'done', calls: 9, stored: 3, missing: 0, oldest: NEWEST, message: `3 stocks of ${iso(NEWEST)}, 9 calls` });
    expect(lastOrderflowAttempt(of)).toEqual(a);
  });

  it('stores what it read', async () => {
    await runOrderflow(depsOf(fakeInvezgo(), market(THREE)), 'newest');
    expect(storedDays(of, 'BBCA')).toEqual([{ date: NEWEST, state: 'ok', minimum: 200000, buyVol: 700, sellVol: 200, cut: false }]);
    expect(timeRows(of, 'BBCA', NEWEST, NEWEST)).toHaveLength(1);
    expect(tradeRows(of, 'BBCA', NEWEST, NEWEST)).toEqual([{ date: NEWEST, ...OF_TRADE }]);
  });

  it('asks for the large trades at the stock’s own size: Rp 200 million, or 0.05% of its traded value', async () => {
    const client = fakeInvezgo();
    await runOrderflow(depsOf(client, market({ BIG: 1e9, SMALL: 1e5 })), 'newest');
    const minimum = (code: string): number | undefined => client.ofAsks.find((q) => q.read === 'trades' && q.code === code)?.minimum;
    expect(minimum('BIG')).toBe(500000);      // 0.05% of Rp 1 trillion a day, at a close of 1,000
    expect(minimum('SMALL')).toBe(200000);    // the floor of Rp 200 million
  });

  it('never asks for a stock that did not trade, and stores it as such', async () => {
    const client = fakeInvezgo();
    const a = await runOrderflow(depsOf(client, market(THREE, {}, [['BBRI', NEWEST]])), 'newest');
    expect(stockSessions(client)).toEqual([`BBCA:${NEWEST}`, `TLKM:${NEWEST}`]);
    expect(stateOf(of, 'BBRI', NEWEST)).toBe('none');
    expect(a).toMatchObject({ calls: 6, stored: 2, missing: 0 });
  });

  it('leaves today’s session out before 18:30 WIB', async () => {
    const client = fakeInvezgo();
    await runOrderflow(depsOf(client, market(THREE), { now: () => new Date('2026-11-13T11:29:00Z') }), 'newest');
    expect(stockSessions(client)).toEqual(['BBCA', 'BBRI', 'TLKM'].map((c) => `${c}:${DATES[28]}`));
  });

  it('stores nothing of a stock-session whose reads did not all answer, and reads it whole next time', async () => {
    const db = market(THREE);
    const client = fakeInvezgo({ orderflow: (q) => { if (q.code === 'BBRI' && q.read === 'trades') throw outage(); } });
    const a = await runOrderflow(depsOf(client, db), 'newest');
    expect(a).toMatchObject({ ended: 'done', stored: 2, missing: 1 });
    expect(stateOf(of, 'BBRI', NEWEST)).toBeNull();
    expect(timeRows(of, 'BBRI', NEWEST, NEWEST)).toEqual([]);
    const again = fakeInvezgo();
    await runOrderflow(depsOf(again, db), 'newest');
    expect(asked(again)).toEqual(['time', 'price', 'trades'].map((r) => `BBRI:${NEWEST}:${r}`));
  });

  it('stores a stock Invezgo refuses with a 4xx as refused, so it is not asked for every day', async () => {
    const db = market(THREE);
    const client = fakeInvezgo({ orderflow: (q) => { if (q.code === 'BBRI') throw new InvezgoError('refused', 'unknown code', { status: 422 }); } });
    expect(await runOrderflow(depsOf(client, db), 'newest')).toMatchObject({ ended: 'done', stored: 2, missing: 0 });
    expect(stateOf(of, 'BBRI', NEWEST)).toBe('refused');
    expect((await runOrderflow(depsOf(fakeInvezgo(), db), 'newest')).ended).toBe('idle');
  });

  it('keeps the cut flag of a stock with more large trades than one read returns', async () => {
    await runOrderflow(depsOf(fakeInvezgo({ trades: () => ({ trades: [OF_TRADE], cut: true }) }), market(THREE)), 'newest');
    expect(storedDays(of, 'BBCA')[0].cut).toBe(true);
  });
});

describe('runOrderflow: days Arthara stored from its stream', () => {
  const live = (code: string, date: number, state: 'snapshot' | 'partial'): void => {
    storeStreamSession(of, { code, date, state, price: [{ price: 1000, buyVol: 10, sellVol: 5, buyFreq: 1, sellFreq: 1 }] });
  };

  it('planner counts snapshot days as missing for Invezgo', () => {
    const db = market(THREE);
    live('BBCA', NEWEST, 'snapshot');
    live('BBRI', NEWEST, 'partial');
    live('BBCA', DATES[28], 'snapshot');
    storeStockState(of, 'TLKM', NEWEST, 'none');
    const m = orderflowMissing(db, of, NOW);
    expect(m.newest).toBe(2);              // BBCA and BBRI are still to read; TLKM is settled
    expect(m.history).toBe(3 * 29);        // BBCA's snapshot of DATES[28] is still to be read like the rest
  });

  it('reads a snapshot day again and stores it ok, from Invezgo', async () => {
    const db = market(THREE);
    live('BBCA', NEWEST, 'snapshot');
    live('BBRI', NEWEST, 'partial');
    const client = fakeInvezgo();
    const a = await runOrderflow(depsOf(client, db), 'newest');
    expect(stockSessions(client)).toEqual([`BBCA:${NEWEST}`, `BBRI:${NEWEST}`, `TLKM:${NEWEST}`]);
    expect(a).toMatchObject({ stored: 3, missing: 0 });
    expect(stateOf(of, 'BBCA', NEWEST)).toBe('ok');
    expect(stateOf(of, 'BBRI', NEWEST)).toBe('ok');
    expect((await runOrderflow(depsOf(fakeInvezgo(), db), 'newest')).ended).toBe('idle');
  });

  it('a snapshot day Invezgo refused is not asked again', async () => {
    const db = market(THREE);
    live('BBCA', NEWEST, 'snapshot');
    const client = fakeInvezgo({ orderflow: (q) => { if (q.code === 'BBCA') throw new InvezgoError('refused', 'unknown code', { status: 422 }); } });
    await runOrderflow(depsOf(client, db), 'newest');
    expect(stateOf(of, 'BBCA', NEWEST)).toBe('snapshot');
    const again = fakeInvezgo();
    expect((await runOrderflow(depsOf(again, db), 'newest')).ended).toBe('idle');
    expect(again.ofAsks).toHaveLength(0);
    expect(orderflowMissing(db, of, NOW).newest).toBe(0);
  });

  it('a quiet snapshot day lets the run go idle', async () => {
    const db = market(THREE, {}, [['BBRI', NEWEST]]);
    live('BBRI', NEWEST, 'snapshot');
    await runOrderflow(depsOf(fakeInvezgo(), db), 'newest');
    expect(stateOf(of, 'BBRI', NEWEST)).toBe('snapshot');
    const again = fakeInvezgo();
    expect((await runOrderflow(depsOf(again, db), 'newest')).ended).toBe('idle');
    expect(again.ofAsks).toHaveLength(0);
  });

  it('ok still replaces a tried snapshot day', () => {
    live('BBCA', NEWEST, 'snapshot');
    storeStockState(of, 'BBCA', NEWEST, 'refused');
    expect(storeStockSession(of, { code: 'BBCA', date: NEWEST, minimum: 200000, cut: false, time: [], price: [{ price: 1000, buyVol: 5, sellVol: 5, buyFreq: 1, sellFreq: 1 }], trades: [] })).toBe(true);
    expect(stateOf(of, 'BBCA', NEWEST)).toBe('ok');
  });
});

describe('runOrderflow: a parameter Invezgo rejects', () => {
  const rejected = (): InvezgoError =>
    new InvezgoError('params', '`limit`: Number must be less than or equal to 500', { status: 422, param: 'limit' });
  const tape = (q: OfAsk): void => { if (q.read === 'trades') throw rejected(); };
  const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`S${i}`, 1e6 * (10 - i)]));

  it('ends the run failed after five in a row, naming the parameter, and stores no stock as refused', async () => {
    const db = market(many);
    const client = fakeInvezgo({ orderflow: tape });
    const a = await runOrderflow(depsOf(client, db), 'newest');
    expect(a).toMatchObject({
      ended: 'failed', stored: 0, missing: 8, calls: 10,
      message: 'order flow refused: Invezgo rejects the request\'s `limit`: Number must be less than or equal to 500',
    });
    expect(stockSessions(client)).toHaveLength(5);
    expect(storedCodes(of, NEWEST).size).toBe(0);
    // Read whole once the request is right.
    expect(await runOrderflow(depsOf(fakeInvezgo(), db), 'newest')).toMatchObject({ ended: 'done', stored: 8 });
  });

  it('ends a fill of history the same way, instead of going through every session', async () => {
    const client = fakeInvezgo({ orderflow: tape });
    const a = await runOrderflow(depsOf(client, market(THREE)), 'history');
    expect(a).toMatchObject({ ended: 'failed', stored: 0, calls: 10 });
    expect(of.prepare('SELECT count(*) FROM of_days').pluck().get()).toBe(0);
  });

  it('does not end a run when stocks between them answer', async () => {
    const client = fakeInvezgo({ orderflow: (q) => { if (q.read === 'trades' && q.code !== 'S3') throw rejected(); } });
    const a = await runOrderflow(depsOf(client, market(many)), 'newest');
    expect(a).toMatchObject({ ended: 'done', stored: 1, missing: 7 });
    expect(stateOf(of, 'S0', NEWEST)).toBeNull();
  });
});

describe('runOrderflow: history', () => {
  it('goes back from the session before the newest, a whole session at a time', async () => {
    const client = fakeInvezgo();
    const a = await runOrderflow(depsOf(client, market({ BBCA: 2e6, BBRI: 1e6 })), 'history');
    const expected = DATES.slice(0, 29).reverse().flatMap((d) => [`BBCA:${d}`, `BBRI:${d}`]);
    expect(stockSessions(client)).toEqual(expected);
    expect(a).toMatchObject({ part: 'history', ended: 'done', stored: 58, calls: 174, oldest: DATES[0], message: `29 sessions of history back to ${iso(DATES[0])}, 174 calls` });
    expect(stateOf(of, 'BBCA', NEWEST)).toBeNull();   // the newest session is the other part's
  });

  it('sets the floor where the first three stocks of a session are gone, and never asks at or below it again', async () => {
    const db = market(THREE);
    const client = fakeInvezgo({ orderflow: (q) => { if (q.date <= DATES[26]) throw gone(); } });
    const a = await runOrderflow(depsOf(client, db), 'history');
    expect(a).toMatchObject({ ended: 'done', stored: 6, oldest: DATES[27] });
    expect(floorOf(of)).toBe(DATES[26]);
    expect(client.ofAsks.filter((q) => q.date === DATES[26])).toHaveLength(3);   // one read a stock, none charged
    expect(client.calls).toBe(18);
    const again = fakeInvezgo();
    expect((await runOrderflow(depsOf(again, db), 'history')).ended).toBe('idle');
    expect(again.ofAsks).toHaveLength(0);
    expect(orderflowMissing(db, of, NOW)).toEqual({ newest: 3, history: 0, session: NEWEST });
  });

  it('sets the floor too when fewer than three stocks were left to ask and each was gone', async () => {
    const client = fakeInvezgo({ orderflow: (q) => { if (q.date <= DATES[27]) throw gone(); } });
    await runOrderflow(depsOf(client, market({ BBCA: 2e6, BBRI: 1e6 })), 'history');
    expect(floorOf(of)).toBe(DATES[27]);
  });

  it('sets no floor on an outage: the session is asked for again later', async () => {
    const db = market(THREE);
    const client = fakeInvezgo({ orderflow: () => { throw outage(); } });
    const a = await runOrderflow(depsOf(client, db), 'history');
    expect(a).toMatchObject({ ended: 'failed', stored: 0, message: 'Invezgo answered 503' });
    expect(client.ofAsks).toHaveLength(5);
    expect(floorOf(of)).toBeNull();
    expect(storedCodes(of, DATES[28]).size).toBe(0);
    expect((await runOrderflow(depsOf(fakeInvezgo(), db), 'history')).stored).toBe(87);
  });

  it('leaves a stock that answers gone (503) on a date other stocks answered unstored to retry later, without setting floor', async () => {
    const client = fakeInvezgo({ orderflow: (q) => { if (q.code === 'TLKM' && q.date === DATES[28]) throw gone(); } });
    await runOrderflow(depsOf(client, market(THREE)), 'history');
    expect(stateOf(of, 'TLKM', DATES[28])).toBeNull();
    expect(floorOf(of)).toBeNull();
    expect(stateOf(of, 'TLKM', DATES[27])).toBe('ok');
  });

  it('never sets the floor on a date that already has ok rows on or before it, and skips ahead to older dates after repeated 503s', async () => {
    const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`S${i}`, 1e6 * (10 - i)]));
    const db = market(many);
    // Seed an ok row on DATES[25] so DATES[28] is known to be above Invezgo's retention cutoff.
    await runOrderflow(depsOf(fakeInvezgo(), market({ S0: 1e7 })), 'history');
    expect(stateOf(of, 'S0', DATES[28])).toBe('ok');
    expect(stateOf(of, 'S0', DATES[25])).toBe('ok');

    // On DATES[28], every remaining stock returns 503 ("data is not available"); older dates work fine.
    const client = fakeInvezgo({ orderflow: (q) => { if (q.date === DATES[28]) throw gone(); } });
    const a = await runOrderflow(depsOf(client, db), 'history');
    expect(a.ended).toBe('done');
    expect(floorOf(of)).toBeNull();
    expect(stateOf(of, 'S1', DATES[28])).toBeNull();
    expect(stateOf(of, 'S1', DATES[27])).toBe('ok');
  });

  it('leaves the daily sessions’ quota unspent beside the reserve', async () => {
    const db = market(THREE);
    writeInvezgoSettings(db, { reserve: 2000 });
    const seen: string[] = [];
    const dailyNeed = (resetsAt: string): number => { seen.push(resetsAt); return 1000; };
    const a = await runOrderflow(depsOf(fakeInvezgo({ remaining: 3007 }), db, { dailyNeed }), 'history');
    expect(a).toMatchObject({ ended: 'reserve', calls: 6, stored: 2 });
    expect(a.message).toBe('stopped at the reserve, 85 stock-sessions of history still to read');
    expect(seen).toEqual(['2026-12-20T08:07:18.798Z']);
    // The newest session is not history: the daily need does not hold it back.
    expect(await runOrderflow(depsOf(fakeInvezgo({ remaining: 2010 }), db, { dailyNeed }), 'newest')).toMatchObject({ ended: 'done', stored: 3 });
  });
});

describe('runOrderflow: endings', () => {
  it('stops at the reserve before a stock-session it cannot pay for', async () => {
    const db = market(THREE);
    writeInvezgoSettings(db, { reserve: 2000 });
    const a = await runOrderflow(depsOf(fakeInvezgo({ remaining: 2005 }), db), 'newest');
    expect(a).toMatchObject({ ended: 'reserve', calls: 3, stored: 1, missing: 2, message: 'stopped at the reserve, 2 stocks still missing' });
  });

  it('stops at the cap of a run, between stock-sessions', async () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`S${String(i).padStart(3, '0')}`, 1e6 * (100 - i)]));
    const a = await runOrderflow(depsOf(fakeInvezgo(), market(many)), 'history');
    expect(a).toMatchObject({ ended: 'cap', calls: 1998, stored: 666 });
    expect(a.message).toBe('stopped at 2,000 calls, 59 stock-sessions of history still to read');
  });

  it('stops when order flow is turned off or the key changes mid-run', async () => {
    const client = fakeInvezgo();
    const a = await runOrderflow(depsOf(client, market(THREE), { wanted: () => client.calls < 3 }), 'newest');
    expect(a).toMatchObject({ ended: 'stopped', calls: 3, stored: 1, message: ORDERFLOW_UNWANTED_MESSAGE });
  });

  it('stops on a stop error and fails at once on an error that is not Invezgo’s', async () => {
    const revoked = fakeInvezgo({ orderflow: (_q, n) => { if (n === 2) throw new InvezgoError('invalid_key', 'key revoked', { status: 401, stop: true }); } });
    expect(await runOrderflow(depsOf(revoked, market(THREE)), 'newest')).toMatchObject({ ended: 'stopped', message: 'key revoked', stored: 0 });
    const broken = fakeInvezgo({ orderflow: (q: OfAsk) => { if (q.read === 'price') throw new Error('disk full'); } });
    expect(await runOrderflow(depsOf(broken, market(THREE)), 'newest')).toMatchObject({ ended: 'failed', message: 'disk full' });
    expect(storedCount(of).stockSessions).toBe(0);
  });

  it('reports its progress in stock-sessions', async () => {
    const seen: OrderflowProgress[] = [];
    await runOrderflow(depsOf(fakeInvezgo(), market(THREE), { onProgress: (p) => seen.push(p) }), 'newest');
    expect(seen[0]).toEqual({ calls: 0, done: 0, total: 3 });
    expect(seen.at(-1)).toEqual({ calls: 9, done: 3, total: 3 });
  });
});

describe('runOrderflow: a session that is not published', () => {
  it('gives up after two stocks that traded answer empty, storing nothing and spending two requests', async () => {
    const db = market(THREE);
    const client = fakeInvezgo({ tables: () => null });
    const a = await runOrderflow(depsOf(client, db), 'newest');
    expect(a).toMatchObject({ ended: 'done', stored: 0, calls: 2, missing: 3, notReady: NEWEST, message: `${iso(NEWEST)} is not published yet` });
    expect(asked(client)).toEqual([`BBCA:${NEWEST}:time`, `BBRI:${NEWEST}:time`]);
    expect(storedCodes(of, NEWEST).size).toBe(0);
    // Asked again by a later run, once it is out.
    expect(await runOrderflow(depsOf(fakeInvezgo(), db), 'newest')).toMatchObject({ stored: 3, notReady: null });
  });

  it('stores one stock that answers empty in a published session as refused', async () => {
    const client = fakeInvezgo({ tables: (q) => (q.code === 'BBRI' ? null : undefined) });
    const a = await runOrderflow(depsOf(client, market(THREE)), 'newest');
    expect(a).toMatchObject({ ended: 'done', stored: 2, missing: 0, notReady: null });
    expect(stateOf(of, 'BBRI', NEWEST)).toBe('refused');
  });

  it('stores a stock of history that answers empty as refused, without the third read', async () => {
    const client = fakeInvezgo({ tables: (q) => (q.code === 'TLKM' && q.date === DATES[28] ? null : undefined) });
    await runOrderflow(depsOf(client, market(THREE)), 'history');
    expect(stateOf(of, 'TLKM', DATES[28])).toBe('refused');
    expect(client.ofAsks.filter((q) => q.code === 'TLKM' && q.date === DATES[28]).map((q) => q.read)).toEqual(['time']);
  });
});

describe('runOrderflow: the negotiated board', () => {
  // WIFI on 2026-11-19: one crossing of 1.4 billion shares, which Invezgo's tables count as bought at the offer.
  const crossing = { ...OF_TRADE, second: 15 * 3600 + 22 * 60 + 10, price: 1000, volume: 5_000_000, side: 1 as const };
  const withCrossing = {
    time: [{ minute: 540, buyVol: 700, sellVol: 200 }, { minute: 15 * 60 + 20, buyVol: 5_000_300, sellVol: 0 }],
    price: [{ price: 1000, buyVol: 5_001_000, sellVol: 200, buyFreq: 4, sellFreq: 1 }],
  };

  it('reads it when the tables hold more than the bar’s volume, and takes its trades out of both tables', async () => {
    const client = fakeInvezgo({
      tables: (q) => (q.code === 'BBCA' ? withCrossing : undefined), offBoard: (q) => (q.code === 'BBCA' ? [crossing] : []),
    });
    // BBCA's bar: 1,200 shares on the regular board.
    const db = market({ BBCA: 1200, BBRI: 2e6 });
    const a = await runOrderflow(depsOf(client, db), 'newest');
    expect(asked(client).filter((x) => x.startsWith('BBCA'))).toEqual(['time', 'price', 'trades', 'offBoard'].map((r) => `BBCA:${NEWEST}:${r}`));
    expect(asked(client).filter((x) => x.startsWith('BBRI'))).toHaveLength(3);         // no excess, no fourth read
    expect(a).toMatchObject({ ended: 'done', stored: 2, calls: 7 });
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ buyVol: 1000, sellVol: 200 });  // 5,001,000 less the crossing
    expect(timeRows(of, 'BBCA', NEWEST, NEWEST)).toEqual([
      { date: NEWEST, minute: 540, buyVol: 700, sellVol: 200 }, { date: NEWEST, minute: 920, buyVol: 300, sellVol: 0 },
    ]);
    expect(of.prepare('SELECT off_board FROM of_days WHERE code = ?').pluck().get('BBCA')).toBe(5_000_000);
    // The crossing is kept, apart from the regular board's large trades.
    expect(tradeRows(of, 'BBCA', NEWEST, NEWEST)).toHaveLength(1);
    expect(of.prepare("SELECT volume, board FROM of_trades WHERE code = 'BBCA' AND board = 'NG'").all()).toEqual([{ volume: 5_000_000, board: 'NG' }]);
  });

  it('does not read it for a few odd lots above the bar’s volume', async () => {
    const client = fakeInvezgo();
    await runOrderflow(depsOf(client, market({ BBCA: 400 })), 'newest');   // the tables hold 900 shares: 500 above
    expect(asked(client)).toHaveLength(3);
  });
});
