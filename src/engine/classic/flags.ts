// Flags and pennants (spec §5.3), described for a bull: a pole of at least poleMinAtr × ATR, then 5–20 bars on
// lighter volume, retracing at most half the pole, under a falling line through the swing highs and over a line
// through the swing lows that runs parallel (flag) or rises (pennant). Found from bars, not zigzag pivots
// (Deviation 3): a pole top followed by a pullback under k × ATR never becomes a pivot, and it leaves the pivot list
// once price breaks out.
import type { Bar, PatternHit, PatternStatus } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import { beyond, lineAt, type Line } from '../util/geometry';
import { mergeDuplicates } from '../util/merge';
import { classicScore, classicVolume, positiveTarget } from '../util/score';

/**
 * The bars as a bull flag sees them. A bear flag is a bull flag of the negated prices, so the bear view is
 * `hi = −l`, `lo = −h`, `cl = −c`, and every price it reports is multiplied back by `s = −1`.
 */
export type FlagView = { s: 1 | -1; hi: Float64Array; lo: Float64Array; cl: Float64Array };
type View = FlagView;

export type PreparedFlagData = {
  bull: FlagView; bear: FlagView; cumVol: Float64Array; lowArg: Int32Array; highArg: Int32Array;
};

/** The pole from its start `b` (lowest `lo`) to its end `t` (highest `hi`), the ATR at `b` and the invalidation level. */
type Pole = { b: number; t: number; a: number; height: number; invalidation: number };

/** A valid flag window: its form, its lines, how many swing highs and lows they were fitted to, and its lowest low. */
type Window = { form: 'flag' | 'pennant'; U: Line; L: Line; nh: number; nl: number; minLo: number };

/** Least-squares sums over points added one at a time, centred on (x0, y0) so they stay small and well conditioned. */
type Fit = { x0: number; y0: number; k: number; su: number; sv: number; suu: number; suv: number };

const newFit = (x0: number, y0: number): Fit => ({ x0, y0, k: 0, su: 0, sv: 0, suu: 0, suv: 0 });

function addPoint(f: Fit, x: number, y: number): void {
  const u = x - f.x0, v = y - f.y0;
  f.k++; f.su += u; f.sv += v; f.suu += u * u; f.suv += u * v;
}

/** The least-squares line through the added points (at least two, at distinct x). */
function fitOf(f: Fit): Line {
  const slope = (f.k * f.suv - f.su * f.sv) / (f.k * f.suu - f.su * f.su);
  return { slope, intercept: f.y0 + (f.sv - slope * f.su) / f.k - slope * f.x0 };
}

/** For each t ≥ 1, the earliest index of the smallest `a[x]` over x in [t − w, t − 1] (clamped at 0): a monotonic deque, O(n). */
function priorArgMin(a: Float64Array, w: number): Int32Array {
  const out = new Int32Array(a.length), q = new Int32Array(a.length);
  let head = 0, tail = 0;                          // q[head..tail): rising indices with non-decreasing values
  for (let t = 1; t < a.length; t++) {
    const x = t - 1;
    while (tail > head && a[q[tail - 1]] > a[x]) tail--;   // an equal earlier value stays in front
    q[tail++] = x;
    if (q[head] < t - w) head++;
    out[t] = q[head];
  }
  return out;
}

/** The hit for window `w` of `pole`, ending at `endIdx` with `status`, in the bars' own prices. */
function buildHit(bars: Bar[], ctx: SeriesContext, v: View, pole: Pole, highs: number[], lows: number[],
  w: Window, status: PatternStatus, endIdx: number): PatternHit {
  const { s, hi, lo } = v, { b, t, a, height } = pole;
  let residual = 0;
  for (let k = 0; k < w.nh; k++) residual += Math.abs(hi[highs[k]] - lineAt(w.U, highs[k]));
  for (let k = 0; k < w.nl; k++) residual += Math.abs(lo[lows[k]] - lineAt(w.L, lows[k]));
  const fit = 1 - residual / (w.nh + w.nl) / (ctx.cfg.lines.touchTolAtr * a);
  const shape = 1 - (hi[t] - w.minLo) / height / ctx.cfg.flag.maxRetrace;
  // `U` runs from the pole end through the swings on the pole's side: the highs of a bull flag, the lows of a bear one.
  // Roles are geometric (`upper` through the highs) in both directions.
  const uLine = { from: { idx: t, price: s * lineAt(w.U, t) }, to: { idx: endIdx, price: s * lineAt(w.U, endIdx) } };
  const lLine = { from: { idx: lows[0], price: s * lineAt(w.L, lows[0]) }, to: { idx: endIdx, price: s * lineAt(w.L, endIdx) } };
  return {
    kind: 'classic', name: `${s > 0 ? 'bull' : 'bear'}_${w.form}`, bias: s > 0 ? 'bullish' : 'bearish', status,
    startIdx: b, endIdx,
    points: [{ idx: b, price: s * lo[b], role: 'pole_start' }, { idx: t, price: s * hi[t], role: 'pole_end' }],
    lines: s > 0 ? [{ ...uLine, role: 'upper' }, { ...lLine, role: 'lower' }] : [{ ...lLine, role: 'upper' }, { ...uLine, role: 'lower' }],
    ...positiveTarget(s * (lineAt(w.U, endIdx) + height)), invalidation: s * pole.invalidation,
    score: classicScore(ctx.cfg, fit, shape, classicVolume(bars, ctx, status, endIdx)),
  };
}

