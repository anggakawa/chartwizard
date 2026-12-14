import { describe, expect, it } from 'vitest';
import { buildContext, resolveConfig } from '../../../src/engine';
import { activityOk, backedByCloses, MIN_PRIOR_BARS, priorMove, WICK_RADIUS } from '../../../src/engine/util/quality';
import type { Bar, PatternHit, PatternKind } from '../../../src/shared/types';
import { barsFromCloses, synth } from '../../helpers/synth';

const cfg = resolveConfig();
const flatAtr = (n: number, a = 2) => new Array<number>(n).fill(a);

describe('constants', () => {
  it('are the spec values', () => {
    expect(WICK_RADIUS).toBe(2);
    expect(MIN_PRIOR_BARS).toBe(10);
  });
});

describe('backedByCloses', () => {
  const bars = synth([100, 130]);                     // 31 bars rising by 1, ATR 2 from index 14
  const atr = buildContext(bars).atr;

  it('passes an L pivot whose nearest close is 0.5 ATR above it', () => {
    // closes within 2 bars of idx 15 are 113..117; the lowest, 113, is 1 (= 0.5 ATR) above the pivot
    expect(backedByCloses(bars, atr, { idx: 15, price: 112, type: 'L' }, 1)).toBe(true);
  });
  it('fails an L pivot that is a lone wick 3 ATR below every close within 2 bars', () => {
    const wick = bars.map((b, i) => (i === 15 ? { ...b, l: 106 } : b));   // 113 − 106 = 7 = 3.5 ATR
    expect(backedByCloses(wick, atr, { idx: 15, price: 106, type: 'L' }, 1)).toBe(false);
  });
  it('mirrors for an H pivot', () => {
    expect(backedByCloses(bars, atr, { idx: 15, price: 118, type: 'H' }, 1)).toBe(true);    // highest close 117 ≥ 118 − 2
    expect(backedByCloses(bars, atr, { idx: 15, price: 124, type: 'H' }, 1)).toBe(false);   // 117 < 124 − 2
  });
  it('is inclusive at exactly tolAtr', () => {
    expect(backedByCloses(bars, atr, { idx: 15, price: 111, type: 'L' }, 1)).toBe(true);    // 113 ≤ 111 + 2
    expect(backedByCloses(bars, atr, { idx: 15, price: 110.9, type: 'L' }, 1)).toBe(false);
  });
  it('reads only the closes within WICK_RADIUS bars', () => {
    // idx 20: closes 118..122 count; the close 117 at idx 17 is outside the window
    expect(backedByCloses(bars, atr, { idx: 20, price: 118, type: 'L' }, 0)).toBe(true);
    expect(backedByCloses(bars, atr, { idx: 20, price: 117, type: 'L' }, 0)).toBe(false);
  });
  it('clips the window at the first and the last bar without throwing', () => {
    const a = flatAtr(bars.length);
    expect(backedByCloses(bars, a, { idx: 0, price: 99, type: 'L' }, 1)).toBe(true);        // closes 100..102
    expect(backedByCloses(bars, a, { idx: bars.length - 1, price: 131, type: 'H' }, 1)).toBe(true);   // closes 128..130
    expect(backedByCloses(bars, a, { idx: 0, price: 90, type: 'L' }, 1)).toBe(false);
    expect(backedByCloses(bars, a, { idx: bars.length - 1, price: 140, type: 'H' }, 1)).toBe(false);
  });
  it('fails when the ATR at the pivot is NaN (warm-up) or 0 (a flat run)', () => {
    expect(Number.isNaN(atr[3])).toBe(true);
    expect(backedByCloses(bars, atr, { idx: 3, price: 100, type: 'L' }, 1)).toBe(false);
    expect(backedByCloses(bars, flatAtr(bars.length, 0), { idx: 15, price: 113, type: 'L' }, 1)).toBe(false);
  });
});

