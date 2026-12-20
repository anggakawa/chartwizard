import type { FetchFn } from './types';

const WINDOW_MS = 60_000;

/**
 * `fetch` held to at most `maxPerMinute` requests in any sliding minute; a request over the cap waits for its turn. Zero or less
 * means no cap, and `fetch` comes back as it is.
 */
export function pacedFetch(fetch: FetchFn, maxPerMinute: number, sleep: (ms: number) => Promise<void>): FetchFn {
  if (maxPerMinute <= 0) return fetch;
  const recentStarts: number[] = [];
  return async (url, init) => {
    for (;;) {
      const now = Date.now();
      while (recentStarts.length > 0 && now - recentStarts[0] >= WINDOW_MS) recentStarts.shift();
      if (recentStarts.length < maxPerMinute) {
        recentStarts.push(now);
        break;
      }
      const wait = WINDOW_MS - (now - recentStarts[0]) + 25;
      if (wait > 0) await sleep(wait);
    }
    return fetch(url, init);
  };
}
