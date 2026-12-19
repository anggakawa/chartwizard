// Causal Elliott Wave PatternHit detector (`kind: 'classic'`) + shared shape/finalize helpers for
// exact bit-for-bit incremental walk-forward replay (`core/src/engine/incremental.ts`).
import type { Bar, Bias, PatternHit, PatternStatus } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import type { Pivot, PivotSet } from '../pivots/zigzag';
import { resolveStatus } from '../util/lifecycle';
import { mergeDuplicates } from '../util/merge';
import { backedByCloses } from '../util/quality';
import { classicVolume, clamp01, positiveTarget } from '../util/score';
import { elliottWaveOscillator } from './ewo';
import { checkImpulseAxioms, checkZigzagAxioms, findFinerPivots, scoreImpulse, scoreZigzag } from './rules';
import type { WaveDirection } from './types';

export type ElliottHitVariant = 'wave3_setup' | 'wave5_setup' | 'impulse' | 'zigzag';

export type ElliottShape = {
  variant: ElliottHitVariant;
  dir: WaveDirection;
  bias: Bias;
  name: string;
  baseScore: number;
  target: number;
  invalidation: number;
  breakLevel: number;
  /** Direction price must cross `breakLevel` to trigger `breakout`: +1 = close > breakLevel, -1 = close < breakLevel. */
  breakDir: 1 | -1;
  /** Direction price must cross `invalidation` to trigger `failed`: +1 = close > invalidation, -1 = close < invalidation. */
  failDir: 1 | -1;
  roles: readonly string[];
};

const ROLES_W3 = ['w0', 'w1', 'w2'] as const;
const ROLES_W5 = ['w0', 'w1', 'w2', 'w3', 'w4'] as const;
const ROLES_IMP = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'] as const;
const ROLES_ZZ = ['w0', 'wa', 'wb', 'wc'] as const;

/**
 * Returns finer-scale confirmed pivots frozen at `cutoff` (the confirming bar of the pattern's last pivot,
 * or `bars.length - 1` for a forming candidate) so incremental stepping is 100% immutable once confirmed.
 */
function causalFinerPivots(allSets: readonly PivotSet[], scaleK: number, cutoff: number): readonly Pivot[] | null {
  const raw = findFinerPivots(allSets, scaleK);
  if (!raw || raw.length === 0) return null;
  return raw.filter(p => p.confirmedAt >= 0 && p.confirmedAt <= cutoff);
}

/** Verifies every pivot in `pts` is backed by closes within `wickTolAtr`. */
function pivotsBacked(bars: Bar[], atr: number[], pts: readonly Pivot[], wickTolAtr: number): boolean {
  for (const p of pts) {
    if (!backedByCloses(bars, atr, p, wickTolAtr)) return false;
  }
  return true;
}

/** Validates and scores an Elliott candidate tuple of consecutive pivots for `variant`, or returns null. */
export function checkElliottShape(
  bars: Bar[],
  ctx: SeriesContext,
  ewo: readonly number[],
  scaleK: number,
  variant: ElliottHitVariant,
  pts: readonly Pivot[],
): ElliottShape | null {
  const cfg = ctx.cfg.elliott;
  if (!pivotsBacked(bars, ctx.atr, pts, cfg.wickTolAtr)) return null;
  const last = pts[pts.length - 1];
  const cutoff = last.confirmedAt >= 0 ? last.confirmedAt : bars.length - 1;
  const finer = causalFinerPivots(ctx.pivots, scaleK, cutoff);

  if (variant === 'zigzag') {
    if (pts.length !== 4) return null;
    const chk = checkZigzagAxioms(bars, ctx.atr, pts, cfg);
    if (!chk) return null;
    const aa = ctx.atr[pts[1].idx];
    // Selective amplitude and proportion guards keep random walks quiet while preserving textbook A-B-C zigzags.
    if (!(chk.la >= Math.max(cfg.minWave1Atr, 2.5) * aa)) return null;
    const rbRatio = chk.rb / chk.la;
    if (rbRatio < 0.25 || rbRatio > 0.786) return null;
    if (chk.lc !== undefined) {
      const lcRatio = chk.lc / chk.la;
      if (lcRatio < 0.618 || lcRatio > 2.2) return null;
    }
    const sc = scoreZigzag(pts, chk, ewo, finer);
    if (sc.total < cfg.minScore) return null;
    // Completed downward ABC (dir = -1) forecasts bullish trend resumption; upward ABC (dir = +1) forecasts bearish resumption.
    const resumeDir: 1 | -1 = chk.dir === -1 ? 1 : -1;
    const bias: Bias = resumeDir === 1 ? 'bullish' : 'bearish';
    const name = resumeDir === 1 ? 'elliott_zigzag_bull' : 'elliott_zigzag_bear';
    return {
      variant,
      dir: chk.dir,
      bias,
      name,
      baseScore: sc.total,
      target: pts[0].price,
      invalidation: pts[3].price,
      breakLevel: pts[2].price,
      breakDir: resumeDir,
      failDir: chk.dir,
      roles: ROLES_ZZ,
    };
  }

  const chk = checkImpulseAxioms(bars, ctx.atr, pts, cfg);
  if (!chk) return null;
  const sc = scoreImpulse(pts, chk, ewo, finer);
  if (sc.total < cfg.minScore) return null;
  const d = chk.dir;

  if (variant === 'wave3_setup') {
    if (pts.length !== 3) return null;
    const a1 = ctx.atr[pts[1].idx];
    const r2Ratio = chk.r2 / chk.l1;
    // Frost & Prechter subdivision rule: a 3-pivot Wave 1-2 setup requires confirmed finer-scale
    // 5-wave internal structure inside Wave 1 (>= 4 interior pivots), distinguishing true impulses from ordinary pullbacks.
    if (!finer) return null;
    let w1SubPivots = 0;
    for (const p of finer) {
      if (p.idx > pts[0].idx && p.idx < pts[1].idx) w1SubPivots++;
      else if (p.idx >= pts[1].idx) break;
    }
    if (w1SubPivots < 4) return null;
    if (!(chk.l1 >= Math.max(cfg.minWave1Atr, 3.0) * a1)) return null;
    if (r2Ratio < 0.35 || r2Ratio > 0.75) return null;
    if (sc.total < Math.max(cfg.minScore, 0.72)) return null;
    return {
      variant,
      dir: d,
      bias: d === 1 ? 'bullish' : 'bearish',
      name: d === 1 ? 'elliott_wave3_setup_bull' : 'elliott_wave3_setup_bear',
      baseScore: sc.total,
      target: pts[2].price + d * chk.l1 * 1.618,
      invalidation: pts[0].price,
      breakLevel: pts[1].price,
      breakDir: d,
      failDir: (d === 1 ? -1 : 1),
      roles: ROLES_W3,
    };
  }

  if (variant === 'wave5_setup') {
    if (pts.length !== 5) return null;
    return {
      variant,
      dir: d,
      bias: d === 1 ? 'bullish' : 'bearish',
      name: d === 1 ? 'elliott_wave5_setup_bull' : 'elliott_wave5_setup_bear',
      baseScore: sc.total,
      target: pts[4].price + d * chk.l1,
      invalidation: pts[1].price,
      breakLevel: pts[3].price,
      breakDir: d,
      failDir: (d === 1 ? -1 : 1),
      roles: ROLES_W5,
    };
  }

  // Completed 5-wave impulse: anticipates ABC corrective pullback toward 0.382 of (0 -> 5).
  if (pts.length !== 6) return null;
  const totalMove = Math.abs(pts[5].price - pts[0].price);
  const pullDir: 1 | -1 = d === 1 ? -1 : 1;
  return {
    variant,
    dir: d,
    bias: pullDir === 1 ? 'bullish' : 'bearish',
    name: d === 1 ? 'elliott_impulse_bull' : 'elliott_impulse_bear',
    baseScore: sc.total,
    target: pts[5].price + pullDir * totalMove * 0.382,
    invalidation: pts[5].price,
    breakLevel: pts[4].price,
    breakDir: pullDir,
    failDir: d,
    roles: ROLES_IMP,
  };
}

