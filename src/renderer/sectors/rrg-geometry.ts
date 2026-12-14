// The Sectors tab's Relative Rotation Graph: its quadrant colours and the axes' range. Pure.
import type { Quadrant, RrgTf, SectorRow } from '../../shared/sectors';

export const QUADRANT_COLORS: Record<Quadrant, string> = {
  leading: '#26a69a', weakening: '#f7a600', lagging: '#ef5350', improving: '#4c8dff',
};

/** Each axis symmetric around 100, reaching 15% past the farthest tail point and never closer than ±2. */
export function rrgDomain(rows: readonly SectorRow[], tf: RrgTf): { x: [number, number]; y: [number, number] } {
  let dx = 0, dy = 0;
  for (const r of rows) {
    for (const p of r.rrg[tf]) {
      dx = Math.max(dx, Math.abs(p.ratio - 100));
      dy = Math.max(dy, Math.abs(p.momentum - 100));
    }
  }
  const half = (d: number): number => Math.max(2, 1.15 * d);
  return { x: [100 - half(dx), 100 + half(dx)], y: [100 - half(dy), 100 + half(dy)] };
}
