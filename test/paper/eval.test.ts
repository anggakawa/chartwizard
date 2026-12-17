import { describe, expect, it } from 'vitest';
import { createEmptyPaperState, placeOrder } from '../../src/shared/paper-engine';
import { evaluateBars, isBarAfter, type OhlcBar } from '../../src/shared/paper-eval';

let seq = 0;
const idGen = () => `ev-${++seq}`;

describe('paper bar evaluator', () => {
  it('compares daily and intraday bar keys cleanly via isBarAfter', () => {
    expect(isBarAfter(20261102, 20261101)).toBe(true);
    expect(isBarAfter(20261101, 20261101)).toBe(false);
    expect(isBarAfter(202611011015, 202611011000)).toBe(true);
    expect(isBarAfter(202611011000, 202611011000)).toBe(false);
    // Intraday bar on the same day as a daily evaluation is NOT after it; next day is.
    expect(isBarAfter(202611011500, 20261101)).toBe(false);
    expect(isBarAfter(202611020900, 20261101)).toBe(true);
    expect(isBarAfter(20261101, 202611011500)).toBe(false);
    expect(isBarAfter(20261102, 202611011500)).toBe(true);
  });

  it('applies conservative SL-before-TP tie-break when a single bar touches both levels', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
      sl: 8800, tp: 9400,
    }, { idGen });

    const bars: OhlcBar[] = [
      { t: 20261101, o: 9000, h: 9500, l: 8500, c: 9000 }, // same bar as open: ignored!
      { t: 20261102, o: 9000, h: 9500, l: 8700, c: 9300 }, // touches both SL (8800) and TP (9400) -> SL wins
    ];
    const res = evaluateBars(s, 'BBCA', bars, { idGen });
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({ kind: 'sl', price: 8800, barTime: 20261102 });
    expect(res.state.positions).toHaveLength(0);
    expect(res.state.trades[0]).toMatchObject({ exitPrice: 8800, exitReason: 'sl', netPnl: -200_000 });
  });

  it('fills gap-through SL and TP at the bar open', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 200, currentPrice: 200, barTime: 20261101,
      sl: 190, tp: 220,
    }, { idGen });
    const res = evaluateBars(s, 'AAPL.US', [{ t: 20261102, o: 185, h: 195, l: 180, c: 192 }], { idGen });
    expect(res.events[0]).toMatchObject({ kind: 'sl', price: 185 });
    expect(res.state.trades[0].exitPrice).toBe(185);
  });

  it('mirrors SL/TP checks for Short positions', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'ETH-USD.CC', side: 'sell', orderType: 'market', qty: 2, price: 3000, currentPrice: 3000, barTime: 20261101,
      sl: 3150, tp: 2700,
    }, { idGen });
    const res = evaluateBars(s, 'ETH-USD.CC', [
      { t: 20261102, o: 2990, h: 3100, l: 2800, c: 2850 },
      { t: 20261103, o: 2840, h: 2860, l: 2680, c: 2720 }, // hits TP at 2700
    ], { idGen });
    expect(res.events[0]).toMatchObject({ kind: 'tp', price: 2700, barTime: 20261103 });
    expect(res.state.trades[0].netPnl).toBeCloseTo(600, 4);
  });

  it('triggers pending Buy Limit and attaches its SL/TP for subsequent bars', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'limit', qty: 10, price: 190, currentPrice: 200, barTime: 20261101,
      sl: 180, tp: 210,
    }, { idGen });
    const bars: OhlcBar[] = [
      { t: 20261102, o: 198, h: 202, l: 192, c: 196 }, // not low enough
      { t: 20261103, o: 195, h: 196, l: 188, c: 193 }, // fills Buy Limit @ 190
      { t: 20261104, o: 194, h: 212, l: 193, c: 211 }, // hits attached TP @ 210
    ];
    const res = evaluateBars(s, 'AAPL.US', bars, { idGen });
    expect(res.events.map(e => [e.kind, e.price, e.barTime])).toEqual([
      ['limit', 190, 20261103],
      ['tp', 210, 20261104],
    ]);
    expect(res.state.orders).toHaveLength(0);
    expect(res.state.positions).toHaveLength(0);
    expect(res.state.trades[0].netPnl).toBeCloseTo(200, 4);
  });

  it('is idempotent and has no lookahead when bars after an exit change', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
      sl: 8700, tp: 9500,
    }, { idGen });
    const barsA: OhlcBar[] = [
      { t: 20261102, o: 9050, h: 9600, l: 9000, c: 9550 },
      { t: 20261103, o: 5000, h: 5000, l: 4000, c: 4000 },
    ];
    const barsB: OhlcBar[] = [
      { t: 20261102, o: 9050, h: 9600, l: 9000, c: 9550 },
    ];
    const a = evaluateBars(s, 'BBCA', barsA, { idGen });
    const b = evaluateBars(s, 'BBCA', barsB, { idGen });
    expect(a.state.trades[0].exitPrice).toBe(b.state.trades[0].exitPrice);
    expect(a.state.trades[0].netPnl).toBe(b.state.trades[0].netPnl);

    // Re-evaluating the same bars again produces zero duplicate events.
    const again = evaluateBars(a.state, 'BBCA', barsA, { idGen });
    expect(again.events).toHaveLength(0);
  });

  it('closes at the stop when the bar still forming dips through it after it was first seen', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BUAT', side: 'buy', orderType: 'market', qty: 67_500, price: 148, currentPrice: 148, barTime: 202612150905,
      sl: 146, tp: 154,
    }, { idGen });
    const entry: OhlcBar = { t: 202612150905, o: 148, h: 149, l: 141, c: 148 };
    // The 09:06 bar is first seen above the stop, then its low crosses it and the price comes back.
    const first = evaluateBars(s, 'BUAT', [entry, { t: 202612150906, o: 148, h: 148, l: 147, c: 147 }], { idGen });
    expect(first.events).toHaveLength(0);
    const later = evaluateBars(first.state, 'BUAT', [entry, { t: 202612150906, o: 148, h: 148, l: 145, c: 147 }], { idGen });
    expect(later.events).toHaveLength(1);
    expect(later.events[0]).toMatchObject({ kind: 'sl', price: 146, barTime: 202612150906, netPnl: -135_000 });
    expect(later.state.positions).toHaveLength(0);
  });

  it('defers a long stop on a flat ARB-locked bar and exits at the next unlocked open', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
      sl: 8800, tp: 9600,
    }, { idGen });
    // 2026-11-02: flat -15% vs 9,000 -> locked ARB (no bid queue). 2026-11-03 opens below the stop and is tradeable.
    const bars: OhlcBar[] = [
      { t: 20261102, o: 7650, h: 7650, l: 7650, c: 7650, v: 100000, prevClose: 9000 },
      { t: 20261103, o: 7600, h: 7700, l: 7550, c: 7650, v: 120000 },
    ];
    const res = evaluateBars(s, 'BBCA', bars, { idGen, respectLimits: true });
    expect(res.events[0]).toMatchObject({ kind: 'blocked', lockReason: 'arb_locked', code: 'BBCA', barTime: 20261102 });
    expect(res.events[1]).toMatchObject({ kind: 'sl', price: 7600, barTime: 20261103 });
    expect(res.state.positions).toHaveLength(0);
    expect(res.state.trades[0]).toMatchObject({ exitPrice: 7600, exitReason: 'sl' });
  });

  it('does not fill a pending buy limit on a zero-volume bar and emits a blocked event', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 1000, price: 8800, currentPrice: 9000, barTime: 20261101,
      sl: 8600, tp: 9400,
    }, { idGen });
    const halted: OhlcBar = { t: 20261102, o: 8900, h: 8950, l: 8750, c: 8850, v: 0 };
    const blocked = evaluateBars(s, 'BBCA', [halted], { idGen, respectLimits: true });
    expect(blocked.events).toMatchObject([{ kind: 'blocked', lockReason: 'zero_volume', code: 'BBCA', barTime: 20261102 }]);
    expect(blocked.state.positions).toHaveLength(0);
    expect(blocked.state.orders).toHaveLength(1);

    const resumed = evaluateBars(blocked.state, 'BBCA', [
      { t: 20261103, o: 8900, h: 8950, l: 8750, c: 8850, v: 100000 },
    ], { idGen, respectLimits: true });
    expect(resumed.events).toMatchObject([{ kind: 'limit', price: 8800, barTime: 20261103 }]);
    expect(resumed.state.orders).toHaveLength(0);
    expect(resumed.state.positions[0]).toMatchObject({ code: 'BBCA', qty: 1000, avgEntry: 8800 });
  });

  it('does not apply the IDX limit guard to non-IDX tickers or when respectLimits is off', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 200, currentPrice: 200, barTime: 20261101,
      sl: 190, tp: 220,
    }, { idGen });
    const crash: OhlcBar = { t: 20261102, o: 160, h: 160, l: 160, c: 160, v: 1000, prevClose: 200 };
    const us = evaluateBars(s, 'AAPL.US', [crash], { idGen, respectLimits: true });
    expect(us.events).toMatchObject([{ kind: 'sl', price: 160 }]);

    let idx = createEmptyPaperState(1000);
    idx = placeOrder(idx, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
      sl: 8800,
    }, { idGen });
    const legacyState = {
      ...idx,
      accounts: { ...idx.accounts, IDR: { ...idx.accounts.IDR, respectLimits: undefined } },
    };
    const legacy = evaluateBars(legacyState, 'BBCA', [{
      t: 20261102, o: 7650, h: 7650, l: 7650, c: 7650, v: 100000, prevClose: 9000,
    }], { idGen });
    expect(legacy.events).toMatchObject([{ kind: 'sl', price: 7650 }]);
  });

  it('live seenAt close check evaluates ARA/ARB & 0-vol locks against the real OHLCV bar, not a synthetic flat bar', () => {
    // Bought same day on a liquid, wide-range -8% bar (h > l, high volume): must NOT falsely block as arb_locked.
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9600, currentPrice: 9600,
      barTime: 20261102, seenAt: 202611021000, sl: 9300,
    }, { idGen });
    const liquidDown: OhlcBar[] = [
      { t: 20261101, o: 10000, h: 10050, l: 9950, c: 10000, v: 50_000_000 },
      { t: 20261102, o: 10000, h: 10000, l: 9200, c: 9200, v: 50_000_000 },
    ];
    const filled = evaluateBars(s, 'BBCA', liquidDown, { idGen, respectLimits: true, seenAt: 202611021400 });
    expect(filled.events).toMatchObject([{ kind: 'sl', price: 9200 }]);
    expect(filled.state.positions).toHaveLength(0);

    // Conversely, if the real bar has v === 0, seenAt close check still respects zero_volume.
    const zeroVol = evaluateBars(s, 'BBCA', [liquidDown[0], { ...liquidDown[1], v: 0 }], {
      idGen, respectLimits: true, seenAt: 202611021400,
    });
    expect(zeroVol.events).toMatchObject([{ kind: 'blocked', lockReason: 'zero_volume' }]);
    expect(zeroVol.state.positions).toHaveLength(1);
  });

  it('forwards tags and note from a pending limit order into the filled position and closed trade', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'BBCA', side: 'buy', orderType: 'limit', qty: 1000, price: 8800, currentPrice: 9000,
      barTime: 20261101, sl: 8600, tp: 9400, tags: ['Pullback'], note: 'support retest',
    }, { idGen });
    const filled = evaluateBars(s, 'BBCA', [{ t: 20261102, o: 8900, h: 8950, l: 8750, c: 8850, v: 100_000 }], { idGen });
    expect(filled.state.positions[0]).toMatchObject({ entryTags: ['Pullback'], entryNote: 'support retest' });
    const closed = evaluateBars(filled.state, 'BBCA', [{ t: 20261103, o: 8900, h: 9500, l: 8850, c: 9450, v: 100_000 }], { idGen });
    expect(closed.state.trades[0]).toMatchObject({ tags: ['Pullback'], note: 'support retest', exitReason: 'tp' });
  });
});
