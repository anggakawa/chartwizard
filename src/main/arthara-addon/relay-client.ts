// Talks to the data relay with the app's licence token; the app never calls Arthara itself.
import type { FetchFn } from '../providers/types';

/** `status` is the HTTP status, or 0 when no answer came (code `network_error`) or no request was made (`licence_required`). */
export class RelayError extends Error {
  constructor(
    public code: string,
    public status = 0,
  ) {
    super(code);
    this.name = 'RelayError';
  }
}

export type RelayClient = {
  link(): Promise<{ url: string; expiresAt: string }>;
  status(): Promise<{ linked: boolean; status: string; currentPeriodEnd: string | null; autoRenew: boolean | null }>;
  /** Any HTTP status with a JSON body is returned for the caller to read; it throws only when there is no usable answer. */
  get(path: string, query: Record<string, string>): Promise<{ status: number; body: unknown }>;
};

export function createRelayClient(d: { baseUrl: string; token: () => string | null | Promise<string | null>; fetch: FetchFn; timeoutMs: number }): RelayClient {
  async function request(method: 'GET' | 'POST', pathAndQuery: string): Promise<{ status: number; body: unknown }> {
    const token = await d.token();
    if (token === null) throw new RelayError('licence_required');
    let res: Response;
    let text: string;
    try {
      res = await d.fetch(d.baseUrl + pathAndQuery, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(d.timeoutMs),
      });
      text = await res.text();
    } catch {
      throw new RelayError('network_error');
    }
    try {
      return { status: res.status, body: JSON.parse(text) as unknown };
    } catch {
      // Not JSON: a proxy or server fault page, so there is nothing for the caller to read.
      throw new RelayError(`http_${res.status}`, res.status);
    }
  }

  /** The body of a 200; any other status throws with the body's error code. */
  async function ok(method: 'GET' | 'POST', path: string): Promise<unknown> {
    const { status, body } = await request(method, path);
    if (status !== 200) throw new RelayError(errorCodeOf(body) ?? `http_${status}`, status);
    return body;
  }

  return {
    link: async () => (await ok('POST', '/link')) as { url: string; expiresAt: string },
    status: async () => (await ok('GET', '/status')) as { linked: boolean; status: string; currentPeriodEnd: string | null; autoRenew: boolean | null },
    get: (path, query) => {
      const qs = new URLSearchParams(query).toString();
      return request('GET', qs === '' ? path : `${path}?${qs}`);
    },
  };
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const error = (body as Record<string, unknown>).error;
  const code = typeof error === 'object' && error !== null ? (error as Record<string, unknown>).code : undefined;
  return typeof code === 'string' ? code : null;
}
