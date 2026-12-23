import { expect, it } from 'vitest';
import { pannedRange, pansPrice } from '../../../src/renderer/chart/price-pan';

it('a drag up or down pans the prices; a small one, or one mostly sideways, does not', () => {
  expect(pansPrice(0, 7)).toBe(false);
  expect(pansPrice(0, 8)).toBe(true);
  expect(pansPrice(0, -8)).toBe(true);
  expect(pansPrice(10, 20)).toBe(true);
  expect(pansPrice(-300, 20)).toBe(false);
});

it('dragging down by a pixel count keeps the span and moves the range up by the prices those pixels cover', () => {
  expect(pannedRange({ from: 100, to: 200 }, 50, 0.5)).toEqual({ from: 125, to: 225 });
  expect(pannedRange({ from: 100, to: 200 }, -50, 0.5)).toEqual({ from: 75, to: 175 });
});
