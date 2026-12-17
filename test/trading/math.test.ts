import { describe, expect, it } from 'vitest';
import { prefillPendingPrice, snapPendingPrice, unrealizedPnl } from '../../src/shared/trading/math';

const DATE = 20261102;

describe('trading math helpers', () => {
  it('snaps IDX pending prices to ticks and keeps them on the right side of the last price', () => {
    // BBCA around 9000: tick is 25 (>= 5000).
    expect(snapPendingPrice('BBCA', 'buy', 'limit', 9000, 9000, DATE)).toBe(8975);
    expect(snapPendingPrice('BBCA', 'buy', 'limit', 8990, 9000, DATE)).toBe(8975);
    expect(snapPendingPrice('BBCA', 'sell', 'limit', 9000, 9000, DATE)).toBe(9025);
    expect(snapPendingPrice('BBCA', 'buy', 'stop', 8990, 9000, DATE)).toBe(9025);
    expect(snapPendingPrice('BBCA', 'sell', 'stop', 9010, 9000, DATE)).toBe(8975);
    // Below 200 the tick is 1; non-IDX prices pass through untouched.
    expect(snapPendingPrice('REGB', 'buy', 'limit', 140.4, 140, DATE)).toBe(139);
    expect(snapPendingPrice('AAPL.US', 'buy', 'limit', 190.123, 200, DATE)).toBe(190.123);
  });

  it('prefills limit/stop prices on the IDX tick grid with the expected 2% offset', () => {
    const buyLimit = prefillPendingPrice('BBCA', 'buy', 'limit', 9000, DATE);
    expect(buyLimit).toBe(8825);
    expect(buyLimit % 25).toBe(0);
    const buyStop = prefillPendingPrice('BBCA', 'buy', 'stop', 9000, DATE);
    expect(buyStop).toBe(9175);
    expect(buyStop % 25).toBe(0);
    expect(prefillPendingPrice('AAPL.US', 'buy', 'limit', 200, DATE)).toBe(196);
  });

  it('unrealized P&L mirrors the legacy formula for long and short positions', () => {
    expect(unrealizedPnl({ side: 'long', qty: 1000, avgEntry: 9000 }, 9200)).toEqual({ pnl: 200_000, pct: (200 / 9000) * 100 });
    expect(unrealizedPnl({ side: 'short', qty: 100, avgEntry: 100 }, 90).pnl).toBe(1_000);
    expect(unrealizedPnl({ side: 'long', qty: 100, avgEntry: 100 }, 0)).toEqual({ pnl: 0, pct: 0 });
  });
});
