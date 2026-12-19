// Triangles, wedges, rectangles and channels (spec §5.3): over the last 5–6 pivots, a least-squares line through
// the highs and one through the lows that every pivot touches and every close stays between, named by their slopes.
import type { Bar, Bias, PatternHit, PatternStatus } from '../../shared/types';
import type { Detector, SeriesContext } from '../context';
import type { Pivot } from '../pivots/zigzag';
import { beyond, fitLine, lineAt, type Line } from '../util/geometry';
import { resolveStatus } from '../util/lifecycle';
import { mergeDuplicates } from '../util/merge';
import { classicScore, classicVolume, positiveTarget } from '../util/score';

export type LinesShape = {
  U: Line; L: Line; tol: number; residual: number; name: string; baseBias: Bias;
  lowInv: number; highInv: number; height: number;
};

type Slope = 'flat' | 'rising' | 'falling';
type Shape = { upper: Slope; lower: Slope; also?: 'converging' | 'parallel'; name: string; bias: Bias };

/**
 * The first row matching both slopes and `also` names the pattern, with `f` = flatSlopeAtr × ATR and
 * `d` = upper slope − lower slope: converging when `d < −f`, parallel when `|d| ≤ f`. Converging rows also need
 * the apex ahead of the last pivot. A falling upper over a rising lower always converges, so the symmetric
 * triangle's `also` matches nothing fewer and only marks it for the apex rule. The rectangle is parallel too: two flat
 * lines with `|d| > f` (converging or diverging) match no row and are not reported. `buildLines` also bounds a
 * rectangle's drift and height (spec §3.5).
 */
const SHAPES: Shape[] = [
  { upper: 'flat', lower: 'flat', also: 'parallel', name: 'rectangle', bias: 'neutral' },
  { upper: 'flat', lower: 'rising', also: 'converging', name: 'ascending_triangle', bias: 'bullish' },
  { upper: 'falling', lower: 'flat', also: 'converging', name: 'descending_triangle', bias: 'bearish' },
  { upper: 'falling', lower: 'rising', also: 'converging', name: 'symmetric_triangle', bias: 'neutral' },
  { upper: 'rising', lower: 'rising', also: 'converging', name: 'rising_wedge', bias: 'bearish' },
  { upper: 'falling', lower: 'falling', also: 'converging', name: 'falling_wedge', bias: 'bullish' },
  { upper: 'rising', lower: 'rising', also: 'parallel', name: 'ascending_channel', bias: 'bullish' },
  { upper: 'falling', lower: 'falling', also: 'parallel', name: 'descending_channel', bias: 'bearish' },
];

/** Flat when `|s| < f`, rising when `s ≥ f`, falling otherwise (`s ≤ −f`). */
function slopeOf(s: number, f: number): Slope {
  return Math.abs(s) < f ? 'flat' : s >= f ? 'rising' : 'falling';
}

/** The matching row of SHAPES for the lines `U` over `L`, or undefined when none matches. */
function classify(U: Line, L: Line, f: number): Shape | undefined {
  const upper = slopeOf(U.slope, f), lower = slopeOf(L.slope, f), d = U.slope - L.slope;
  return SHAPES.find(s => s.upper === upper && s.lower === lower
    && (s.also === undefined || (s.also === 'converging' ? d < -f : Math.abs(d) <= f)));
}

