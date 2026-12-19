// Hard cardinal axioms (fail-closed) and continuous mathematical scoring for Elliott Impulse (1-2-3-4-5)
// and Corrective Zigzag (A-B-C) structures. Pure & strictly causal.
import type { Bar } from '../../shared/types';
import type { Pivot, PivotSet } from '../pivots/zigzag';
import { clamp01 } from '../util/score';
import { ewoMaxSigned, ewoMinSigned } from './ewo';
import type { ElliottConfig, WaveDirection, WaveScoreBreakdown } from './types';

/** Gaussian tolerance kernel (Vantuch-style soft Fibonacci matching): 1 at exact target, smooth decay by sigma. */
export function fibKernel(ratio: number, targets: readonly number[], sigma: number): number {
  if (!Number.isFinite(ratio) || !(sigma > 0)) return 0;
  let best = 0;
  for (const t of targets) {
    const z = (ratio - t) / sigma;
    const v = Math.exp(-0.5 * z * z);
    if (v > best) best = v;
  }
  return best;
}

/** Checks that pivots alternate H/L strictly and have ascending indices with >= minLegBars on confirmed legs. */
function checkAlternating(pivots: readonly Pivot[], minLegBars: number): WaveDirection | null {
  if (pivots.length < 3) return null;
  const dir: WaveDirection = pivots[0].type === 'L' ? 1 : -1;
  for (let i = 0; i < pivots.length; i++) {
    const want: 'H' | 'L' = (i % 2 === 0) === (dir === 1) ? 'L' : 'H';
    if (pivots[i].type !== want) return null;
    if (i > 0) {
      const dt = pivots[i].idx - pivots[i - 1].idx;
      if (dt <= 0) return null;
      // Only enforce minLegBars on confirmed pivots so a fresh live forming leg can still appear immediately.
      if (pivots[i].confirmedAt >= 0 && dt < minLegBars) return null;
    }
  }
  return dir;
}

/** Checks whether any bar extreme in `(from, to]` crosses beyond `bound` against `dir` by more than `tol`. */
function breachedBeyond(bars: readonly Bar[], from: number, to: number, bound: number, dir: WaveDirection, tol: number): boolean {
  const end = Math.min(bars.length - 1, to);
  for (let i = from + 1; i <= end; i++) {
    if (dir === 1 ? bars[i].l < bound - tol : bars[i].h > bound + tol) return true;
  }
  return false;
}

export type ImpulseCheck = {
  dir: WaveDirection;
  l1: number;
  r2: number;
  l3?: number;
  r4?: number;
  l5?: number;
};

/**
 * Validates Elliott Impulse hard rules on 3, 4, 5, or 6 pivots (`P0..P2`, `P0..P3`, `P0..P4`, `P0..P5`).
 * Returns null if any cardinal axiom is violated.
 */
export function checkImpulseAxioms(
  bars: readonly Bar[],
  atr: readonly number[],
  pivots: readonly Pivot[],
  cfg: ElliottConfig,
): ImpulseCheck | null {
  const n = pivots.length;
  if (n < 3 || n > 6) return null;
  const dir = checkAlternating(pivots, cfg.minLegBars);
  if (dir === null) return null;

  const p0 = pivots[0], p1 = pivots[1], p2 = pivots[2];
  const a1 = atr[p1.idx];
  if (!(a1 > 0) || !Number.isFinite(a1)) return null;

  const l1 = dir * (p1.price - p0.price);
  if (!(l1 >= cfg.minWave1Atr * a1)) return null;

  // Rule 1: Wave 2 never retraces >= 100% of Wave 1 (cannot breach P0).
  const r2 = dir * (p1.price - p2.price);
  if (!(r2 > 0) || !(dir * (p2.price - p0.price) > 0)) return null;
  const tol2 = cfg.wickOverlapTolAtr * (atr[p2.idx] > 0 ? atr[p2.idx] : a1);
  if (breachedBeyond(bars, p1.idx, p2.idx, p0.price, dir, tol2)) return null;

  if (n === 3) return { dir, l1, r2 };

  // Wave 3 must progress beyond Wave 1 extreme.
  const p3 = pivots[3];
  const l3 = dir * (p3.price - p2.price);
  if (!(l3 > 0) || !(dir * (p3.price - p1.price) > 0)) return null;
  if (n === 4) return { dir, l1, r2, l3 };

  // Rule 3: Wave 4 cannot enter Wave 1 price territory (must stay beyond P1 in direction `dir`).
  const p4 = pivots[4];
  const r4 = dir * (p3.price - p4.price);
  const a4 = atr[p4.idx] > 0 ? atr[p4.idx] : a1;
  const tol4 = cfg.wickOverlapTolAtr * a4;
  if (!(r4 > 0)) return null;
  if (cfg.wickOverlapTolAtr === 0 ? !(dir * (p4.price - p1.price) > 0) : !(dir * (p4.price - p1.price) >= -tol4)) {
    return null;
  }
  if (breachedBeyond(bars, p3.idx, p4.idx, p1.price, dir, tol4)) return null;
  if (n === 5) return { dir, l1, r2, l3, r4 };

  // Wave 5 + Rule 2 (Wave 3 can NEVER be the shortest of {W1, W3, W5}).
  const p5 = pivots[5];
  const l5 = dir * (p5.price - p4.price);
  if (!(l5 > 0)) return null;
  if (l3 < l1 && l3 < l5) return null; // Cardinal Rule 2 violated
  if (p5.confirmedAt >= 0) {
    // Confirmed Wave 5 must reach meaningful proportion and clear W3 (or deep push >= 90% of W3-W4).
    if (!(l5 >= cfg.minW5Ratio * l3)) return null;
    if (!(dir * (p5.price - p3.price) > 0)) return null;
  }
  return { dir, l1, r2, l3, r4, l5 };
}

