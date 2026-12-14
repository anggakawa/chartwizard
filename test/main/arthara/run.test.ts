import { beforeEach, describe, expect, it } from 'vitest';
import { BROKER_NAMES_STAMP } from '../../../src/main/arthara/collect';
import { ArtharaError, createArtharaClient } from '../../../src/main/arthara/client';
import { createArtharaAddonClient } from '../../../src/main/arthara-addon/arthara-client';
import type { RelayClient } from '../../../src/main/arthara-addon/relay-client';
import { sweepNeed, weekdaysLeft } from '../../../src/main/arthara/plan';
import { lastArtharaAttempt, runArthara, UNWANTED_MESSAGE, type ArtharaRunDeps } from '../../../src/main/arthara/run';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import {
  flowExactRange, getCoverage, listBrokerMetrics, listClassification, openArtharaDb, setStamp, storeBrokerPage, storeBrokerRows, storeFlowPage,
} from '../../../src/main/db/arthara';
import { openDb, type Db } from '../../../src/main/db/open';
import type { Log } from '../../../src/main/log';
import { addDaysYmd } from '../../../src/main/sync/dates';
import type { ArtharaProgress, ArtharaSettings } from '../../../src/shared/arthara';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { fakeArthara, fixture } from '../../helpers/fake-arthara';
import { DATES, NOW, RESETS, asOf, fakeClient, oneDay, prev, row, today, type Fake } from '../../helpers/fake-arthara-client';

/** A market database whose stocks trade `values[code]` rupiah every session of DATES (or of `dates`). */
function market(values: Record<string, number>, settings: Partial<ArtharaSettings> = {}, dates: number[] = DATES): Db {
  const db = openDb(':memory:');
  const flat = (v: number): Bar[] => dates.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v }));
  seedTickers(db, Object.fromEntries(Object.entries(values).map(([code, v]) => [code, flat(v)])));
  writeArtharaSettings(db, settings);
  return db;
}

/** Coverage of `codes` from `first` through `through`, without rows. */
const cover = (ax: Db, codes: string[], through: number, first = DATES[10], atFloor = false): void =>
  storeBrokerPage(ax, [], codes.map((code) => ({ code, first, through })), atFloor);
/** Flow coverage of `codes` from `first` through `through`, without rows. */
const coverFlow = (ax: Db, codes: string[], through: number, first = DATES[10]): void =>
  storeFlowPage(ax, [], codes.map((code) => ({ code, first, through })));

const silent: Log = { info() {}, warn() {}, error() {} };
/** Below the smallest liquid threshold: never liquid, so no history. */
const THIN = { A: 4e8, B: 3e8, C: 2e8, D: 1e8 };

let ax: Db;
beforeEach(() => {
  ax = openArtharaDb(':memory:');
  setStamp(ax, BROKER_NAMES_STAMP, today); // names are fresh unless a test says otherwise
});

const depsOf = (client: Fake, db: Db, extra: Partial<ArtharaRunDeps> = {}): ArtharaRunDeps => ({
  client, ax, db, now: () => NOW, log: silent, wanted: () => true, ...extra,
});

/** A, C liquid with 1,000 rows on one session, covered through the as-of from DATES[10]; B, D thin and current. */
function historySetup(history: 60 | 250 = 250): Db {
  cover(ax, ['A', 'B', 'C', 'D'], asOf);
  for (const code of ['A', 'C']) storeBrokerRows(ax, Array.from({ length: 1000 }, (_, i) => row(code, asOf, `B${i}`)));
  return market({ A: 5e9, C: 2e9, B: 5e8, D: 1e8 }, { brokersMode: 'liquidDaily', history });
}

