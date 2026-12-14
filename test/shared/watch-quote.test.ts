import { expect, it } from 'vitest';
import { SPARK_BARS, watchQuote } from '../../src/shared/watch-quote';
import type { Bar } from '../../src/shared/types';

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 100 });

it('takes the last close and its move on the bar before', () => {
  const q = watchQuote('BBCA', [bar(20261201, 9000), bar(20261202, 9225)], true);
  expect(q).toEqual({ code: 'BBCA', date: 20261202, last: 9225, change: 225, changePct: 2.5, live: true, spark: [9000, 9225] });
});

it('has no change with a single bar, and no quote without bars', () => {
  expect(watchQuote('BBCA', [bar(20261202, 100)], false)).toMatchObject({ last: 100, change: null, changePct: null });
  expect(watchQuote('BBCA', [], false)).toBeNull();
});

it('keeps only the newest closes for the sparkline', () => {
  const bars = Array.from({ length: SPARK_BARS + 5 }, (_, i) => bar(20261100 + i, 100 + i));
  const q = watchQuote('BBCA', bars, false)!;
  expect(q.spark).toHaveLength(SPARK_BARS);
  expect(q.spark[0]).toBe(105);
  expect(q.spark.at(-1)).toBe(124);
});

it('leaves the percentage out when the bar before closed at zero', () => {
  expect(watchQuote('X', [bar(1, 0), bar(2, 5)], false)).toMatchObject({ change: 5, changePct: null });
});
