import { expect, it } from 'vitest';
import { createAccountClient } from '../../../src/main/auth/client';
import type { FetchFn } from '../../../src/main/providers/types';

function clientAnswering(answer: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: FetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer();
  };
  return { client: createAccountClient({ baseUrl: 'https://licenses.example/', fetch }), calls };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

it('asks the server which payment methods it takes, without a sign-in', async () => {
  const { client, calls } = clientAnswering(json(200, { qris: true }));
  expect(await client.paymentMethods()).toEqual({ qris: true });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('https://licenses.example/v1/payments/methods');
  expect(calls[0].init?.method).toBe('GET');
  expect((calls[0].init?.headers as Record<string, string>).authorization).toBeUndefined();
});

it('QRIS is off unless the server plainly says it is on', async () => {
  const answers: (() => Promise<Response>)[] = [
    json(200, { qris: false }),
    json(404, { error: 'not_found' }),
    json(200, { qris: 'yes' }),
    json(200, null),
    async () => new Response('not json', { status: 200 }),
    async () => { throw new TypeError('fetch failed'); },
  ];
  for (const answer of answers) {
    expect(await clientAnswering(answer).client.paymentMethods()).toEqual({ qris: false });
  }
});
