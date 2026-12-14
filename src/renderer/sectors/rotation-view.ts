// The Sectors tab's rotation table: each sector's place on the RRG read as words, from its tail in one timeframe. Pure.
import { quadrantOf, type Quadrant, type RrgTf, type SectorRow } from '../../shared/sectors';

export type MomentumLabel = 'Gaining fast' | 'Gaining' | 'Losing ground' | 'Losing fast';
export type Heading = '↗' | '↘' | '↙' | '↖';
export type Phase =
  | 'Rotating → Leading' | 'Rotating → Improving' | 'Gaining momentum' | 'Recovering' | 'Bottoming'
  | 'Rotating → Weakening' | 'Rotating → Lagging' | 'Fading' | 'Deteriorating' | 'Stalling' | 'Sinking';

/** Every phase, strengthening ones first: the order of the filter chips and of sorting by phase. */
export const PHASES: readonly Phase[] = [
  'Rotating → Leading', 'Rotating → Improving', 'Gaining momentum', 'Recovering', 'Bottoming',
  'Rotating → Weakening', 'Rotating → Lagging', 'Fading', 'Deteriorating', 'Stalling', 'Sinking',
];
const POSITIVE = new Set<Phase>(PHASES.slice(0, 5));
export const isPositivePhase = (p: Phase): boolean => POSITIVE.has(p);

export type RotationRow = {
  sector: string;
  quadrant: Quadrant;
  /** The latest RS-Ratio and RS-Momentum. */
  ratio: number;
  momentum: number;
  /** RS-Ratio − 100: positive is ahead of IHSG. */
  vsMarket: number;
  momentumLabel: MomentumLabel;
  /** The latest step on the graph, its direction and length, and whether it is at least the tail's average step; null with one point. */
  heading: Heading | null;
  step: number | null;
  speed: 'Fast' | 'Slow' | null;
  phase: Phase;
};

export type RotationKey = 'sector' | 'quadrant' | 'vsMarket' | 'momentum' | 'move' | 'phase';
export type RotationSort = { key: RotationKey; dir: 'asc' | 'desc' };

/** How far RS-Momentum is from 100, in bands of ±1. */
export function momentumLabel(delta: number): MomentumLabel {
  if (delta >= 1) return 'Gaining fast';
  if (delta >= 0) return 'Gaining';
  return delta > -1 ? 'Losing ground' : 'Losing fast';
}

const NAMES: Record<Quadrant, string> = { leading: 'Leading', weakening: 'Weakening', lagging: 'Lagging', improving: 'Improving' };
/** Within a quadrant: [momentum rising, momentum falling]. */
const SETTLED: Record<Quadrant, [Phase, Phase]> = {
  leading: ['Gaining momentum', 'Fading'],
  weakening: ['Recovering', 'Deteriorating'],
  lagging: ['Bottoming', 'Sinking'],
  improving: ['Gaining momentum', 'Stalling'],
};
/** A quadrant entered within this many points counts as still rotating into it. */
const ROTATING_WITHIN = 2;

/** The sector's row in timeframe `tf`, or null when it has no tail there (too few stocks, or too little history). */
export function rotationRow(row: SectorRow, tf: RrgTf): RotationRow | null {
  const tail = row.rrg[tf];
  const last = tail[tail.length - 1];
  if (row.tooFew || last === undefined) return null;
  const quadrant = quadrantOf(last);
  const prev = tail.length > 1 ? tail[tail.length - 2] : null;

  let heading: Heading | null = null, step: number | null = null, speed: RotationRow['speed'] = null;
  if (prev !== null) {
    const dr = last.ratio - prev.ratio, dm = last.momentum - prev.momentum;
    heading = dr >= 0 ? (dm >= 0 ? '↗' : '↘') : dm >= 0 ? '↖' : '↙';
    step = Math.hypot(dr, dm);
    let total = 0;
    for (let i = 1; i < tail.length; i++) total += Math.hypot(tail[i].ratio - tail[i - 1].ratio, tail[i].momentum - tail[i - 1].momentum);
    speed = step >= total / (tail.length - 1) ? 'Fast' : 'Slow';
  }

  const rising = prev !== null ? last.momentum >= prev.momentum : last.momentum >= 100;
  const entered = tail.slice(-1 - ROTATING_WITHIN, -1).some(p => quadrantOf(p) !== quadrant);
  const phase: Phase = entered ? (`Rotating → ${NAMES[quadrant]}` as Phase) : SETTLED[quadrant][rising ? 0 : 1];

  return {
    sector: row.sector, quadrant, ratio: last.ratio, momentum: last.momentum, vsMarket: last.ratio - 100,
    momentumLabel: momentumLabel(last.momentum - 100), heading, step, speed, phase,
  };
}

/** Rows whose name contains `query` (any case) and, when `phase` is given, in that phase. */
export function filterRotation(rows: readonly RotationRow[], query: string, phase: Phase | null): RotationRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter(r => (q === '' || r.sector.toLowerCase().includes(q)) && (phase === null || r.phase === phase));
}

/** Quadrants from strongest to weakest, so a descending sort puts Leading first. */
const STRENGTH: Record<Quadrant, number> = { leading: 3, improving: 2, weakening: 1, lagging: 0 };

/** Sorted by `sort`; a missing move sorts last whichever way, and ties go by name. */
export function sortRotation(rows: readonly RotationRow[], sort: RotationSort): RotationRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const value = (r: RotationRow): number | string | null => {
    switch (sort.key) {
      case 'sector': return r.sector;
      case 'quadrant': return STRENGTH[r.quadrant];
      case 'vsMarket': return r.vsMarket;
      case 'momentum': return r.momentum;
      case 'move': return r.step;
      case 'phase': return -PHASES.indexOf(r.phase);
    }
  };
  return [...rows].sort((a, b) => {
    const va = value(a), vb = value(b);
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else if (va !== vb) {
      return sign * (va < vb ? -1 : 1);
    }
    return a.sector.localeCompare(b.sector);
  });
}
