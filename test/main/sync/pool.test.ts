import { expect, it } from 'vitest';
import { runPool } from '../../../src/main/sync/pool';

it('runPool keeps at most n in flight and starts items in order', async () => {
  let inFlight = 0;
  let peak = 0;
  const started: number[] = [];
  await runPool([1, 2, 3, 4, 5, 6], 2, async (i) => {
    started.push(i);
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
  });
  expect(peak).toBe(2);
  expect(started).toEqual([1, 2, 3, 4, 5, 6]);
});

it('runPool stops starting items after a rejection and rejects with it', async () => {
  const started: number[] = [];
  await expect(
    runPool([1, 2, 3, 4], 1, async (i) => {
      started.push(i);
      if (i === 2) throw new Error('stop');
    }),
  ).rejects.toThrow('stop');
  expect(started).toEqual([1, 2]);
});

it('runPool lets the items in flight settle before it rejects', async () => {
  const settled: number[] = [];
  await expect(
    runPool([1, 2, 3, 4], 2, async (i) => {
      if (i === 1) throw new Error('stop');
      await new Promise((r) => setTimeout(r, 5));
      settled.push(i);
    }),
  ).rejects.toThrow('stop');
  expect(settled).toEqual([2]);
});
