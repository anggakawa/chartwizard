// Moving averages and rolling statistics, ported from research_notes/SMA hold cross5/bt_engine.js.
// Every function returns an array of length `a.length` with NaN during warm-up and never mutates `a`.

export function sma(a: number[], n: number): number[] {
  const out: number[] = new Array(a.length).fill(NaN);
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i];
    if (i >= n) s -= a[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

export function ema(a: number[], n: number): number[] {
  const out: number[] = new Array(a.length).fill(NaN);
  const k = 2 / (n + 1);
  let e = NaN;
  for (let i = 0; i < a.length; i++) {
    if (i === n - 1) {
      let s = 0;
      for (let j = 0; j < n; j++) s += a[j];
      e = s / n;
    } else if (i >= n) e = a[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

/** Wilder's RMA, seeded with the mean of the first n non-NaN values; NaN inputs are skipped. */
export function wilder(a: number[], n: number): number[] {
  const out: number[] = new Array(a.length).fill(NaN);
  let r = NaN, s = 0, cnt = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i])) continue;
    if (cnt < n) {
      s += a[i]; cnt++;
      if (cnt === n) { r = s / n; out[i] = r; }
    } else {
      r = (r * (n - 1) + a[i]) / n; out[i] = r;
    }
  }
  return out;
}

export function rollMin(a: number[], n: number): number[] {
  const len = a.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len < n) return out;
  const q = new Int32Array(len);
  let head = 0, tail = 0, lastNan = -1;
  for (let i = 0; i < len; i++) {
    const v = a[i];
    if (Number.isNaN(v)) {
      lastNan = i;
      head = tail = 0;
      continue;
    }
    while (tail > head && a[q[tail - 1]] >= v) tail--;
    q[tail++] = i;
    const minIdx = i - n + 1;
    if (q[head] < minIdx) head++;
    if (i >= n - 1 && lastNan < minIdx) out[i] = a[q[head]];
  }
  return out;
}

export function rollMax(a: number[], n: number): number[] {
  const len = a.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len < n) return out;
  const q = new Int32Array(len);
  let head = 0, tail = 0, lastNan = -1;
  for (let i = 0; i < len; i++) {
    const v = a[i];
    if (Number.isNaN(v)) {
      lastNan = i;
      head = tail = 0;
      continue;
    }
    while (tail > head && a[q[tail - 1]] <= v) tail--;
    q[tail++] = i;
    const minIdx = i - n + 1;
    if (q[head] < minIdx) head++;
    if (i >= n - 1 && lastNan < minIdx) out[i] = a[q[head]];
  }
  return out;
}

/** Population standard deviation over a window of n values (O(N) shifted sliding variance, re-anchored periodically for stability). */
export function stdev(a: number[], n: number): number[] {
  const len = a.length;
  const out = new Array<number>(len).fill(NaN);
  if (n <= 0 || len < n) return out;
  if (n === 1) {
    for (let i = 0; i < len; i++) out[i] = Number.isFinite(a[i]) ? 0 : NaN;
    return out;
  }
  const REANCHOR = 256;
  let shift = 0, sum = 0, sumSq = 0, bad = 0, sinceAnchor = 0;
  const reset = (end: number): void => {
    const start = end - n + 1;
    shift = Number.isFinite(a[start]) ? a[start] : 0;
    sum = 0; sumSq = 0; bad = 0; sinceAnchor = 0;
    for (let j = start; j <= end; j++) {
      const v = a[j];
      if (!Number.isFinite(v)) { bad++; continue; }
      const d = v - shift;
      sum += d;
      sumSq += d * d;
    }
  };
  reset(n - 1);
  if (bad === 0) {
    const mean = sum / n;
    const v = sumSq / n - mean * mean;
    out[n - 1] = v > 0 ? Math.sqrt(v) : 0;
  }
  for (let i = n; i < len; i++) {
    sinceAnchor++;
    if (sinceAnchor >= REANCHOR) {
      reset(i);
    } else {
      const add = a[i];
      const rem = a[i - n];
      if (Number.isFinite(add)) { const d = add - shift; sum += d; sumSq += d * d; } else bad++;
      if (Number.isFinite(rem)) { const d = rem - shift; sum -= d; sumSq -= d * d; } else bad--;
    }
    if (bad === 0) {
      const mean = sum / n;
      const v = sumSq / n - mean * mean;
      out[i] = v > 0 ? Math.sqrt(v) : 0;
    }
  }
  return out;
}
