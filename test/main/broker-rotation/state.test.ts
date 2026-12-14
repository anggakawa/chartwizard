// A stock's price state at one session: returns, RSI, 52-week position, volume ratio and averages from its daily bars.
import { describe, expect, it } from 'vitest';
import { priceState, type StateBar } from '../../../src/main/broker-rotation/state';

/** `n` bars on consecutive day numbers starting at 1, closes from `close(i)`, volume 100 unless `volume(i)` says otherwise. */
const series = (n: number, close: (i: number) => number, volume: (i: number) => number = () => 100): StateBar[] =>
  Array.from({ length: n }, (_, i) => ({ date: i + 1, close: close(i), adjClose: close(i), volume: volume(i) }));

describe('priceState', () => {
  it('is null without a bar on the as-of', () => {
    expect(priceState([], 5, [])).toBeNull();
    expect(priceState(series(4, () => 100), 5, [])).toBeNull();
  });

  it('reads the bars up to the as-of and ignores the ones after it', () => {
    const bars = series(30, i => 100 + i);
    const s = priceState(bars, 25, [24, 25])!;
    expect(s.close).toBe(124);
    expect(s.r1).toBeCloseTo(124 / 123 - 1);
    expect(s.r5).toBeCloseTo(124 / 119 - 1);
    expect(s.r20).toBeCloseTo(124 / 104 - 1);
    expect(s.returns[0]).toBeCloseTo(123 / 122 - 1);
    expect(s.returns[1]).toBeCloseTo(124 / 123 - 1);
  });

  it('leaves what the history is too short for as null', () => {
    const s = priceState(series(10, i => 100 + i), 10, [])!;
    expect(s).toMatchObject({ r20: null, rsi14: null, pos52: null, volRatio: null, volRatioPrev: null, vs20: null, vs50: null, vs200: null, ma20: null });
    expect(s.r5).not.toBeNull();
    expect(priceState(series(1, () => 100), 1, [1])).toMatchObject({ r1: null, returns: [0] });
  });

  it('places the close between the 52-week low and high, over at most 252 bars', () => {
    // A spike 300 bars back is outside the window; inside it the stock ranges 100..200 and closes at 125.
    const bars = series(400, i => (i === 50 ? 900 : i === 399 ? 125 : i % 2 === 0 ? 100 : 200));
    expect(priceState(bars, 400, [])!.pos52).toBeCloseTo(0.25);
    expect(priceState(series(119, i => 100 + i), 119, [])!.pos52).toBeNull();
    expect(priceState(series(150, () => 100), 150, [])!.pos52).toBeNull();
  });

  it('sets the last volume against the mean of the 20 sessions before it', () => {
    const bars = series(40, () => 100, i => (i === 39 ? 300 : i === 38 ? 50 : 100));
    const s = priceState(bars, 40, [])!;
    expect(s.volRatio).toBeCloseTo(300 / ((19 * 100 + 50) / 20));
    expect(s.volRatioPrev).toBeCloseTo(0.5);
    expect(priceState(series(40, () => 100, () => 0), 40, [])!.volRatio).toBeNull();
  });

  it('measures the close against its averages, and gives the 20-day average as a traded price', () => {
    const bars = series(60, i => (i < 59 ? 100 : 110));
    const s = priceState(bars, 60, [])!;
    expect(s.vs20).toBeCloseTo(110 / 100.5 - 1);
    expect(s.vs50).toBeCloseTo(110 / 100.2 - 1);
    expect(s.vs200).toBeNull();
    expect(s.ma20).toBeCloseTo(100.5);
    // Adjusted closes at half the traded price (a later dividend or split): returns are unchanged, the average is in traded prices.
    const halved = bars.map(b => ({ ...b, adjClose: b.close / 2 }));
    const h = priceState(halved, 60, [])!;
    expect(h.close).toBe(110);
    expect(h.vs20).toBeCloseTo(s.vs20!);
    expect(h.ma20).toBeCloseTo(100.5);
  });

  it('RSI is 100 on a rise without a down day and falls with losses', () => {
    expect(priceState(series(30, i => 100 + i), 30, [])!.rsi14).toBe(100);
    const mixed = priceState(series(60, i => 100 + (i % 2 === 0 ? 0 : 1) - i * 0.5), 60, [])!.rsi14!;
    expect(mixed).toBeGreaterThan(0);
    expect(mixed).toBeLessThan(50);
  });

  it('a timing session without a bar, or without a bar before it, returns 0', () => {
    const bars = series(30, i => 100 + i).filter(b => b.date !== 28);
    const s = priceState(bars, 30, [1, 28, 29])!;
    expect(s.returns[0]).toBe(0);
    expect(s.returns[1]).toBe(0);
    expect(s.returns[2]).toBeCloseTo(128 / 126 - 1);
  });
});
