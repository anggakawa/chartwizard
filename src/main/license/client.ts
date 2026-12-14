// Talks to the licence server. It never throws: every failure to get a usable answer is `network_error`.
import type { ActivateRequest, CheckRequest, ClaimRequest, DeveloperRequest, ReleaseRequest, TokenResponse } from '../../shared/license';

export type Reply = TokenResponse | { error: 'network_error' };

export type LicenseClient = {
  activate(r: ActivateRequest): Promise<Reply>;
  release(r: ReleaseRequest): Promise<Reply>;
  check(r: CheckRequest): Promise<Reply>;
  claim(r: ClaimRequest): Promise<Reply>;
  developer(r: DeveloperRequest): Promise<Reply>;
};

const NETWORK_ERROR: Reply = { error: 'network_error' };

export function createLicenseClient(d: { baseUrl: string; fetch: typeof fetch; timeoutMs: number }): LicenseClient {
  async function post(path: string, body: unknown): Promise<Reply> {
    try {
      const res = await d.fetch(`${d.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(d.timeoutMs),
      });
      // A 5xx is a server or proxy fault whatever its body says, so it must never read as `revoked` or `unknown_device` and cost a paying user Pro.
      // The server's 4xx replies carry their reason in the JSON body.
      if (res.status >= 500) return NETWORK_ERROR;
      const json: unknown = await res.json();
      return isReply(json) ? json : NETWORK_ERROR;
    } catch {
      return NETWORK_ERROR;
    }
  }
  return {
    activate: (r) => post('/activate', r),
    release: (r) => post('/release', r),
    check: (r) => post('/check', r),
    claim: (r) => post('/claim', r),
    developer: (r) => post('/developer', r),
  };
}

/** Whether a response body is shaped like a token or an error reply. Whether the error is one we know is the caller's call. */
function isReply(x: unknown): x is Reply {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.token === 'string' || typeof o.error === 'string';
}
