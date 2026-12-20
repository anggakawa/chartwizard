import { describe, expect, it } from 'vitest';
import {
  barAverage, bookOfi, bookPressure, bookWalls, continuousTrading, mergeMinutes, microprice, micropriceBps, priceForNotional,
  top3BidShare, type BookMinute, type BookSides,
} from '../../src/shared/book-pressure';

const side = (from: number, step: number, lots: number[]) => lots.map((lot, i) => ({ price: from + step * i, lot }));
const book = (bids: number[], offers: number[]): BookSides => ({ bids: side(145, -1, bids), offers: side(146, 1, offers) });
/** A WIB wall-clock time as epoch milliseconds. */
const wib = (iso: string) => Date.parse(`${iso}+07:00`);

describe('bookPressure', () => {
  it('is 0 for an even book, and runs from −100 to 100', () => {
    expect(bookPressure(book([100, 50], [100, 50]))).toBe(0);
    expect(bookPressure(book([100], []))).toBe(100);
    expect(bookPressure(book([], [100]))).toBe(-100);
    expect(bookPressure(book([300], [100]))).toBe(50);
  });
  it('counts lots near the price more than lots far from it', () => {
    expect(bookPressure(book([100, 0, 0, 1000], [100, 0, 0, 0]))!).toBeLessThan(bookPressure(book([1100, 0, 0, 0], [100, 0, 0, 0]))!);
  });
  it('takes the levels from the best price outwards whatever their order', () => {
    const b = book([500, 10, 10], [100, 10, 10]);
    expect(bookPressure({ bids: [...b.bids].reverse(), offers: [...b.offers].reverse() })).toBe(bookPressure(b));
  });
  it('is null without lots', () => {
    expect(bookPressure(book([], []))).toBeNull();
    expect(bookPressure(book([0], [0]))).toBeNull();
  });
});

it('top3BidShare is the bid part of the three best levels of each side', () => {
  expect(top3BidShare(book([10, 10, 10, 900], [30, 30, 30, 1]))).toBe(0.25);
  expect(top3BidShare(book([], []))).toBeNull();
});

describe('bookWalls', () => {
  it('finds levels holding many times the usual lots, the largest first, three a side at most', () => {
    const w = bookWalls(book([100, 120, 900, 90], [100, 110, 80, 2000]), 4);
    expect(w).toEqual({ bids: [{ price: 143, lot: 900 }], offers: [{ price: 149, lot: 2000 }] });
    const many = bookWalls(book([100, 100, 100, 100, 100, 100, 5000, 6000, 7000, 8000], [100, 100, 100, 100, 100, 100]), 4);
    expect(many.bids.map(l => l.lot)).toEqual([8000, 7000, 6000]);
  });
  it('finds none in an even book or one with too few levels to say what is usual', () => {
    expect(bookWalls(book([100, 100, 100], [100, 100, 100]), 4)).toEqual({ bids: [], offers: [] });
    expect(bookWalls(book([100, 9000], [100]), 4)).toEqual({ bids: [], offers: [] });
  });
});

it('continuousTrading leaves out the pre-opening, the midday break, the closing auction and weekends', () => {
  // 2026-12-15 is a Tuesday, the 18th a Friday, the 19th a Saturday.
  const open = ['2026-12-15T09:00', '2026-12-15T11:59', '2026-12-15T13:30', '2026-12-15T15:49', '2026-12-18T11:29', '2026-12-18T14:00'];
  const shut = ['2026-12-15T08:59', '2026-12-15T12:00', '2026-12-15T13:29', '2026-12-15T15:50', '2026-12-18T11:30', '2026-12-18T13:45', '2026-12-19T10:00'];
  for (const t of open) expect(continuousTrading(wib(`${t}:00`)), t).toBe(true);
  for (const t of shut) expect(continuousTrading(wib(`${t}:00`)), t).toBe(false);
});

describe('barAverage of the pressure', () => {
  const barPressure = (bars: readonly { t: number }[], minutes: readonly BookMinute[], barSec: number) => barAverage(bars, minutes, barSec, x => x.p);
  const m = (t: number, p: number, s = 60) => ({ t: 202612150000 + t, p, s });
  it('averages the minutes inside each bar by how long they were seen, and leaves a gap where none were', () => {
    const bars = [900, 905, 910].map(x => ({ t: 202612150000 + x }));
    expect(barPressure(bars, [m(900, 40), m(904, -20, 30), m(910, 10)], 300)).toEqual([20, NaN, 10]);
  });
  it('gives a minute no bar covers to none of them', () => {
    // A thin stock's 1m chart skips minutes without a trade.
    expect(barPressure([{ t: 202612150900 }, { t: 202612150920 }], [m(900, 10), m(907, 99), m(920, 30)], 60)).toEqual([10, 30]);
  });
  it('never carries a minute over to another day', () => {
    expect(barPressure([{ t: 202612141500 }, { t: 202612150900 }], [m(900, 50)], 3600)).toEqual([NaN, 50]);
  });
});

