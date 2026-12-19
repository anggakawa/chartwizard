import type { Bar } from '../../shared/types';

// ATR zigzag (spec §5.1), ported from neurotrader888/TechnicalAnalysisAutomation `directional_change`
// with its percentage threshold replaced by k × ATR. See THIRD_PARTY_NOTICES.md.

export type Pivot = { idx: number; price: number; type: 'H' | 'L'; confirmedAt: number /* bar that confirmed it; -1 = candidate */ };
export type PivotSet = { k: number; pivots: Pivot[] };

/**
 * Alternating H/L pivots. Each pivot is the highest high (lowest low) since the previous pivot, the
 * earliest bar winning ties, and is confirmed on the first later bar whose close reverses from it by
 * at least k × atr[i]. The next extreme may therefore lie before its predecessor's confirming bar (a
 * long wick). When `bars` is non-empty the last entry is the running, unconfirmed extreme
 * (`confirmedAt: -1`). Bars whose ATR is NaN (warm-up) or 0 (flat run) confirm nothing (Deviation 7).
 */
export function zigzag(bars: Bar[], atr: number[], k: number): Pivot[] {
  const n = bars.length, out: Pivot[] = [];
  if (n === 0) return out;
  // Bars holding the highest high / lowest low of every suffix of bars[0..i], in index order, so the
  // extreme of the bars after `a` is the first entry beyond `a`; equal values are kept (earliest wins).
  const his = [0], los = [0];
  let up = true, hi = bars[0].h, hiIdx = 0, lo = bars[0].l, loIdx = 0;
  for (let i = 1; i < n; i++) {
    const b = bars[i], ok = atr[i] > 0;
    while (his.length > 0 && bars[his[his.length - 1]].h < b.h) his.pop();
    his.push(i);
    while (los.length > 0 && bars[los[los.length - 1]].l > b.l) los.pop();
    los.push(i);
    if (up) {
      if (b.h > hi) { hi = b.h; hiIdx = i; }
      else if (ok && b.c <= hi - k * atr[i]) {
        out.push({ idx: hiIdx, price: hi, type: 'H', confirmedAt: i });
        up = false; loIdx = firstAfter(los, hiIdx); lo = bars[loIdx].l;
      }
    } else {
      if (b.l < lo) { lo = b.l; loIdx = i; }
      else if (ok && b.c >= lo + k * atr[i]) {
        out.push({ idx: loIdx, price: lo, type: 'L', confirmedAt: i });
        up = true; hiIdx = firstAfter(his, loIdx); hi = bars[hiIdx].h;
      }
    }
  }
  out.push(up ? { idx: hiIdx, price: hi, type: 'H', confirmedAt: -1 } : { idx: loIdx, price: lo, type: 'L', confirmedAt: -1 });
  return out;
}

/**
 * Online ATR zigzag that advances one bar at a time via `step(i)`, producing the exact same `Pivot[]`
 * at every step `i` as `zigzag(bars.slice(0, i + 1), atr, k)` in O(1) amortized time per bar.
 * Confirmed pivots in `confirmed` are append-only and never mutate; `pivots` holds `[...confirmed, candidate]`.
 */
export type IncrementalZigzag = {
  readonly k: number;
  readonly confirmed: Pivot[];
  readonly pivots: Pivot[];
  step(i: number): void;
};

export function createIncrementalZigzag(bars: readonly Bar[], atr: readonly number[], k: number): IncrementalZigzag {
  const confirmed: Pivot[] = [];
  const pivots: Pivot[] = [];
  const his: number[] = [];
  const los: number[] = [];
  let up = true, hi = 0, hiIdx = 0, lo = 0, loIdx = 0;
  let initialized = false;

  return {
    k,
    confirmed,
    pivots,
    step(i: number): void {
      const b = bars[i];
      if (!initialized) {
        initialized = true;
        his.push(0);
        los.push(0);
        hi = b.h; hiIdx = 0; lo = b.l; loIdx = 0;
        pivots.push({ idx: 0, price: hi, type: 'H', confirmedAt: -1 });
        return;
      }
      const ok = atr[i] > 0;
      while (his.length > 0 && bars[his[his.length - 1]].h < b.h) his.pop();
      his.push(i);
      while (los.length > 0 && bars[los[los.length - 1]].l > b.l) los.pop();
      los.push(i);
      if (up) {
        if (b.h > hi) { hi = b.h; hiIdx = i; }
        else if (ok && b.c <= hi - k * atr[i]) {
          const p: Pivot = { idx: hiIdx, price: hi, type: 'H', confirmedAt: i };
          confirmed.push(p);
          pivots[pivots.length - 1] = p;
          up = false; loIdx = firstAfter(los, hiIdx); lo = bars[loIdx].l;
          pivots.push({ idx: loIdx, price: lo, type: 'L', confirmedAt: -1 });
          return;
        }
      } else {
        if (b.l < lo) { lo = b.l; loIdx = i; }
        else if (ok && b.c >= lo + k * atr[i]) {
          const p: Pivot = { idx: loIdx, price: lo, type: 'L', confirmedAt: i };
          confirmed.push(p);
          pivots[pivots.length - 1] = p;
          up = true; hiIdx = firstAfter(his, loIdx); hi = bars[hiIdx].h;
          pivots.push({ idx: hiIdx, price: hi, type: 'H', confirmedAt: -1 });
          return;
        }
      }
      pivots[pivots.length - 1] = up
        ? { idx: hiIdx, price: hi, type: 'H', confirmedAt: -1 }
        : { idx: loIdx, price: lo, type: 'L', confirmedAt: -1 };
    },
  };
}

/** First entry of the ascending index list `st` that is greater than `a`; the caller ensures one exists. */
function firstAfter(st: number[], a: number): number {
  let lo = 0, hi = st.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (st[mid] > a) hi = mid; else lo = mid + 1;
  }
  return st[lo];
}

/**
 * Pivots of all scales, one per (type, idx), sorted by idx. A confirmed copy beats a candidate;
 * otherwise the first copy in scale order wins. `confirmedOnly` drops the candidates.
 */
export function uniquePivots(sets: PivotSet[], confirmedOnly: boolean): Pivot[] {
  const byKey = new Map<string, Pivot>();
  for (const { pivots } of sets) {
    for (const p of pivots) {
      if (confirmedOnly && p.confirmedAt < 0) continue;
      const key = p.type + p.idx, seen = byKey.get(key);
      if (seen === undefined || (seen.confirmedAt < 0 && p.confirmedAt >= 0)) byKey.set(key, p);
    }
  }
  return [...byKey.values()].sort((a, b) => a.idx - b.idx);
}
