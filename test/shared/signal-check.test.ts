import { describe, expect, it } from 'vitest';
import {
  analyzeSignalSetup,
  idxTickSize,
  snapPriceForMarket,
  toSignalTechSnapshot,
} from '../../src/shared/signal-check';
import type { Bar } from '../../src/shared/types';

function makeTrendBars(count: number, start: number, step: number, vol = 10_000_000): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 4) * Math.abs(step) * 1.4;
    const c = Math.max(50, Math.round(start + i * step + wave));
    const o = Math.max(50, Math.round(c - step * 0.5));
    const h = Math.max(o, c) + Math.max(2, Math.round(Math.abs(step) * 1.2));
    const l = Math.max(50, Math.min(o, c) - Math.max(2, Math.round(Math.abs(step) * 1.2)));
    bars.push({ t: 20260101 + i, o, h, l, c, v: vol });
  }
  return bars;
}

describe('IDX tick fraction snapping', () => {
  it('applies official BEI price fraction brackets', () => {
    expect(idxTickSize(120)).toBe(1);
    expect(idxTickSize(282)).toBe(2);
    expect(idxTickSize(1250)).toBe(5);
    expect(idxTickSize(3450)).toBe(10);
    expect(idxTickSize(9800)).toBe(25);
  });

  it('snaps IDX prices cleanly according to floor/ceil/nearest', () => {
    expect(snapPriceForMarket(281.4, 'DEWA', 'floor')).toBe(280);
    expect(snapPriceForMarket(281.4, 'DEWA', 'ceil')).toBe(282);
    expect(snapPriceForMarket(1253, 'ANTM', 'nearest')).toBe(1255);
    expect(snapPriceForMarket(9812, 'BBCA', 'floor')).toBe(9800);
    expect(snapPriceForMarket(9812, 'BBCA', 'ceil')).toBe(9825);
  });
});

describe('analyzeSignalSetup', () => {
  it('grades an aligned uptrend breakout with VWAP/HAKA/volume surge highly for Scalp and Swing', () => {
    const bars = makeTrendBars(80, 200, 1.2, 12_000_000);
    // Final bar: healthy pullback-to-breakout with 2.4x volume surge
    const last = bars[bars.length - 1];
    last.c = Math.max(...bars.slice(-21, -1).map(b => b.h)) + 4;
    last.h = last.c + 2;
    last.v = 30_000_000;

    const analysis = analyzeSignalSetup({
      code: 'DEWA',
      bars,
      sentiment: 'bullish',
      topPattern: { name: 'Ascending Triangle', bias: 'bullish', status: 'breakout', score: 0.85 },
      foreign5d: 12_500_000_000,
      orderbook: {
        vwap: last.c - 4,
        ara: last.c + 60,
        top3BidShare: 0.68,
        netVal60s: 3_500_000_000,
        buyVal60s: 4_500_000_000,
        sellVal60s: 1_000_000_000,
        prints60s: 80,
        whaleBidPrices: [last.c - 2],
      },
      tapeHakaPct: 74,
    });

    expect(analysis).not.toBeNull();
    expect(analysis!.trend.dir).toBe('up');
    expect(analysis!.trend.maStack).toBe('bullish');
    expect(analysis!.levels.breakout20).toBe(true);
    expect(analysis!.flow.aboveVwap).toBe(true);
    expect(['A', 'B']).toContain(analysis!.scalp.grade);
    expect(['A', 'B']).toContain(analysis!.swing.grade);

    // Verify executable IDX tick-snapped trade plans
    const scalpPlan = analysis!.scalp.plan!;
    expect(scalpPlan.sl).toBeLessThan(scalpPlan.entry);
    expect(scalpPlan.tp1).toBeGreaterThan(scalpPlan.entry);
    expect(scalpPlan.tp2).toBeGreaterThanOrEqual(scalpPlan.tp1);
    expect(scalpPlan.sl % idxTickSize(scalpPlan.sl)).toBe(0);
    expect(scalpPlan.tp1 % idxTickSize(scalpPlan.tp1)).toBe(0);

    const swingPlan = analysis!.swing.plan!;
    expect(swingPlan.sl).toBeLessThan(swingPlan.entry);
    expect(swingPlan.tp1).toBeGreaterThan(swingPlan.entry);
    expect(swingPlan.riskPctDefault).toBeGreaterThan(scalpPlan.riskPctDefault);

    // Compact snapshot carries grades and technicals cleanly
    const snap = toSignalTechSnapshot(analysis!);
    expect(snap.dir).toBe('up');
    expect(snap.scalp.grade).toBe(analysis!.scalp.grade);
    expect(snap.swing.grade).toBe(analysis!.swing.grade);
    expect(snap.aboveVwap).toBe(true);
  });

  it('penalizes a counter-trend bullish signal below VWAP with bearish orderflow', () => {
    const bars = makeTrendBars(80, 900, -3.5, 10_000_000);
    const last = bars[bars.length - 1];

    const analysis = analyzeSignalSetup({
      code: 'BBRI',
      bars,
      sentiment: 'bullish',
      foreign5d: -25_000_000_000,
      orderbook: {
        vwap: last.c + 20,
        top3BidShare: 0.3,
        buyVal60s: 500_000_000,
        sellVal60s: 2_500_000_000,
        netVal60s: -2_000_000_000,
        prints60s: 55,
        events: [{ kind: 'SPOOF', side: 'BID', sentiment: 'bearish', label: 'BID PULLED' }],
      },
      tapeHakaPct: 28,
    });

    expect(analysis).not.toBeNull();
    expect(analysis!.trend.dir).toBe('down');
    expect(analysis!.trend.maStack).toBe('bearish');
    expect(['C', 'D']).toContain(analysis!.scalp.grade);
    expect(['C', 'D']).toContain(analysis!.swing.grade);
    expect(analysis!.scalp.checks.some(c => c.status === 'fail')).toBe(true);
    expect(analysis!.swing.checks.some(c => c.status === 'fail')).toBe(true);
  });

  it('produces valid short/sell trade plans for bearish signals and respects ARA caps on scalp buys', () => {
    const downBars = makeTrendBars(70, 500, -2, 8_000_000);
    const bear = analyzeSignalSetup({ code: 'TLKM', bars: downBars, sentiment: 'bearish' });
    expect(bear).not.toBeNull();
    expect(bear!.side).toBe('sell');
    expect(bear!.scalp.plan!.sl).toBeGreaterThan(bear!.scalp.plan!.entry);
    expect(bear!.scalp.plan!.tp1).toBeLessThan(bear!.scalp.plan!.entry);

    const upBars = makeTrendBars(70, 200, 1.5, 8_000_000);
    const lastPx = upBars[upBars.length - 1].c;
    const ara = lastPx + 4; // Very close to ARA
    const nearAra = analyzeSignalSetup({
      code: 'DEWA',
      bars: upBars,
      sentiment: 'bullish',
      orderbook: { vwap: lastPx - 2, ara },
    });
    expect(nearAra).not.toBeNull();
    expect(nearAra!.scalp.plan!.tp1).toBeLessThanOrEqual(ara);
    expect(nearAra!.scalp.checks.some(c => c.label === 'ARA Ceiling' && c.status === 'warn')).toBe(true);
  });
});
