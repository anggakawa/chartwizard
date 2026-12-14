import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE_DELAY_MS, createHttp, MAX_TRIES } from '../../../src/main/providers/http';
import { isAbortError, ProviderError } from '../../../src/main/providers/types';

const U = 'https://eodhd.com/api/eod/BBCA.JK?api_token=SECRET123&fmt=json';
const reply = (status: number, body = '[]') => new Response(body, { status });

/** An http client whose fetch shifts the next reply (throwing it when it is an Error; reply(200) once empty). */
function setup(...replies: (Response | Error)[]) {
  const queue = [...replies];
  const delays: number[] = [];
  const fetch = vi.fn(async (_url: string) => {
    const next = queue.shift() ?? reply(200);
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = async (ms: number) => {
    delays.push(ms);
  };
  return { http: createHttp({ name: 'EODHD', fetch, secrets: ['SECRET123'], sleep }), fetch, delays };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createHttp', () => {
  it('exports the documented retry defaults', () => {
    expect([MAX_TRIES, BASE_DELAY_MS]).toEqual([5, 1000]);
  });

  it('retries 429 and 5xx with 1, 2, 4, 8 s backoff and gives up after 5 tries', async () => {
    const { http, fetch, delays } = setup(reply(503), reply(503), reply(429), reply(500), reply(503));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'http', status: 503, message: 'EODHD 503 on eod/BBCA.JK after 5 tries' });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  it('returns parsed JSON after a transient 429', async () => {
    const { http, delays } = setup(reply(429), reply(200, '[{"a":1}]'));
    expect(await http.getJson(U, 'eod/BBCA.JK', 1)).toEqual([{ a: 1 }]);
    expect(delays).toEqual([1000]);
  });

  it('requests the url it was given, once per try', async () => {
    const { http, fetch } = setup(reply(502), reply(200));
    await http.getJson(U, 'eod/BBCA.JK', 1);
    expect(fetch.mock.calls).toEqual([[U], [U]]);
  });

  it('retries 500 but not 499', async () => {
    const retried = setup(reply(500), reply(200));
    await retried.http.getJson(U, 'eod/BBCA.JK', 1);
    expect(retried.fetch).toHaveBeenCalledTimes(2);
    const direct = setup(reply(499));
    await expect(direct.http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'http', status: 499 });
    expect(direct.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('%i fails at once as auth', async (status) => {
    const { http, fetch, delays } = setup(reply(status));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({
      kind: 'auth',
      status,
      message: `EODHD ${status} on eod/BBCA.JK: token invalid or plan does not include this endpoint`,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it('402 (daily API limit reached) fails at once as quota', async () => {
    const { http, fetch, delays } = setup(reply(402, 'Payment Required'));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({
      kind: 'quota',
      status: 402,
      message: 'EODHD 402 on eod/BBCA.JK: daily API limit reached',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
    expect(http.calls).toBe(1);
  });

  it.each([400, 404])('%i fails at once as http', async (status) => {
    const { http, fetch } = setup(reply(status, 'Ticker Not Found.'));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'http', status, message: `EODHD ${status} on eod/BBCA.JK` });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('network errors retry, then fail as network without leaking the token', async () => {
    const boom = () => new TypeError(`fetch failed for ${U}`);
    const { http, fetch, delays } = setup(boom(), boom(), boom(), boom(), boom());
    const e = await http.getJson(U, 'eod/BBCA.JK', 1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e).toMatchObject({ kind: 'network' });
    expect((e as Error).message).toMatch(/^EODHD network error on eod\/BBCA\.JK: /);
    expect((e as Error).message).not.toContain('SECRET123');
    // The original error carries the url, so it must not travel along as a cause either.
    expect(inspect(e, { depth: 6 })).not.toContain('SECRET123');
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  it('masks a bare secret in a network error message, not only api_token= values', async () => {
    const boom = () => new Error('proxy rejected credentials SECRET123');
    const { http } = setup(boom(), boom(), boom(), boom(), boom());
    const e = await http.getJson(U, 'eod/BBCA.JK', 1).catch((x: unknown) => x);
    expect((e as Error).message).toBe('EODHD network error on eod/BBCA.JK: proxy rejected credentials ***');
  });

  it('turns a rejection that is not an Error into a network error', async () => {
    const fetch = vi.fn(async (_url: string): Promise<Response> => {
      throw 'socket closed';
    });
    const http = createHttp({ name: 'EODHD', fetch, secrets: [], sleep: async () => {}, maxTries: 1 });
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'network', message: 'EODHD network error on eod/BBCA.JK: socket closed' });
  });

  it('a network error recovers when a later try succeeds', async () => {
    const { http, delays } = setup(new TypeError('fetch failed'), reply(200, '[1]'));
    expect(await http.getJson(U, 'eod/BBCA.JK', 1)).toEqual([1]);
    expect(delays).toEqual([1000]);
  });

  it('retries a body that fails mid-stream as a network error, without leaking the token', async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError(`terminated ${U}`)) }));
    const { http, fetch } = setup(broken(), broken(), broken(), broken(), broken());
    const e = await http.getJson(U, 'eod/BBCA.JK', 1).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: 'network' });
    expect((e as Error).message).toMatch(/^EODHD network error on eod\/BBCA\.JK: /);
    expect((e as Error).message).not.toContain('SECRET123');
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('a non-JSON body is a format error that does not echo the body', async () => {
    const { http, fetch } = setup(reply(200, 'Ticker Not Found. api_token=SECRET123'));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'format', message: 'EODHD eod/BBCA.JK returned a non-JSON body' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('an empty 200 body is a format error', async () => {
    const { http } = setup(reply(200, ''));
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ kind: 'format' });
  });

  it('calls counts every attempt times its cost', async () => {
    const { http } = setup(reply(503), reply(200));
    await http.getJson(U, 'eod-bulk-last-day/JK 2026-10-12', 100);
    expect(http.calls).toBe(200);
  });

  it('calls accumulates across requests and charges failed attempts too', async () => {
    const { http } = setup(reply(401), new TypeError('fetch failed'), new TypeError('fetch failed'), reply(200), reply(200));
    await http.getJson(U, 'a', 1).catch(() => undefined);
    expect(http.calls).toBe(1);
    await http.getJson(U, 'b', 1);
    expect(http.calls).toBe(4);
    await http.getJson(U, 'c', 100);
    expect(http.calls).toBe(104);
  });

  it('honours maxTries and baseDelayMs', async () => {
    const fetch = vi.fn(async (_url: string) => reply(503));
    const delays: number[] = [];
    const http = createHttp({ name: 'EODHD', fetch, secrets: [], sleep: async (ms) => void delays.push(ms), maxTries: 3, baseDelayMs: 10 });
    await expect(http.getJson(U, 'eod/BBCA.JK', 1)).rejects.toMatchObject({ message: 'EODHD 503 on eod/BBCA.JK after 3 tries' });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([10, 20]);
  });

  it('waits with a real timer by default', async () => {
    vi.useFakeTimers();
    const replies = [reply(503), reply(200, '"ok"')];
    const fetch = vi.fn(async (_url: string) => replies.shift() ?? reply(200));
    const done = vi.fn();
    const pending = createHttp({ name: 'EODHD', fetch, secrets: [] }).getJson(U, 'eod/BBCA.JK', 1).then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledWith('ok');
  });
});

describe('ProviderError', () => {
  it('carries its kind, status and name', () => {
    const e = new ProviderError('http', 'EODHD 404 on x', 404);
    expect(e).toBeInstanceOf(Error);
    expect(e).toMatchObject({ name: 'ProviderError', kind: 'http', status: 404, message: 'EODHD 404 on x' });
    expect(new ProviderError('format', 'bad').status).toBeUndefined();
  });

  it('isAbortError is true only for auth, network and quota ProviderErrors', () => {
    expect(isAbortError(new ProviderError('auth', 'x', 401))).toBe(true);
    expect(isAbortError(new ProviderError('network', 'x'))).toBe(true);
    expect(isAbortError(new ProviderError('quota', 'x', 402))).toBe(true);
    expect(isAbortError(new ProviderError('http', 'x', 404))).toBe(false);
    expect(isAbortError(new ProviderError('format', 'x'))).toBe(false);
    expect(isAbortError(new Error('plain'))).toBe(false);
    expect(isAbortError('auth')).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});
