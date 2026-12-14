import { expect, it } from 'vitest';
import { aggregate } from '../../src/engine/aggregate';
import type { Bar } from '../../src/shared/types';

const day = (t: number, o = 10, h = 12, l = 9, c = 11, v = 100): Bar => ({ t, o, h, l, c, v });

it('D returns an equal copy', () => {
  const d = [day(20261012), day(20261013)];
  const out = aggregate(d, 'D');
  expect(out).toEqual(d); expect(out).not.toBe(d);
});
it('W groups Monday–Sunday and includes the current partial week', () => {
  const d = [day(20261005, 10, 12, 9, 11), day(20261006, 11, 13, 10, 12), day(20261009, 12, 15, 11, 14),
             day(20261012, 14, 14, 12, 13), day(20261013, 13, 16, 13, 15)];
  expect(aggregate(d, 'W')).toEqual([
    { t: 20261005, o: 10, h: 15, l: 9, c: 14, v: 300 },
    { t: 20261012, o: 14, h: 16, l: 12, c: 15, v: 200 },
  ]);
});
it('W merges an ISO week across New Year', () => {
  const out = aggregate([day(20251229), day(20251230), day(20251231), day(20260102), day(20260105)], 'W');
  expect(out.map(b => [b.t, b.v])).toEqual([[20251229, 400], [20260105, 100]]);
});
it('W keeps a one-day holiday week as its own bar', () => {
  expect(aggregate([day(20260102), day(20260105), day(20260112)], 'W').map(b => b.t)).toEqual([20260102, 20260105, 20260112]);
});
it('M groups calendar months', () => {
  const out = aggregate([day(20260130, 1, 2, 1, 2), day(20260202, 3, 5, 3, 4), day(20260227, 4, 6, 2, 5), day(20260302)], 'M');
  expect(out.map(b => b.t)).toEqual([20260130, 20260202, 20260302]);
  expect(out[1]).toEqual({ t: 20260202, o: 3, h: 6, l: 2, c: 5, v: 200 });
});
it('rejects unsorted or duplicate dates', () => {
  for (const tf of ['D', 'W', 'M'] as const) {
    expect(() => aggregate([day(20260106), day(20260105)], tf)).toThrow(/ascending/);
    expect(() => aggregate([day(20260105), day(20260105)], tf)).toThrow(/ascending/);
  }
});
it('empty input gives an empty output', () => expect(aggregate([], 'W')).toEqual([]));
it('does not mutate its input', () => {
  const d = [day(20261005, 10, 12, 9, 11), day(20261006, 11, 13, 10, 12)];
  const before = structuredClone(d);
  for (const tf of ['D', 'W', 'M'] as const) aggregate(d, tf);
  expect(d).toEqual(before);
});
