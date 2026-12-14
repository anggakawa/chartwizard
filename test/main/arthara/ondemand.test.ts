import { beforeEach, describe, expect, it } from 'vitest';
import { ArtharaError } from '../../../src/main/arthara/client';
import { BROKER_NAMES_STAMP } from '../../../src/main/arthara/collect';
import { createArtharaOnDemand } from '../../../src/main/arthara/ondemand';
import { writeArtharaSettings } from '../../../src/main/arthara/settings';
import { getCoverage, listBrokerMetrics, openArtharaDb, setSkip, setStamp, storeBrokerPage, storeFlowPage } from '../../../src/main/db/arthara';
import { openDb, type Db } from '../../../src/main/db/open';
import type { Log } from '../../../src/main/log';
import { addDaysYmd } from '../../../src/main/sync/dates';
import { INDEX_CODE } from '../../../src/shared/data-types';
import type { ArtharaMode } from '../../../src/shared/arthara';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { NOW, asOf, fakeClient, today, type Answer, type Fake } from '../../helpers/fake-arthara-client';

/** 70 weekdays ending Mon 2026-11-16: the market holds one session past Arthara's as-of (Fri 13 Nov). */
const LONG: number[] = [];
for (let d = new Date(Date.UTC(2026, 10, 16)); LONG.length < 70; d = new Date(d.getTime() - 864e5)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) LONG.unshift(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
}
const NEWEST = LONG[69];
/** The sessions Arthara has published. */
const SESS = LONG.filter((s) => s <= asOf);
const sixtieth = SESS[SESS.length - 60];
const twentieth = SESS[SESS.length - 20];
const MIN = 60_000;

const silent: Log = { info() {}, warn() {}, error() {} };

let ax: Db;
beforeEach(() => {
  ax = openArtharaDb(':memory:');
  setStamp(ax, BROKER_NAMES_STAMP, today); // names are fresh unless a test says otherwise
});

/** A market database holding every session of LONG. */
function market(mode: ArtharaMode = 'open', flowMode: ArtharaMode = 'open'): Db {
  const db = openDb(':memory:');
  const flat: Bar[] = LONG.map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1e6 }));
  seedTickers(db, { BBCA: flat, BBRI: flat, BMRI: flat });
  writeArtharaSettings(db, { brokersMode: mode, flowMode });
  return db;
}

/** The on-demand under test, a clock a test moves with `at(minutes)`, and its client. */
function setup(o: { client?: Fake | null; mode?: ArtharaMode; flowMode?: ArtharaMode } = {}) {
  const client = o.client === undefined ? fakeClient() : o.client;
  let t = NOW.getTime();
  const onDemand = createArtharaOnDemand({ db: market(o.mode, o.flowMode), ax, client: () => client, now: () => new Date(t), log: silent });
  const at = (minutes: number): void => {
    t = NOW.getTime() + minutes * MIN;
  };
  return { onDemand, client: client as Fake, at, setMs: (ms: number) => { t = NOW.getTime() + ms; } };
}

/** Coverage of `codes` from `first` through `through`, without rows. */
const cover = (codes: string[], through: number, first = sixtieth, atFloor = false): void =>
  storeBrokerPage(ax, [], codes.map((code) => ({ code, first, through })), atFloor);

