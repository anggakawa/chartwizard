import { describe, expect, it } from 'vitest';
import { closePosition, createEmptyPaperState, placeOrder } from '../../../src/shared/paper-engine';
import type { ChartPayload } from '../../../src/shared/ipc';
import {
  buildReplaySummary, clampCutIndex, findBarIndexAtOrBefore, makeEquityPoint, slicePayloadForReplay,
} from '../../../src/renderer/paper/replay';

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
    orderflow: {
      state: 'ok', fetching: false, thin: false, arthara: false, minLots: null, cut: false,
      bars: [
        { t: 20261101, buy: 10, sell: 5 },
        { t: 20261102, buy: 20, sell: 8 },
        { t: 20261103, buy: 30, sell: 9 },
      ],
      daily: [
        { t: 20261101, count: 1, netLots: 2 },
        { t: 20261102, count: 2, netLots: 4 },
        { t: 20261103, count: 3, netLots: 6 },
      ],
      trades: [
        { t: 20261101, date: 20261101, second: 100, price: 104, lots: 5, side: 1, buyer: 'A', seller: 'B', buyerForeign: false, sellerForeign: false },
        { t: 20261102, date: 20261102, second: 200, price: 108, lots: 6, side: -1, buyer: 'A', seller: 'B', buyerForeign: false, sellerForeign: false },
        { t: 20261103, date: 20261103, second: 300, price: 112, lots: 7, side: 1, buyer: 'A', seller: 'B', buyerForeign: false, sellerForeign: false },
      ],
      levels: [
        { date: 20261101, factor: 1, all: [], large: [] },
        { date: 20261102, factor: 1, all: [], large: [] },
        { date: 20261103, factor: 1, all: [], large: [] },
      ],
    },
    book: {
      state: 'ok',
      barSec: null,
      arthara: false,
      minutes: [
        { t: 202611011000, p: 10, s: 60 },
        { t: 202611021000, p: 20, s: 60 },
        { t: 202611031000, p: 30, s: 60 },
      ],
      live: { bids: [{ price: 118, lot: 5 }], offers: [{ price: 119, lot: 4 }] },
    },
  };
}

