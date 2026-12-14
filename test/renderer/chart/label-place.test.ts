// Placing a chart tag clear of the tags already placed, and pattern labels clear of candles.
import { describe, expect, it } from 'vitest';
import { placeClear, placeLabelClear, type TagRect } from '../../../src/renderer/chart/label-place';

const r = (x: number, y: number, w = 60, h = 16) => ({ x, y, w, h });
const touches = (a: TagRect, b: TagRect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

it('keeps a tag where it is when nothing is in the way', () => {
  expect(placeClear(r(100, 50), [r(300, 50)])).toEqual(r(100, 50));
});

it('stacks a tag above one it would overlap, a step at a time', () => {
  expect(placeClear(r(100, 50), [r(120, 52)])).toEqual(r(100, 32));
  expect(placeClear(r(100, 50), [r(120, 52), r(110, 32)])).toEqual(r(100, 14));
});

it('goes below instead when there is no room above', () => {
  expect(placeClear(r(100, 4), [r(100, 4)])).toEqual(r(100, 22));
});

describe('placeLabelClear', () => {
  const bounds = { width: 800, height: 400 };
  const size = { w: 140, h: 18 };

  it('keeps the default spot right of the anchor when no candles or labels block it', () => {
    const candles = [r(400, 250, 8, 60)];
    const fit = placeLabelClear({ x: 480, y: 120 }, size, bounds, candles, []);
    expect(fit).toEqual({ rect: { x: 486, y: 111, w: 140, h: 18 }, shifted: false });
  });

  it('slides right past post-breakout candles at the same price level when the right margin is open', () => {
    // Mirrors a breakout neckline at x=480, y=150 with six retest candles immediately to the right (x=490..550).
    const candles = [490, 502, 514, 526, 538, 550].map(x => r(x, 120, 8, 65));
    const fit = placeLabelClear({ x: 480, y: 150 }, size, bounds, candles, []);
    expect(fit).not.toBeNull();
    expect(fit!.shifted).toBe(true);
    expect(fit!.rect.y).toBe(141);
    expect(fit!.rect.x).toBeGreaterThanOrEqual(558 + 3);
    expect(candles.some(c => touches(fit!.rect, c))).toBe(false);
  });

  it('stacks a second label clear in the right margin when the first already took that price level', () => {
    const candles = [490, 502, 514].map(x => r(x, 120, 8, 65));
    const first = placeLabelClear({ x: 480, y: 150 }, size, bounds, candles, [])!;
    const second = placeLabelClear({ x: 480, y: 150 }, size, bounds, candles, [first.rect]);
    expect(second).not.toBeNull();
    expect(second!.shifted).toBe(true);
    expect(touches(second!.rect, first.rect)).toBe(false);
    expect(candles.some(c => touches(second!.rect, c))).toBe(false);
  });

  it('moves vertically clear of candles when candles fill the right edge', () => {
    // Candles run all the way to x=790 around y=140..200, and also block left of anchor.
    const candles: TagRect[] = [];
    for (let x = 340; x <= 788; x += 12) candles.push(r(x, 140, 8, 60));
    const fit = placeLabelClear({ x: 640, y: 155 }, size, bounds, candles, []);
    expect(fit).not.toBeNull();
    expect(fit!.shifted).toBe(true);
    // Closer to move up above y=140 (top at 119) than down below y=200.
    expect(fit!.rect.y + fit!.rect.h).toBeLessThanOrEqual(140 - 3);
    expect(candles.some(c => touches(fit!.rect, c))).toBe(false);
  });

  it('uses open space left of anchor when right is blocked and candles cover above and below', () => {
    // Tall candles to the right of anchor (640..790) leave no room above/below on the right, while left of anchor is open.
    const candles: TagRect[] = [];
    for (let x = 640; x <= 788; x += 12) candles.push(r(x, 10, 8, 380));
    const fit = placeLabelClear({ x: 640, y: 180 }, size, bounds, candles, []);
    expect(fit).not.toBeNull();
    expect(fit!.shifted).toBe(true);
    expect(fit!.rect.x + fit!.rect.w).toBeLessThanOrEqual(640 - 3);
    expect(candles.some(c => touches(fit!.rect, c))).toBe(false);
  });

  it('skips off-screen anchors so edgeTags can handle them', () => {
    expect(placeLabelClear({ x: 480, y: -20 }, size, bounds, [], [])).toBeNull();
    expect(placeLabelClear({ x: 480, y: 420 }, size, bounds, [], [])).toBeNull();
  });

  it('never overlaps an already-placed label even when the entire pane is covered by candles', () => {
    const wall = [r(0, 0, 800, 400)];
    const first = placeLabelClear({ x: 480, y: 150 }, size, bounds, wall, []);
    expect(first).toEqual({ rect: { x: 486, y: 141, w: 140, h: 18 }, shifted: false });
    expect(placeLabelClear({ x: 480, y: 150 }, size, bounds, wall, [first!.rect])).toBeNull();
  });
});
