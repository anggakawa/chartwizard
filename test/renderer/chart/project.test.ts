import { expect, it } from 'vitest';
import type { Pane, Segment } from '../../../src/renderer/chart/overlays';
import { edgeTags, projectSegments, projectZones, segmentAt, type PixelSegment, type XY } from '../../../src/renderer/chart/project';

const seg = (pane: Pane, x1: number, y1: number, x2: number, y2: number): Segment => ({ key: 'k', pane, x1, y1, x2, y2, color: '#fff', width: 1, dash: false });
const xy: XY = { x: i => (i < 0 ? null : i * 10), y: p => 500 - p };

it('projects only the requested pane and drops segments with an unknown coordinate', () => {
  const out = projectSegments([seg('price', 1, 100, 2, 110), seg('rsi', 1, 30, 2, 40), seg('price', -1, 100, 2, 100)], 'price', xy);
  expect(out.map(p => [p.x1, p.y1, p.x2, p.y2])).toEqual([[10, 400, 20, 390]]);
});

it('projects zones', () => {
  expect(projectZones([{ key: 'z', x1: 1, x2: 3, top1: 110, top2: 108, bottom1: 100, bottom2: 101, color: '#0f0' }], xy)
    .map(({ zone, ...px }) => px)).toEqual([{ x1: 10, x2: 30, top1: 390, top2: 392, bottom1: 400, bottom2: 399 }]);
});

const px = (key: string, x1: number, y1: number, x2: number, y2: number): PixelSegment => ({ seg: { ...seg('price', 0, 0, 0, 0), key }, x1, y1, x2, y2 });

it('segmentAt finds the nearest segment within the tolerance, measured to the segment, not its line', () => {
  const flat = px('flat', 0, 100, 100, 100), slope = px('slope', 0, 0, 100, 100);
  expect(segmentAt([flat, slope], 50, 103, 5)?.seg.key).toBe('flat');
  expect(segmentAt([flat, slope], 50, 52, 5)?.seg.key).toBe('slope');
  expect(segmentAt([flat, slope], 50, 75, 5)).toBeNull();
  expect(segmentAt([flat], 110, 100, 5)).toBeNull();          // beyond the end, though on the line
  expect(segmentAt([flat], 103, 100, 5)?.seg.key).toBe('flat');
  expect(segmentAt([px('dot', 10, 10, 10, 10)], 12, 11, 5)?.seg.key).toBe('dot');
});

it('edgeTags names each labelled flat line above or below the pane, while its bars are on screen', () => {
  const lab = (key: string, x1: number, y: number, x2: number, label?: string, color = '#fff') =>
    ({ seg: { ...seg('price', 0, 0, 0, 0), key, label, color }, x1, y1: y, x2, y2: y });
  const tags = edgeTags([
    lab('a', 10, -40, 90, 'Target 126.5', '#0f0'),     // above
    lab('b', 10, 250, 90, 'Invalidation 98.5'),        // below
    lab('c', 10, 100, 90, 'Neckline'),                 // on screen: no tag
    lab('d', 10, -40, 90),                             // no label: no tag
    lab('e', 300, -40, 400, 'Target 140'),             // off to the right: no tag
    { seg: { ...seg('price', 0, 0, 0, 0), key: 'f', label: 'Trend' }, x1: 0, y1: -50, x2: 50, y2: 20 },   // sloped: no tag
  ], 200, 200);
  expect(tags).toEqual([
    { key: 'a', text: '↑ Target 126.5', color: '#0f0', edge: 'top' },
    { key: 'b', text: '↓ Invalidation 98.5', color: '#fff', edge: 'bottom' },
  ]);
});