describe('priorMove', () => {
  const closes = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + Math.sign(to - from) * i);
  // wick 0, so h/l are the body's ends; bar 0's open is moved onto its close so the extreme is exactly 130 or 110
  const down = barsFromCloses(closes(130, 110), { wick: 0 }).map((b, i) => (i === 0 ? { ...b, o: 130, h: 130 } : b));
  const up = barsFromCloses(closes(110, 130), { wick: 0 }).map((b, i) => (i === 0 ? { ...b, o: 110, l: 110 } : b));
  const atr = flatAtr(21);

  it('is a 20-point decline in ATR at the bar: 10', () => {
    expect(priorMove(down, atr, 20, 'down', 30)).toBe(10);
  });
  it('mirrors for up', () => {
    expect(priorMove(up, atr, 20, 'up', 30)).toBe(10);
  });
  it('is not positive when price moved the other way', () => {
    expect(priorMove(down, atr, 20, 'up', 30)!).toBeLessThanOrEqual(0);
  });
  it('limits the window to priorBars', () => {
    expect(priorMove(down, atr, 20, 'down', 12)).toBe(6.5);   // window [8, 20): the high is 123 (bar 8 opens there), the low at idx 20 is 110
  });
  it('is null with 9 prior bars and a number with 10', () => {
    expect(priorMove(down, atr, MIN_PRIOR_BARS - 1, 'down', 30)).toBeNull();
    expect(typeof priorMove(down, atr, MIN_PRIOR_BARS, 'down', 30)).toBe('number');
  });
  it('is null when priorBars itself leaves fewer than 10 bars', () => {
    expect(priorMove(down, atr, 20, 'down', 9)).toBeNull();
  });
  it('never passes a ≥ check when the ATR is NaN or 0', () => {
    const nan = atr.map((a, i) => (i === 20 ? NaN : a)), zero = atr.map((a, i) => (i === 20 ? 0 : a));
    expect(!(priorMove(down, nan, 20, 'down', 30)! >= 3)).toBe(true);
    expect(!(priorMove(down, zero, 20, 'down', 30)! >= 3)).toBe(true);
  });
});

describe('activityOk', () => {
  /** 20 bars cycling through `distinct` closes; every bar has a range and volume. */
  const bars20 = (distinct = 20): Bar[] => barsFromCloses(Array.from({ length: 20 }, (_, i) => 100 + (i % distinct)));
  const hit = (kind: PatternKind, startIdx = 0, endIdx = 19): PatternHit =>
    ({ kind, name: 'x', bias: 'neutral', status: 'forming', startIdx, endIdx, points: [], score: 0.5 });
  const noVolume = (bars: Bar[], n: number) => bars.map((b, i) => (i < n ? { ...b, v: 0 } : b));

  it('passes 3 inactive bars in 20 (0.15) and fails 4 (0.20)', () => {
    expect(activityOk(noVolume(bars20(), 3), hit('classic'), cfg)).toBe(true);
    expect(activityOk(noVolume(bars20(), 4), hit('classic'), cfg)).toBe(false);
  });
  it('counts h === l as inactive too', () => {
    const flat = (n: number) => bars20().map((b, i) => (i < n ? { ...b, h: b.c, l: b.c, o: b.c } : b));
    expect(activityOk(flat(3), hit('classic'), cfg)).toBe(true);
    expect(activityOk(flat(4), hit('classic'), cfg)).toBe(false);
  });
  it('passes 8 distinct closes and fails 7', () => {
    expect(activityOk(bars20(8), hit('classic'), cfg)).toBe(true);
    expect(activityOk(bars20(7), hit('classic'), cfg)).toBe(false);
  });
  it('keeps a hit whose last bar is a live bar with h === l: 1 inactive in 20 is 5%', () => {
    const bars = bars20().map((b, i) => (i === 19 ? { ...b, h: b.c, l: b.c, o: b.c } : b));
    expect(activityOk(bars, hit('classic'), cfg)).toBe(true);
  });
  it('looks only at [startIdx, endIdx]', () => {
    const bars = noVolume(bars20(), 10);                       // bars 0..9 are inactive
    expect(activityOk(bars, hit('classic', 10, 19), cfg)).toBe(true);
    expect(activityOk(bars, hit('classic', 0, 19), cfg)).toBe(false);
  });
  it('passes every non-classic kind, however inactive', () => {
    const dead = noVolume(bars20(1), 10);
    for (const kind of ['candle', 'level', 'divergence'] as const) expect(activityOk(dead, hit(kind), cfg), kind).toBe(true);
    expect(activityOk(noVolume(bars20(), 10), hit('candle'), cfg)).toBe(true);        // 50% inactive
  });
  it('reads the limits from the config', () => {
    const loose = resolveConfig({ activity: { maxInactiveShare: 0.5, minDistinctCloses: 2 } });
    expect(activityOk(noVolume(bars20(7), 10), hit('classic'), loose)).toBe(true);
  });
});
