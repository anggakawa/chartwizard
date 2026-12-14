import { describe, expect, it } from 'vitest';
import { channelSummaryFromCloses, summarizeTrend } from '../../src/shared/trend';
import type { Bar } from '../../src/shared/types';

function makeBars(n: number, closeAt: (i: number) => number): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = closeAt(i);
    return { t: 20260101 + i, o: c, h: c * 1.015, l: c * 0.985, c, v: 1000 };
  });
}

describe('shared trend summaries', () => {
  it('returns null when history is shorter than MIN_TREND_BARS', () => {
    expect(summarizeTrend(makeBars(10, i => 100 + i))).toBeNull();
    expect(channelSummaryFromCloses([100, 102, 104, 106])).toBeNull();
  });

  it('classifies a steady uptrend as up + Uptrend channel with high R²', () => {
    const bars = makeBars(80, i => 1000 + i * 5 + Math.sin(i / 3) * 15);
    const t = summarizeTrend(bars)!;
    expect(t).not.toBeNull();
    expect(t.dir).toBe('up');
    expect(t.pct).toBeGreaterThan(20);
    expect(t.r2).toBeGreaterThan(0.9);
    expect(t.structure).toBe('Uptrend channel');
    expect(t.pos).toBeGreaterThanOrEqual(0);
    expect(t.pos).toBeLessThanOrEqual(1);
    expect(['lower', 'mid', 'upper']).toContain(t.zone);
  });

  it('classifies a steady downtrend as down + Downtrend channel', () => {
    const bars = makeBars(80, i => 2000 - i * 8 + Math.sin(i / 3) * 15);
    const t = summarizeTrend(bars)!;
    expect(t.dir).toBe('down');
    expect(t.pct).toBeLessThan(-20);
    expect(t.structure).toBe('Downtrend channel');
  });

  it('classifies a sideways range as flat', () => {
    const bars = makeBars(80, i => 1000 + Math.sin(i / 4) * 12);
    const t = summarizeTrend(bars)!;
    expect(t.dir).toBe('flat');
    expect(Math.abs(t.pct)).toBeLessThan(3);
  });

  it('channelSummaryFromCloses matches summarizeTrend channel fields', () => {
    const bars = makeBars(70, i => 500 + i * 3);
    const t = summarizeTrend(bars)!;
    const c = channelSummaryFromCloses(bars.map(b => b.c))!;
    expect(c.dir).toBe(t.dir);
    expect(c.pct).toBeCloseTo(t.pct, 6);
    expect(c.r2).toBeCloseTo(t.r2, 6);
  });
});
