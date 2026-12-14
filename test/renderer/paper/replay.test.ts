import { describe, expect, it } from 'vitest';
import { closePosition, createEmptyPaperState, placeOrder } from '../../../src/shared/paper-engine';
import type { ChartPayload } from '../../../src/shared/ipc';
import { buildReplaySummary, clampCutIndex, slicePayloadForReplay } from '../../../src/renderer/paper/replay';

function samplePayload(): ChartPayload {
  const bars = [
    { t: 20261101, o: 100, h: 105, l: 98, c: 104, v: 1000 },
    { t: 20261102, o: 104, h: 110, l: 102, c: 108, v: 1200 },
    { t: 20261103, o: 108, h: 115, l: 106, c: 112, v: 1300 },
    { t: 20261104, o: 112, h: 120, l: 110, c: 118, v: 1400 },
  ];
  return {
    code: 'BBCA',
    name: 'Bank BCA',
    tf: 'D',
    adjusted: true,
    rsiPeriod: 14,
    bars,
    hits: [
      { kind: 'candle', name: 'hammer', bias: 'bullish', status: 'forming', startIdx: 0, endIdx: 1, score: 0.8, points: [] },
      { kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'confirmed', startIdx: 1, endIdx: 3, score: 0.9, points: [] },
    ],
    detectorErrors: [],
    live: { date: 20261104, asOf: 1762240000 },
    notice: null,
    flow: {
      state: 'ok',
      points: [
        { t: 20261101, net: 10, est: false },
        { t: 20261102, net: 20, est: false },
        { t: 20261104, net: 40, est: false },
      ],
    },
    orderflow: { state: 'off', fetching: false },
  };
}

describe('bar replay helpers', () => {
  it('slices bars, pattern hits, live flag and foreign flow with zero lookahead', () => {
    const sliced = slicePayloadForReplay(samplePayload(), 1, false);
    expect(sliced.bars.map(b => b.t)).toEqual([20261101, 20261102]);
    expect(sliced.hits.map(h => h.name)).toEqual(['hammer']);
    expect(sliced.live).toBeNull();
    expect(sliced.flow.state === 'ok' ? sliced.flow.points.map(p => p.t) : []).toEqual([20261101, 20261102]);

    const blind = slicePayloadForReplay(samplePayload(), 3, true);
    expect(blind.hits).toEqual([]);
    expect(blind.live).not.toBeNull();
  });

  it('clamps cut index to keep at least one future bar when available', () => {
    expect(clampCutIndex(-5, 10)).toBe(0);
    expect(clampCutIndex(9, 10)).toBe(8);
    expect(clampCutIndex(4.4, 10)).toBe(4);
    expect(clampCutIndex(0, 1)).toBe(0);
  });

  it('builds replay session summary comparing strategy return against buy-and-hold', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, { code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101 });
    s = closePosition(s, { code: 'AAPL.US', price: 120, barTime: 20261104 });
    const summary = buildReplaySummary(
      s,
      'AAPL.US',
      { t: 20261101, o: 100, h: 105, l: 98, c: 100, v: 1000 },
      { t: 20261104, o: 112, h: 120, l: 110, c: 110, v: 1400 },
      3,
    );
    expect(summary.barsPlayed).toBe(3);
    expect(summary.buyAndHoldPct).toBeCloseTo(10, 4);
    expect(summary.stats.realizedPnl).toBeCloseTo(200, 4);
    expect(summary.stats.winRate).toBe(100);
  });
});
