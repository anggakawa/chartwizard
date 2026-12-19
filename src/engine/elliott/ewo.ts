// 5/35 Elliott Wave Oscillator (Tom Joseph / Advanced GET): SMA(fast) - SMA(slow) of median price (H + L) / 2.
// Strictly causal: ewo[i] depends only on bars[0..i].
import type { Bar } from '../../shared/types';
import { sma } from '../indicators/ma';
import type { WaveDirection } from './types';

/**
 * Computes the Elliott Wave Oscillator (default 5/35 SMA difference on median price `(h + l) / 2`).
 * Entries before `Math.max(fast, slow) - 1` are `NaN`.
 */
export function elliottWaveOscillator(bars: readonly Bar[], fast = 5, slow = 35): number[] {
  const n = bars.length;
  if (n === 0) return [];
  const f = Math.max(1, Math.min(fast, slow));
  const s = Math.max(f + 1, slow);
  const median = new Array<number>(n);
  for (let i = 0; i < n; i++) median[i] = (bars[i].h + bars[i].l) * 0.5;
  const smaFast = sma(median, f);
  const smaSlow = sma(median, s);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = smaFast[i], b = smaSlow[i];
    out[i] = Number.isFinite(a) && Number.isFinite(b) ? a - b : NaN;
  }
  return out;
}

/** Maximum signed directional EWO (`dir * ewo[i]`) over inclusive `[from, to]`, or null when all NaN. */
export function ewoMaxSigned(ewo: readonly number[], from: number, to: number, dir: WaveDirection): number | null {
  const a = Math.max(0, from), b = Math.min(ewo.length - 1, to);
  let best = -Infinity;
  for (let i = a; i <= b; i++) {
    const v = ewo[i];
    if (Number.isFinite(v)) {
      const s = dir * v;
      if (s > best) best = s;
    }
  }
  return best === -Infinity ? null : best;
}

/** Minimum signed directional EWO (`dir * ewo[i]`) over inclusive `[from, to]`, or null when all NaN. */
export function ewoMinSigned(ewo: readonly number[], from: number, to: number, dir: WaveDirection): number | null {
  const a = Math.max(0, from), b = Math.min(ewo.length - 1, to);
  let best = Infinity;
  for (let i = a; i <= b; i++) {
    const v = ewo[i];
    if (Number.isFinite(v)) {
      const s = dir * v;
      if (s < best) best = s;
    }
  }
  return best === Infinity ? null : best;
}
