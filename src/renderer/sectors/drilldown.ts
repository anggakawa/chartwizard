// The Sectors tab's drill-down: a sector's members with their screener metrics, measured against IHSG and the sector. Pure.
import type { ScreenerRow } from '../../shared/screener';
import type { SectorRow } from '../../shared/sectors';

export type DrillRow = {
  code: string; name: string; price: number | null; change1w: number | null; change1m: number | null;
  rs1m: number | null; rsSector1m: number | null; vsMa50: number | null; avgValue20: number | null; weight: number;
};
export type DrillKey = Exclude<keyof DrillRow, 'name'>;

/**
 * The sector's members joined to their screener rows, in member order. A member with no screener row (the two results
 * were computed at different moments of a sync) is left out.
 */
export function drillRows(sector: SectorRow, screener: readonly ScreenerRow[]): DrillRow[] {
  const byCode = new Map(screener.map(r => [r.code, r]));
  const sectorM1 = sector.returns.m1;
  return sector.members.flatMap(({ code, weight }) => {
    const r = byCode.get(code);
    if (!r) return [];
    const m = r.metrics;
    return [{
      code, name: r.name, price: m.price, change1w: m.change1w, change1m: m.change1m, rs1m: m.rs1m,
      rsSector1m: m.change1m === null || sectorM1 === null ? null : m.change1m - sectorM1,
      vsMa50: m.vsMa50, avgValue20: m.avgValue20, weight,
    }];
  });
}

/** Missing values last whichever way; ties by code. */
export function sortDrill(rows: readonly DrillRow[], key: DrillKey, dir: 'asc' | 'desc'): DrillRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = a[key], vb = b[key];
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else if (va !== vb) {
      return sign * (va < vb ? -1 : 1);
    }
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
}
