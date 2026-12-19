// Context-aware Auto-Fibonacci price projection engine for active Elliott Wave counts.
// Automatically computes the exact retracement or extension levels, shaded target zone, and structural invalidation
// matching the currently developing wave stage. Defaults to log-scale (percentage) Fibonacci so deep moves on stocks
// never project unrealistic near-zero or negative prices.
import type { ElliottProjection, FibLevelTarget, WaveCount } from './types';

export type FibScale = 'log' | 'linear';

function keepPositive(levels: FibLevelTarget[]): FibLevelTarget[] {
  return levels.filter(l => Number.isFinite(l.price) && l.price > 0);
}

/**
 * Retracement of move `from -> to` by fraction `r` (0 = `to`, 1 = `from`).
 * Log mode uses geometric interpolation `to * (from / to)^r`; linear mode uses `to + (from - to) * r`.
 */
function retracePrice(from: number, to: number, r: number, scale: FibScale): number {
  if (scale === 'log' && from > 0 && to > 0) return to * ((from / to) ** r);
  return to + (from - to) * r;
}

/**
 * Trend-based extension of move `from -> to` projected from `origin` by multiple `r`.
 * Log mode compounds the percentage move `origin * (to / from)^r` (always strictly positive);
 * linear mode adds `origin + (to - from) * r`.
 */
function extendPrice(from: number, to: number, origin: number, r: number, scale: FibScale): number {
  if (scale === 'log' && from > 0 && to > 0 && origin > 0) return origin * ((to / from) ** r);
  return origin + (to - from) * r;
}

/**
 * Generates context-aware Fibonacci retracement/extension levels and projected target zone for `count`.
 * Returns null if the wave has fewer than 2 points or degenerate zero height.
 */