it('mergeMinutes keeps the reading that saw more of a minute, oldest first', () => {
  const a = [{ t: 1, p: 10, s: 60 }, { t: 2, p: 10, s: 20 }];
  expect(mergeMinutes(a, [{ t: 2, p: 30, s: 45 }, { t: 3, p: 5, s: 1 }])).toEqual([{ t: 1, p: 10, s: 60 }, { t: 2, p: 30, s: 45 }, { t: 3, p: 5, s: 1 }]);
  expect(mergeMinutes(a, [])).toBe(a);
});

describe('microprice', () => {
  it('weights each best level by the lots waiting opposite it', () => {
    expect(microprice(book([300], [100]))).toBeCloseTo((145 * 100 + 146 * 300) / 400, 9);
    expect(microprice(book([100], [300]))).toBeCloseTo((145 * 300 + 146 * 100) / 400, 9);
    expect(microprice(book([100], [100]))).toBe(145.5);
  });
  it('is null unless both best levels hold lots, and does not care how the levels arrived', () => {
    expect(microprice({ bids: [], offers: side(146, 1, [100]) })).toBeNull();
    expect(microprice(book([0], [100]))).toBeNull();
    const b = book([300, 5], [100, 7]);
    expect(microprice({ bids: [...b.bids].reverse(), offers: [...b.offers].reverse() })).toBe(microprice(b));
  });
});

describe('micropriceBps', () => {
  it('is the microprice premium over the mid, in basis points', () => {
    expect(micropriceBps(book([300], [100]))).toBeCloseTo((0.25 * 10_000) / 145.5, 9);
    expect(micropriceBps(book([100], [100]))).toBe(0);
    expect(micropriceBps(book([], [100]))).toBeNull();
  });
});

