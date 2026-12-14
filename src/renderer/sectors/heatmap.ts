// The Sectors tab's heatmap: each sector's returns as they are or over IHSG's, coloured per column. Pure.
import type { ReturnKey, Returns, SectorRow } from '../../shared/sectors';

/** `abs` shows each return as it is, `rel` its excess over IHSG's in percentage points. */
export type HeatMode = 'abs' | 'rel';
export type HeatSort = { key: ReturnKey | 'sector' | 'members'; dir: 'asc' | 'desc' };

const BULL = '38, 166, 154';
const BEAR = '239, 83, 80';

export function cellValue(row: Returns, index: Returns, key: ReturnKey, mode: HeatMode): number | null {
  const v = row[key];
  if (v === null) return null;
  if (mode === 'abs') return v;
  const base = index[key];
  return base === null ? null : v - base;
}

/** The largest absolute value in the column, 0 when it has none. */
export function columnScale(rows: readonly SectorRow[], index: Returns, key: ReturnKey, mode: HeatMode): number {
  let max = 0;
  for (const r of rows) {
    const v = cellValue(r.returns, index, key, mode);
    if (v !== null) max = Math.max(max, Math.abs(v));
  }
  return max;
}

/** Green for a gain, red for a loss, stronger the closer it is to the column's largest. */
export function cellColor(v: number | null, scale: number): string {
  if (v === null || !(scale > 0)) return 'transparent';
  const alpha = +(0.08 + (0.5 * Math.min(Math.abs(v), scale)) / scale).toFixed(2);
  return `rgba(${v >= 0 ? BULL : BEAR}, ${alpha})`;
}

/** Too-few sectors always last, then sectors missing the sorted value; ties by name. */
export function sortSectors(rows: readonly SectorRow[], index: Returns, sort: HeatSort, mode: HeatMode): SectorRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const value = (r: SectorRow): number | string | null =>
    sort.key === 'sector' ? r.sector : sort.key === 'members' ? r.members.length : cellValue(r.returns, index, sort.key, mode);
  return [...rows].sort((a, b) => {
    if (a.tooFew !== b.tooFew) return a.tooFew ? 1 : -1;
    const va = value(a), vb = value(b);
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else if (va !== vb) {
      return sign * (va < vb ? -1 : 1);
    }
    return a.sector.localeCompare(b.sector);
  });
}