export type ZigzagCheck = {
  dir: WaveDirection;
  la: number;
  rb: number;
  lc?: number;
};

/**
 * Validates Elliott Corrective Zigzag (A-B-C) hard rules on 3 or 4 pivots (`P0, PA, PB` or `P0, PA, PB, PC`).
 * Direction `dir` is the direction of Wave A & Wave C (`-1` = downward correction, `+1` = upward correction).
 */
export function checkZigzagAxioms(
  bars: readonly Bar[],
  atr: readonly number[],
  pivots: readonly Pivot[],
  cfg: ElliottConfig,
): ZigzagCheck | null {
  const n = pivots.length;
  if (n < 3 || n > 4) return null;
  const dir = checkAlternating(pivots, cfg.minLegBars);
  if (dir === null) return null;

  const p0 = pivots[0], pa = pivots[1], pb = pivots[2];
  const aa = atr[pa.idx];
  if (!(aa > 0) || !Number.isFinite(aa)) return null;

  const la = dir * (pa.price - p0.price);
  if (!(la >= cfg.minWave1Atr * aa)) return null;

  // Rule 1: Wave B never breaches Wave A origin and stays <= maxZigzagBRetrace (0.85 separates Zigzags from Flats).
  const rb = dir * (pa.price - pb.price);
  if (!(rb > 0) || !(dir * (pb.price - p0.price) > 0)) return null;
  if (rb / la > cfg.maxZigzagBRetrace) return null;
  const tolB = cfg.wickOverlapTolAtr * (atr[pb.idx] > 0 ? atr[pb.idx] : aa);
  if (breachedBeyond(bars, pa.idx, pb.idx, p0.price, dir, tolB)) return null;

  if (n === 3) return { dir, la, rb };

  // Rule 2: Confirmed Wave C clears Wave A extreme with meaningful length.
  const pc = pivots[3];
  const lc = dir * (pc.price - pb.price);
  if (!(lc > 0)) return null;
  if (pc.confirmedAt >= 0) {
    if (!(dir * (pc.price - pa.price) > 0)) return null;
    if (!(lc >= 0.5 * la)) return null;
  }
  return { dir, la, rb, lc };
}

/** Counts alternating sub-swings inside `[fromIdx, toIdx]` from a finer pivot scale, if available. */
function finerPivotCount(finer: readonly Pivot[] | null, fromIdx: number, toIdx: number): number {
  if (!finer) return 0;
  let count = 0;
  for (const p of finer) {
    if (p.idx > fromIdx && p.idx < toIdx) count++;
    else if (p.idx >= toIdx) break;
  }
  return count;
}

/** Finds the finest available PivotSet strictly finer than `scaleK`, or null if none. */
export function findFinerPivots(allSets: readonly PivotSet[] | undefined, scaleK: number): readonly Pivot[] | null {
  if (!allSets) return null;
  let best: PivotSet | null = null;
  for (const s of allSets) {
    if (s.k < scaleK - 1e-6 && (best === null || s.k > best.k)) best = s;
  }
  return best ? best.pivots : null;
}

