// A stock's sector at an IDX-IC level: Arthara's classification when one is stored, else the bar provider's snapshot (sector level
// only). With a stored classification a code it lacks has no sector, so IDX-IC and provider names never mix. Pure but for the read.
import { listClassification, type ClassificationRow } from '../db/arthara';
import type { Db } from '../db/open';
import type { SectorLevel } from '../../shared/sectors';

export type Classification = ReadonlyMap<string, ClassificationRow>;

/** The stored classification by code; null without a handle, with an empty table, or when the read fails. */
export function loadClassification(ax: Db | null): Classification | null {
  if (ax === null) return null;
  try {
    const rows = listClassification(ax);
    return rows.length === 0 ? null : new Map(rows.map((r) => [r.code, r]));
  } catch {
    return null;
  }
}

const codeAt = (r: ClassificationRow, level: SectorLevel): string | null =>
  level === 'sector' ? r.sectorCode : level === 'subsector' ? r.subsectorCode : r.industryCode;
const nameAt = (r: ClassificationRow, level: SectorLevel): string | null =>
  level === 'sector' ? r.sector : level === 'subsector' ? r.subsector : r.industry;

const groupCache = new WeakMap<Classification, Map<SectorLevel, Map<string, string>>>();

/**
 * Each node code at `level` to the name it is shown under, in code order: its English name, or `Name (code)` for the second and
 * later codes sharing a name, so two nodes never merge into one group.
 */
export function groupNames(c: Classification, level: SectorLevel): Map<string, string> {
  let byLevel = groupCache.get(c);
  if (!byLevel) groupCache.set(c, (byLevel = new Map()));
  const cached = byLevel.get(level);
  if (cached) return cached;
  const nodes = new Map<string, string>();
  for (const r of c.values()) {
    const code = codeAt(r, level), name = nameAt(r, level);
    if (code !== null && name !== null && !nodes.has(code)) nodes.set(code, name);
  }
  const shown = new Map<string, string>();
  const taken = new Set<string>();
  for (const code of [...nodes.keys()].sort()) {
    const name = nodes.get(code)!;
    shown.set(code, taken.has(name) ? `${name} (${code})` : name);
    taken.add(name);
  }
  byLevel.set(level, shown);
  return shown;
}

/** The group `code` belongs to at `level`, or null (see the file comment). */
export function sectorOf(code: string, level: SectorLevel, c: Classification | null, snap: { sector: string | null } | undefined): string | null {
  if (c === null) return level === 'sector' ? snap?.sector ?? null : null;
  const r = c.get(code);
  const node = r ? codeAt(r, level) : null;
  return node === null ? null : groupNames(c, level).get(node) ?? null;
}

/** The IDX-IC industry of `code`, by the same rule as `sectorOf`; the snapshot's industry without a stored classification. */
export function industryOf(code: string, c: Classification | null, snap: { industry: string | null } | undefined): string | null {
  if (c === null) return snap?.industry ?? null;
  return sectorOf(code, 'industry', c, undefined);
}
