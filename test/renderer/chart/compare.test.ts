import { expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import type { TickerItem } from '../../../src/shared/ipc';
import { alignCompareValues, compareBenchmarks, toComparePoints } from '../../../src/renderer/chart/compare';

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1000 });

it('alignCompareValues aligns comparison closes to base timestamps and carries forward across holidays', () => {
  const base = [bar(20260102, 100), bar(20260105, 102), bar(20260106, 104), bar(20260107, 106)];
  // Starts on 20260105 (so 20260102 is NaN), misses 20260106 (holiday -> carries 500 forward), updates on 20260107
  const comp = [bar(20260105, 500), bar(20260107, 520)];
  const aligned = alignCompareValues(base, comp);
  expect(Number.isNaN(aligned[0])).toBe(true);
  expect(aligned.slice(1)).toEqual([500, 500, 520]);
});

it('toComparePoints converts aligned values into whitespace and value points', () => {
  const base = [bar(20260102, 100), bar(20260105, 102)];
  expect(toComparePoints(base, [NaN, 500])).toEqual([
    { time: '2026-01-02' },
    { time: '2026-01-05', value: 500 },
  ]);
});

it('compareBenchmarks prioritizes market benchmarks and excludes the active and already-compared codes', () => {
  const tickers: TickerItem[] = [
    { code: 'JKSE.INDX', name: 'IHSG', lastDate: 20260107, market: 'IDX' },
    { code: 'BBCA', name: 'Bank Central Asia', lastDate: 20260107, market: 'IDX' },
    { code: 'BBRI', name: 'Bank Rakyat Indonesia', lastDate: 20260107, market: 'IDX' },
    { code: 'BMRI', name: 'Bank Mandiri', lastDate: 20260107, market: 'IDX' },
    { code: 'TLKM', name: 'Telkom', lastDate: 20260107, market: 'IDX' },
  ];
  const picks = compareBenchmarks('BBCA', tickers, ['BBRI']);
  expect(picks.map(t => t.code)).toEqual(['JKSE.INDX', 'BMRI', 'TLKM']);
});
