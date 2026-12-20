// Causal multi-scale Beam-Search Elliott Wave parser for live chart analysis & Auto-Fibonacci projections.
import type { Bar } from '../../shared/types';
import { DEFAULTS } from '../config';
import type { SeriesContext } from '../context';
import { atr as calcAtr } from '../indicators/volatility';
import { zigzag, type Pivot, type PivotSet } from '../pivots/zigzag';
import { elliottWaveOscillator } from './ewo';
import { buildElliottProjection, type FibScale } from './projections';
import { checkImpulseAxioms, checkZigzagAxioms, findFinerPivots, scoreImpulse, scoreZigzag } from './rules';
import type { ElliottAnalysis, ElliottConfig, WaveCount, WavePoint, WaveStage } from './types';

export type AnalyzeElliottOptions = {
  /** ATR zigzag scales to evaluate (default `DEFAULTS.pivotScales` = `[2, 3.5, 6]`). */
  scales?: readonly number[];
  /** Include 3-wave Corrective Zigzags alongside 5-wave Impulses (default `true`). */
  includeZigzag?: boolean;
  /** Partial overrides for Elliott rules/scoring. */
  cfg?: Partial<ElliottConfig>;
  /** ATR period when `ctx` is not supplied (default `DEFAULTS.atrPeriod`). */
  atrPeriod?: number;
  /** Fibonacci projection scale: `'log'` (percentage/geometric, default) or `'linear'`. */
  fibScale?: FibScale;
  /** Optional precomputed engine context to reuse ATR & pivots. */
  ctx?: SeriesContext;
};

const MAX_RECENT_PIVOTS = 26;
const IMPULSE_LABELS = ['0', '1', '2', '3', '4', '5'] as const;
const ZIGZAG_LABELS = ['0', 'A', 'B', 'C'] as const;

export function degreeLabelFor(k: number): string {
  if (k <= 2.5) return 'Minor';
  if (k <= 4.5) return 'Intermediate';
  return 'Primary';
}

/**
 * Checks that skipping intermediate pivots between `a` and `b` in `pivots` preserves true local extremeness:
 * no skipped pivot of `a`'s type exceeds `a`, and no skipped pivot of `b`'s type exceeds `b`.
 */
function validSkipLeg(pivots: readonly Pivot[], aIdx: number, bIdx: number): boolean {
  const a = pivots[aIdx], b = pivots[bIdx];
  const up = a.type === 'L' && b.type === 'H';
  if (!up && !(a.type === 'H' && b.type === 'L')) return false;
  for (let i = aIdx + 1; i < bIdx; i++) {
    const p = pivots[i];
    if (up) {
      if (p.type === 'L' && p.price < a.price) return false;
      if (p.type === 'H' && p.price > b.price) return false;
    } else {
      if (p.type === 'H' && p.price > a.price) return false;
      if (p.type === 'L' && p.price < b.price) return false;
    }
  }
  return true;
}

/** Enumerates pivot index chains of length `minLen..maxLen` ending at `endIdx`, skipping at most `maxSkip` noise pairs. */
function enumerateChainsEndingAt(
  pivots: readonly Pivot[],
  endIdx: number,
  minLen: number,
  maxLen: number,
  maxSkip: number,
): number[][] {
  const out: number[][] = [];
  const stepOptions = maxSkip > 0 ? [1, 3] : [1];

  const dfs = (rev: number[], skipsUsed: number): void => {
    const len = rev.length;
    if (len >= minLen) {
      out.push([...rev].reverse());
    }
    if (len >= maxLen) return;
    const cur = rev[len - 1];
    for (const step of stepOptions) {
      const nextSkip = skipsUsed + (step > 1 ? 1 : 0);
      if (nextSkip > maxSkip) continue;
      const prev = cur - step;
      if (prev < 0) continue;
      if (step > 1 && !validSkipLeg(pivots, prev, cur)) continue;
      rev.push(prev);
      dfs(rev, nextSkip);
      rev.pop();
    }
  };

  dfs([endIdx], 0);
  return out;
}

