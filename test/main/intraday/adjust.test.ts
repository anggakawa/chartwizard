import { describe, expect, it } from 'vitest';
import { adjustIntraday } from '../../../src/main/intraday/adjust';
import type { Bar } from '../../../src/shared/types';

const bar = (t: number, p = 5000): Bar => ({ t, o: p, h: p + 100, l: p - 100, c: p, v: 7 });

describe('adjustIntraday', () => {
  it('scales each bar by its day, a gap by the next stored day, and days after the last by 1', () => {
    const bars = [bar(202611051000), bar(202611061000), bar(202611091000), bar(202611101000)];
    const out = adjustIntraday(bars, [{ date: 20261106, factor: 0.5 }, { date: 20261109, factor: 0.25 }]);
    expect(out.map((b) => [b.o, b.h, b.l, b.c, b.v])).toEqual([[2500, 2550, 2450, 2500, 7], [2500, 2550, 2450, 2500, 7], [1250, 1275, 1225, 1250, 7], [5000, 5100, 4900, 5000, 7]]);
    expect(bars[0].c).toBe(5000); // the input is not changed
  });

  it('returns the prices unchanged without factors', () => {
    expect(adjustIntraday([bar(202611101000)], [])).toEqual([bar(202611101000)]);
  });
});
