import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInvezgoClient, INVEZGO_MAX_IN_FLIGHT, InvezgoError } from '../../../src/main/invezgo/client';
import { fakeArthara } from '../../helpers/fake-arthara';

const KEY = 'ivz_live_SECRET_KEY';
const DIR = fileURLToPath(new URL('../../fixtures/invezgo/', import.meta.url));
const fixture = (name: string): unknown => JSON.parse(readFileSync(`${DIR}${name}.json`, 'utf8'));

let a: ReturnType<typeof fakeArthara>;
let c: ReturnType<typeof createInvezgoClient>;

beforeEach(() => {
  a = fakeArthara();
  c = createInvezgoClient({ key: KEY, userAgent: 'Chartwizard/9.9.9', fetch: a.fetch, sleep: a.sleep, now: a.now });
});

const q = { broker: 'AA', date: 20261119, side: 'f' as const };
const item = { code: 'BBCA', buy_volume: '100', buy_value: '900000', sell_volume: '0', sell_value: '0' };
const caught = async (p: Promise<unknown>): Promise<InvezgoError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(InvezgoError);
  return e as InvezgoError;
};

describe('the Invezgo client', () => {
  it('sends the key and the user agent as headers, never in the URL', async () => {
    a.reply({ body: fixture('usage') });
    await c.usage();
    expect(a.requests[0].url.href).toBe('https://api.invezgo.com/usage/api');
    expect(a.requests[0].headers).toMatchObject({ Authorization: `Bearer ${KEY}`, 'User-Agent': 'Chartwizard/9.9.9', Accept: 'application/json' });
  });

  it('reads the account from /usage/api without counting it as a call', async () => {
    a.reply({ body: fixture('usage') });
    expect(await c.usage()).toEqual({ plan: 'ADVANCE', limit: 50000, remaining: 50000, blocked: false, resetsAt: '2026-12-20T08:07:18.798Z' });
    expect(c.calls).toBe(0);
  });

  it('reads the broker list', async () => {
    a.reply({ body: fixture('list-broker') });
    const list = await c.brokers();
    expect(list).toHaveLength(12);
    expect(list.find((b) => b.code === 'AA')).toEqual({ code: 'AA', name: expect.any(String) });
    expect(c.calls).toBe(1);
  });

  it('asks for one broker, one session, one side of the regular board', async () => {
    a.reply({ body: [] });
    await c.brokerDay(q);
    const { url } = a.requests[0];
    expect(url.pathname).toBe('/analysis/summary/broker/AA');
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: '2026-11-19', to: '2026-11-19', investor: 'f', market: 'RG' });
  });

  it('maps a foreign answer to desk 1 rows with whole figures', async () => {
    a.reply({ body: fixture('summary-broker-AA-f-20261119') });
    const rows = await c.brokerDay(q);
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.code === 'BBCA')).toEqual({
      code: 'BBCA', date: 20261119, broker: 'AA', desk: 1, buyVol: 735100, buyVal: 4121170000, sellVol: 5020000, sellVal: 28419647500,
    });
  });

  it('maps a domestic answer to desk 0 rows', async () => {
    a.reply({ body: fixture('summary-broker-AA-d-20261119') });
    const rows = await c.brokerDay({ ...q, side: 'd' });
    expect(rows.find((r) => r.code === 'BBCA')).toMatchObject({ desk: 0, buyVol: 38913700, buyVal: 221419302500 });
  });

  it('drops a row whose four figures are all zero', async () => {
    a.reply({ body: [item, { ...item, code: 'BBRI', buy_volume: '0', buy_value: '0' }] });
    expect((await c.brokerDay(q)).map((r) => r.code)).toEqual(['BBCA']);
  });

  it.each([
    ['a fraction', { ...item, buy_value: '900000.5' }],
    ['a negative figure', { ...item, sell_volume: '-1' }],
    ['a figure past the safe integers', { ...item, buy_value: '9007199254740993' }],
    ['a missing figure', { code: 'BBCA', buy_volume: '1', buy_value: '1', sell_volume: '1' }],
    ['a missing code', { ...item, code: '' }],
  ])('refuses the whole answer for %s', async (_what, bad) => {
    a.reply({ body: [item, bad] });
    expect((await caught(c.brokerDay(q))).code).toBe('format');
  });

  it('refuses an answer that is not a list', async () => {
    a.reply({ body: { data: [] } });
    const e = await caught(c.brokerDay(q));
    expect(e).toMatchObject({ code: 'format', stop: false });
  });

  it('bounds concurrent requests to INVEZGO_MAX_IN_FLIGHT', async () => {
    a.on('/analysis', { body: [] });
    await Promise.all(
      Array.from({ length: INVEZGO_MAX_IN_FLIGHT + 3 }, (_, i) => c.brokerDay({ ...q, broker: `B${i}` })),
    );
    expect(a.maxInFlight()).toBe(INVEZGO_MAX_IN_FLIGHT);
    expect(c.calls).toBe(INVEZGO_MAX_IN_FLIGHT + 3);
  });

  it("waits for the minute's limit to reset when an answer left none", async () => {
    a.reply({ body: [], headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '40' } });
    a.reply({ body: [] });
    await c.brokerDay(q);
    await c.brokerDay(q);
    expect(a.requests.map((r) => r.at)).toEqual([0, 40_000]);
  });

  it('retries a 429 once after its Retry-After', async () => {
    a.reply({ status: 429, body: { statusCode: 429, message: 'slow down' }, headers: { 'Retry-After': '7' } });
    a.reply({ body: [item] });
    expect(await c.brokerDay(q)).toHaveLength(1);
    expect(a.requests.map((r) => r.at)).toEqual([0, 7000]);
    expect(c.calls).toBe(1);
  });

  it("stops when a second 429 comes with the month's quota used up", async () => {
    a.reply({ status: 429, body: { statusCode: 429, message: 'quota' }, headers: { 'Retry-After': '1' } });
    a.reply({ status: 429, body: { statusCode: 429, message: 'quota' } });
    a.reply({ body: { ...(fixture('usage') as object), remaining: 0 } });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'quota_exhausted', stop: true });
  });

  it('fails the call when a second 429 comes with quota left', async () => {
    a.reply({ status: 429, body: { statusCode: 429, message: 'slow down' }, headers: { 'Retry-After': '1' } });
    a.reply({ status: 429, body: { statusCode: 429, message: 'slow down' } });
    a.reply({ body: fixture('usage') });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'rate_limited', stop: false, status: 429 });
  });

  it.each([[401, 'invalid_key'], [402, 'plan']])('stops on a %i', async (status, code) => {
    a.reply({ status, body: { statusCode: status, message: 'no' } });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code, stop: true, status });
  });

  it('fails the call, without stopping, on a 4xx it has no rule for, a 5xx, a network error and a body that is not JSON', async () => {
    a.reply({ status: 422, body: { statusCode: 422, message: ['code must be 2 characters'] } });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'refused', status: 422, stop: false, message: 'code must be 2 characters' });
    a.reply({ status: 503, body: { statusCode: 503, message: 'down' } });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'server', status: 503, stop: false });
    a.reply(new Error('socket hang up'));
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'network', status: null, stop: false });
    a.reply({ body: '<html>' });
    expect(await caught(c.brokerDay(q))).toMatchObject({ code: 'format', stop: false });
    expect(c.calls).toBe(1);
  });

  it('never carries the key in an error message', async () => {
    a.reply({ status: 401, body: { statusCode: 401, message: `key ${KEY} is not valid` } });
    expect((await caught(c.brokerDay(q))).message).toBe('key *** is not valid');
    a.reply(new Error(`connect failed for Bearer ${KEY}`));
    expect((await caught(c.brokerDay(q))).message).not.toContain(KEY);
  });
});