function impulseStage(pts: readonly Pivot[]): WaveStage {
  const last = pts[pts.length - 1];
  const unconfirmed = last.confirmedAt < 0;
  switch (pts.length) {
    case 3: return unconfirmed ? 'forming_w2' : 'forming_w3';
    case 4: return unconfirmed ? 'forming_w3' : 'forming_w4';
    case 5: return unconfirmed ? 'forming_w4' : 'forming_w5';
    default: return unconfirmed ? 'forming_w5' : 'complete_impulse';
  }
}

function zigzagStage(pts: readonly Pivot[]): WaveStage {
  const last = pts[pts.length - 1];
  const unconfirmed = last.confirmedAt < 0;
  return pts.length === 3 ? (unconfirmed ? 'forming_b' : 'forming_c') : (unconfirmed ? 'forming_c' : 'complete_zigzag');
}

function invalidationFor(kind: 'impulse' | 'zigzag', stage: WaveStage, pts: readonly Pivot[]): number {
  if (kind === 'impulse') {
    if (stage === 'forming_w2' || stage === 'forming_w3') return pts[0].price;
    if (stage === 'forming_w4' || stage === 'forming_w5') return pts[1].price;
    return pts[pts.length - 1].price;
  }
  if (stage === 'forming_b') return pts[0].price;
  if (stage === 'forming_c') return pts[2].price;
  return pts[pts.length - 1].price;
}

function checkLiveInvalidation(
  bars: readonly Bar[],
  atr: readonly number[],
  dir: 1 | -1,
  stage: WaveStage,
  pts: readonly Pivot[],
  invalidation: number,
  tolAtr: number,
): number | undefined {
  const lastIdx = pts[pts.length - 1].idx;
  // A completed count expects price to turn back from its terminal extreme, so a close past that extreme, on in `dir`, fails it;
  // a forming count still runs in `dir` and fails the other way.
  const complete = stage === 'complete_impulse' || stage === 'complete_zigzag';
  const checkAgainstDir = complete ? -dir : dir;
  for (let i = lastIdx + 1; i < bars.length; i++) {
    const a = atr[i] > 0 ? atr[i] : 0;
    const tol = tolAtr * a;
    if (checkAgainstDir === 1 ? bars[i].c < invalidation - tol : bars[i].c > invalidation + tol) {
      return i;
    }
  }
  return undefined;
}

function toWavePoints(pts: readonly Pivot[], labels: readonly string[]): WavePoint[] {
  return pts.map((p, i) => ({
    idx: p.idx,
    price: p.price,
    label: labels[i],
    confirmed: p.confirmedAt >= 0,
    confirmedAt: p.confirmedAt,
  }));
}

function isDistinctCount(a: WaveCount, b: WaveCount): boolean {
  if (a.kind !== b.kind || a.dir !== b.dir || a.stage !== b.stage) return true;
  if (a.points.length !== b.points.length) return true;
  let diffs = 0;
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i].idx !== b.points[i].idx) diffs++;
  }
  return diffs >= 2;
}

type RankedCandidate = { count: WaveCount; rank: number };

/**
 * Analyzes `bars` causally and returns the Top-2 (Primary + Alternate) active Elliott Wave counts
 * along with the context-aware Auto-Fibonacci price projection for the Primary count.
 */
