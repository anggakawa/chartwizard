import { describe, expect, it } from 'vitest';
import * as mathWithOffBoard from '../../src/shared/orderflow-math';
import { against, largeTradeSize, levelWindow, mergeLevels, tickSize, zones } from '../../src/shared/orderflow-math';
import type { OfLevelRow, OfLevelSession } from '../../src/shared/orderflow';

describe('tickSize', () => {
  it.each([[50, 1], [199, 1], [200, 2], [498, 2], [500, 5], [1995, 5], [2000, 10], [4990, 10], [5000, 25], [9000, 25]])(
    'at %i is %i', (price, tick) => expect(tickSize(price)).toBe(tick));
});

describe('largeTradeSize', () => {
  it('is Rp 200 million of a small stock, in whole lots, rounded up', () => {
    expect(largeTradeSize(5e9, 1000)).toBe(200000);
    expect(largeTradeSize(5e9, 1234)).toBe(162100);       // 162,074.6 shares
  });

  it('is 0.05% of the average traded value once that is more', () => {
    expect(largeTradeSize(1e12, 5650)).toBe(88500);       // Rp 500 million / 5,650
  });

  it('is null without a close, and falls back to the floor without an average', () => {
    expect(largeTradeSize(1e12, 0)).toBeNull();
    expect(largeTradeSize(Number.NaN, 1000)).toBe(200000);
  });
});

const s = (date: number, factor: number, all: OfLevelRow[], large: OfLevelRow[] = []): OfLevelSession => ({ date, factor, all, large });

describe('levelWindow', () => {
  const sessions = [s(1, 0.5, []), s(2, 1, []), s(3, 1, []), s(4, 1, [])];
  it('is the newest sessions, newest last', () => {
    expect(levelWindow(sessions, 2).map((x) => x.date)).toEqual([3, 4]);
    expect(levelWindow([], 5)).toEqual([]);
  });

  it('never reaches across a session whose adjustment differs from the newest one’s', () => {
    expect(levelWindow(sessions, 20).map((x) => x.date)).toEqual([2, 3, 4]);
  });
});

describe('mergeLevels', () => {
  const window = [s(1, 1, [[100, 5, 0], [101, 0, 7]], [[100, 3, 0]]), s(2, 1, [[100, 1, 2], [102, 4, 0]], [[102, 4, 0]])];
  it('adds the sessions up by price, lowest first', () => {
    expect(mergeLevels(window, 'all', false)).toEqual([[100, 6, 2], [101, 0, 7], [102, 4, 0]]);
    expect(mergeLevels(window, 'large', false)).toEqual([[100, 3, 0], [102, 4, 0]]);
  });

  it('scales prices by each session’s adjustment on an adjusted chart', () => {
    expect(mergeLevels([s(1, 0.5, [[1000, 5, 0]])], 'all', true)).toEqual([[500, 5, 0]]);
  });
});

describe('zones', () => {
  it('finds the three neighbouring steps with the most net buying and the most net selling', () => {
    // Steps of 5 between 500 and 2,000.
    const rows: OfLevelRow[] = [[1000, 10, 0], [1005, 30, 0], [1010, 40, 5], [1015, 0, 50], [1020, 0, 60], [1025, 5, 20]];
    const z = zones(rows);
    expect(z.buyers).toEqual({ low: 1000, high: 1010, net: 75 });
    expect(z.sellers).toEqual({ low: 1015, high: 1025, net: -125 });
  });

  it('counts a step that did not trade as zero, so a band may reach past the traded prices', () => {
    const z = zones([[1000, 100, 0], [1010, 90, 0]]);
    expect(z.buyers).toEqual({ low: 1000, high: 1010, net: 190 });
    expect(zones([[1000, 100, 0]]).buyers).toMatchObject({ net: 100 });
  });

  it('follows the step across a price band', () => {
    // 4,990 and 5,000 are neighbours; the step above 5,000 is 5,025.
    const z = zones([[4990, 10, 0], [5000, 10, 0], [5025, 10, 0], [5050, 0, 100]]);
    expect(z.buyers).toEqual({ low: 4990, high: 5025, net: 30 });
    expect(z.sellers?.net).toBe(-100);
  });

  it('draws no zone for a side with no band on its side of zero', () => {
    expect(zones([[1000, 10, 0], [1005, 5, 0]]).sellers).toBeNull();
    expect(zones([[1000, 0, 10]]).buyers).toBeNull();
    expect(zones([])).toEqual({ buyers: null, sellers: null });
  });

  it('takes three neighbouring rows when the prices are scaled off the grid', () => {
    const z = zones([[500.5, 10, 0], [503, 10, 0], [505.5, 10, 0], [508, 0, 50]], false);
    expect(z.buyers).toEqual({ low: 500.5, high: 505.5, net: 30 });
  });
});

describe('against', () => {
  it('says where a price is against a zone', () => {
    const zone = { low: 1000, high: 1010, net: 1 };
    expect([against(1015, zone), against(1010, zone), against(1000, zone), against(995, zone)]).toEqual(['above', 'inside', 'inside', 'below']);
  });
});

describe('withoutOffBoard', () => {
  const t = (second: number, price: number, volume: number, side: 1 | -1 | 0) =>
    ({ second, price, volume, side, buyer: 'CC', seller: 'ZP', buyerForeign: false, sellerForeign: false, buyOrder: 1, sellOrder: 2 });
  const time = [{ minute: 540, buyVol: 700, sellVol: 200 }, { minute: 920, buyVol: 5000, sellVol: 0 }, { minute: 925, buyVol: 0, sellVol: 300 }];
  const price = [{ price: 1000, buyVol: 5700, sellVol: 200, buyFreq: 4, sellFreq: 1 }, { price: 1005, buyVol: 0, sellVol: 300, buyFreq: 0, sellFreq: 1 }];

  it('takes each negotiated trade out of its 5-minute interval and its price, on the side it was given', () => {
    const { withoutOffBoard } = mathWithOffBoard;
    const out = withoutOffBoard(time, price, [t(15 * 3600 + 22 * 60 + 10, 1000, 5000, 1), t(15 * 3600 + 27 * 60, 1005, 300, -1)]);
    expect(out.time).toEqual([{ minute: 540, buyVol: 700, sellVol: 200 }]);     // the two intervals left empty are dropped
    expect(out.price).toEqual([{ price: 1000, buyVol: 700, sellVol: 200, buyFreq: 3, sellFreq: 1 }]);
    expect(out.removed).toBe(5300);
  });

  it('never goes below zero, leaves a trade of unknown side alone, and does not change what it was given', () => {
    const { withoutOffBoard } = mathWithOffBoard;
    const out = withoutOffBoard(time, price, [t(9 * 3600, 1000, 9_000_000, 1), t(9 * 3600, 1000, 100, 0), t(9 * 3600, 2000, 50, 1)]);
    expect(out.price[0]).toMatchObject({ price: 1000, buyVol: 0, sellVol: 200 });
    expect(out.time[0]).toEqual({ minute: 540, buyVol: 0, sellVol: 200 });
    expect(out.removed).toBe(5700);
    expect(time[0].buyVol).toBe(700);
    expect(price[0].buyVol).toBe(5700);
  });
});
