import { expect, it } from 'vitest';
import { createHoverStore } from '../../../src/renderer/chart/hover-store';

it('notifies subscribers on a change only, and stops after unsubscribe', () => {
  const s = createHoverStore();
  let n = 0;
  const off = s.subscribe(() => n++);
  s.set(3); s.set(3); s.set(null);
  expect([s.get(), n]).toEqual([null, 2]);
  off();
  s.set(5);
  expect(n).toBe(2);
});