/** Evaluates a single pole top `t` in view `v` against prefix length `n`; returns the hit if any. */
export function scanFlagPole(
  bars: Bar[], ctx: SeriesContext, v: FlagView, poleStart: Int32Array, priorTop: Int32Array,
  cumVol: Float64Array, t: number, n: number,
): PatternHit | null {
  const { poleMinAtr, minBars, maxBars, maxRetrace } = ctx.cfg.flag;
  const { hi, lo, cl } = v;
  if (!(hi[t] > hi[priorTop[t]])) return null;
  const b = poleStart[t], a = ctx.atr[b], height = hi[t] - lo[b];
  if (!(a > 0) || !(height >= poleMinAtr * a)) return null;
  const pole: Pole = { b, t, a, height, invalidation: hi[t] - maxRetrace * height };
  const poleVol = (cumVol[t + 1] - cumVol[b]) / (t - b + 1), f = ctx.cfg.lines.flatSlopeAtr * a;
  const highs = [t], lows: number[] = [], U = newFit(t, hi[t]), L = newFit(t, hi[t]);
  addPoint(U, t, hi[t]);
  let minLo = Infinity, last: Window | null = null;

  // Window j holds the flag bars t+1 … j−1; bar y = j − 1 has just joined it.
  for (let j = t + 2, jEnd = Math.min(t + maxBars + 1, n); j <= jEnd; j++) {
    const y = j - 1;
    // A higher high ends the walk with no hit; for y ≤ t + minBars this is the pole end's look-ahead.
    if (hi[y] > hi[t]) break;
    // Every later window holds bar y, so none of them is valid; an earlier valid one has already failed on y.
    if (lo[y] < pole.invalidation) break;
    minLo = Math.min(minLo, lo[y]);
    const x = j - 2;                             // x + 1 = y is in the flag, so x's swing test is now decidable
    if (x > t) {
      if (hi[x] > hi[x - 1] && hi[x] >= hi[y]) { highs.push(x); addPoint(U, x, hi[x]); }
      if (lo[x] < lo[x - 1] && lo[x] <= lo[y]) { lows.push(x); addPoint(L, x, lo[x]); }
    }
    if (j <= t + minBars) continue;

    const lines = highs.length >= 2 && lows.length >= 2 ? { U: fitOf(U), L: fitOf(L) } : null;
    let win: Window | null = null;
    if (lines && lines.U.slope <= -f) {
      const form = Math.abs(lines.U.slope - lines.L.slope) <= f ? 'flag' : lines.L.slope >= f ? 'pennant' : null;
      // Every flag low is already ≥ the invalidation (the break above), so the retracement is within maxRetrace.
      if (form && (cumVol[j] - cumVol[t + 1]) / (j - 1 - t) < poleVol) {
        win = { form, ...lines, nh: highs.length, nl: lows.length, minLo };
        last = win;
      }
    }
    if (j === n) {
      if (win) return buildHit(bars, ctx, v, pole, highs, lows, win, 'confirmed', n - 1);
      break;
    }
    if (last && lo[j] < pole.invalidation) {
      return buildHit(bars, ctx, v, pole, highs, lows, last, 'failed', j);
    }
    if (lines && beyond(cl[j], lineAt(lines.U, j), 1)) {
      if (win) return buildHit(bars, ctx, v, pole, highs, lows, win, 'breakout', j);
      break;
    }
  }
  return null;
}

/** Precomputes causal views, volume prefix sums, and monotonic deque argmins once for the full series. */
export function prepareFlagData(bars: readonly Bar[], poleMaxBars: number): PreparedFlagData {
  const n = bars.length, cumVol = new Float64Array(n + 1);
  const bull: FlagView = { s: 1, hi: new Float64Array(n), lo: new Float64Array(n), cl: new Float64Array(n) };
  const bear: FlagView = { s: -1, hi: new Float64Array(n), lo: new Float64Array(n), cl: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    const { h, l, c, v } = bars[i];
    bull.hi[i] = h; bull.lo[i] = l; bull.cl[i] = c;
    bear.hi[i] = -l; bear.lo[i] = -h; bear.cl[i] = -c;
    cumVol[i + 1] = cumVol[i] + v;
  }
  const lowArg = priorArgMin(bull.lo, poleMaxBars), highArg = priorArgMin(bear.lo, poleMaxBars);
  return { bull, bear, cumVol, lowArg, highArg };
}

/**
 * Bull flags and pennants of view `v` (bear ones in the bear view). `poleStart[t]` is the earliest lowest `lo` and
 * `priorTop[t]` an index of the highest `hi` over the poleMaxBars bars before t; `cumVol` is the volume prefix sum.
 */
function scanView(bars: Bar[], ctx: SeriesContext, v: View, poleStart: Int32Array, priorTop: Int32Array,
  cumVol: Float64Array, hits: PatternHit[]): void {
  const { minBars } = ctx.cfg.flag, n = bars.length;
  for (let t = 1; t <= n - minBars - 1; t++) {
    const hit = scanFlagPole(bars, ctx, v, poleStart, priorTop, cumVol, t, n);
    if (hit) hits.push(hit);
  }
}

export const flagsDetector: Detector = {
  name: 'flags',
  kind: 'classic',
  detect(bars, ctx) {
    const { bull, bear, cumVol, lowArg, highArg } = prepareFlagData(bars, ctx.cfg.flag.poleMaxBars);
    const hits: PatternHit[] = [];
    scanView(bars, ctx, bull, lowArg, highArg, cumVol, hits);
    scanView(bars, ctx, bear, highArg, lowArg, cumVol, hits);
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
