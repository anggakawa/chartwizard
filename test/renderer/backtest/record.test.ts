import { expect, it } from 'vitest';
import { recordFor, recordLine, recordText, recordTitle } from '../../../src/renderer/backtest/record';

const e = { signals: 412, winRate: 0.56, median: 0.031, targetRate: 0.48 };
const hit = { name: 'bull_flag', status: 'breakout', bias: 'bullish' } as const;
const summary = { 'bull_flag|breakout|bullish': e };

it('recordFor: daily IDX hits that are confirmed or breakout, with an entry', () => {
  expect(recordFor(summary, hit, 'BBCA', 'D')).toBe(e);
  for (const [h, code, tf] of [[hit, 'BBCA', 'W'], [hit, 'BBCA', '1h'], [hit, 'AAPL.US', 'D'], [hit, 'BTC-USD.CC', 'D'],
    [{ ...hit, status: 'forming' }, 'BBCA', 'D'], [{ ...hit, status: 'failed' }, 'BBCA', 'D'], [{ ...hit, bias: 'bearish' }, 'BBCA', 'D']] as const) {
    expect(recordFor(summary, h, code, tf)).toBeNull();
  }
  expect(recordFor(null, hit, 'BBCA', 'D')).toBeNull();
});

it('recordText', () => {
  expect(recordText(e)).toBe('56% · 412');
  expect(recordText({ ...e, signals: 29 })).toBe('few');
  expect(recordText({ ...e, signals: 30 })).toBe('56% · 30');
  expect(recordText(null)).toBe('—');
});

it('recordLine: the sidebar’s labelled form, which has no column header to say what the numbers are', () => {
  expect(recordLine(hit, e)).toBe('56% up in 20d · 412 signals');
  expect(recordLine({ ...hit, bias: 'bearish' }, { ...e, signals: 4067 })).toBe('56% down in 20d · 4,067 signals');
  expect(recordLine(hit, { ...e, signals: 123_017 })).toBe('56% up in 20d · 123k signals');
  expect(recordLine(hit, { ...e, signals: 29 })).toBe('Few past signals');
});

it('recordTitle', () => {
  expect(recordTitle(hit, e)).toBe('Bull flag, breakout, on IDX: 412 past signals, 56% up after 20 days, median +3.1%, target reached 48%.');
  expect(recordTitle({ name: 'bearish_engulfing', status: 'confirmed', bias: 'bearish' }, { ...e, targetRate: null }))
    .toBe('Bearish engulfing, confirmed, on IDX: 412 past signals, 56% down after 20 days, median +3.1%.');
  expect(recordTitle(hit, { ...e, signals: 1234 })).toContain('1,234 past signals');
});
