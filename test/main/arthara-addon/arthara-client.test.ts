import { describe, expect, it } from 'vitest';
import { ArtharaError, createArtharaClient } from '../../../src/main/arthara/client';
import { createArtharaAddonClient } from '../../../src/main/arthara-addon/arthara-client';
import { RelayError, type RelayClient } from '../../../src/main/arthara-addon/relay-client';
import { fakeArthara, fixture } from '../../helpers/fake-arthara';

/** 20:00 WIB on Mon 16 Nov 2026. */
const NOW = new Date('2026-11-16T13:00:00Z');

type Call = { path: string; query: Record<string, string> };

/** A relay that answers `answer` for each GET and records the calls; `link` and `status` are never used by the client. */
function fakeRelay(answer: (c: Call, n: number) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  let inFlight = 0;
  let peak = 0;
  const relay: RelayClient = {
    link: () => Promise.reject(new Error('link is not for the data client')),
    status: () => Promise.reject(new Error('status is not for the data client')),
    async get(path, query) {
      const c = { path, query };
      calls.push(c);
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        await Promise.resolve();
        return await answer(c, calls.length);
      } finally {
        inFlight--;
      }
    },
  };
  return { relay, calls, peak: () => peak };
}

const meta = { as_of: '2026-11-13', cost: 1, next_cursor: null, from: '2026-11-13', to: '2026-11-13' };
const ok = (data: unknown) => ({ status: 200, body: { data, meta } });
const q = { codes: ['BBCA'], from: 20261113, to: 20261113 };

