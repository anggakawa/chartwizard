import { expect, it } from 'vitest';
import { QUADRANT_COLORS, rrgDomain } from '../../../src/renderer/sectors/rrg-geometry';
import { sector } from './fixtures';

it('fits a domain symmetric around 100 with 15% padding', () => {
  const rows = [
    sector('A', { rrg: { D: [{ date: 1, ratio: 104, momentum: 99 }], W: [] } }),
    sector('B', { rrg: { D: [{ date: 1, ratio: 97, momentum: 101 }], W: [{ date: 1, ratio: 120, momentum: 120 }] } }),
  ];
  const d = rrgDomain(rows, 'D');
  expect(d.x[0]).toBeCloseTo(95.4, 10);
  expect(d.x[1]).toBeCloseTo(104.6, 10);
  expect(d.y).toEqual([98, 102]);
});

it('keeps at least ±2 around 100, also with no points', () => {
  expect(rrgDomain([], 'W')).toEqual({ x: [98, 102], y: [98, 102] });
});

it('colours each quadrant', () => {
  expect(QUADRANT_COLORS).toEqual({ leading: '#26a69a', weakening: '#f7a600', lagging: '#ef5350', improving: '#4c8dff' });
});
