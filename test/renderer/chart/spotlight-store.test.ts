import { expect, it } from 'vitest';
import { createSpotlightStore } from '../../../src/renderer/chart/spotlight-store';

const counted = () => {
  const s = createSpotlightStore();
  const n = { v: 0 };
  s.subscribe(() => n.v++);
  return { s, n };
};

it('setHover notifies on a change only', () => {
  const { s, n } = counted();
  s.setHover('a:0'); s.setHover('a:0'); s.setHover(null);
  expect([s.get().hover, n.v]).toEqual([null, 2]);
});

it('togglePin pins, and a second toggle releases', () => {
  const { s } = counted();
  s.togglePin('a:0');
  expect(s.get().pinned).toBe('a:0');
  s.togglePin('a:0');
  expect(s.get().pinned).toBe(null);
});

it('togglePin on another key moves the pin', () => {
  const { s } = counted();
  s.togglePin('a:0'); s.togglePin('b:1');
  expect(s.get().pinned).toBe('b:1');
});

it('spot prefers the pinned key over the hovered one', () => {
  const { s } = counted();
  s.setHover('a:1');
  expect(s.spot()).toBe('a:1');
  s.togglePin('a:0');
  expect(s.spot()).toBe('a:0');
});

it('clearPin with nothing pinned does not notify', () => {
  const { s, n } = counted();
  s.clearPin();
  expect(n.v).toBe(0);
});

it('get returns the same object until something changes', () => {
  const { s } = counted();
  const a = s.get();
  s.setHover(null);
  expect(s.get()).toBe(a);
  s.setHover('x:0');
  expect(s.get()).not.toBe(a);
});

it('prune clears a pinned key that is gone, and a hovered one', () => {
  const { s, n } = counted();
  s.togglePin('a:0'); s.setHover('b:0');
  n.v = 0;
  s.prune(new Set(['c:0']));
  expect([s.get(), n.v]).toEqual([{ hover: null, legend: null, pinned: null }, 1]);
  s.togglePin('c:0');
  s.prune(new Set(['c:0']));
  expect(s.get().pinned).toBe('c:0');
});

it('a legend hover survives the chart clearing its own hover as the mouse leaves it', () => {
  const { s } = counted();
  s.setLegendHover('a:1');
  s.setHover(null);                       // lightweight-charts' mouseleave, after the legend's pointerenter
  expect(s.spot()).toBe('a:1');
  s.setLegendHover(null);
  expect(s.spot()).toBe(null);
});

it('a pin beats a legend hover, which beats a chart hover', () => {
  const { s } = counted();
  s.setHover('c:0'); s.setLegendHover('b:0');
  expect(s.spot()).toBe('b:0');
  s.togglePin('a:0');
  expect(s.spot()).toBe('a:0');
});

it('prune clears a legend hover that is gone', () => {
  const { s } = counted();
  s.setLegendHover('a:0');
  s.prune(new Set());
  expect(s.get().legend).toBe(null);
});
