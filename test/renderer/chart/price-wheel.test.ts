import { expect, it } from 'vitest';
import { paneAtY, scaledRange } from '../../../src/renderer/chart/price-wheel';

it('wheel down widens and wheel up narrows, around the anchor', () => {
  const r = { from: 100, to: 200 };
  const wide = scaledRange(r, 150, 100), narrow = scaledRange(r, 150, -100);
  expect(wide.to - wide.from).toBeCloseTo(110);
  expect(narrow.to - narrow.from).toBeCloseTo(100 / 1.1);
  expect((150 - narrow.from) / (narrow.to - narrow.from)).toBeCloseTo(0.5);         // the anchor stays where it was on screen
  const off = scaledRange(r, 120, -100);
  expect((120 - off.from) / (off.to - off.from)).toBeCloseTo(0.2);
});

it('the span never falls below 0.5 % of the anchor', () => {
  const r = scaledRange({ from: 999, to: 1001 }, 1000, -1000);
  expect(r.to - r.from).toBeCloseTo(5);
  expect((1000 - r.from) / (r.to - r.from)).toBeCloseTo(0.5);
});

it('an oscillator pane anchored at 0 still zooms and never collapses', () => {
  const r = scaledRange({ from: -1, to: 1 }, 0, -100);
  expect(r.to - r.from).toBeCloseTo(2 / 1.1);
  const tiny = scaledRange({ from: -0.00002, to: 0.00002 }, 0, -500);
  expect(tiny.to - tiny.from).toBeCloseTo(1e-4);
});

it('paneAtY finds the pane under the pointer, separators included, and null past the panes', () => {
  expect(paneAtY([400, 90, 120], 10)).toBe(0);
  expect(paneAtY([400, 90, 120], 400.5)).toBe(0);
  expect(paneAtY([400, 90, 120], 450)).toBe(1);
  expect(paneAtY([400, 90, 120], 600)).toBe(2);
  expect(paneAtY([400, 90, 120], 700)).toBeNull();
});