describe('createArtharaOnDemand', () => {
  it('is off without a client, in mode off, and for a US code, the index and a crypto pair', async () => {
    const none = setup({ client: null });
    expect(await none.onDemand.ensureBrokers('BBCA')).toEqual({ state: 'off' });

    const off = setup({ mode: 'off' });
    expect(await off.onDemand.ensureBrokers('BBCA')).toEqual({ state: 'off' });
    expect(off.client.eodCalls).toBe(0);

    const open = setup();
    for (const code of ['AAPL.US', INDEX_CODE, 'BTC-USD.CC']) expect(await open.onDemand.ensureBrokers(code)).toEqual({ state: 'off' });
    expect(open.client.eodCalls).toBe(0);
    expect(open.client.summaryCalls).toHaveLength(0);
  });

  it('is fresh when the stock is covered through the as-of', async () => {
    cover(['BBCA'], asOf);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    expect(client.eodCalls).toBe(1);
    expect(client.summaryCalls).toHaveLength(0);
    expect(client.namesCalls).toBe(0);
  });

  it('is fresh, with no further call, when Arthara has no brokers as-of', async () => {
    const { onDemand, client } = setup({ client: fakeClient({ asOf: null }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    expect(client.eodCalls).toBe(1);
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('asks the as-of at most once in ten minutes', async () => {
    cover(['BBCA', 'BBRI', 'BMRI'], asOf);
    const { onDemand, client, at } = setup();
    await onDemand.ensureBrokers('BBCA');
    at(5);
    await onDemand.ensureBrokers('BBRI');
    expect(client.eodCalls).toBe(1);
    at(11);
    await onDemand.ensureBrokers('BMRI');
    expect(client.eodCalls).toBe(2);
  });

  it('fetches 60 sessions for a stock without coverage', async () => {
    ax.exec('DELETE FROM stamps');
    const { onDemand, client } = setup();
    const result = await onDemand.ensureBrokers('BBCA');
    // The market holds a session past the as-of; the 60 are counted back from the as-of.
    expect(NEWEST).toBeGreaterThan(asOf);
    expect(client.summaryCalls).toHaveLength(1);
    expect(client.summaryCalls[0]).toMatchObject({ codes: ['BBCA'], from: sixtieth, to: asOf });
    expect(result).toEqual({ state: 'updated' });
    expect(listBrokerMetrics(ax).has('BBCA')).toBe(true);
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: sixtieth, through: asOf });
    expect(client.namesCalls).toBe(1); // the names are read before the first broker-summary call, in open mode too
  });

  it('fetches forward from through, then back to 60 sessions', async () => {
    const through = SESS[SESS.length - 2];
    cover(['BBCA'], through, twentieth);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toEqual([
      { codes: ['BBCA'], from: addDaysYmd(through, 1), to: asOf },
      { codes: ['BBCA'], from: sixtieth, to: addDaysYmd(twentieth, -1) },
    ]);
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: sixtieth, through: asOf });
  });

  it('only goes back for a stock covered through the as-of whose first is late', async () => {
    cover(['BBCA'], asOf, twentieth);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toEqual([{ codes: ['BBCA'], from: sixtieth, to: addDaysYmd(twentieth, -1) }]);
  });

  it('does not go back for a stock at the floor', async () => {
    cover(['BBCA'], asOf, twentieth, true);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('shares one attempt between two callers', async () => {
    const { onDemand, client } = setup();
    const [a, b] = await Promise.all([onDemand.ensureBrokers('BBCA'), onDemand.ensureBrokers('BBCA')]);
    expect(client.summaryCalls).toHaveLength(1);
    expect(a).toEqual({ state: 'updated' });
    expect(b).toEqual(a);
  });

  it('leaves a checked stock alone for an hour', async () => {
    let brokersAsOf = asOf;
    cover(['BBCA'], asOf);
    const { onDemand, client, at } = setup({ client: fakeClient({ asOf: () => brokersAsOf }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    brokersAsOf = NEWEST;
    at(59);
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    expect(client.eodCalls).toBe(1);
    expect(client.summaryCalls).toHaveLength(0);
    at(61);
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toEqual([{ codes: ['BBCA'], from: addDaysYmd(asOf, 1), to: NEWEST }]);
  });

  const stopped: Answer = () => {
    throw new ArtharaError('quota_exhausted', 'The Market budget is used up', { status: 429, stop: true });
  };

  it('returns a notice and tries again after two minutes on a stop error', async () => {
    const { onDemand, client, setMs } = setup({ client: fakeClient({ answer: stopped }) });
    const result = await onDemand.ensureBrokers('BBCA');
    expect(result).toEqual({ state: 'notice', text: expect.stringContaining('Could not refresh BBCA') });
    expect((result as { text: string }).text).toContain('The Market budget is used up');

    setMs(119_000);
    expect(await onDemand.ensureBrokers('BBCA')).toEqual(result); // the notice is repeated, with no call
    expect(client.summaryCalls).toHaveLength(1);

    setMs(121_000);
    await onDemand.ensureBrokers('BBCA');
    expect(client.summaryCalls).toHaveLength(2);
  });

  it('leaves a stock after another failure for an hour', async () => {
    const failing: Answer = () => {
      throw new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
    };
    const { onDemand, client, at } = setup({ client: fakeClient({ answer: failing }) });
    expect(await onDemand.ensureBrokers('BBCA')).toMatchObject({ state: 'notice' });
    at(5);
    expect(await onDemand.ensureBrokers('BBCA')).toMatchObject({ state: 'notice' });
    expect(client.summaryCalls).toHaveLength(1);
  });

  it('never throws', async () => {
    const eod = () => Promise.reject(new Error('socket hang up')) as Promise<never>;
    const { onDemand } = setup({ client: fakeClient({ eod }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'notice', text: 'Could not refresh BBCA: socket hang up' });
  });

  it('answers a notice, with no call, for a stock Arthara refused', async () => {
    setSkip(ax, 'brokers', 'BBCA', addDaysYmd(today, 10));
    const { onDemand, client } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'notice', text: expect.stringContaining('no data') });
    expect(client.eodCalls).toBe(0);
    expect(client.summaryCalls).toHaveLength(0);
  });

  it('skips a stock for 30 days when Arthara refuses it', async () => {
    const refused: Answer = () => {
      throw new ArtharaError('invalid_params', 'Unknown ticker', { status: 400 });
    };
    const { onDemand, client } = setup({ client: fakeClient({ answer: refused }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'notice', text: expect.stringContaining('no data') });
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ through: null, skipUntil: addDaysYmd(today, 30) });
    expect(await onDemand.ensureBrokers('BBCA')).toMatchObject({ state: 'notice' });
    expect(client.summaryCalls).toHaveLength(1);
  });

  it('computes the metrics from what a fetch stored before it failed', async () => {
    const through = SESS[SESS.length - 3];
    cover(['BBCA'], through);
    const failsLater: Answer = (q) => {
      if (q.cursor !== undefined) throw new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
      const day = SESS[SESS.length - 2];
      return { rows: [{ code: 'BBCA', date: day, broker: 'YP', desk: 0, buyVol: 1, buyVal: 100, sellVol: 0, sellVal: 0 }], meta: { asOf, cost: 1, nextCursor: 'next', from: q.from, to: q.to } };
    };
    const { onDemand } = setup({ client: fakeClient({ answer: failsLater }) });
    expect(await onDemand.ensureBrokers('BBCA')).toMatchObject({ state: 'notice' });
    expect(getCoverage(ax, 'brokers', 'BBCA')?.through).toBe(SESS[SESS.length - 2]);
    expect(listBrokerMetrics(ax).get('BBCA')?.date).toBe(SESS[SESS.length - 2]);
  });

  const refusedForward: Answer = (q) => {
    if (q.to === asOf) throw new ArtharaError('invalid_params', 'Bad cursor', { status: 400 });
    return { rows: [], meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } };
  };

  it('does not skip a stock Arthara accepted before when it refuses the forward request', async () => {
    cover(['BBCA'], SESS[SESS.length - 2]);
    const { onDemand } = setup({ client: fakeClient({ answer: refusedForward }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'notice', text: 'Could not refresh BBCA: Bad cursor' });
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ through: SESS[SESS.length - 2], skipUntil: null });
  });

  it('sets the floor, and answers by the forward part, when Arthara refuses the backward request', async () => {
    const refusedBack: Answer = (q) => {
      if (q.to !== asOf) throw new ArtharaError('invalid_params', 'from is before the plan', { status: 400 });
      return { rows: [], meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to } };
    };
    const through = SESS[SESS.length - 2];
    cover(['BBCA'], through, twentieth);
    const { onDemand, client } = setup({ client: fakeClient({ answer: refusedBack }) });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toHaveLength(2);
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: twentieth, through: asOf, atFloor: true, skipUntil: null });

    ax.exec('DELETE FROM coverage');
    cover(['BBCA'], asOf, twentieth);
    const fresh = setup({ client: fakeClient({ answer: refusedBack }) });
    expect(await fresh.onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ atFloor: true, skipUntil: null });
  });
});