export function analyzeElliott(bars: readonly Bar[], opts: AnalyzeElliottOptions = {}): ElliottAnalysis {
  const n = bars.length;
  const cfg: ElliottConfig = { ...DEFAULTS.elliott, ...opts.cfg };
  if (n < 6) return { primary: null, alternate: null, projection: null, ewo: [] };

  const atrArr = opts.ctx ? opts.ctx.atr : calcAtr([...bars], opts.atrPeriod ?? DEFAULTS.atrPeriod);
  const ewo = elliottWaveOscillator(bars, cfg.ewoFast, cfg.ewoSlow);
  const scales = opts.scales && opts.scales.length > 0 ? opts.scales : (opts.ctx ? opts.ctx.cfg.pivotScales : DEFAULTS.pivotScales);
  const pivotSets: PivotSet[] = opts.ctx && !opts.scales
    ? opts.ctx.pivots
    : scales.map(k => ({ k, pivots: zigzag([...bars], atrArr, k) }));
  const includeZigzag = opts.includeZigzag !== false;

  const visualMinScore = opts.cfg?.minScore ?? Math.min(cfg.minScore, 0.45);
  const candidates: RankedCandidate[] = [];

  for (const set of pivotSets) {
    const raw = set.pivots;
    if (raw.length < 3) continue;
    const tail = raw.length > MAX_RECENT_PIVOTS ? raw.slice(-MAX_RECENT_PIVOTS) : raw;
    const m = tail.length;
    const finer = findFinerPivots(pivotSets, set.k);

    // Anchor at the latest pivot (including live forming leg) or the latest confirmed pivot (m - 2).
    const anchors = m >= 4 ? [m - 1, m - 2] : [m - 1];
    for (const endIdx of anchors) {
      const impulseChains = enumerateChainsEndingAt(tail, endIdx, 3, 6, cfg.maxSkip);
      for (const chain of impulseChains) {
        const pts = chain.map(i => tail[i]);
        const chk = checkImpulseAxioms(bars, atrArr, pts, cfg);
        if (!chk) continue;
        const breakdown = scoreImpulse(pts, chk, ewo, finer);
        if (breakdown.total < visualMinScore) continue;
        const stage = impulseStage(pts);
        const invalidation = invalidationFor('impulse', stage, pts);
        const invalidatedAt = checkLiveInvalidation(bars, atrArr, chk.dir, stage, pts, invalidation, cfg.wickOverlapTolAtr);
        const count: WaveCount = {
          kind: 'impulse',
          dir: chk.dir,
          degree: set.k,
          degreeLabel: degreeLabelFor(set.k),
          stage,
          points: toWavePoints(pts, IMPULSE_LABELS),
          score: breakdown.total,
          breakdown,
          invalidation,
          invalidated: invalidatedAt !== undefined,
          ...(invalidatedAt !== undefined ? { invalidatedAt } : {}),
        };
        const freshness = endIdx === m - 1 ? 0.05 : 0;
        const richness = 0.045 * (pts.length - 3);
        const invPenalty = count.invalidated ? -0.45 : 0;
        candidates.push({ count, rank: breakdown.total + freshness + richness + 0.03 + invPenalty });
      }

      if (includeZigzag) {
        const zzChains = enumerateChainsEndingAt(tail, endIdx, 3, 4, cfg.maxSkip);
        for (const chain of zzChains) {
          const pts = chain.map(i => tail[i]);
          const chk = checkZigzagAxioms(bars, atrArr, pts, cfg);
          if (!chk) continue;
          const breakdown = scoreZigzag(pts, chk, ewo, finer);
          if (breakdown.total < visualMinScore) continue;
          const stage = zigzagStage(pts);
          const invalidation = invalidationFor('zigzag', stage, pts);
          const invalidatedAt = checkLiveInvalidation(bars, atrArr, chk.dir, stage, pts, invalidation, cfg.wickOverlapTolAtr);
          const count: WaveCount = {
            kind: 'zigzag',
            dir: chk.dir,
            degree: set.k,
            degreeLabel: degreeLabelFor(set.k),
            stage,
            points: toWavePoints(pts, ZIGZAG_LABELS),
            score: breakdown.total,
            breakdown,
            invalidation,
            invalidated: invalidatedAt !== undefined,
            ...(invalidatedAt !== undefined ? { invalidatedAt } : {}),
          };
          const freshness = endIdx === m - 1 ? 0.05 : 0;
          const richness = 0.04 * (pts.length - 3);
          const invPenalty = count.invalidated ? -0.45 : 0;
          candidates.push({ count, rank: breakdown.total + freshness + richness + invPenalty });
        }
      }
    }
  }

  if (candidates.length === 0) return { primary: null, alternate: null, projection: null, ewo };

  candidates.sort((a, b) =>
    b.rank - a.rank
    || b.count.points.length - a.count.points.length
    || b.count.degree - a.count.degree,
  );

  const primary = candidates[0].count;
  let alternate: WaveCount | null = null;
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i].count;
    if (!c.invalidated && isDistinctCount(primary, c)) {
      alternate = c;
      break;
    }
  }

  const projection = buildElliottProjection(primary, opts.fibScale ?? 'log');
  return { primary, alternate, projection, ewo };
}