/** Scores an Impulse sequence (`3..6` pivots) that has already passed `checkImpulseAxioms`. */
export function scoreImpulse(
  pivots: readonly Pivot[],
  chk: ImpulseCheck,
  ewo: readonly number[],
  finer: readonly Pivot[] | null,
): WaveScoreBreakdown {
  const { dir, l1, r2, l3, r4, l5 } = chk;

  // 1. Fibonacci proximity score
  const fibTerms: number[] = [];
  const r2Ratio = r2 / l1;
  fibTerms.push(fibKernel(r2Ratio, [0.382, 0.5, 0.618], 0.14));
  if (l3 !== undefined) {
    const r3Ratio = l3 / l1;
    const k3 = fibKernel(r3Ratio, [1.618, 2.0, 2.618], 0.35);
    fibTerms.push(r3Ratio >= 1.272 ? Math.max(k3, 0.65) : k3);
  }
  if (r4 !== undefined && l3 !== undefined) {
    fibTerms.push(fibKernel(r4 / l3, [0.236, 0.382, 0.5], 0.12));
  }
  if (l5 !== undefined && l3 !== undefined) {
    const net03 = dir * (pivots[3].price - pivots[0].price);
    const k5a = fibKernel(l5 / l1, [0.618, 1.0, 1.618], 0.22);
    const k5b = net03 > 0 ? fibKernel(l5 / net03, [0.382, 0.618], 0.15) : 0;
    fibTerms.push(Math.max(k5a, k5b));
  }
  const fib = fibTerms.reduce((a, b) => a + b, 0) / fibTerms.length;

  // 2. 5/35 EWO momentum confirmation (Tom Joseph / Advanced GET)
  const ewoTerms: number[] = [];
  const e1 = ewoMaxSigned(ewo, pivots[0].idx, pivots[1].idx, dir);
  if (pivots.length >= 4) {
    const e3 = ewoMaxSigned(ewo, pivots[2].idx, pivots[3].idx, dir);
    if (e1 !== null && e3 !== null) {
      ewoTerms.push(e3 > e1 && e3 > 0 ? 1 : e3 > 0 ? 0.45 : 0.1);
    }
    if (pivots.length >= 5 && e3 !== null && e3 > 0) {
      const e4Min = ewoMinSigned(ewo, pivots[3].idx, pivots[4].idx, dir);
      if (e4Min !== null) {
        // Full score when EWO returns to or crosses zero during Wave 4.
        ewoTerms.push(e4Min <= 0 ? 1 : e4Min <= 0.3 * e3 ? 0.75 : 0.25);
      }
    }
    if (pivots.length >= 6 && e3 !== null && e3 > 0) {
      const e5 = ewoMaxSigned(ewo, pivots[4].idx, pivots[5].idx, dir);
      if (e5 !== null) {
        // Classic Wave 5 exhaustion divergence vs Wave 3 peak EWO.
        ewoTerms.push(e5 < e3 ? 1 : 0.4);
      }
    }
  } else if (e1 !== null) {
    const e2Min = ewoMinSigned(ewo, pivots[1].idx, pivots[2].idx, dir);
    ewoTerms.push(e1 > 0 && (e2Min === null || e2Min < e1) ? 0.75 : 0.4);
  }
  const ewoScore = ewoTerms.length > 0 ? ewoTerms.reduce((a, b) => a + b, 0) / ewoTerms.length : 0.5;

  // 3. Fractal sub-wave consistency from finer pivot scale
  let hasFractal = false;
  let fractal = 0.5;
  if (finer && finer.length > 0) {
    const fracTerms: number[] = [];
    for (let k = 1; k < pivots.length; k++) {
      const interior = finerPivotCount(finer, pivots[k - 1].idx, pivots[k].idx);
      const isMotive = k % 2 === 1;
      // Motive leg ideally has >= 4 interior pivots (5 sub-waves); corrective leg >= 2 (3 sub-waves).
      fracTerms.push(isMotive ? (interior >= 4 ? 1 : interior >= 2 ? 0.65 : 0.3) : (interior >= 2 ? 0.9 : 0.55));
    }
    if (fracTerms.length > 0) {
      hasFractal = true;
      fractal = fracTerms.reduce((a, b) => a + b, 0) / fracTerms.length;
    }
  }

  // 4. Geometry: Wave 2/4 alternation + channel fit
  const geomTerms: number[] = [];
  if (r4 !== undefined && l3 !== undefined) {
    const depthAlt = Math.abs(r2 / l1 - r4 / l3);
    const dt2 = Math.max(1, pivots[2].idx - pivots[1].idx);
    const dt4 = Math.max(1, pivots[4].idx - pivots[3].idx);
    const timeAlt = Math.max(dt2, dt4) / Math.min(dt2, dt4);
    geomTerms.push(depthAlt >= 0.15 || timeAlt >= 1.5 ? 1 : 0.55);
  }
  if (pivots.length === 6) {
    // Channel line parallel to P2 -> P4 projected through P3 evaluated at P5.idx.
    const dx24 = pivots[4].idx - pivots[2].idx;
    if (dx24 > 0) {
      const slope = (pivots[4].price - pivots[2].price) / dx24;
      const proj = pivots[3].price + slope * (pivots[5].idx - pivots[3].idx);
      const span = Math.max(1e-9, Math.abs(pivots[5].price - pivots[0].price));
      const err = Math.abs(pivots[5].price - proj) / span;
      geomTerms.push(clamp01(1 - err * 1.5));
    }
  }
  if (geomTerms.length === 0) {
    // For 3-4 pivot prefixes, reward balanced leg durations (not extreme 1-bar spikes).
    const dt1 = Math.max(1, pivots[1].idx - pivots[0].idx);
    const dt2 = Math.max(1, pivots[2].idx - pivots[1].idx);
    const ratio = dt2 / dt1;
    geomTerms.push(ratio >= 0.25 && ratio <= 2.5 ? 0.85 : 0.45);
  }
  const geom = geomTerms.reduce((a, b) => a + b, 0) / geomTerms.length;

  const total = hasFractal
    ? clamp01(0.45 * fib + 0.25 * ewoScore + 0.15 * fractal + 0.15 * geom)
    : clamp01((0.45 * fib + 0.25 * ewoScore + 0.15 * geom) / 0.85);

  return { total, fib, ewo: ewoScore, fractal, geom };
}

