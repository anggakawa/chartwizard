import { describe, expect, it, vi } from 'vitest';
import type { FetchFn } from '../../../src/main/providers/types';
import { createRelayClient, RelayError } from '../../../src/main/arthara-addon/relay-client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(fetch: ReturnType<typeof vi.fn>, token: string | null = 'lic-token') {
  return createRelayClient({ baseUrl: 'https://relay.test', token: () => token, fetch: fetch as unknown as FetchFn, timeoutMs: 5000 });
}

describe('relay client', () => {
  it('link POSTs with the licence token as a bearer', async () => {
    const fetch = vi.fn(async () => json(200, { url: 'https://arthara.test/x', expiresAt: '2026-12-04T10:00:00Z' }));
    expect(await client(fetch).link()).toEqual({ url: 'https://arthara.test/x', expiresAt: '2026-12-04T10:00:00Z' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://relay.test/link');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer lic-token');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('link throws the body error code on a non-200', async () => {
    const fetch = vi.fn(async () => json(403, { error: { code: 'partner_plan_required', message: 'no' } }));
    await expect(client(fetch).link()).rejects.toMatchObject({ name: 'RelayError', code: 'partner_plan_required', status: 403 });
  });

  it('falls back to http_<status> when the error has no code', async () => {
    const fetch = vi.fn(async () => new Response('oops', { status: 502 }));
    await expect(client(fetch).status()).rejects.toMatchObject({ code: 'http_502', status: 502 });
  });

  it('status GETs and returns the record', async () => {
    const rec = { linked: true, status: 'active', currentPeriodEnd: '2026-12-31', autoRenew: true };
    const fetch = vi.fn(async () => json(200, rec));
    expect(await client(fetch).status()).toEqual(rec);
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('https://relay.test/status');
  });

  it('makes no request without a token', async () => {
    const fetch = vi.fn();
    const c = client(fetch, null);
    for (const call of [() => c.link(), () => c.status(), () => c.get('/v1/tickers', {})]) {
      await expect(call()).rejects.toMatchObject({ code: 'licence_required', status: 0 });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('get passes the query and returns any status with a JSON body', async () => {
    const fetch = vi.fn(async () => json(403, { error: { code: 'terms_not_accepted' } }));
    const r = await client(fetch).get('/v1/broker-summary', { symbol: 'BBCA', from: '2026-12-01' });
    expect(r).toEqual({ status: 403, body: { error: { code: 'terms_not_accepted' } } });
    const [url] = fetch.mock.calls[0] as unknown as [string];
    expect(url).toBe('https://relay.test/v1/broker-summary?symbol=BBCA&from=2026-12-01');
  });

  it('get omits the ? with an empty query', async () => {
    const fetch = vi.fn(async () => json(200, []));
    await client(fetch).get('/v1/tickers', {});
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('https://relay.test/v1/tickers');
  });

  it('get throws network_error on a failed fetch and a RelayError on a non-JSON body', async () => {
    await expect(client(vi.fn(async () => { throw new Error('down'); })).get('/v1/tickers', {})).rejects.toMatchObject({ code: 'network_error', status: 0 });
    await expect(client(vi.fn(async () => new Response('<html>', { status: 200 }))).get('/v1/tickers', {})).rejects.toBeInstanceOf(RelayError);
  });
});
