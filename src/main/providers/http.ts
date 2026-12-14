import { scrubSecrets } from '../log';
import { ProviderError } from './types';
import type { FetchFn } from './types';

/** Attempts per request, the first one included. */
export const MAX_TRIES = 5;
/** Wait before the first retry; every further retry doubles it (1, 2, 4, 8 s). */
export const BASE_DELAY_MS = 1000;

export type HttpOptions = {
  /** The provider's name, which starts every error message. */
  name: string;
  fetch: FetchFn;
  /** Values (the API token) that must never appear in an error message. */
  secrets: readonly string[];
  sleep?: (ms: number) => Promise<void>;
  maxTries?: number;
  baseDelayMs?: number;
};

export type Http = {
  /**
   * GETs `url` and parses the JSON body. `label` names the request in errors and must not contain the token,
   * because the url, which does, is never put in an error. `cost` is what each attempt adds to `calls`. `init` (method,
   * headers, body) goes to every attempt.
   */
  getJson(url: string, label: string, cost: number, init?: RequestInit): Promise<unknown>;
  /** API calls charged so far: every attempt, failed ones included, times its cost. */
  readonly calls: number;
};

type Attempt = { text: string } | { retry: ProviderError; retryAfterMs?: number };

const MAX_RETRY_AFTER_MS = 30_000;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMsOf(res: Response): number | undefined {
  const header = res.headers?.get?.('Retry-After');
  if (header == null || header.trim() === '') return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  return undefined;
}

export function createHttp(o: HttpOptions): Http {
  const sleep = o.sleep ?? defaultSleep;
  const maxTries = o.maxTries ?? MAX_TRIES;
  const baseDelayMs = o.baseDelayMs ?? BASE_DELAY_MS;
  let calls = 0;

  // The cause is deliberately not attached: it usually holds the url, and with it the token.
  const networkError = (label: string, cause: unknown) =>
    new ProviderError('network', `${o.name} network error on ${label}: ${scrubSecrets(cause instanceof Error ? cause.message : String(cause), o.secrets)}`);

  /** One request: a body to parse, an error worth another try, or (thrown) an error that is final. */
  async function attempt(url: string, label: string, init: RequestInit | undefined): Promise<Attempt> {
    let res: Response;
    try {
      res = await (init === undefined ? o.fetch(url) : o.fetch(url, init));
    } catch (e) {
      return { retry: networkError(label, e) };
    }
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError('auth', `${o.name} ${res.status} on ${label}: token invalid or plan does not include this endpoint`, res.status);
    }
    // EODHD's answer once the account's daily quota is used up (402 Payment Required); every further request today gets the same.
    if (res.status === 402) throw new ProviderError('quota', `${o.name} 402 on ${label}: daily API limit reached`, 402);
    if (res.status === 429 || res.status >= 500) {
      return {
        retry: new ProviderError('http', `${o.name} ${res.status} on ${label} after ${maxTries} tries`, res.status),
        retryAfterMs: retryAfterMsOf(res),
      };
    }
    if (!res.ok) throw new ProviderError('http', `${o.name} ${res.status} on ${label}`, res.status);
    try {
      return { text: await res.text() };
    } catch (e) {
      return { retry: networkError(label, e) };
    }
  }

  return {
    get calls() {
      return calls;
    },
    async getJson(url, label, cost, init) {
      for (let n = 1; ; n++) {
        calls += cost;
        const result = await attempt(url, label, init);
        if ('text' in result) {
          try {
            return JSON.parse(result.text) as unknown;
          } catch {
            throw new ProviderError('format', `${o.name} ${label} returned a non-JSON body`);
          }
        }
        if (n >= maxTries) throw result.retry;
        await sleep(result.retryAfterMs ?? baseDelayMs * 2 ** (n - 1));
      }
    },
  };
}