/** Scores a Zigzag (A-B-C) sequence (`3..4` pivots) that has already passed `checkZigzagAxioms`. */
export function scoreZigzag(
  pivots: readonly Pivot[],
  chk: ZigzagCheck,
  ewo: readonly number[],
  finer: readonly Pivot[] | null,
): WaveScoreBreakdown {
  const { dir, la, rb, lc } = chk;

  const fibTerms: number[] = [fibKernel(rb / la, [0.382, 0.5, 0.618], 0.14)];
  if (lc !== undefined) {
    fibTerms.push(fibKernel(lc / la, [0.618, 1.0, 1.272, 1.618], 0.24));
  }
  const fib = fibTerms.reduce((a, b) => a + b, 0) / fibTerms.length;

  const ewoTerms: number[] = [];
  const ea = ewoMaxSigned(ewo, pivots[0].idx, pivots[1].idx, dir);
  const ebMin = ewoMinSigned(ewo, pivots[1].idx, pivots[2].idx, dir);
  if (ea !== null) {
    ewoTerms.push(ea > 0 && (ebMin === null || ebMin < ea) ? 0.85 : 0.45);
  }
  if (pivots.length === 4) {
    const ec = ewoMaxSigned(ewo, pivots[2].idx, pivots[3].idx, dir);
    if (ec !== null) ewoTerms.push(ec > 0 ? 0.9 : 0.4);
  }
  const ewoScore = ewoTerms.length > 0 ? ewoTerms.reduce((a, b) => a + b, 0) / ewoTerms.length : 0.5;

  let hasFractal = false;
  let fractal = 0.5;
  if (finer && finer.length > 0) {
    const fA = finerPivotCount(finer, pivots[0].idx, pivots[1].idx);
    const fB = finerPivotCount(finer, pivots[1].idx, pivots[2].idx);
    const terms = [fA >= 4 ? 1 : fA >= 2 ? 0.65 : 0.35, fB >= 2 ? 0.9 : 0.55];
    if (pivots.length === 4) {
      const fC = finerPivotCount(finer, pivots[2].idx, pivots[3].idx);
      terms.push(fC >= 4 ? 1 : fC >= 2 ? 0.65 : 0.35);
    }
    hasFractal = true;
    fractal = terms.reduce((a, b) => a + b, 0) / terms.length;
  }

  // Parallel Zigzag channel symmetry: B -> C roughly mirrors 0 -> A slope/duration.
  const dtA = Math.max(1, pivots[1].idx - pivots[0].idx);
  const dtB = Math.max(1, pivots[2].idx - pivots[1].idx);
  let geom = dtB / dtA >= 0.2 && dtB / dtA <= 2.5 ? 0.8 : 0.45;
  if (pivots.length === 4) {
    const dtC = Math.max(1, pivots[3].idx - pivots[2].idx);
    const timeSym = Math.min(dtA, dtC) / Math.max(dtA, dtC);
    geom = 0.5 * geom + 0.5 * clamp01(timeSym * 1.25);
  }

  const total = hasFractal
    ? clamp01(0.45 * fib + 0.25 * ewoScore + 0.15 * fractal + 0.15 * geom)
    : clamp01((0.45 * fib + 0.25 * ewoScore + 0.15 * geom) / 0.85);

  return { total, fib, ewo: ewoScore, fractal, geom };
}
