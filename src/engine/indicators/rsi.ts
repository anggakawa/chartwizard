import { wilder } from './ma';

/** Wilder RSI; returns 100 when the average loss is 0. NaN until bar n. */
export function rsi(close: number[], n = 14): number[] {
  if (close.length === 0) return [];
  const g: number[] = [NaN], l: number[] = [NaN];
  for (let i = 1; i < close.length; i++) {
    const ch = close[i] - close[i - 1];
    g.push(Math.max(ch, 0)); l.push(Math.max(-ch, 0));
  }
  const ag = wilder(g, n), al = wilder(l, n);
  return ag.map((x, i) => Number.isNaN(x) ? NaN : al[i] === 0 ? 100 : 100 - 100 / (1 + x / al[i]));
}