/** Checks whether bar `bar` invalidates (`fails`) or triggers breakout (`breaks`) for `shape`. */
export function evalElliottBar(bar: Bar, shape: ElliottShape): { fails: boolean; breaks: boolean } {
  const fails = shape.failDir === 1 ? bar.c > shape.invalidation : bar.c < shape.invalidation;
  const breaks = !fails && (shape.breakDir === 1 ? bar.c > shape.breakLevel : bar.c < shape.breakLevel);
  return { fails, breaks };
}

/** Finalizes a validated Elliott shape into a `PatternHit` at `(status, endIdx)`. */
export function finalizeElliott(
  bars: Bar[],
  ctx: SeriesContext,
  pts: readonly Pivot[],
  shape: ElliottShape,
  status: PatternStatus,
  endIdx: number,
): PatternHit {
  const vol = classicVolume(bars, ctx, status, endIdx);
  const score = clamp01(shape.baseScore * (1 - ctx.cfg.score.volume) + ctx.cfg.score.volume * vol);
  return {
    kind: 'classic',
    name: shape.name,
    bias: shape.bias,
    status,
    startIdx: pts[0].idx,
    endIdx,
    points: pts.map((p, i) => ({ idx: p.idx, price: p.price, role: shape.roles[i] })),
    ...positiveTarget(shape.target),
    invalidation: shape.invalidation,
    score,
  };
}

/** Builds a full `PatternHit` for a consecutive pivot tuple, or returns null when it fails rules. */
export function buildElliott(
  bars: Bar[],
  ctx: SeriesContext,
  ewo: readonly number[],
  scaleK: number,
  variant: ElliottHitVariant,
  pts: readonly Pivot[],
): PatternHit | null {
  const shape = checkElliottShape(bars, ctx, ewo, scaleK, variant, pts);
  if (!shape) return null;
  const last = pts[pts.length - 1];
  const { status, endIdx } = resolveStatus(bars, {
    forming: last.confirmedAt < 0,
    from: last.idx + 1,
    baseEnd: last.idx,
    fails: j => evalElliottBar(bars[j], shape).fails,
    breaks: j => evalElliottBar(bars[j], shape).breaks,
  });
  return finalizeElliott(bars, ctx, pts, shape, status, endIdx);
}

export const ELLIOTT_VARIANTS: readonly { variant: ElliottHitVariant; len: number }[] = [
  { variant: 'wave3_setup', len: 3 },
  { variant: 'wave5_setup', len: 5 },
  { variant: 'impulse', len: 6 },
  { variant: 'zigzag', len: 4 },
];

export const elliottDetector: Detector = {
  name: 'elliott',
  kind: 'classic',
  detect(bars, ctx) {
    const ewo = elliottWaveOscillator(bars, ctx.cfg.elliott.ewoFast, ctx.cfg.elliott.ewoSlow);
    const hits: PatternHit[] = [];
    for (const { k, pivots } of ctx.pivots) {
      for (const { variant, len } of ELLIOTT_VARIANTS) {
        for (let i = 0; i + len - 1 < pivots.length; i++) {
          const hit = buildElliott(bars, ctx, ewo, k, variant, pivots.slice(i, i + len));
          if (hit) hits.push(hit);
        }
      }
    }
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