describe('the add-on Arthara client', () => {
  it('parses the same bodies as the own-key client, broker rows and flow rows included', async () => {
    const a = fakeArthara();
    a.on('/v1/broker-summary', { body: fixture('broker-summary-split-2026-11-13') });
    a.on('/v1/foreign-flow', { body: fixture('foreign-flow-example') });
    const own = createArtharaClient({ key: 'ak_live_SECRET', userAgent: 'x', fetch: a.fetch, sleep: a.sleep, now: a.now });
    const { relay } = fakeRelay(async (c) => {
      const res = await a.fetch(`https://data.arthara.id${c.path}?${new URLSearchParams(c.query)}`);
      return { status: res.status, body: await res.json() };
    });
    const addon = createArtharaAddonClient({ relay, now: () => NOW });
    const askBrokers = { codes: ['BBCA', 'MAPI', 'WIFI'], from: 20261113, to: 20261113 };
    const brokers = await addon.brokerSummary(askBrokers);
    expect(brokers.rows.length).toBeGreaterThan(0);
    expect(brokers).toEqual(await own.brokerSummary(askBrokers));
    const flow = await addon.foreignFlow(askBrokers);
    expect(flow).toEqual(await own.foreignFlow(askBrokers));
  });

  it('asks broker summary split by desk and passes the cursor on', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    await c.brokerSummary({ ...q, cursor: 'AasO3W' });
    expect(calls[0].path).toBe('/v1/broker-summary');
    expect(calls[0].query).toEqual({ ticker: 'BBCA', from: '2026-11-13', to: '2026-11-13', residency: 'split', limit: '5000', cursor: 'AasO3W' });
  });

  it('reads the broker names and the tickers over the relay', async () => {
    const { relay, calls } = fakeRelay((c) =>
      c.path === '/v1/brokers' ? ok([{ broker_code: 'AF', name: 'Harita', short_name: 'Harita', active: true }]) : ok([{ ticker: 'BBCA', status: 'active' }]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    expect(await c.brokerNames()).toEqual([{ code: 'AF', name: 'Harita', shortName: 'Harita', active: true }]);
    expect((await c.tickers({})).rows.map((r) => r.code)).toEqual(['BBCA']);
    expect(calls.map((x) => x.path)).toEqual(['/v1/brokers', '/v1/tickers']);
  });

  it('never calls /v1/status, /v1/usage or fundamentals', async () => {
    const { relay, calls } = fakeRelay((c) => (c.path === '/v1/foreign-flow/market' ? ok([]) : ok([])));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    const account = await c.usage();
    expect(account.market.remaining).toBe(Number.MAX_SAFE_INTEGER);
    expect(c.unmetered).toBe(true);
    await c.eodStatus();
    await expect(c.fundamentals({ codes: ['BBCA'], fields: ['x'] })).rejects.toMatchObject({ code: 'plan_upgrade_required', stop: true });
    await expect(c.sectorNames()).rejects.toBeInstanceOf(ArtharaError);
    await expect(c.sectorNames()).rejects.toMatchObject({ code: 'plan_upgrade_required', stop: true });
    expect(calls.map((x) => x.path)).toEqual(['/v1/foreign-flow/market']);
    for (const x of calls) expect(x.path).not.toMatch(/status|usage|fundamentals|sectors/);
  });

  it('reads the EOD status from the as-of of one foreign-flow market call over the last 7 days', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    expect(await c.eodStatus()).toEqual({ today: 20261116, tradingDay: true, session: 20261116, asOf: { brokers: 20261113, flow: 20261113 } });
    expect(calls).toEqual([{ path: '/v1/foreign-flow/market', query: { from: '2026-11-09', to: '2026-11-16' } }]);
  });

  it('is not a trading day on a Saturday, and has no as-of when the answer names none', async () => {
    const { relay } = fakeRelay(() => ({ status: 200, body: { data: [], meta: { ...meta, as_of: null } } }));
    const c = createArtharaAddonClient({ relay, now: () => new Date('2026-11-14T05:00:00Z') });
    expect(await c.eodStatus()).toEqual({ today: 20261114, tradingDay: false, session: null, asOf: { brokers: null, flow: null } });
  });

  it('has at most 4 in flight and queues the rest', async () => {
    const { relay, calls, peak } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    await Promise.all(Array.from({ length: 12 }, () => c.brokerSummary(q)));
    expect(calls).toHaveLength(12);
    expect(peak()).toBe(4);
    expect(c.calls).toBe(12);
  });

  it('daily cap of 2000 stops the run with a stop error naming the cap', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    for (let i = 0; i < 2000; i++) await c.foreignFlow(q);
    const e = await c.foreignFlow(q).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ArtharaError);
    expect(e).toMatchObject({ code: 'daily_cap', stop: true });
    expect((e as Error).message).toContain('2,000');
    expect(calls).toHaveLength(2000);
  });

  it('daily cap counts across client instances sharing a counter, and resets on a new WIB day', async () => {
    let stored: { day: string; calls: number } | null = null;
    const counter = { load: () => stored, save: (v: { day: string; calls: number }) => { stored = { ...v }; } };
    const { relay } = fakeRelay(() => ok([]));
    let now = NOW;
    const make = () => createArtharaAddonClient({ relay, now: () => now, dailyCap: 3, counter });
    const one = make();
    await one.foreignFlow(q);
    await one.foreignFlow(q);
    expect(stored).toEqual({ day: '2026-11-16', calls: 2 });
    const two = make(); // a restart: a new client over the same stored counter
    await two.foreignFlow(q);
    await expect(two.foreignFlow(q)).rejects.toMatchObject({ code: 'daily_cap', stop: true });
    await expect(make().foreignFlow(q)).rejects.toMatchObject({ code: 'daily_cap' });
    // 17:00 UTC is already 00:00 the next day in WIB.
    now = new Date('2026-11-16T17:00:00Z');
    await make().foreignFlow(q);
    expect(stored).toEqual({ day: '2026-11-17', calls: 1 });
  });

  it('intradayHistory asks /v1/prices/intraday with the batch, interval, dates and page limit', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    await c.intradayHistory({ codes: ['BBCA', 'TLKM'], interval: '5m', from: 20261201, to: 20261218 });
    expect(calls[0].path).toBe('/v1/prices/intraday');
    expect(calls[0].query).toEqual({ ticker: 'BBCA,TLKM', interval: '5m', from: '2026-12-01', to: '2026-12-18', limit: '5000' });
  });

  it('intradayHistory omits from when not given', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    await c.intradayHistory({ codes: ['BBCA', 'TLKM'], interval: '1h', to: 20261218 });
    expect(calls[0].query).toEqual({ ticker: 'BBCA,TLKM', interval: '1h', to: '2026-12-18', limit: '5000' });
  });

  it('intradayHistory maps rows to codes and WIB minute keys', async () => {
    const { relay } = fakeRelay(() => ok([
      { ticker: 'bbca', opened_at: '2026-12-18T02:00:00Z', open: 1, high: 2, low: 1, close: 2, volume: 300 },
    ]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    const page = await c.intradayHistory({ codes: ['BBCA'], interval: '5m', from: 20261218, to: 20261218 });
    expect(page.rows).toEqual([{ code: 'BBCA', bar: { t: 202612180900, o: 1, h: 2, l: 1, c: 2, v: 300 } }]);
  });

  it('intradayHistory counts against the daily cap', async () => {
    const { relay } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW, dailyCap: 1 });
    const query = { codes: ['BBCA'], interval: '5m' as const, from: 20261218, to: 20261218 };
    await c.intradayHistory(query);
    await expect(c.intradayHistory(query)).rejects.toMatchObject({ code: 'daily_cap', stop: true });
  });

  it('intradayHistory refuses more than 25 codes', async () => {
    const { relay, calls } = fakeRelay(() => ok([]));
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    const codes = Array.from({ length: 26 }, (_, i) => `C${i}`);
    await expect(c.intradayHistory({ codes, interval: '5m', to: 20261218 })).rejects.toBeInstanceOf(RangeError);
    await expect(c.intradayHistory({ codes: [], interval: '5m', to: 20261218 })).rejects.toBeInstanceOf(RangeError);
    expect(calls).toHaveLength(0);
  });

  it('turns a relay or Arthara refusal into an ArtharaError that stops when no later call can succeed', async () => {
    const answers: ({ status: number; body: unknown } | RelayError)[] = [
      { status: 403, body: { error: { code: 'forbidden', message: 'no' } } },
      { status: 400, body: { error: { code: 'invalid_params', message: 'bad' } } },
      new RelayError('network_error'),
      { status: 503, body: { error: { code: 'data_not_ready', message: 'later' } } },
    ];
    const { relay } = fakeRelay((_c, n) => {
      const a = answers[n - 1];
      if (a instanceof RelayError) throw a;
      return a;
    });
    const c = createArtharaAddonClient({ relay, now: () => NOW });
    await expect(c.foreignFlow(q)).rejects.toMatchObject({ code: 'forbidden', stop: true });
    await expect(c.foreignFlow(q)).rejects.toMatchObject({ code: 'invalid_params', stop: false });
    await expect(c.foreignFlow(q)).rejects.toMatchObject({ code: 'network', stop: true });
    await expect(c.foreignFlow(q)).rejects.toMatchObject({ code: 'data_not_ready', stop: false });
  });
});