/** Flow coverage of `codes` from `first` through `through`, without rows. */
const coverFlow = (codes: string[], through: number, first = sixtieth): void =>
  storeFlowPage(ax, [], codes.map((code) => ({ code, first, through })));

describe('ensureFlow', () => {
  it('is off without a client, in flow mode off, and for a US code or the index', async () => {
    const none = setup({ client: null });
    expect(await none.onDemand.ensureFlow('BBCA')).toEqual({ state: 'off' });

    const off = setup({ mode: 'daily', flowMode: 'off' });
    expect(await off.onDemand.ensureFlow('BBCA')).toEqual({ state: 'off' });
    expect(off.client.eodCalls).toBe(0);

    const open = setup();
    for (const code of ['AAPL.US', INDEX_CODE]) expect(await open.onDemand.ensureFlow(code)).toEqual({ state: 'off' });
    expect(open.client.eodCalls).toBe(0);
    expect(open.client.flowCalls).toHaveLength(0);
  });

  it('fetches a stock\'s whole depth the first time, in one call', async () => {
    const { onDemand, client } = setup();
    const result = await onDemand.ensureFlow('BBCA');
    expect(client.flowCalls).toEqual([expect.objectContaining({ codes: ['BBCA'], from: 20171229, to: asOf })]);
    expect(result).toEqual({ state: 'updated' });
    expect(getCoverage(ax, 'flow', 'BBCA')).toMatchObject({ first: 20171229, through: asOf });
    expect(client.summaryCalls).toHaveLength(0);
    expect(client.namesCalls).toBe(0);
  });

  it('fetches forward from through afterwards', async () => {
    const through = SESS[SESS.length - 2];
    coverFlow(['BBCA'], through);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'updated' });
    expect(client.flowCalls).toEqual([{ codes: ['BBCA'], from: addDaysYmd(through, 1), to: asOf }]);
    expect(getCoverage(ax, 'flow', 'BBCA')).toMatchObject({ first: sixtieth, through: asOf });
  });

  it('is fresh when flow is covered through the flow as-of', async () => {
    coverFlow(['BBCA'], asOf);
    const { onDemand, client } = setup();
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'fresh' });
    expect(client.eodCalls).toBe(1);
    expect(client.flowCalls).toHaveLength(0);
  });

  it('is fresh, with no further call, when Arthara has no flow as-of', async () => {
    const { onDemand, client } = setup({ client: fakeClient({ flowAsOf: null }) });
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'fresh' });
    expect(client.flowCalls).toHaveLength(0);
  });

  it('uses the flow as-of, not the brokers one', async () => {
    coverFlow(['BBCA'], 20261113);
    const { onDemand, client } = setup({ client: fakeClient({ asOf: 20261116, flowAsOf: 20261113 }) });
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'fresh' });
    expect(client.flowCalls).toHaveLength(0);
  });

  it('shares one as-of ask between a broker and a flow check', async () => {
    cover(['BBCA'], asOf);
    coverFlow(['BBCA'], asOf);
    const { onDemand, client, at } = setup();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'fresh' });
    at(5);
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'fresh' });
    expect(client.eodCalls).toBe(1);
  });

  it('a flow check and a broker check of one stock do not share an attempt or a due time', async () => {
    const { onDemand, client } = setup();
    const [brokers, flow] = await Promise.all([onDemand.ensureBrokers('BBCA'), onDemand.ensureFlow('BBCA')]);
    expect(brokers).toEqual({ state: 'updated' });
    expect(flow).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toHaveLength(1);
    expect(client.flowCalls).toHaveLength(1);

    // A stock whose flow was just checked still has its broker summary checked.
    coverFlow(['BBRI'], asOf);
    expect(await onDemand.ensureFlow('BBRI')).toEqual({ state: 'fresh' });
    expect(await onDemand.ensureBrokers('BBRI')).toEqual({ state: 'updated' });
    expect(client.summaryCalls).toHaveLength(2);
  });

  it('a flow failure\'s notice is not a broker check\'s', async () => {
    const failing = (): never => {
      throw new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });
    };
    const { onDemand, client, at } = setup({ client: fakeClient({ flow: failing }) });
    const notice = await onDemand.ensureFlow('BBCA');
    expect(notice).toEqual({ state: 'notice', text: 'Could not refresh BBCA: Arthara answered 500' });
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });
    at(5);
    expect(await onDemand.ensureFlow('BBCA')).toEqual(notice); // repeated, with no call
    expect(client.flowCalls).toHaveLength(1);
  });

  it('skips a stock Arthara never accepted, in the flow coverage only', async () => {
    const refused = (): never => {
      throw new ArtharaError('invalid_params', 'Unknown ticker', { status: 400 });
    };
    const { onDemand, client } = setup({ client: fakeClient({ flow: refused }) });
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'notice', text: 'Arthara has no data for BBCA' });
    expect(getCoverage(ax, 'flow', 'BBCA')).toMatchObject({ through: null, skipUntil: addDaysYmd(today, 30) });
    expect(getCoverage(ax, 'brokers', 'BBCA')).toBeNull();
    expect(await onDemand.ensureBrokers('BBCA')).toEqual({ state: 'updated' });

    // A stock already skipped answers the notice with no call at all.
    setSkip(ax, 'flow', 'BBRI', addDaysYmd(today, 10));
    const skipped = setup();
    expect(await skipped.onDemand.ensureFlow('BBRI')).toEqual({ state: 'notice', text: 'Arthara has no data for BBRI' });
    expect(skipped.client.eodCalls).toBe(0);
    expect(skipped.client.flowCalls).toHaveLength(0);
    expect(client.flowCalls).toHaveLength(1);
  });

  it('does not skip a stock with flow coverage that Arthara refuses', async () => {
    const refused = (): never => {
      throw new ArtharaError('invalid_params', 'Bad cursor', { status: 400 });
    };
    coverFlow(['BBCA'], SESS[SESS.length - 2]);
    const { onDemand } = setup({ client: fakeClient({ flow: refused }) });
    expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'notice', text: 'Could not refresh BBCA: Bad cursor' });
    expect(getCoverage(ax, 'flow', 'BBCA')).toMatchObject({ skipUntil: null });
  });

  it('makes no call with the key removed, whatever the mode', async () => {
    for (const flowMode of ['open', 'weekly', 'liquidDaily', 'daily'] as const) {
      const { onDemand } = setup({ client: null, flowMode });
      expect(await onDemand.ensureFlow('BBCA')).toEqual({ state: 'off' });
    }
  });
});