describe('runArthara', () => {
  it('makes no metered call before the first sync', async () => {
    ax.exec('DELETE FROM stamps');
    const client = fakeClient();
    const db = openDb(':memory:');
    writeArtharaSettings(db, { brokersMode: 'daily' });
    const a = await runArthara(depsOf(client, db)); // no sessions, no universe
    expect(a).toMatchObject({ ended: 'idle', calls: 0, brokers: 0, message: 'nothing to collect' });
    expect(client.summaryCalls).toHaveLength(0);
    expect(client.namesCalls).toBe(0);
  });

  it('refreshes the classification even when no dataset sweeps', async () => {
    const aadi = {
      code: 'AADI', status: 'active', sectorCode: 'A', sector: 'Energy', sectorId: null, subsectorCode: 'A1', subsector: 'Oil, Gas & Coal',
      subsectorId: null, industryCode: 'A12', industry: 'Coal', industryId: null, subIndustryCode: 'A121', subIndustry: 'Coal Production',
      subIndustryId: null,
    };
    const client = fakeClient({
      tickers: () => Promise.resolve({ rows: [aadi], meta: { asOf: null, cost: 1, nextCursor: null, from: null, to: null } }),
      sectorNames: () => Promise.resolve(new Map([['A', 'Energi']])),
    });
    const a = await runArthara(depsOf(client, market(THIN)));
    expect(a).toMatchObject({ ended: 'idle', calls: 2 });
    expect(client.tickersCalls).toBe(1);
    expect(listClassification(ax).map((r) => r.code)).toEqual(['AADI']);
  });

  it('skips the classification when the budget is at the reserve', async () => {
    const client = fakeClient({
      remaining: 503,
      tickers: () => Promise.resolve({ rows: [], meta: { asOf: null, cost: 1, nextCursor: null, from: null, to: null } }),
    });
    await runArthara(depsOf(client, market(THIN, { reserve: 500 })));
    expect(client.tickersCalls).toBe(0);
  });

  it('collects nothing in open mode', async () => {
    const client = fakeClient();
    const a = await runArthara(depsOf(client, market(THIN)));
    expect(a).toMatchObject({ ended: 'idle', calls: 0 });
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('is idle when Arthara has no brokers as-of', async () => {
    const client = fakeClient({ asOf: null });
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(a).toMatchObject({ ended: 'idle', asOf: null, calls: 0 });
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('sweeps the due stocks in threes and refreshes their metrics', async () => {
    const client = fakeClient();
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const attempt = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A', 'B', 'C'], ['D']]);
    expect(client.summaryCalls[0]).toMatchObject({ from: addDaysYmd(prev, 1), to: asOf });
    expect(listBrokerMetrics(ax).size).toBe(4);
    expect(listBrokerMetrics(ax).get('A')?.date).toBe(asOf);
    expect(attempt).toMatchObject({ ended: 'done', brokers: 4, calls: 2, asOf, historyLeft: 0, message: 'brokers 4 stocks, flow 0 stocks, 2 calls' });
    expect(attempt.at).toBe(Math.floor(NOW.getTime() / 1000));
  });

  it('asks a stock without coverage for the newest 20 sessions', async () => {
    const client = fakeClient();
    await runArthara(depsOf(client, market({ A: 4e8 }, { brokersMode: 'daily' })));
    expect(client.summaryCalls).toEqual([{ codes: ['A'], from: DATES[10], to: asOf }]);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: DATES[10], through: asOf });
  });

  it('plans from the as-of when the market holds a newer session', async () => {
    const client = fakeClient({ asOf: prev });
    await runArthara(depsOf(client, market({ A: 4e8 }, { brokersMode: 'daily' })));
    expect(client.summaryCalls).toEqual([{ codes: ['A'], from: DATES[9], to: prev }]);
  });

  it('finds the stocks covered through the session before due when the market does not hold the as-of yet', async () => {
    const client = fakeClient();
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' }, DATES.slice(0, 29))));
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A', 'B', 'C'], ['D']]);
    expect(client.summaryCalls[0]).toMatchObject({ from: addDaysYmd(prev, 1), to: asOf });
    expect(listBrokerMetrics(ax).get('A')?.date).toBe(asOf);
    expect(a).toMatchObject({ ended: 'done', brokers: 4, asOf });
  });

  it('never batches more than the account allows', async () => {
    const client = fakeClient({ batchMax: 1 });
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A'], ['B'], ['C'], ['D']]);
  });

  it('is idle when the as-of has not moved', async () => {
    const client = fakeClient();
    cover(ax, ['A', 'B', 'C', 'D'], asOf);
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(client.summaryCalls).toHaveLength(0);
    expect(a).toMatchObject({ ended: 'idle', message: 'nothing to collect' });
  });

  it('stops at the reserve', async () => {
    const values = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    const client = fakeClient({ remaining: 502 });
    cover(ax, Object.keys(values), prev);
    const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily', reserve: 500 })));
    expect(client.summaryCalls).toHaveLength(2);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, brokers: 6, message: 'stopped at the reserve, 3 stocks still behind' });
  });

  it('ignores a quota header left low from before the run', async () => {
    const client = fakeClient({ remaining: 7000 });
    client.marketRemaining = 400;
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily', reserve: 500 })));
    expect(client.summaryCalls).toHaveLength(2);
    expect(a).toMatchObject({ ended: 'done', brokers: 4 });
  });

  it('ignores a quota header left high from before the run', async () => {
    const values = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    const client = fakeClient({ remaining: 501 });
    client.marketRemaining = 7000;
    cover(ax, Object.keys(values), prev);
    const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily', reserve: 500 })));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toMatchObject({ ended: 'reserve', message: 'stopped at the reserve, 6 stocks still behind' });

    // At the reserve by usage: the stale header lets no call through.
    ax.exec('DELETE FROM coverage');
    cover(ax, Object.keys(values), prev);
    const atReserve = fakeClient({ remaining: 500 });
    atReserve.marketRemaining = 7000;
    const b = await runArthara(depsOf(atReserve, market(values, { brokersMode: 'daily', reserve: 500 })));
    expect(atReserve.summaryCalls).toHaveLength(0);
    expect(b).toMatchObject({ ended: 'reserve', calls: 0, message: 'stopped at the reserve, 9 stocks still behind' });
  });

  it('reads the budget left from the quota header once a call of this run has set it', async () => {
    const values = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    const client = fakeClient({ remaining: 7000, header: () => 500 });
    cover(ax, Object.keys(values), prev);
    const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily', reserve: 500 })));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toMatchObject({ ended: 'reserve', calls: 1, message: 'stopped at the reserve, 6 stocks still behind' });
  });

  it('stops at the cap of a run', async () => {
    // 1,803 stocks without coverage: 601 groups. One trades every session so the sessions are all there.
    const db = openDb(':memory:');
    const series: Record<string, Bar[]> = { AAAA: DATES.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1e6 })) };
    for (let i = 1; i < 1803; i++) series[`T${String(i).padStart(4, '0')}`] = [{ t: asOf, o: 1, h: 1, l: 1, c: 1, v: 1e5 }];
    seedTickers(db, series);
    writeArtharaSettings(db, { brokersMode: 'daily' });
    const client = fakeClient({ remaining: 1e6, answer: (q) => ({ rows: [], meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } }) });
    const a = await runArthara(depsOf(client, db));
    expect(client.summaryCalls).toHaveLength(600);
    expect(a).toMatchObject({ ended: 'cap', calls: 600, brokers: 1800, message: 'stopped at 600 calls, 3 stocks still behind' });
  });

  it('asks a refused group again stock by stock and skips the one refused', async () => {
    const refused = () => new ArtharaError('invalid_params', 'Unknown ticker', { status: 400 });
    const client = fakeClient({
      answer: (q, n) => {
        if (q.codes.length > 1 || q.codes[0] === 'B') throw refused();
        return oneDay(q, n);
      },
    });
    const a = await runArthara(depsOf(client, market({ A: 4e8, B: 3e8, C: 2e8 }, { brokersMode: 'daily' })));
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A', 'B', 'C'], ['A'], ['B'], ['C']]);
    expect(getCoverage(ax, 'brokers', 'B')).toMatchObject({ through: null, skipUntil: addDaysYmd(today, 30) });
    expect(getCoverage(ax, 'brokers', 'A')?.through).toBe(asOf);
    expect(getCoverage(ax, 'brokers', 'C')?.through).toBe(asOf);
    expect(a).toMatchObject({ ended: 'done', brokers: 2, calls: 2 });
  });

  it('does not skip a refused stock that Arthara accepted before: the refusal is a failed call', async () => {
    const refused = () => new ArtharaError('invalid_params', 'from is before the plan', { status: 400 });
    const values = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    cover(ax, Object.keys(values), prev);
    const client = fakeClient({ answer: () => { throw refused(); } });
    const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily' })));
    // The group of three, then its stocks one at a time: five refusals of covered stocks end the run.
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['S1', 'S2', 'S3'], ['S1'], ['S2'], ['S3'], ['S4', 'S5', 'S6'], ['S4'], ['S5']]);
    expect(a).toMatchObject({ ended: 'failed', message: 'from is before the plan' });
    for (const code of Object.keys(values)) expect(getCoverage(ax, 'brokers', code)).toMatchObject({ through: prev, skipUntil: null });
  });

  it('counts a refusal of a later page as a failed call, asks no stock alone and keeps what the earlier pages stored', async () => {
    const values = { A: 4e8, B: 3e8, C: 2e8 };
    for (const covered of [true, false]) {
      ax = openArtharaDb(':memory:');
      setStamp(ax, BROKER_NAMES_STAMP, today);
      if (covered) cover(ax, ['A', 'B', 'C'], DATES[27]);
      const client = fakeClient({
        answer: (q) => {
          if (q.cursor !== undefined) throw new ArtharaError('invalid_params', 'Bad cursor', { status: 400 });
          return { rows: q.codes.map((c) => row(c, prev)), meta: { asOf, cost: 1, nextCursor: 'next', from: q.from, to: q.to } };
        },
      });
      const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily' })));
      expect(client.summaryCalls).toHaveLength(2);
      expect(a).toMatchObject({ ended: 'done', brokers: 0 });
      for (const code of ['A', 'B', 'C']) expect(getCoverage(ax, 'brokers', code)).toMatchObject({ through: prev, skipUntil: null });
    }
  });

  it('ends failed at once on an error that is not Arthara\'s, such as a page that cannot be stored', async () => {
    const client = fakeClient({ batchMax: 1, answer: (q) => ({ rows: [{ ...row(q.codes[0], asOf), buyVal: Number.NaN }], meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } }) });
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toMatchObject({ ended: 'failed', calls: 1, brokers: 0, message: expect.stringContaining('not a finite number') });
  });

  it('computes the metrics of a group whose later page failed, from what its earlier pages stored', async () => {
    const client = fakeClient({
      answer: (q) => {
        if (q.cursor !== undefined) throw new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
        return { rows: q.codes.map((c) => row(c, prev)), meta: { asOf, cost: 1, nextCursor: 'next', from: q.from, to: q.to } };
      },
    });
    cover(ax, ['A'], DATES[27]);
    await runArthara(depsOf(client, market({ A: 4e8 }, { brokersMode: 'daily' })));
    expect(getCoverage(ax, 'brokers', 'A')?.through).toBe(prev);
    expect(listBrokerMetrics(ax).get('A')?.date).toBe(prev);
  });

  it('ends on a stop error and says why', async () => {
    const client = fakeClient({
      answer: (q, n) => {
        if (n === 2) throw new ArtharaError('quota_exhausted', 'The Market budget is used up', { status: 429, stop: true });
        return oneDay(q, n);
      },
    });
    const values = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    cover(ax, Object.keys(values), prev);
    const a = await runArthara(depsOf(client, market(values, { brokersMode: 'daily' })));
    expect(client.summaryCalls).toHaveLength(2);
    expect(a).toMatchObject({ ended: 'stopped', message: 'The Market budget is used up', calls: 1, brokers: 3 });
    expect(getCoverage(ax, 'brokers', 'S1')?.through).toBe(asOf);
    expect(getCoverage(ax, 'brokers', 'S4')?.through).toBe(prev);
  });

  it('ends stopped, with no further call, once it is no longer wanted', async () => {
    const client = fakeClient({ batchMax: 1 });
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' }), { wanted: () => client.summaryCalls.length < 1 }));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toMatchObject({ ended: 'stopped', calls: 1, brokers: 1, message: 'stopped: the key or the collection mode changed' });
  });

  it('asks no history once it is no longer wanted', async () => {
    const client = fakeClient();
    const a = await runArthara(depsOf(client, historySetup(), { wanted: () => client.summaryCalls.length < 1 }));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toMatchObject({ ended: 'stopped', message: 'stopped: the key or the collection mode changed' });
  });

  it('skips the dataset when its data is not ready', async () => {
    const client = fakeClient({
      answer: () => {
        throw new ArtharaError('data_not_ready', 'Not published yet', { status: 503 });
      },
    });
    // A and C liquid and short of history: neither the sweep nor history asks again.
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market({ A: 5e9, C: 2e9, B: 5e8, D: 1e8 }, { brokersMode: 'liquidDaily' })));
    expect(client.summaryCalls).toHaveLength(1);
    expect(a.brokers).toBe(0);
    expect(['idle', 'done']).toContain(a.ended);
  });

  it('ends after five failed calls in a row', async () => {
    const failing = () => new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
    const values = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`S${String(i + 1).padStart(2, '0')}`, 4e8 - i * 1e7]));

    const always = fakeClient({ batchMax: 1, answer: () => { throw failing(); } });
    const a = await runArthara(depsOf(always, market(values, { brokersMode: 'daily' })));
    expect(always.summaryCalls).toHaveLength(5);
    expect(a).toMatchObject({ ended: 'failed', message: 'Arthara answered 500' });

    ax = openArtharaDb(':memory:');
    setStamp(ax, BROKER_NAMES_STAMP, today);
    const once = fakeClient({ batchMax: 1, answer: (q, n) => { if (n === 5) return oneDay(q, n); throw failing(); } });
    const b = await runArthara(depsOf(once, market(values, { brokersMode: 'daily' })));
    expect(once.summaryCalls).toHaveLength(10);
    expect(b).toMatchObject({ ended: 'failed', brokers: 1 });
  });

  it('collects history only in a sweep mode, only for liquid stocks, in value order', async () => {
    const client = fakeClient();
    const a = await runArthara(depsOf(client, historySetup()));
    // 1,000 rows a session: 5 sessions a call; the 30 sessions held go back to DATES[0], ten sessions before first.
    expect(client.summaryCalls).toEqual([
      { codes: ['A'], from: DATES[5], to: DATES[9] },
      { codes: ['C'], from: DATES[5], to: DATES[9] },
      { codes: ['A'], from: DATES[0], to: DATES[4] },
      { codes: ['C'], from: DATES[0], to: DATES[4] },
    ]);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: DATES[0], through: asOf });
    expect(a).toMatchObject({ ended: 'done', brokers: 0, historyLeft: 0, calls: 4 });
  });

  it('collects no history in open mode', async () => {
    const client = fakeClient();
    const db = historySetup();
    writeArtharaSettings(db, { brokersMode: 'open' });
    await runArthara(depsOf(client, db));
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('history waits for what the sweeps still need, tonight\'s included', async () => {
    // Monday evening with Friday's as-of: tonight's sweep is still to come, so today counts as one more weekday.
    const need = sweepNeed('liquidDaily', 4, 2, weekdaysLeft(today, RESETS) + 1);
    expect(need).toBeGreaterThan(sweepNeed('liquidDaily', 4, 2, weekdaysLeft(today, RESETS)));

    const short = fakeClient({ remaining: 500 + need });
    const a = await runArthara(depsOf(short, historySetup()));
    expect(short.summaryCalls).toHaveLength(0);
    expect(a).toMatchObject({ ended: 'done', historyLeft: 2 });

    ax = openArtharaDb(':memory:');
    setStamp(ax, BROKER_NAMES_STAMP, today);
    const enough = fakeClient({ remaining: 500 + need + 1 });
    const b = await runArthara(depsOf(enough, historySetup()));
    expect(enough.summaryCalls).toHaveLength(1);
    expect(b).toMatchObject({ ended: 'done', historyLeft: 2 });
  });

  it('marks the floor and does not ask a stock at the floor for history', async () => {
    const client = fakeClient({ answer: (q) => ({ rows: [], meta: { asOf, cost: 1, nextCursor: null, from: DATES[8], to: q.to } }) });
    const a = await runArthara(depsOf(client, historySetup()));
    // Arthara's depth ends at DATES[8]: one call each, then both are at the floor.
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A'], ['C']]);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: DATES[8], atFloor: true });
    expect(a.historyLeft).toBe(0);

    const again = fakeClient();
    await runArthara(depsOf(again, historySetup()));
    expect(again.summaryCalls).toHaveLength(0);
  });

  it('sets the floor, and no skip, when Arthara refuses a history request, and goes on to the next stock', async () => {
    const client = fakeClient({
      answer: (q, n) => {
        if (q.codes[0] === 'A') throw new ArtharaError('invalid_params', 'from is before the plan', { status: 400 });
        return oneDay(q, n);
      },
    });
    const a = await runArthara(depsOf(client, historySetup()));
    expect(client.summaryCalls.map((c) => c.codes)).toEqual([['A'], ['C'], ['C']]);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: DATES[10], through: asOf, atFloor: true, skipUntil: null });
    expect(getCoverage(ax, 'brokers', 'C')).toMatchObject({ first: DATES[0] });
    expect(a).toMatchObject({ ended: 'done', historyLeft: 0 });
  });

  it('refreshes the broker names once in 30 days, and only when it collects', async () => {
    ax.exec('DELETE FROM stamps');
    const db = market(THIN, { brokersMode: 'daily' });
    const due = () => cover(ax, ['A', 'B', 'C', 'D'], prev);
    const at = (days: number) => () => new Date(NOW.getTime() + days * 864e5);

    const idle = fakeClient();
    cover(ax, ['A', 'B', 'C', 'D'], asOf);
    await runArthara(depsOf(idle, db));
    expect(idle.namesCalls).toBe(0);

    ax.exec('DELETE FROM coverage');
    due();
    const first = fakeClient();
    await runArthara(depsOf(first, db));
    expect(first.namesCalls).toBe(1);
    expect(ax.prepare('SELECT count(*) FROM brokers').pluck().get()).toBe(1);

    ax.exec('DELETE FROM coverage');
    due();
    const next = fakeClient();
    await runArthara(depsOf(next, db, { now: at(1) }));
    expect(next.namesCalls).toBe(0);
    expect(next.summaryCalls).toHaveLength(2);

    ax.exec('DELETE FROM coverage');
    due();
    const later = fakeClient();
    await runArthara(depsOf(later, db, { now: at(31) }));
    expect(later.namesCalls).toBe(1);

    ax.exec('DELETE FROM coverage; DELETE FROM stamps');
    due();
    const down = fakeClient({ names: () => Promise.reject(new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 })) });
    const a = await runArthara(depsOf(down, db));
    expect(down.namesCalls).toBe(1);
    expect(a).toMatchObject({ ended: 'done', brokers: 4 });
  });

  it('never throws', async () => {
    const client = fakeClient({ usage: () => Promise.reject(new Error('socket hang up')) });
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(a).toMatchObject({ ended: 'failed', message: 'socket hang up', asOf: null, calls: 0 });
  });

  it('ends stopped when the status answers a stop error', async () => {
    const client = fakeClient({ eod: () => Promise.reject(new ArtharaError('invalid_key', 'The API key is not valid', { status: 401, stop: true })) });
    const a = await runArthara(depsOf(client, market(THIN, { brokersMode: 'daily' })));
    expect(a).toMatchObject({ ended: 'stopped', message: 'The API key is not valid', asOf: null });
  });

  it('stores its attempt', async () => {
    expect(lastArtharaAttempt(ax)).toBeNull();
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const attempt = await runArthara(depsOf(fakeClient(), market(THIN, { brokersMode: 'daily' })));
    expect(lastArtharaAttempt(ax)).toEqual(attempt);
  });

  it('reports progress', async () => {
    const seen: ArtharaProgress[] = [];
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    await runArthara(depsOf(fakeClient(), market(THIN, { brokersMode: 'daily' }), { onProgress: (p) => seen.push(p) }));
    expect(seen[0]).toEqual({ calls: 0, done: 0, total: 4 });
    expect(seen.at(-1)).toEqual({ calls: 2, done: 4, total: 4 });
  });

  it('writes nothing to the market database', async () => {
    const db = historySetup();
    ax.exec('DELETE FROM coverage');
    cover(ax, ['A', 'B', 'C', 'D'], prev);
    const before = db.prepare('SELECT total_changes() AS n').get();
    const a = await runArthara(depsOf(fakeClient(), db));
    expect(a.calls).toBeGreaterThan(0);
    expect(db.prepare('SELECT total_changes() AS n').get()).toEqual(before);
  });
});