export function checkLinesShape(bars: Bar[], ctx: SeriesContext, win: Pivot[]): LinesShape | null {
  const { touchTolAtr, flatSlopeAtr, minTouches, rectMaxDriftAtr, rectMinHeightAtr } = ctx.cfg.lines;
  const first = win[0], last = win[win.length - 1], a = ctx.atr[last.idx];
  const highs = win.filter(p => p.type === 'H'), lows = win.filter(p => p.type === 'L');
  // Every pivot must touch its own line, so the window size is the touch count.
  if (!(a > 0) || win.length < minTouches || highs.length < 2 || lows.length < 2) return null;

  const U = fitLine(highs), L = fitLine(lows), tol = touchTolAtr * a;
  let residual = 0;
  for (const p of win) {
    const r = Math.abs(p.price - lineAt(p.type === 'H' ? U : L, p.idx));
    if (r > tol) return null;
    residual += r;
  }
  const shape = classify(U, L, flatSlopeAtr * a);
  if (shape === undefined) return null;
  if (shape.name === 'rectangle') {
    // Flat is a slope, not a level: a band that drifts far over its span is a channel, and a thin one is noise.
    const span = last.idx - first.idx, drift = rectMaxDriftAtr * a;
    if (!(Math.abs(U.slope) * span <= drift) || !(Math.abs(L.slope) * span <= drift)) return null;
    if (!(lineAt(U, first.idx) - lineAt(L, first.idx) >= rectMinHeightAtr * a)) return null;
  }
  if (shape.also === 'converging' && !((L.intercept - U.intercept) / (U.slope - L.slope) > last.idx)) return null;
  // All closes inside the lines (spec §5.3): the touch tolerance does not widen them, only float noise does.
  for (let x = first.idx; x <= last.idx; x++) {
    if (beyond(bars[x].c, lineAt(L, x), -1) || beyond(bars[x].c, lineAt(U, x), 1)) return null;
  }
  return {
    U, L, tol, residual, name: shape.name, baseBias: shape.bias,
    lowInv: lineAt(L, last.idx), highInv: lineAt(U, last.idx),
    height: lineAt(U, first.idx) - lineAt(L, first.idx),
  };
}

export function finalizeLines(
  bars: Bar[], ctx: SeriesContext, win: Pivot[], s: LinesShape, status: PatternStatus, endIdx: number,
): PatternHit {
  const first = win[0], b = s.baseBias;
  const up = (j: number) => beyond(bars[j].c, lineAt(s.U, j), 1);
  // A neutral pattern takes its bias from its breakout direction; until it breaks out it has no target or invalidation.
  const bias: Bias = b !== 'neutral' || status !== 'breakout' ? b : up(endIdx) ? 'bullish' : 'bearish';
  const levels = bias === 'bullish' ? { ...positiveTarget(lineAt(s.U, endIdx) + s.height), invalidation: s.lowInv }
    : bias === 'bearish' ? { ...positiveTarget(lineAt(s.L, endIdx) - s.height), invalidation: s.highInv } : {};
  return {
    kind: 'classic', name: s.name, bias, status,
    startIdx: first.idx, endIdx,
    points: win.map(p => ({ idx: p.idx, price: p.price, role: p.type === 'H' ? 'touch_high' : 'touch_low' })),
    lines: [
      { from: { idx: first.idx, price: lineAt(s.U, first.idx) }, to: { idx: endIdx, price: lineAt(s.U, endIdx) }, role: 'upper' },
      { from: { idx: first.idx, price: lineAt(s.L, first.idx) }, to: { idx: endIdx, price: lineAt(s.L, endIdx) }, role: 'lower' },
    ],
    ...levels,
    score: classicScore(ctx.cfg, 1 - s.residual / win.length / s.tol, win.length >= 6 ? 1 : 0.5, classicVolume(bars, ctx, status, endIdx)),
  };
}

/** The pattern formed by the consecutive pivots `win`, or null when they fail the line rules. */
export function buildLines(bars: Bar[], ctx: SeriesContext, win: Pivot[]): PatternHit | null {
  const s = checkLinesShape(bars, ctx, win);
  if (!s) return null;
  const last = win[win.length - 1], b = s.baseBias;
  const up = (j: number) => beyond(bars[j].c, lineAt(s.U, j), 1), down = (j: number) => beyond(bars[j].c, lineAt(s.L, j), -1);
  const { status, endIdx } = resolveStatus(bars, {
    forming: last.confirmedAt < 0, from: last.idx + 1, baseEnd: last.idx,
    fails: j => (b === 'bullish' && bars[j].c < s.lowInv) || (b === 'bearish' && bars[j].c > s.highInv),
    breaks: j => (b !== 'bearish' && up(j)) || (b !== 'bullish' && down(j)),
  });
  return finalizeLines(bars, ctx, win, s, status, endIdx);
}

export const linesDetector: Detector = {
  name: 'lines',
  kind: 'classic',
  detect(bars, ctx) {
    const hits: PatternHit[] = [];
    for (const { pivots } of ctx.pivots) {
      for (let e = 4; e < pivots.length; e++) {
        for (const w of ctx.cfg.lines.windowSizes) {
          if (e - w + 1 < 0) continue;
          const hit = buildLines(bars, ctx, pivots.slice(e - w + 1, e + 1));
          if (hit) hits.push(hit);
        }
      }
    }
    return mergeDuplicates(hits, ctx.cfg.mergeOverlap);
  },
};
