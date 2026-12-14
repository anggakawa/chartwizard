import { expect, it } from 'vitest';
import { quoteCells, sparkPath } from '../../../src/renderer/chart/watch-row';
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
