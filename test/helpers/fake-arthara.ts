import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FetchFn } from '../../src/main/providers/types';

export type FakeReply = { status?: number; body: unknown; headers?: Record<string, string> } | Error;

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/arthara/', import.meta.url));

/** The parsed synthetic twin `test/fixtures/arthara/<name>.json`; no recording is read here. */
export const fixture = (name: string): unknown => JSON.parse(readFileSync(`${FIXTURES_DIR}${name}.json`, 'utf8'));

function respond(r: FakeReply): Response {
  if (r instanceof Error) throw r;
  const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
  return new Response(body, { status: r.status ?? 200, headers: r.headers });
}

/** A scripted Arthara: `reply` queues the answer to the next request; `on` answers every request whose path starts with `path`. */
export function fakeArthara() {
  let clock = 0;
  let inFlight = 0;
  let peak = 0;
  const queue: FakeReply[] = [];
  const routes: { path: string; r: FakeReply | ((url: URL) => FakeReply) }[] = [];
  const requests: { url: URL; headers: Record<string, string>; at: number }[] = [];

  const fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    requests.push({ url: u, headers: { ...(init?.headers as Record<string, string> | undefined) }, at: clock });
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      // The answer comes on a later microtask, so two calls can be unanswered at once.
      await Promise.resolve();
      const queued = queue.shift();
      if (queued !== undefined) return respond(queued);
      const route = routes.find((x) => u.pathname.startsWith(x.path));
      if (route === undefined) return new Response('Not Found', { status: 404 });
      return respond(typeof route.r === 'function' ? route.r(u) : route.r);
    } finally {
      inFlight--;
    }
  };

  return {
    fetch,
    /** Advances the fake clock by `ms`. */
    sleep: async (ms: number): Promise<void> => {
      clock += ms;
    },
    now: (): number => clock,
    reply: (r: FakeReply): void => void queue.push(r),
    on: (path: string, r: FakeReply | ((url: URL) => FakeReply)): void => void routes.push({ path, r }),
    /** One entry a request: its URL, its headers and the fake clock when it started. */
    requests,
    /** How many requests were unanswered at once, at most. */
    maxInFlight: (): number => peak,
  };
}
