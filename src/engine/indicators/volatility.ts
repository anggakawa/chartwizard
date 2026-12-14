import type { Bar } from '../../shared/types';
import { wilder } from './ma';

// ATR, ADX/DI and Supertrend, ported from research_notes/SMA hold cross5/bt_engine.js.
// Bars are read from `Bar[]`; the arithmetic order matches the research engine.

const trueRange = (bars: Bar[], i: number): number =>
  Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));

export function atr(bars: Bar[], n = 14): number[] {
  const tr = bars.map((_, i) => i === 0 ? NaN : trueRange(bars, i));
  return wilder(tr, n);
}

export function adx(bars: Bar[], n = 14): { adx: number[]; pdi: number[]; mdi: number[] } {
  const pdm = [NaN], mdm = [NaN], tr = [NaN];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].h - bars[i - 1].h, dn = bars[i - 1].l - bars[i].l;
    pdm.push(up > dn && up > 0 ? up : 0); mdm.push(dn > up && dn > 0 ? dn : 0);
    tr.push(trueRange(bars, i));
  }
  const str = wilder(tr, n), sp = wilder(pdm, n), sm = wilder(mdm, n);
  const pdi = sp.map((x, i) => 100 * x / str[i]), mdi = sm.map((x, i) => 100 * x / str[i]);
  const dx = pdi.map((p, i) => (p + mdi[i]) === 0 ? 0 : 100 * Math.abs(p - mdi[i]) / (p + mdi[i]));
  return { adx: wilder(dx, n), pdi, mdi };
}

/**
 * Supertrend as in TradingView ta.supertrend(factor, atrPeriod): src = hl2, ATR = RMA(true range).
 * dir = 1 (uptrend, line below price) or -1 (downtrend, line above price); 0 during warm-up.
 */
export function supertrend(bars: Bar[], len: number, mult: number): { line: number[]; dir: number[] } {
  const a = atr(bars, len), n = bars.length;
  const line: number[] = new Array(n).fill(NaN), dir: number[] = new Array(n).fill(0);
  let up = NaN, dn = NaN, d = 1;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(a[i])) continue;
    const src = (bars[i].h + bars[i].l) / 2;
    let u = src - mult * a[i], l = src + mult * a[i];
    if (!Number.isNaN(up) && bars[i - 1].c > up) u = Math.max(u, up);
    if (!Number.isNaN(dn) && bars[i - 1].c < dn) l = Math.min(l, dn);
    // direction flips against the CURRENT (already ratcheted) bands, as in TradingView's pine_supertrend
    if (!Number.isNaN(up)) { if (d === -1) d = bars[i].c > l ? 1 : -1; else d = bars[i].c < u ? -1 : 1; }
    up = u; dn = l;
    dir[i] = d; line[i] = d === 1 ? up : dn;
  }
  return { line, dir };
}