describe('runArthara with foreign flow', () => {
  const both = { brokersMode: 'daily', flowMode: 'daily' } as const;
  const notReady = () => new ArtharaError('data_not_ready', 'Not published yet', { status: 503 });
  /** The flow coverage and the broker coverage of every THIN stock through `through`. */
  const coverBoth = (through = prev): void => {
    cover(ax, ['A', 'B', 'C', 'D'], through);
    coverFlow(ax, ['A', 'B', 'C', 'D'], through);
  };

  it('sweeps flow before brokers', async () => {
    const client = fakeClient();
    coverBoth();
    const attempt = await runArthara(depsOf(client, market(THIN, both)));
    expect(client.callOrder).toEqual(['flow', 'flow', 'brokers', 'brokers']);
    expect(client.flowCalls.map((c) => c.codes)).toEqual([['A', 'B', 'C'], ['D']]);
    expect(client.flowCalls[0]).toMatchObject({ from: addDaysYmd(prev, 1), to: asOf });
    expect(getCoverage(ax, 'flow', 'D')).toMatchObject({ through: asOf });
    expect(attempt).toMatchObject({ ended: 'done', asOf, flow: 4, brokers: 4, calls: 4, message: 'brokers 4 stocks, flow 4 stocks, 4 calls' });
  });

  it('asks a stock without flow coverage from 2017-12-29 and takes first from the answer', async () => {
    const client = fakeClient({ flow: (q) => ({ rows: [], meta: { asOf, cost: 1, nextCursor: null, from: 20231117, to: q.to } }) });
    await runArthara(depsOf(client, market({ A: 4e8 }, { flowMode: 'daily' })));
    expect(client.flowCalls).toEqual([{ codes: ['A'], from: 20171229, to: asOf }]);
    expect(getCoverage(ax, 'flow', 'A')).toMatchObject({ first: 20231117, through: asOf });
  });

  it('sweeps flow alone when brokers is open', async () => {
    ax.exec('DELETE FROM stamps');   // the broker names are stale: a broker sweep would read them
    const client = fakeClient();
    coverFlow(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { flowMode: 'daily' })));
    expect(client.summaryCalls).toHaveLength(0);
    expect(client.namesCalls).toBe(0);
    expect(client.flowCalls).toHaveLength(2);
    expect(a).toMatchObject({ ended: 'done', asOf, flow: 4, brokers: 0, calls: 2, message: 'brokers 0 stocks, flow 4 stocks, 2 calls' });
  });

  it('uses each dataset\'s own as-of', async () => {
    const client = fakeClient({ asOf: today, flowAsOf: asOf });
    cover(ax, ['A', 'B', 'C', 'D'], asOf);
    coverFlow(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, both)));
    expect(client.flowCalls.map((c) => [c.from, c.to])).toEqual([[addDaysYmd(prev, 1), asOf], [addDaysYmd(prev, 1), asOf]]);
    expect(client.summaryCalls.map((c) => [c.from, c.to])).toEqual([[addDaysYmd(asOf, 1), today], [addDaysYmd(asOf, 1), today]]);
    expect(getCoverage(ax, 'flow', 'A')?.through).toBe(asOf);
    expect(getCoverage(ax, 'brokers', 'A')?.through).toBe(today);
    expect(a).toMatchObject({ ended: 'done', asOf, flow: 4, brokers: 4 });
  });

  it('a flow sweep that is not ready does not stop the broker sweep', async () => {
    const client = fakeClient({ flow: () => { throw notReady(); } });
    coverBoth();
    const a = await runArthara(depsOf(client, market(THIN, both)));
    expect(client.callOrder).toEqual(['flow', 'brokers', 'brokers']);
    expect(a).toMatchObject({ ended: 'done', flow: 0, brokers: 4, calls: 2, message: 'brokers 4 stocks, flow 0 stocks, 2 calls' });
    for (const code of ['A', 'D']) expect(getCoverage(ax, 'flow', code)?.through).toBe(prev);

    // Broker history still runs when brokers itself was ready.
    ax = openArtharaDb(':memory:');
    setStamp(ax, BROKER_NAMES_STAMP, today);
    const history = fakeClient({ flow: () => { throw notReady(); } });
    const db = historySetup();
    writeArtharaSettings(db, { flowMode: 'daily' });
    const b = await runArthara(depsOf(history, db));
    expect(history.flowCalls).toHaveLength(1);
    expect(history.summaryCalls).toHaveLength(4);
    expect(b).toMatchObject({ ended: 'done', flow: 0, historyLeft: 0 });
  });

  it('a broker sweep that is not ready keeps the flow it swept', async () => {
    const client = fakeClient({ answer: () => { throw notReady(); } });
    coverBoth();
    const a = await runArthara(depsOf(client, market(THIN, both)));
    expect(client.callOrder).toEqual(['flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'done', flow: 4, brokers: 0 });
  });

  it('the reserve covers both datasets together', async () => {
    const values = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`S${i + 1}`, 4e8 - i * 1e7]));
    const client = fakeClient({ remaining: 502 });
    cover(ax, Object.keys(values), prev);
    coverFlow(ax, Object.keys(values), prev);
    const a = await runArthara(depsOf(client, market(values, { ...both, reserve: 500 })));
    expect(client.callOrder).toEqual(['flow', 'flow']);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, flow: 6, brokers: 0, message: 'stopped at the reserve, 12 stocks still behind' });
  });

  it('the cap of a run covers both datasets together', async () => {
    // 1,803 stocks without coverage: 601 flow groups. One trades every session so the sessions are all there.
    const db = openDb(':memory:');
    const series: Record<string, Bar[]> = { AAAA: DATES.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1e6 })) };
    for (let i = 1; i < 1803; i++) series[`T${String(i).padStart(4, '0')}`] = [{ t: asOf, o: 1, h: 1, l: 1, c: 1, v: 1e5 }];
    seedTickers(db, series);
    writeArtharaSettings(db, both);
    const client = fakeClient({ remaining: 1e6 });
    const a = await runArthara(depsOf(client, db));
    expect(client.flowCalls).toHaveLength(600);
    expect(client.summaryCalls).toHaveLength(0);
    expect(a).toMatchObject({ ended: 'cap', calls: 600, flow: 1800, brokers: 0, message: 'stopped at 600 calls, 1806 stocks still behind' });
  });

  it('a refused flow group is asked one by one and only a never-accepted code is skipped, in the flow coverage', async () => {
    const refused = () => new ArtharaError('invalid_params', 'Unknown ticker', { status: 400 });
    const client = fakeClient({
      flow: (q) => {
        if (q.codes.length > 1 || q.codes[0] === 'B' || q.codes[0] === 'D') throw refused();
        return { rows: [], meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } };
      },
    });
    coverFlow(ax, ['D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { flowMode: 'daily' })));
    expect(client.flowCalls.map((c) => c.codes)).toEqual([['D'], ['A', 'B', 'C'], ['A'], ['B'], ['C']]);
    expect(getCoverage(ax, 'flow', 'B')).toMatchObject({ through: null, skipUntil: addDaysYmd(today, 30) });
    expect(getCoverage(ax, 'brokers', 'B')).toBeNull();
    expect(getCoverage(ax, 'flow', 'D')).toMatchObject({ through: prev, skipUntil: null });   // accepted before: a failed call
    expect(getCoverage(ax, 'flow', 'A')?.through).toBe(asOf);
    expect(getCoverage(ax, 'flow', 'C')?.through).toBe(asOf);
    expect(a).toMatchObject({ ended: 'done', flow: 2, calls: 2 });
  });

  it('counts a refusal of a later flow page as a failed call and keeps what the earlier pages stored', async () => {
    const client = fakeClient({
      flow: (q) => {
        if (q.cursor !== undefined) throw new ArtharaError('invalid_params', 'Bad cursor', { status: 400 });
        return { rows: q.codes.map((code) => ({ code, date: prev, buyVal: 10, sellVal: 5 })), meta: { asOf, cost: 1, nextCursor: 'next', from: q.from, to: q.to } };
      },
    });
    coverFlow(ax, ['A', 'B', 'C'], DATES[27]);
    const a = await runArthara(depsOf(client, market({ A: 4e8, B: 3e8, C: 2e8 }, { flowMode: 'daily' })));
    expect(client.flowCalls).toHaveLength(2);
    expect(a).toMatchObject({ ended: 'done', flow: 0 });
    for (const code of ['A', 'B', 'C']) expect(getCoverage(ax, 'flow', code)).toMatchObject({ through: prev, skipUntil: null });
  });

  it('five failed calls in a row across both datasets end the run', async () => {
    const failing = () => new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
    const client = fakeClient({ batchMax: 1, flow: () => { throw failing(); }, answer: () => { throw failing(); } });
    coverBoth();
    const a = await runArthara(depsOf(client, market(THIN, both)));
    expect(client.callOrder).toEqual(['flow', 'flow', 'flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'failed', message: 'Arthara answered 500' });
  });

  it('history waits for the need of both sweeps', async () => {
    const left = weekdaysLeft(today, RESETS) + 1;   // tonight's sweep is still to come
    const need = sweepNeed('liquidDaily', 4, 2, left) + sweepNeed('weekly', 4, 2, left);
    expect(need).toBeGreaterThan(sweepNeed('liquidDaily', 4, 2, left));
    const setup = (): Db => {
      const db = historySetup();
      writeArtharaSettings(db, { flowMode: 'weekly' });
      coverFlow(ax, ['A', 'B', 'C', 'D'], asOf);
      return db;
    };

    const short = fakeClient({ remaining: 500 + need });
    const a = await runArthara(depsOf(short, setup()));
    expect(short.callOrder).toHaveLength(0);
    expect(a).toMatchObject({ ended: 'done', historyLeft: 2 });

    ax = openArtharaDb(':memory:');
    setStamp(ax, BROKER_NAMES_STAMP, today);
    const enough = fakeClient({ remaining: 500 + need + 1 });
    await runArthara(depsOf(enough, setup()));
    expect(enough.callOrder).toEqual(['brokers']);
  });

  it('ends a dataset that is no longer wanted and goes on with the other', async () => {
    const client = fakeClient({ batchMax: 1 });
    coverBoth();
    const asked: string[] = [];
    const wanted = (dataset: 'brokers' | 'flow'): boolean => {
      asked.push(dataset);
      return dataset === 'brokers' || client.flowCalls.length < 1;
    };
    const a = await runArthara(depsOf(client, market(THIN, both), { wanted }));
    expect(client.callOrder).toEqual(['flow', 'brokers', 'brokers', 'brokers', 'brokers']);
    expect(asked.lastIndexOf('flow')).toBeLessThan(asked.indexOf('brokers'));   // once ended, flow is not asked again
    expect(a).toMatchObject({ ended: 'done', flow: 1, brokers: 4, message: 'brokers 4 stocks, flow 1 stocks, 5 calls' });
  });

  it('ends stopped when no swept dataset is wanted', async () => {
    const client = fakeClient({ batchMax: 1 });
    coverBoth();
    const a = await runArthara(depsOf(client, market(THIN, both), { wanted: () => client.callOrder.length < 1 }));
    expect(client.callOrder).toEqual(['flow']);
    expect(a).toMatchObject({ ended: 'stopped', calls: 1, flow: 1, brokers: 0, message: UNWANTED_MESSAGE });
  });

  it('ends stopped when the key is removed during the broker part, after the flow part finished', async () => {
    const client = fakeClient({ batchMax: 1 });
    coverBoth();
    const a = await runArthara(depsOf(client, market(THIN, both), { wanted: () => client.summaryCalls.length < 1 }));
    expect(client.callOrder).toEqual(['flow', 'flow', 'flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'stopped', flow: 4, brokers: 1, message: UNWANTED_MESSAGE });
  });

  it('ends done when only brokers leaves the sweeps during the broker part', async () => {
    const client = fakeClient({ batchMax: 1 });
    coverBoth();
    const wanted = (dataset: 'brokers' | 'flow'): boolean => dataset === 'flow' || client.summaryCalls.length < 1;
    const a = await runArthara(depsOf(client, market(THIN, both), { wanted }));
    expect(client.callOrder).toEqual(['flow', 'flow', 'flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'done', flow: 4, brokers: 1 });
  });

  it('ends stopped when the key is removed before a history call, after both sweeps finished', async () => {
    const client = fakeClient();
    const db = historySetup();
    writeArtharaSettings(db, { flowMode: 'daily' });
    coverFlow(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, db, { wanted: () => client.summaryCalls.length < 1 }));
    expect(client.callOrder).toEqual(['flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'stopped', flow: 4, message: UNWANTED_MESSAGE });
  });

  it('history asks whether brokers is wanted, and ends quietly while flow still is', async () => {
    const client = fakeClient();
    const db = historySetup();
    writeArtharaSettings(db, { flowMode: 'daily' });
    coverFlow(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, db, { wanted: (dataset) => dataset === 'flow' || client.summaryCalls.length < 1 }));
    expect(client.callOrder).toEqual(['flow', 'flow', 'brokers']);
    expect(a).toMatchObject({ ended: 'done', flow: 4 });
  });

  it('is idle when the swept dataset has no as-of, and asks nothing', async () => {
    const client = fakeClient({ flowAsOf: null });
    coverFlow(ax, ['A', 'B', 'C', 'D'], prev);
    const a = await runArthara(depsOf(client, market(THIN, { flowMode: 'daily' })));
    expect(client.callOrder).toHaveLength(0);
    expect(a).toMatchObject({ ended: 'idle', asOf: null, message: 'nothing to collect' });
  });

  it('reports the progress of both datasets', async () => {
    const seen: ArtharaProgress[] = [];
    coverBoth();
    await runArthara(depsOf(fakeClient(), market(THIN, both), { onProgress: (p) => seen.push(p) }));
    expect(seen[0]).toEqual({ calls: 0, done: 0, total: 8 });
    expect(seen.at(-1)).toEqual({ calls: 4, done: 8, total: 8 });
  });

  it('writes nothing to the market database when it sweeps flow', async () => {
    const client = fakeClient({
      flow: (q) => ({ rows: q.codes.map((code) => ({ code, date: q.to, buyVal: 100, sellVal: 50 })), meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } }),
    });
    const db = market(THIN, { flowMode: 'daily' });
    const before = db.prepare('SELECT total_changes() AS n').get();
    const a = await runArthara(depsOf(client, db));
    expect(client.flowCalls.length).toBeGreaterThan(0);
    expect(a).toMatchObject({ ended: 'done', flow: 4 });
    expect(flowExactRange(ax, 'A', 0)).toEqual([{ date: asOf, buyVal: 100, sellVal: 50 }]);
    expect(db.prepare('SELECT total_changes() AS n').get()).toEqual(before);
  });
});

describe('runArthara through the add-on client', () => {
  /** The open mode (the default) collects nothing in a run: the run sweeps only in a sweep mode. */
  const SWEEP: Partial<ArtharaSettings> = { brokersMode: 'daily', flowMode: 'daily' };
  /** An Arthara that answers a broker-summary row on each desk, and a flow row, for every code asked, dated the last day asked. */
  function arthara() {
    const a = fakeArthara();
    a.on('/v1/foreign-flow/market', { body: { data: [], meta: { as_of: '2026-11-13', cost: 1, next_cursor: null } } });
    a.on('/v1/status/eod', { body: fixture('status-eod') });
    a.on('/v1/usage', { body: fixture('usage') });
    const meta = (u: URL) => ({ as_of: '2026-11-13', cost: 1, next_cursor: null, from: u.searchParams.get('from'), to: u.searchParams.get('to') });
    const codes = (u: URL): string[] => (u.searchParams.get('ticker') ?? '').split(',');
    a.on('/v1/broker-summary', (u) => ({
      body: {
        data: codes(u).flatMap((ticker) => ['local', 'foreign'].map((residency) => ({
          ticker, broker_code: 'YP', date: u.searchParams.get('to'), buy_volume: 100, buy_value: 10000, sell_volume: 50, sell_value: 5000, residency,
        }))),
        meta: meta(u),
      },
    }));
    a.on('/v1/foreign-flow', (u) => ({
      body: {
        data: codes(u).map((ticker) => ({ ticker, date: u.searchParams.get('to'), foreign_buy_value: 700, foreign_sell_value: 300 })),
        meta: meta(u),
      },
    }));
    return a;
  }
  /** The same fake Arthara as a relay: it hands the path and query on and returns the status and the JSON body. */
  const relayOver = (a: ReturnType<typeof fakeArthara>): RelayClient => ({
    link: () => Promise.reject(new Error('unused')),
    status: () => Promise.reject(new Error('unused')),
    async get(path, query) {
      const res = await a.fetch(`https://data.arthara.id${path}?${new URLSearchParams(query)}`);
      return { status: res.status, body: await res.json() };
    },
  });
  const rowsOf = (db: Db) => ({
    brokers: db.prepare('SELECT * FROM broker_rows ORDER BY code, date, broker, desk').all(),
    flow: db.prepare('SELECT * FROM flow_exact ORDER BY code, date').all(),
    coverage: db.prepare('SELECT * FROM coverage ORDER BY dataset, code').all(),
    metrics: db.prepare('SELECT * FROM broker_metrics ORDER BY code').all(),
  });

  it('run with the add-on client writes the same arthara.sqlite rows', async () => {
    const values = { A: 5e9, B: 2e9, C: 5e8 };
    const own = arthara();
    const ownAx = openArtharaDb(':memory:');
    setStamp(ownAx, BROKER_NAMES_STAMP, today);
    const client = createArtharaClient({ key: 'ak_live_x', userAgent: 'x', fetch: own.fetch, sleep: own.sleep, now: own.now });
    const a1 = await runArthara({ client, ax: ownAx, db: market(values, SWEEP), now: () => NOW, log: silent, wanted: () => true });

    const addon = arthara();
    const addonClient = createArtharaAddonClient({ relay: relayOver(addon), now: () => NOW });
    const a2 = await runArthara({ client: addonClient, ax, db: market(values, SWEEP), now: () => NOW, log: silent, wanted: () => true });

    expect(a1).toMatchObject({ ended: 'done', asOf });
    expect(a2).toMatchObject({ ended: 'done', asOf, brokers: a1.brokers, flow: a1.flow });
    expect(rowsOf(ownAx).brokers.length).toBeGreaterThan(0);
    expect(rowsOf(ownAx).flow.length).toBeGreaterThan(0);
    expect(rowsOf(ax)).toEqual(rowsOf(ownAx));
    // The add-on never asks for what the relay refuses.
    for (const r of addon.requests) expect(r.url.pathname).toMatch(/^\/v1\/(broker-summary|foreign-flow(\/market)?|brokers|tickers)$/);
    expect(addon.requests.some((r) => /status|usage|fundamentals|sectors/.test(r.url.pathname))).toBe(false);
    expect(addon.requests.every((r) => r.headers.Authorization === undefined)).toBe(true);
  });

  it('the daily cap stops the run: ended stopped, the message names the cap, and what came before is kept', async () => {
    const a = arthara();
    const addonClient = createArtharaAddonClient({ relay: relayOver(a), now: () => NOW, dailyCap: 3 });
    const attempt = await runArthara({ client: addonClient, ax, db: market({ A: 5e9, B: 2e9, C: 5e8 }, SWEEP), now: () => NOW, log: silent, wanted: () => true });
    expect(attempt.ended).toBe('stopped');
    expect(attempt.message).toContain('daily cap');
    expect(attempt.calls).toBe(3);
    expect(lastArtharaAttempt(ax)).toMatchObject({ ended: 'stopped' });
  });
});
