// The price each paper position is marked and closed at: the chart on screen, else the live quote, else the stored close.
import { describe, expect, it } from 'vitest';
import { paperMarks } from '../../../src/renderer/paper/marks';
import type { LiveTickerQuote } from '../../../src/shared/live-feed';

/** Wednesday 2026-12-16, 10:05 WIB. */
const NOW = Date.UTC(2026, 11, 16, 3, 5);
const quote = (code: string, lastPrice: number, over: Partial<LiveTickerQuote> = {}): LiveTickerQuote => ({
  code, date: 20261216, asOf: NOW / 1000, lastPrice, open: lastPrice, high: lastPrice, low: lastPrice, volumeShares: 0, minutes: [], ...over,
} as LiveTickerQuote);
const pane = (code: string, c: number) => ({ code, bars: [{ c: c - 5 }, { c }] });
const marks = (o: Partial<Parameters<typeof paperMarks>[0]>) =>
  Object.fromEntries(paperMarks({ stored: { TINS: 2980, IRSX: 256 }, quotes: {}, panes: [], nowMs: NOW, ...o }));

describe('paperMarks', () => {
  it('marks a stock no chart shows at its live quote, not at the stored close', () => {
    expect(marks({ quotes: { TINS: quote('TINS', 2930) }, panes: [pane('BBCA', 9000)] })).toEqual({ TINS: 2930, IRSX: 256, BBCA: 9000 });
  });
  it('a chart on screen keeps its own last price', () => {
    expect(marks({ quotes: { TINS: quote('TINS', 2930) }, panes: [pane('TINS', 2940)] }).TINS).toBe(2940);
  });
  it('an empty or still loading pane leaves the quote in place', () => {
    expect(marks({ quotes: { TINS: quote('TINS', 2930) }, panes: [null, { code: 'TINS', bars: [] }] }).TINS).toBe(2930);
  });
  it('ignores a quote of an earlier session and one without a price', () => {
    expect(marks({ quotes: { TINS: quote('TINS', 2930, { date: 20261215, asOf: NOW / 1000 - 86_400 }) } }).TINS).toBe(2980);
    expect(marks({ quotes: { TINS: quote('TINS', 0) } }).TINS).toBe(2980);
  });
  it('a US stock never takes the quote of the IDX stock with the same letters', () => {
    expect(marks({ stored: { 'META.US': 600 }, quotes: { META: quote('META', 210) } })['META.US']).toBe(600);
  });
  it('marks a held stock that has no stored close yet', () => {
    expect(marks({ stored: {}, quotes: { TINS: quote('TINS', 2930) } })).toEqual({ TINS: 2930 });
  });
});
