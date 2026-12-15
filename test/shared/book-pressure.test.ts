import { describe, expect, it } from 'vitest';
import {
  barPressure, bookPressure, bookWalls, continuousTrading, mergeMinutes, top3BidShare, type BookSides,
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

describe('barPressure', () => {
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
