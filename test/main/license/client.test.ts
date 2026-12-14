import { expect, it, vi } from 'vitest';
import { createLicenseClient } from '../../../src/main/license/client';

const req = { key: 'IDXC-7KQ2-M9XA-4TRB-H3WD', deviceId: 'dev-1', deviceName: 'PC' }; // gitleaks:allow (example key)
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const clientWith = (fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) =>
  createLicenseClient({ baseUrl: 'https://lic.test', fetch: fetchImpl as typeof fetch, timeoutMs: 1000 });

it('passes a 200 token response through', async () => {
  expect(await clientWith(async () => json(200, { token: 'T' })).activate(req)).toEqual({ token: 'T' });
});

it('passes a 409 device_limit error and its devices through', async () => {
  const devices = [{ deviceId: 'd1', name: 'One', lastSeen: 5 }];
  expect(await clientWith(async () => json(409, { error: 'device_limit', devices })).activate(req)).toEqual({ error: 'device_limit', devices });
});

it('passes a 429 rate_limited error through', async () => {
  expect(await clientWith(async () => json(429, { error: 'rate_limited' })).check({ email: 'a@b.c', deviceId: 'd' })).toEqual({ error: 'rate_limited' });
});

it('gives network_error for a 502 with a non-JSON body', async () => {
  expect(await clientWith(async () => new Response('Bad Gateway', { status: 502 })).activate(req)).toEqual({ error: 'network_error' });
});

it('gives network_error for a 5xx even when its JSON body looks like a real answer', async () => {
  expect(await clientWith(async () => json(503, { error: 'revoked' })).check({ email: 'a@b.c', deviceId: 'd' })).toEqual({ error: 'network_error' });
  expect(await clientWith(async () => json(500, { token: 'T' })).activate(req)).toEqual({ error: 'network_error' });
});

it('gives network_error for a 200 whose JSON carries neither a token nor an error', async () => {
  expect(await clientWith(async () => json(200, { hello: 'world' })).activate(req)).toEqual({ error: 'network_error' });
});

it('gives network_error when fetch rejects', async () => {
  expect(await clientWith(async () => Promise.reject(new TypeError('fetch failed'))).release({ ...req, releaseDeviceId: 'd2' })).toEqual({ error: 'network_error' });
});

it('posts JSON to the right URL for each call and passes a timeout signal', async () => {
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { token: 'T' }));
  const client = clientWith(fetchFn);
  await client.activate(req);
  await client.release({ ...req, releaseDeviceId: 'd2' });
  await client.check({ email: 'a@b.c', deviceId: 'dev-1' });
  await client.claim({ email: 'a@b.c', orderId: 'ref1', deviceId: 'dev-1', deviceName: 'PC' });
  expect(fetchFn.mock.calls.map((c) => c[0])).toEqual(['https://lic.test/activate', 'https://lic.test/release', 'https://lic.test/check', 'https://lic.test/claim']);
  expect(JSON.parse(fetchFn.mock.calls[3][1]!.body as string)).toEqual({ email: 'a@b.c', orderId: 'ref1', deviceId: 'dev-1', deviceName: 'PC' });
  const init = fetchFn.mock.calls[0][1]!;
  expect(init.method).toBe('POST');
  expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  expect(JSON.parse(init.body as string)).toEqual(req);
  expect(init.signal).toBeInstanceOf(AbortSignal);
});