describe('bar replay helpers', () => {
  it('slices bars, live flag and foreign flow with zero lookahead', () => {
    const sliced = slicePayloadForReplay(samplePayload(), 1, false);
    expect(sliced.bars.map(b => b.t)).toEqual([20261101, 20261102]);
    expect(sliced.live).toBeNull();
    expect(sliced.flow.state === 'ok' ? sliced.flow.points.map(p => p.t) : []).toEqual([20261101, 20261102]);

    const blind = slicePayloadForReplay(samplePayload(), 3, true);
    expect(blind.hits).toEqual([]);
    expect(blind.live).not.toBeNull();
  });

  it('slices orderflow bars, daily, trades and levels with zero lookahead', () => {
    const sliced = slicePayloadForReplay(samplePayload(), 1, true);
    expect(sliced.orderflow.state).toBe('ok');
    if (sliced.orderflow.state !== 'ok') return;
    expect(sliced.orderflow.bars.map(b => b.t)).toEqual([20261101, 20261102]);
    expect(sliced.orderflow.daily.map(d => d.t)).toEqual([20261101, 20261102]);
    expect(sliced.orderflow.trades.map(t => t.t)).toEqual([20261101, 20261102]);
    expect(sliced.orderflow.levels.map(l => l.date)).toEqual([20261101, 20261102]);
  });

  it('slices book minutes and strips the live order book', () => {
    const sliced = slicePayloadForReplay(samplePayload(), 1, true);
    expect(sliced.book?.state).toBe('ok');
    if (!sliced.book || sliced.book.state !== 'ok') return;
    expect(sliced.book.minutes.map(m => m.t)).toEqual([202611011000, 202611021000]);
    expect(sliced.book.live).toBeUndefined();
    expect('live' in sliced.book).toBe(false);

    // Intraday cut: keep minutes up to the cut minute.
    const intraday = samplePayload();
    intraday.bars = [
      { t: 202611011000, o: 100, h: 101, l: 99, c: 100, v: 10 },
      { t: 202611011005, o: 100, h: 102, l: 100, c: 101, v: 10 },
      { t: 202611011010, o: 101, h: 103, l: 101, c: 102, v: 10 },
    ];
    intraday.book = {
      state: 'ok', barSec: 300, arthara: false,
      minutes: [
        { t: 202611011000, p: 10, s: 60 },
        { t: 202611011005, p: 20, s: 60 },
        { t: 202611011010, p: 30, s: 60 },
      ],
      live: { bids: [], offers: [] },
    };
    const cut = slicePayloadForReplay(intraday, 1, true);
    expect(cut.book?.state === 'ok' ? cut.book.minutes.map(m => m.t) : []).toEqual([202611011000, 202611011005]);
  });

  it('uses replayHits for blind-off patterns and never falls back to payload.hits', () => {
    const replayHits = [
      { kind: 'classic' as const, name: 'double_bottom', bias: 'bullish' as const, status: 'confirmed' as const, startIdx: 0, endIdx: 1, score: 0.7, points: [] },
    ];
    const sliced = slicePayloadForReplay(samplePayload(), 1, false, replayHits);
    expect(sliced.hits).toEqual(replayHits);
    expect(sliced.hits.map(h => h.name)).not.toContain('hammer');

    // Without fresh hits, blind-off stays empty instead of leaking unconfirmed payload hits.
    expect(slicePayloadForReplay(samplePayload(), 1, false).hits).toEqual([]);
    // Blind mode ignores replayHits too.
    expect(slicePayloadForReplay(samplePayload(), 1, true, replayHits).hits).toEqual([]);
  });

  it('clamps cut index to keep at least one future bar when available', () => {
    expect(clampCutIndex(-5, 10)).toBe(0);
    expect(clampCutIndex(9, 10)).toBe(8);
    expect(clampCutIndex(4.4, 10)).toBe(4);
    expect(clampCutIndex(0, 1)).toBe(0);
  });

  it('finds the last bar at or before a date', () => {
    const bars = [
      { t: 20261102, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 20261103, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 20261106, o: 1, h: 1, l: 1, c: 1, v: 1 },
    ];
    expect(findBarIndexAtOrBefore(bars, 20261103)).toBe(1);
    expect(findBarIndexAtOrBefore(bars, 20261105)).toBe(1); // weekend -> preceding Friday/most recent bar
    expect(findBarIndexAtOrBefore(bars, 20261001)).toBe(0); // before first bar clamps to 0
    expect(findBarIndexAtOrBefore(bars, 20261201)).toBe(2); // after last bar clamps to last
    expect(findBarIndexAtOrBefore([], 20261103)).toBe(0);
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
    expect(summary.equityCurve).toEqual([]);
    expect(summary.totalFees).toBe(0);
    expect(summary.tagStats).toEqual([]);
  });

  it('extends the summary with equity curve, total fees and tag stats', () => {
    let s = createEmptyPaperState(1000);
    s = { ...s, accounts: { ...s.accounts, USD: { ...s.accounts.USD, feeBps: 10, sellFeeBps: 20 } } };
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101,
      tags: ['Breakout'],
    });
    s = closePosition(s, { code: 'AAPL.US', price: 120, barTime: 20261102 });
    const curve = [
      { t: 20261101, equity: 10_000, retPct: 0, ddPct: 0, bhPct: 0 },
      { t: 20261102, equity: 10_198.8, retPct: 1.988, ddPct: 0, bhPct: 20 },
    ];
    const summary = buildReplaySummary(
      s, 'AAPL.US',
      { t: 20261101, o: 100, h: 105, l: 98, c: 100, v: 1000 },
      { t: 20261102, o: 110, h: 120, l: 110, c: 120, v: 1400 },
      1, curve,
    );
    expect(summary.equityCurve).toEqual(curve);
    expect(summary.totalFees).toBeCloseTo(s.trades[0].fees, 6);
    expect(summary.tagStats).toEqual([
      { tag: 'Breakout', trades: 1, winRate: 100, netPnl: expect.closeTo(s.trades[0].netPnl, 4), avgReturnPct: expect.closeTo(s.trades[0].returnPct, 4) },
    ]);
  });

  it('computes equity points with return, drawdown and buy-and-hold', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
    });
    const startBar = { t: 20261101, o: 9000, h: 9100, l: 8900, c: 9000, v: 1000 };
    const first = makeEquityPoint(s, 'BBCA', startBar, startBar, 0);
    expect(first.point).toEqual({ t: 20261101, equity: 100_000_000, retPct: 0, ddPct: 0, bhPct: 0 });
    expect(first.peak).toBe(100_000_000);

    const upBar = { t: 20261102, o: 9100, h: 10000, l: 9100, c: 9900, v: 1200 };
    const up = makeEquityPoint(s, 'BBCA', startBar, upBar, first.peak);
    expect(up.point.equity).toBeCloseTo(100_900_000, 6);
    expect(up.point.retPct).toBeCloseTo(0.9, 6);
    expect(up.point.ddPct).toBe(0);
    expect(up.point.bhPct).toBeCloseTo(10, 6);
    expect(up.peak).toBeCloseTo(100_900_000, 6);

    const downBar = { t: 20261103, o: 9800, h: 9800, l: 8700, c: 8800, v: 1300 };
    const down = makeEquityPoint(s, 'BBCA', startBar, downBar, up.peak);
    expect(down.point.equity).toBeCloseTo(99_800_000, 6);
    expect(down.point.retPct).toBeCloseTo(-0.2, 6);
    expect(down.point.ddPct).toBeLessThan(0);
    expect(down.point.ddPct).toBeCloseTo(((99_800_000 - 100_900_000) / 100_900_000) * 100, 6);
    expect(down.point.bhPct).toBeCloseTo(-2.222222, 4);
    expect(down.peak).toBeCloseTo(100_900_000, 6);
  });
});
