import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pacedFetch } from '../../../src/main/providers/pace';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

it('lets the cap through at once and holds the next request until the window has room', async () => {
  const fetch = vi.fn(async () => new Response('ok'));
  const paced = pacedFetch(fetch, 2, sleep);
  const all = Promise.all([paced('a'), paced('b'), paced('c')]);
  await vi.advanceTimersByTimeAsync(59_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1_100);
  await all;
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('is the fetch itself without a cap', () => {
  const fetch = async () => new Response('ok');
  expect(pacedFetch(fetch, 0, sleep)).toBe(fetch);
});
