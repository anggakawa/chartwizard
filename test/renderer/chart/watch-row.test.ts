import { expect, it } from 'vitest';
import { pressureCells, quoteCells, sortByPressure, sparkPath, withLiveQuote } from '../../../src/renderer/chart/watch-row';
import type { LiveTickerQuote } from '../../../src/shared/live-feed';
import type { WatchQuote } from '../../../src/shared/watch-quote';

const q = (over: Partial<WatchQuote>): WatchQuote => ({ code: 'BBCA', date: 20261202, last: 9225, change: 225, changePct: 2.5, live: false, spark: [], ...over });

it('shows the last price and the signed change, toned by its direction', () => {
  expect(quoteCells(q({}))).toEqual({ last: '9,225', pct: '+2.50%', tone: 'up', title: 'BBCA 9,225, +225 (+2.50%) on the session before, close of 2026-12-02' });
  expect(quoteCells(q({ last: 8775, change: -225, changePct: -2.5 }))).toMatchObject({ pct: '−2.50%', tone: 'down' });
  expect(quoteCells(q({ change: 0, changePct: 0 }))).toMatchObject({ pct: '0.00%', tone: 'flat' });
});

it('says a live price is a delayed quote, and shows a dash with no session before', () => {
  expect(quoteCells(q({ live: true })).title).toBe('BBCA 9,225, +225 (+2.50%) on the session before, delayed quote of 2026-12-02');
  expect(quoteCells(q({ change: null, changePct: null }))).toMatchObject({ pct: '—', tone: 'flat', title: 'BBCA 9,225, close of 2026-12-02' });
});

it('draws smooth quadratic curves across the box, the highest at the top', () => {
  expect(sparkPath([1, 3, 2], 40, 10)).toBe('M0,9 Q20,1 30,3 L40,5');
});

it('draws a flat line through the middle for equal closes, and nothing with fewer than two', () => {
  expect(sparkPath([5, 5], 40, 10)).toBe('M0,5 L40,5');
  expect(sparkPath([5], 40, 10)).toBe('');
});

const TUE = Date.parse('2026-12-15T10:00:00+07:00');
const live = (over: Partial<LiveTickerQuote> = {}): LiveTickerQuote => ({
  code: 'BBCA', date: 20261215, asOf: TUE / 1000, lastPrice: 9000, open: 9100, high: 9100, low: 9000, volumeShares: 0, hasSessionVolume: false,
  prevClose: 9225, changePct: null, lastSide: null, minutes: [], ...over,
});

it('puts the live price over the stored quote, with its change on the close before', () => {
  const stored = q({ date: 20261214, spark: [1, 2, 9225] });
  const now = withLiveQuote(stored, live(), TUE);
  expect(now).toMatchObject({ date: 20261215, last: 9000, change: -225, spark: [2, 9225, 9000] });
  expect(quoteCells(now)).toMatchObject({ pct: '−2.44%', title: 'BBCA 9,000, −225 (−2.44%) on the session before, live price of 2026-12-15' });
  // Over today's delayed bar: the change stays on yesterday's close, and the sparkline keeps its length.
  expect(withLiveQuote(q({ date: 20261215, live: true, last: 9150, change: -75, spark: [9225, 9150] }), live({ prevClose: null }), TUE))
    .toMatchObject({ last: 9000, change: -225, spark: [9225, 9000] });
});

it('keeps the stored quote without a live price, for another day\'s, and once the day\'s final close is stored', () => {
  const stored = q({ date: 20261214 });
  for (const l of [undefined, live({ lastPrice: 0 }), live({ date: 20261212, asOf: TUE / 1000 - 3 * 86400 })]) expect(withLiveQuote(stored, l, TUE)).toBe(stored);
  const final = q({ date: 20261215 });
  expect(withLiveQuote(final, live(), TUE)).toBe(final);
});

it('moves a crypto row after midnight WIB on a Sunday, when its date is still the UTC day before', () => {
  const at = Date.parse('2026-12-20T01:00:00+07:00'); // Sunday 01:00 WIB = Saturday 18:00 UTC
  const stored = q({ code: 'BTC-USD', date: 20261219, last: 70000, change: 500, changePct: 0.72, live: true, spark: [69000, 70000] });
  const crypto = live({
    code: 'BTC-USD', source: 'binance', date: 20261219, asOf: at / 1000 - 5, lastPrice: 70500, prevClose: 69500,
  });
  const now = withLiveQuote(stored, crypto, at);
  expect(now).not.toBe(stored);
  expect(now).toMatchObject({ code: 'BTC-USD', date: 20261219, last: 70500, live: true, realtime: true, spark: [69000, 70500] });
});

it('draws the pressure from the middle, sellers to the left and buyers to the right', () => {
  expect(pressureCells(-42)).toMatchObject({ text: '−42', tone: 'down', left: 29, width: 21 });
  expect(pressureCells(31)).toMatchObject({ text: '+31', tone: 'up', left: 50, width: 15.5 });
  expect(pressureCells(0)).toMatchObject({ text: '0', tone: 'flat', width: 0 });
  expect(pressureCells(-42).title).toContain('more lots waiting to sell than to buy');
});

it('sorts by the strongest side, with the codes that have no pressure last in their own order', () => {
  const p: Record<string, number> = { A: -10, C: 60, E: 0 };
  const of = (c: string) => p[c] ?? null;
  const codes = ['A', 'B', 'C', 'D', 'E'];
  expect(sortByPressure(codes, 'buyers', of)).toEqual(['C', 'E', 'A', 'B', 'D']);
  expect(sortByPressure(codes, 'sellers', of)).toEqual(['A', 'E', 'C', 'B', 'D']);
  expect(sortByPressure(codes, 'off', of)).toBe(codes);
});
