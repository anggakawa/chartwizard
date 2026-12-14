import { afterEach, expect, it } from 'vitest';
import { candleBodyWidth, innerRing } from '../../../src/renderer/chart/OutlinePrimitive';
import { COLORS, OUTLINE_COLOR, candleColors, setCandleOutline, setTheme } from '../../../src/renderer/chart/theme';

afterEach(() => {
  setCandleOutline('none', false);
  setTheme('midnight', false);
});

it('candle widths follow lightweight-charts 5.2.1: 3 px between 2.5 and 4 px spacing, odd like the 1 px wick', () => {
  expect(candleBodyWidth(3, 1)).toBe(3);
  expect(candleBodyWidth(7, 1)).toBe(5);         // floor(7 × 0.841) = 5, odd like the wick
  expect(candleBodyWidth(7, 2)).toBe(10);        // floor(7 × 0.841 × 2) = 11, made even like a 2 px wick
  expect(candleBodyWidth(1, 1)).toBe(1);
});

it('the bold ring sits just inside the library border, and is skipped on a body too narrow for one', () => {
  expect(innerRing(50, 20, 40, 9, 1, 1)).toEqual({ box: { x: 47, y: 21, w: 7, h: 19 }, ring: 1 });
  expect(innerRing(50, 40, 20, 9, 1, 1)?.box).toEqual({ x: 47, y: 21, w: 7, h: 19 });   // a down candle: same box
  expect(innerRing(50, 20, 40, 2, 1, 1)).toBeNull();
});

it('without an outline the borders match the bodies; with one they are dark, and so are the wicks on a light theme only', () => {
  expect(candleColors()).toMatchObject({ borderUpColor: COLORS.bull, wickUpColor: COLORS.bull });
  setCandleOutline('thin', false);
  expect(candleColors()).toMatchObject({ borderUpColor: OUTLINE_COLOR, borderDownColor: OUTLINE_COLOR, wickUpColor: COLORS.bull });
  setTheme('light', false);
  expect(candleColors()).toMatchObject({ upColor: COLORS.bull, borderUpColor: OUTLINE_COLOR, wickUpColor: OUTLINE_COLOR, wickDownColor: OUTLINE_COLOR });
});
