import type { Bar } from '../../src/shared/types';

// Synthetic bars for detector tests. With unit steps every bar's range is 2, so ATR(14) is exactly
// 2.0 from index 14 onward and each ATR-multiple threshold has an exact outcome.

export type SynthOpts = { wick?: number; vol?: number; volAt?: Record<number, number>; start?: number };

/**
 * Closes that walk from each anchor to the next in steps of exactly ±1 per bar, so anchor j sits at
 * index Σ|anchors[m+1] − anchors[m]| for m < j. Throws when a difference is 0 or not an integer.
 */
export function pathCloses(anchors: number[]): number[] {
  const out = anchors.slice(0, 1);
  for (let j = 1; j < anchors.length; j++) {
    const from = anchors[j - 1], d = anchors[j] - from;
    if (d === 0 || !Number.isInteger(d)) throw new Error(`pathCloses: ${from} → ${anchors[j]} is not a non-zero integer step`);
    const s = Math.sign(d);
    for (let x = 1; x <= Math.abs(d); x++) out.push(from + s * x);
  }
  return out;
}

/** `[p+1, p, p+1, …]` of length `count`: a flat stretch inside an anchor list. */
export function osc(p: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => (i % 2 === 0 ? p + 1 : p));
}

/** `n` consecutive Monday–Friday dates as yyyymmdd, from `start` (or the Monday after it, on a weekend). */
export function weekdays(start: number, n: number): number[] {
  const d = new Date(Date.UTC(Math.floor(start / 10000), Math.floor(start / 100) % 100 - 1, start % 100));
  const out: number[] = [];
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Each bar opens at the previous close (bar 0 one step against the first move) with `wick` above and below the body. */
export function barsFromCloses(closes: number[], opts: SynthOpts = {}): Bar[] {
  const { wick = 0.5, vol = 1000, volAt = {}, start = 20200102 } = opts;
  const t = weekdays(start, closes.length);
  return closes.map((c, i) => {
    const o = i > 0 ? closes[i - 1] : closes.length > 1 ? c - Math.sign(closes[1] - c) : c;
    return { t: t[i], o, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, c, v: volAt[i] ?? vol };
  });
}

export function synth(anchors: number[], opts?: SynthOpts): Bar[] {
  return barsFromCloses(pathCloses(anchors), opts);
}

/** `n` bars with o = h = l = c = `price` and v = 1000. */
export function flatBars(price: number, n: number): Bar[] {
  return weekdays(20200102, n).map(t => ({ t, o: price, h: price, l: price, c: price, v: 1000 }));
}

/** Candle-test context: 26 bars closing from 125 ('down') or 75 ('up') to 100, each with body 1 and range 2. */
export function trendBars(dir: 'down' | 'up'): Bar[] {
  return synth(dir === 'down' ? [125, 100] : [75, 100]);
}

/** `base` followed by one bar per row `[o, h, l, c, v = 1000]`, dated on the weekdays after `base`'s last `t`. */
export function appendBars(base: Bar[], rows: [number, number, number, number, number?][]): Bar[] {
  const last = base.at(-1)?.t;
  const t = last === undefined ? weekdays(20200102, rows.length)
    : weekdays(last, rows.length + 1).filter(d => d > last).slice(0, rows.length);
  return [...base, ...rows.map(([o, h, l, c, v = 1000], k) => ({ t: t[k], o, h, l, c, v }))];
}

/** Joins the parts and re-stamps `t` with consecutive weekdays from 20200102. */
export function concatBars(...parts: Bar[][]): Bar[] {
  const all = parts.flat(), t = weekdays(20200102, all.length);
  return all.map((b, i) => ({ ...b, t: t[i] }));
}

/** mulberry32: a seeded generator of floats in [0, 1). */
const mulberry32 = (a: number) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * `n` bars of a seeded random walk from `start`, dated on the weekdays from 20150102: each bar opens at the
 * previous close and moves by (r + r + r − 1.5) × 4 %, with wicks up to 1 % beyond the body. Keep it exact:
 * the noise bounds of Plan 1 Task 14 were calibrated with it.
 */
export function randomWalk(seed: number, n: number, start = 1000): Bar[] {
  const r = mulberry32(seed), t = weekdays(20150102, n), out: Bar[] = [];
  let o = start;
  for (let i = 0; i < n; i++) {
    const c = Math.max(1, o * (1 + (r() + r() + r() - 1.5) * 0.04));
    const h = Math.max(o, c) * (1 + r() * 0.01), l = Math.min(o, c) * (1 - r() * 0.01);
    out.push({ t: t[i], o, h, l, c, v: Math.round(1e6 * (0.5 + r())) });
    o = c;
  }
  return out;
}