export function buildElliottProjection(count: WaveCount, scale: FibScale = 'log'): ElliottProjection | null {
  const pts = count.points;
  if (pts.length < 2) return null;
  const d = count.dir;
  const p0 = pts[0], p1 = pts[1];
  const l1 = Math.abs(p1.price - p0.price);
  if (!(l1 > 0)) return null;

  const biasText = d === 1 ? 'Bullish' : 'Bearish';
  const anchor = pts[pts.length - 1];

  switch (count.stage) {
    case 'forming_w2': {
      // Retracement of Wave 1 (0 at P1, 1 at P0). Likely turn zone: 0.500 - 0.618.
      const priceAt = (r: number) => retracePrice(p0.price, p1.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.236, price: priceAt(0.236), label: 'W2 0.236', inZone: false, kind: 'retrace' },
        { ratio: 0.382, price: priceAt(0.382), label: 'W2 0.382', inZone: false, kind: 'retrace' },
        { ratio: 0.5, price: priceAt(0.5), label: 'W2 0.500', inZone: true, kind: 'retrace' },
        { ratio: 0.618, price: priceAt(0.618), label: 'W2 0.618', inZone: true, kind: 'retrace' },
        { ratio: 0.786, price: priceAt(0.786), label: 'W2 0.786', inZone: false, kind: 'retrace' },
        { ratio: 1, price: p0.price, label: 'Invalid W1 Origin', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(0.5), z2 = priceAt(0.618);
      return {
        stage: count.stage,
        mode: 'retracement',
        summary: `${biasText} Impulse · Forming W2 (Retrace W1)`,
        anchorIdx: p1.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(0.618),
        invalidation: p0.price,
        invalidationLabel: 'Invalid W1 Origin',
        levels,
      };
    }

    case 'forming_w3': {
      // Extension of Wave 1 projected from Wave 2. Likely target zone: 1.618 - 2.618.
      const p2 = pts[2];
      if (!p2) return null;
      const priceAt = (r: number) => extendPrice(p0.price, p1.price, p2.price, r, scale);
      const levels = keepPositive([
        { ratio: 1, price: priceAt(1), label: 'W3 1.000', inZone: false, kind: 'extension' },
        { ratio: 1.272, price: priceAt(1.272), label: 'W3 1.272', inZone: false, kind: 'extension' },
        { ratio: 1.618, price: priceAt(1.618), label: 'W3 1.618', inZone: true, kind: 'extension' },
        { ratio: 2, price: priceAt(2), label: 'W3 2.000', inZone: true, kind: 'extension' },
        { ratio: 2.618, price: priceAt(2.618), label: 'W3 2.618', inZone: true, kind: 'extension' },
        { ratio: 0, price: p0.price, label: 'Invalid W1 Origin', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(1.618), z2 = priceAt(2.618);
      return {
        stage: count.stage,
        mode: 'extension',
        summary: `${biasText} Impulse · Forming W3 (Ext W1 from W2)`,
        anchorIdx: p2.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(1.618),
        invalidation: p0.price,
        invalidationLabel: 'Invalid W1 Origin',
        levels,
      };
    }

    case 'forming_w4': {
      // Retracement of Wave 3 (0 at P3, 1 at P2). Likely turn zone: 0.236 - 0.382; invalidation at W1 extreme.
      const p2 = pts[2], p3 = pts[3];
      if (!p2 || !p3) return null;
      const l3 = Math.abs(p3.price - p2.price);
      if (!(l3 > 0)) return null;
      const priceAt = (r: number) => retracePrice(p2.price, p3.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.236, price: priceAt(0.236), label: 'W4 0.236', inZone: true, kind: 'retrace' },
        { ratio: 0.382, price: priceAt(0.382), label: 'W4 0.382', inZone: true, kind: 'retrace' },
        { ratio: 0.5, price: priceAt(0.5), label: 'W4 0.500', inZone: false, kind: 'retrace' },
        { ratio: 1, price: p1.price, label: 'Invalid W1 Overlap', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(0.236), z2 = priceAt(0.382);
      return {
        stage: count.stage,
        mode: 'retracement',
        summary: `${biasText} Impulse · Forming W4 (Retrace W3)`,
        anchorIdx: p3.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(0.382),
        invalidation: p1.price,
        invalidationLabel: 'Invalid W1 Overlap',
        levels,
      };
    }

    case 'forming_w5': {
      // Wave 5 projection from P4 using W1 equality (1.000) and 0.618 * (W0 -> W3).
      const p3 = pts[3], p4 = pts[4];
      if (!p3 || !p4) return null;
      const t618W1 = extendPrice(p0.price, p1.price, p4.price, 0.618, scale);
      const t100W1 = extendPrice(p0.price, p1.price, p4.price, 1, scale);
      const t618Net = extendPrice(p0.price, p3.price, p4.price, 0.618, scale);
      const t1618W1 = extendPrice(p0.price, p1.price, p4.price, 1.618, scale);
      const levels = keepPositive([
        { ratio: 0.618, price: t618W1, label: 'W5 0.618×W1', inZone: false, kind: 'extension' },
        { ratio: 1, price: t100W1, label: 'W5 1.000×W1', inZone: true, kind: 'extension' },
        { ratio: 0.618, price: t618Net, label: 'W5 0.618×(0-3)', inZone: true, kind: 'extension' },
        { ratio: 1.618, price: t1618W1, label: 'W5 1.618×W1', inZone: false, kind: 'extension' },
        { ratio: 0, price: p1.price, label: 'Invalid W1 Overlap', inZone: false, kind: 'invalidation' },
      ]);
      return {
        stage: count.stage,
        mode: 'extension',
        summary: `${biasText} Impulse · Forming W5 (Proj from W4)`,
        anchorIdx: p4.idx,
        targetLow: Math.min(t100W1, t618Net),
        targetHigh: Math.max(t100W1, t618Net),
        primaryTarget: t100W1,
        invalidation: p1.price,
        invalidationLabel: 'Invalid W1 Overlap',
        levels,
      };
    }

    case 'complete_impulse': {
      // Completed 1-5 impulse: project ABC corrective retracement of entire 0 -> 5 move.
      const p5 = pts[5];
      if (!p5) return null;
      const total = Math.abs(p5.price - p0.price);
      if (!(total > 0)) return null;
      const priceAt = (r: number) => retracePrice(p0.price, p5.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.236, price: priceAt(0.236), label: 'ABC 0.236', inZone: false, kind: 'retrace' },
        { ratio: 0.382, price: priceAt(0.382), label: 'ABC 0.382', inZone: true, kind: 'retrace' },
        { ratio: 0.5, price: priceAt(0.5), label: 'ABC 0.500', inZone: true, kind: 'retrace' },
        { ratio: 0.618, price: priceAt(0.618), label: 'ABC 0.618', inZone: true, kind: 'retrace' },
        { ratio: 0, price: p5.price, label: 'W5 Extends Above', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(0.382), z2 = priceAt(0.618);
      return {
        stage: count.stage,
        mode: 'retracement',
        summary: `${biasText} Impulse 1–5 Complete · Expect ABC Retrace`,
        anchorIdx: p5.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(0.382),
        invalidation: p5.price,
        invalidationLabel: 'W5 Extreme',
        levels,
      };
    }

    case 'forming_b': {
      // Retracement of Wave A. Likely turn zone: 0.500 - 0.618.
      const priceAt = (r: number) => retracePrice(p0.price, p1.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.382, price: priceAt(0.382), label: 'WB 0.382', inZone: false, kind: 'retrace' },
        { ratio: 0.5, price: priceAt(0.5), label: 'WB 0.500', inZone: true, kind: 'retrace' },
        { ratio: 0.618, price: priceAt(0.618), label: 'WB 0.618', inZone: true, kind: 'retrace' },
        { ratio: 0.786, price: priceAt(0.786), label: 'WB 0.786', inZone: false, kind: 'retrace' },
        { ratio: 1, price: p0.price, label: 'Invalid WA Origin', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(0.5), z2 = priceAt(0.618);
      return {
        stage: count.stage,
        mode: 'retracement',
        summary: `${d === -1 ? 'Bearish' : 'Bullish'} Zigzag · Forming Wave B`,
        anchorIdx: p1.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(0.618),
        invalidation: p0.price,
        invalidationLabel: 'Invalid WA Origin',
        levels,
      };
    }

    case 'forming_c': {
      // Extension of Wave A from Wave B. Likely target zone: 1.000 - 1.618.
      const pb = pts[2];
      if (!pb) return null;
      const priceAt = (r: number) => extendPrice(p0.price, p1.price, pb.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.618, price: priceAt(0.618), label: 'WC 0.618', inZone: false, kind: 'extension' },
        { ratio: 1, price: priceAt(1), label: 'WC 1.000', inZone: true, kind: 'extension' },
        { ratio: 1.272, price: priceAt(1.272), label: 'WC 1.272', inZone: true, kind: 'extension' },
        { ratio: 1.618, price: priceAt(1.618), label: 'WC 1.618', inZone: true, kind: 'extension' },
        { ratio: 0, price: pb.price, label: 'Invalid WB Extreme', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(1), z2 = priceAt(1.618);
      return {
        stage: count.stage,
        mode: 'extension',
        summary: `${d === -1 ? 'Bearish' : 'Bullish'} Zigzag · Forming Wave C`,
        anchorIdx: pb.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: priceAt(1),
        invalidation: pb.price,
        invalidationLabel: 'Invalid WB Extreme',
        levels,
      };
    }

    case 'complete_zigzag': {
      // Completed A-B-C correction: target resumption back toward Wave A origin (0.618 - 1.000 of ABC).
      const pc = pts[3];
      if (!pc) return null;
      const span = Math.abs(pc.price - p0.price);
      if (!(span > 0)) return null;
      // Resumption moves opposite to Zigzag direction `d` (back toward P0 and beyond).
      const priceAt = (r: number) => retracePrice(p0.price, pc.price, r, scale);
      const levels = keepPositive([
        { ratio: 0.618, price: priceAt(0.618), label: 'Resume 0.618', inZone: true, kind: 'extension' },
        { ratio: 1, price: p0.price, label: 'Resume 1.000 (0)', inZone: true, kind: 'extension' },
        { ratio: 1.618, price: extendPrice(pc.price, p0.price, pc.price, 1.618, scale), label: 'Resume 1.618', inZone: false, kind: 'extension' },
        { ratio: 0, price: pc.price, label: 'Invalid WC Extreme', inZone: false, kind: 'invalidation' },
      ]);
      const z1 = priceAt(0.618), z2 = p0.price;
      return {
        stage: count.stage,
        mode: 'extension',
        summary: `${d === -1 ? 'Down' : 'Up'} Zigzag A–B–C Complete · Trend Resumption`,
        anchorIdx: anchor.idx,
        targetLow: Math.min(z1, z2),
        targetHigh: Math.max(z1, z2),
        primaryTarget: p0.price,
        invalidation: pc.price,
        invalidationLabel: 'Invalid WC Extreme',
        levels,
      };
    }
  }
}

