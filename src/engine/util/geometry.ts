import type { Pt } from '../../shared/types';

/** `price = slope · idx + intercept`, with `idx` the 0-based bar index. */
export type Line = { slope: number; intercept: number };

/**
 * Least-squares line through the points, with x = idx. Never returns NaN: no points give the zero line,
 * and points that all share one idx give a flat line at their mean price.
 */
export function fitLine(pts: Pt[]): Line {
  const n = pts.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.idx; my += p.price; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0;
  for (const p of pts) { const dx = p.idx - mx; sxx += dx * dx; sxy += dx * (p.price - my); }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { slope, intercept: my - slope * mx };
}

/** The line through `a` and `b`. A vertical pair (same idx) gives the flat line at `a.price`. */
export function lineThrough(a: Pt, b: Pt): Line {
  const slope = b.idx === a.idx ? 0 : (b.price - a.price) / (b.idx - a.idx);
  return { slope, intercept: a.price - slope * a.idx };
}

export function lineAt(line: Line, x: number): number {
  return line.slope * x + line.intercept;
}

/** The float noise `beyond` allows, relative to the line value's magnitude. */
const LINE_EPS = 1e-9;

/**
 * Whether `price` lies beyond the line value `level` on `side` (1 above, −1 below) by more than float noise,
 * `LINE_EPS × |level|`; NaN is never beyond. A line fitted through two pivots passes through them only up to
 * rounding, so a bar that closes at its pivot's extreme must not cross the line by its last bit; any larger distance
 * still counts, however small. Every comparison of a price with a fitted line (the lines, flags and trendlines
 * detectors, the head and shoulders neckline) goes through it.
 */
export function beyond(price: number, level: number, side: 1 | -1): boolean {
  return side * (price - level) > LINE_EPS * Math.abs(level);
}

/**
 * Least-squares parabola `y = a·x² + b·x + c`; `r2 = 1 − SSres/SStot` (at most 1), or 0 when `SStot` is zero
 * up to float noise, so a constant window gives `r2 = 0` whatever its price.
 * With fewer than three distinct x the parabola is undetermined, so it returns the flat mean with `r2 = 0`.
 * x is centred on `xs[0]` while the normal equations are solved, then `a`, `b`, `c` are converted back.
 */
export function quadFit(xs: number[], ys: number[]): { a: number; b: number; c: number; r2: number } {
  const n = xs.length;
  if (n === 0) return { a: 0, b: 0, c: 0, r2: 0 };
  let my = 0;
  for (let i = 0; i < n; i++) my += ys[i];
  my /= n;
  let d1 = xs[0], d2 = NaN, distinct = 1;
  for (let i = 1; i < n; i++) {
    const x = xs[i];
    if (x !== d1 && x !== d2) {
      if (++distinct >= 3) break;
      d2 = x;
    }
  }
  if (distinct < 3) return { a: 0, b: 0, c: my, r2: 0 };

  // Normal equations in u = x − x0 for y = A·u² + B·u + C, as an augmented 3×4 matrix.
  const x0 = xs[0];
  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (let i = 0; i < n; i++) {
    const u = xs[i] - x0, u2 = u * u, y = ys[i];
    s1 += u; s2 += u2; s3 += u2 * u; s4 += u2 * u2;
    t0 += y; t1 += u * y; t2 += u2 * y;
  }
  const m = [[s4, s3, s2, t2], [s3, s2, s1, t1], [s2, s1, n, t0]];
  for (let col = 0; col < 3; col++) {
    let p = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[p][col])) p = r;
    [m[col], m[p]] = [m[p], m[col]];
    for (let r = col + 1; r < 3; r++) {
      const f = m[r][col] / m[col][col];
      for (let k = col; k < 4; k++) m[r][k] -= f * m[col][k];
    }
  }
  const C = m[2][3] / m[2][2];
  const B = (m[1][3] - m[1][2] * C) / m[1][1];
  const A = (m[0][3] - m[0][1] * B - m[0][2] * C) / m[0][0];

  let ssRes = 0, ssTot = 0;
  for (let i = 0; i < n; i++) {
    const u = xs[i] - x0, e = ys[i] - (A * u * u + B * u + C), d = ys[i] - my;
    ssRes += e * e; ssTot += d * d;
  }
  // A constant non-integer window leaves SStot at float noise (~1e-23), not 0, and the ratio of two noises is
  // meaningless, so SStot below 1e-20 · n · max(1, mean²) counts as zero.
  const flat = ssTot <= 1e-20 * n * Math.max(1, my * my);
  return { a: A, b: B - 2 * A * x0, c: A * x0 * x0 - B * x0 + C, r2: flat ? 0 : Math.min(1, 1 - ssRes / ssTot) };
}