describe('bookOfi', () => {
  /** Levels written plainly: [[price, lot], ...], best first. */
  const lv = (xs: [number, number][]) => xs.map(([price, lot]) => ({ price, lot }));
  const b = (bids: [number, number][], offers: [number, number][]): BookSides => ({ bids: lv(bids), offers: lv(offers) });

  it('counts bid lots added positive and offer lots added negative', () => {
    const prev = b([[1000, 100]], [[1001, 100]]);
    expect(bookOfi(prev, b([[1000, 130]], [[1001, 100]]))).toBe(30);
    expect(bookOfi(prev, b([[1000, 100]], [[1001, 140]]))).toBe(-40);
    expect(bookOfi(prev, b([[1000, 150]], [[1001, 120]]))).toBe(30);
  });

  it('counts only levels inside the band, anchored at the best bid and the best offer', () => {
    // Band at 15 bps: bids ≥ 1000·0.9985 = 998.5 and offers ≤ 1001·1.0015 = 1002.5 count; 998 and 1003 fall outside.
    const prev = b([[1000, 100], [999, 50], [998, 50]], [[1001, 100], [1002, 50], [1003, 50]]);
    expect(bookOfi(prev, b([[1000, 100], [999, 80], [998, 50]], [[1001, 100], [1002, 50], [1003, 50]]))).toBe(30);
    expect(bookOfi(prev, b([[1000, 100], [999, 50], [998, 80]], [[1001, 100], [1002, 50], [1003, 50]]))).toBe(0);
    expect(bookOfi(prev, b([[1000, 100], [999, 50], [998, 50]], [[1001, 100], [1002, 50], [1003, 90]]), 30)).toBe(-40);
  });

  it('keeps an IDX one-rupiah tick (69 bps at 145) inside the band, and leaves the level below it out', () => {
    // 145/146: bids ≥ 145·0.9985 = 144.78 and offers ≤ 146·1.0015 = 146.22 count — the top level only, not 144 or 147.
    const prev = b([[145, 100], [144, 50]], [[146, 100], [147, 50]]);
    expect(bookOfi(prev, b([[145, 130], [144, 50]], [[146, 100], [147, 50]]))).toBe(30);
    expect(bookOfi(prev, b([[145, 100], [144, 90]], [[146, 100], [147, 50]]))).toBe(0);
    expect(bookOfi(prev, b([[145, 100], [144, 50]], [[146, 100], [147, 90]]))).toBe(0);
    expect(bookOfi(prev, b([[145, 100], [144, 50]], [[146, 130], [147, 50]]))).toBe(-30);
  });

  it('ties each side\'s band to its own best level, however far the other side sits', () => {
    // Offers far away do not stretch the bid band: 999 is still within 15 bps of 1000, the best bid.
    const wide = b([[1000, 100], [999, 50]], [[1100, 100]]);
    expect(bookOfi(wide, b([[1000, 100], [999, 80]], [[1100, 100]]))).toBe(30);
    // A far bid does not stretch the offer band: 1003 is 20 bps above 1001, the best offer, and out of it.
    const farBid = b([[900, 100]], [[1001, 100], [1003, 50]]);
    expect(bookOfi(farBid, b([[900, 100]], [[1001, 100], [1003, 90]]))).toBe(0);
  });

  it('is null when either book lacks a side', () => {
    const full = b([[1000, 100]], [[1001, 100]]);
    expect(bookOfi(b([], [[1001, 100]]), full)).toBeNull();
    expect(bookOfi(full, b([[1000, 100]], []))).toBeNull();
  });

  it('with windowed books, ignores a level leaving or entering the visible top and counts an order added inside it', () => {
    const prev = b([[100, 10], [99.97, 10], [99.94, 10]], [[101, 10], [101.03, 10], [101.06, 10]]);
    // An order at 99.99 inside the window pushes the deepest level 99.94 out of view.
    const cur = b([[100, 10], [99.99, 40], [99.97, 10]], [[101, 10], [101.03, 10], [101.06, 10]]);
    expect(bookOfi(prev, cur, undefined, true)).toBe(40);
    expect(bookOfi(prev, cur)).toBe(30);
  });

  it('with windowed books, ignores a deeper level entering the visible top', () => {
    const prev = b([[100, 10], [99.97, 10]], [[101, 10], [101.03, 10]]);
    const cur = b([[100, 10], [99.97, 10], [99.91, 50]], [[101, 10], [101.03, 10]]);
    expect(bookOfi(prev, cur, undefined, true)).toBe(0);
    expect(bookOfi(prev, cur)).toBe(50);
  });

  it('with windowed books, a jump of the whole book still counts', () => {
    const prev = b([[1000, 100]], [[1001, 100]]);
    const cur = b([[1100, 100]], [[1101, 100]]);
    expect(bookOfi(prev, cur, undefined, true)).toBe(200);
  });
});

describe('priceForNotional', () => {
  const two = { bids: [{ price: 1000, lot: 5 }, { price: 999, lot: 5 }], offers: [{ price: 1000, lot: 5 }, { price: 1001, lot: 5 }] };
  it('walks the offers from the best for a buy, the bids for a sell', () => {
    // Buying 800,300 fills 5 lots at 1000 (500,000) then 300 shares at 1001 (300,300): 800 shares in all.
    expect(priceForNotional(two, 'buy', 800_300)).toBeCloseTo(1000.375, 9);
    // Selling 999,500 fills 5 lots at 1000 (500,000) then 500 shares at 999 (499,500): 1,000 shares in all.
    expect(priceForNotional(two, 'sell', 999_500)).toBeCloseTo(999.5, 9);
  });
  it('fills the last level only in part, and is null when the side cannot hold the notional', () => {
    expect(priceForNotional(two, 'buy', 250_000)).toBe(1000);
    expect(priceForNotional(two, 'buy', 2_000_000)).toBeNull();
    expect(priceForNotional({ bids: [], offers: two.offers }, 'sell', 1000)).toBeNull();
    expect(priceForNotional(two, 'buy', 0)).toBeNull();
    expect(priceForNotional(two, 'buy', -1)).toBeNull();
  });
});

it('barAverage reads any minute field and skips the minutes that lack it', () => {
  const bars = [900, 905].map(x => ({ t: 202612150000 + x }));
  const minutes: BookMinute[] = [
    { t: 202612150900, p: 40, s: 60, micro: 10 },
    { t: 202612150904, p: 20, s: 30 },
    { t: 202612150905, p: 50, s: 60, micro: 30 },
  ];
  expect(barAverage(bars, minutes, 300, m => m.micro)).toEqual([10, 30]);
  expect(barAverage(bars, minutes, 300, m => m.p)).toEqual([(40 * 60 + 20 * 30) / 90, 50]);
});
