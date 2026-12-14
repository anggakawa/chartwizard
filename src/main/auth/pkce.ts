// PKCE (RFC 7636) helpers and ephemeral localhost loopback callback server (RFC 8252) for Electron browser sign-in.
// Imports only `node:crypto` and `node:http`.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export type PkcePair = { verifier: string; challenge: string; method: 'S256'; state: string };

/** Generates a cryptographically strong PKCE verifier, S256 challenge and CSRF state token. */
export function generatePkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  return { verifier, challenge, method: 'S256', state };
}

export function verifyPkceChallenge(verifier: string, challenge: string): boolean {
  return createHash('sha256').update(verifier).digest('base64url') === challenge;
}

const CALLBACK_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Chartwizard Sign-In</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#101418;color:#e8ecef}main{text-align:center;padding:2rem}</style>
</head><body><main><h1>Signed in to Chartwizard</h1><p>You can close this tab and return to Chartwizard.</p></main></body></html>`;

export type LoopbackSession = {
  redirectUri: string;
  waitForCode(): Promise<{ code: string; state: string }>;
  close(): void;
};

/**
 * Starts a one-shot HTTP callback listener on `127.0.0.1` (ephemeral OS-assigned port) for desktop browser login.
 * Automatically closes on first callback or after `timeoutMs`.
 */
export function startLoopbackCallback(expectedState: string, timeoutMs = 5 * 60_000): Promise<LoopbackSession> {
  return new Promise((resolveStart, rejectStart) => {
    let settle: ((v: { code: string; state: string }) => void) | null = null;
    let fail: ((e: Error) => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const codePromise = new Promise<{ code: string; state: string }>((res, rej) => {
      settle = res;
      fail = rej;
    });

    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!code || state !== expectedState) {
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('Invalid sign-in callback.');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(CALLBACK_HTML);
      close();
      settle?.({ code, state });
    });

    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try { server.close(); } catch { /* ignore */ }
    };

    server.once('error', rejectStart);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        close();
        rejectStart(new Error('Could not bind loopback callback port'));
        return;
      }
      timer = setTimeout(() => {
        close();
        fail?.(new Error('Sign-in timed out'));
      }, timeoutMs);
      resolveStart({
        redirectUri: `http://127.0.0.1:${addr.port}/callback`,
        waitForCode: () => codePromise,
        close,
      });
    });
  });
}
