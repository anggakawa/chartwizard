// The card shown when a detected pattern is hovered on the chart.
import { expect, it } from 'vitest';
import type { Bar, PatternHit } from '../../../src/engine/index';
import { hitCard } from '../../../src/renderer/chart/hit-card';

/** Daily bars from 2020-01-01, one a calendar day, closing at 110. */
const ymd = (d: Date): number => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
const bars: Bar[] = Array.from({ length: 70 }, (_, i) => ({ t: ymd(new Date(Date.UTC(2020, 0, 1 + i))), o: 100, h: 101, l: 99, c: 110, v: 1 }));
const DB: PatternHit = {
  kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'breakout', startIdx: 30, endIdx: 61,
  points: [{ idx: 30, price: 99.5, role: 'trough1' }],
  lines: [],
  target: 121, invalidation: 99, score: 0.43, confluence: [{ name: 'regular_bullish_rsi', kind: 'divergence' }],
};

it('names the pattern, its status, dates and score, and its levels against the last close', () => {
  expect(hitCard(DB, bars, { text: '56% up in 20d · 412 signals', title: 'x' })).toEqual({
    title: 'Double bottom', bias: 'bullish', status: 'breakout', statusText: 'Breakout',
    when: '2020-01-31 → 2020-03-02 · score 0.43',
    rows: [
      { label: 'Target', value: '121', note: '+10.0%', tone: 'up' },
      { label: 'Invalidation', value: '99', note: '−10.0%', tone: 'down' },
      { label: 'Confluence', value: 'Regular bullish RSI' },
      { label: 'Past signals', value: '56% up in 20d · 412 signals' },
    ],
  });
});

it('leaves out the rows a hit has nothing for, and gives one date for a one-bar pattern', () => {
  const candle: PatternHit = { ...DB, kind: 'candle', name: 'hammer', startIdx: 69, endIdx: 69, target: undefined, invalidation: undefined, confluence: [] };
  const card = hitCard(candle, bars, null);
  expect(card.when).toBe('2020-03-10 · score 0.43');
  expect(card.rows).toEqual([]);
});

it('gives a support or resistance its level against the last close', () => {
  const sup: PatternHit = {
    ...DB, kind: 'level', name: 'resistance', bias: 'bearish', status: 'confirmed', target: undefined, invalidation: undefined, confluence: [],
    lines: [{ from: { idx: 30, price: 121 }, to: { idx: 69, price: 121 }, role: 'level' }],
  };
  expect(hitCard(sup, bars, null).rows).toEqual([{ label: 'Level', value: '121', note: '+10.0%', tone: 'up' }]);
});
