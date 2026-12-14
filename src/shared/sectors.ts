// The Sectors tab's shared vocabulary: each sector's index, returns and Relative Rotation Graph tail against IHSG, built
// in the worker from the local daily history and the company snapshot's sector and market cap. Percentages are in percent.
import type { SnapshotInfo } from './screener';

/** The liquidity thresholds a member's 20-day average traded value must reach, in rupiah. */
export const SECTOR_MIN_VALUES = [5e8, 1e9, 5e9] as const;
export type SectorMinValue = (typeof SECTOR_MIN_VALUES)[number];
export const DEFAULT_SECTOR_MIN_VALUE: SectorMinValue = 1e9;
export const isSectorMinValue = (v: unknown): v is SectorMinValue => (SECTOR_MIN_VALUES as readonly unknown[]).includes(v);

/** The IDX-IC levels the Sectors tab can group by. Sub-industry is stored, not offered: most equal their industry. */
export const SECTOR_LEVELS = ['sector', 'subsector', 'industry'] as const;
export type SectorLevel = (typeof SECTOR_LEVELS)[number];
export const DEFAULT_SECTOR_LEVEL: SectorLevel = 'sector';
export const isSectorLevel = (v: unknown): v is SectorLevel => (SECTOR_LEVELS as readonly unknown[]).includes(v);
/** Which classification grouped the stocks: Arthara's IDX-IC, or the bar provider's snapshot sectors. */
export type SectorSource = 'idx-ic' | 'provider';

/** A sector with fewer members than this has no index: it is listed as too few and left off the graph. */
export const MIN_MEMBERS = 3;

export const RETURN_KEYS = ['d1', 'w1', 'm1', 'm3', 'm6', 'y1'] as const;
export type ReturnKey = (typeof RETURN_KEYS)[number];
export type Returns = Record<ReturnKey, number | null>;

export type Quadrant = 'leading' | 'weakening' | 'lagging' | 'improving';
export type RrgTf = 'D' | 'W';
export type RrgPoint = { date: number; ratio: number; momentum: number };

/** Right of 100 is stronger than IHSG, above 100 is gaining strength; each boundary belongs to the stronger side. */
export function quadrantOf(p: RrgPoint): Quadrant {
  if (p.ratio >= 100) return p.momentum >= 100 ? 'leading' : 'weakening';
  return p.momentum >= 100 ? 'improving' : 'lagging';
}

/** A member and its share of the sector index; the shares of a sector sum to 1. */
export type SectorMember = { code: string; weight: number };

export type SectorRow = {
  sector: string;
  members: SectorMember[];
  returns: Returns;
  /** The tail, oldest first; empty when the sector is off the graph. */
  rrg: Record<RrgTf, RrgPoint[]>;
  quadrant: Record<RrgTf, Quadrant | null>;
  tooFew: boolean;
};

/** What the worker computes: IHSG's returns and every sector with at least one member, by name. */
export type SectorComputation = { index: Returns; sectors: SectorRow[] };
/** The worker's answer: the computation and which classification grouped it. */
export type SectorResult = SectorComputation & { source: SectorSource };

export type SectorPayload = SectorResult & {
  /** The latest trading date of the local history; null before the first sync. */
  latestDate: number | null;
  snapshot: SnapshotInfo | null;
  minValue: SectorMinValue;
  level: SectorLevel;
};
