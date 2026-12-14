// Overlay geometry from (bar index, price) space to pixels. Pure: the chart supplies the two coordinate functions.
import type { Pane, Segment, Zone } from './overlays';

/** Bar index (logical) → x, price → y; null where the chart cannot place it (no data, empty scale). */
export type XY = { x: (logical: number) => number | null; y: (price: number) => number | null };
export type PixelSegment = { seg: Segment; x1: number; y1: number; x2: number; y2: number };
export type PixelZone = { zone: Zone; x1: number; x2: number; top1: number; top2: number; bottom1: number; bottom2: number };

/** The segments drawn on `pane`, in pixels; a segment with any coordinate the chart cannot place is left out. */
export function projectSegments(segs: readonly Segment[], pane: Pane, c: XY): PixelSegment[] {
  const out: PixelSegment[] = [];
  for (const seg of segs) {
    if (seg.pane !== pane) continue;
    const x1 = c.x(seg.x1), y1 = c.y(seg.y1), x2 = c.x(seg.x2), y2 = c.y(seg.y2);
    if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
    out.push({ seg, x1, y1, x2, y2 });
  }
  return out;
}

/** The zones in pixels (zones are price-pane only); a zone with any coordinate the chart cannot place is left out. */
export function projectZones(zones: readonly Zone[], c: XY): PixelZone[] {
  const out: PixelZone[] = [];
  for (const zone of zones) {
    const x1 = c.x(zone.x1), x2 = c.x(zone.x2);
    const top1 = c.y(zone.top1), top2 = c.y(zone.top2), bottom1 = c.y(zone.bottom1), bottom2 = c.y(zone.bottom2);
    if (x1 === null || x2 === null || top1 === null || top2 === null || bottom1 === null || bottom2 === null) continue;
    out.push({ zone, x1, x2, top1, top2, bottom1, bottom2 });
  }
  return out;
}

/** The segment nearest (x, y), if one is within `tol` pixels of it; the distance is to the segment, ends included. */
export function segmentAt(segs: readonly PixelSegment[], x: number, y: number, tol: number): PixelSegment | null {
  let best: PixelSegment | null = null;
  let bestD = tol;
  for (const s of segs) {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / len2));
    const d = Math.hypot(x - (s.x1 + t * dx), y - (s.y1 + t * dy));
    if (d <= bestD) { best = s; bestD = d; }
  }
  return best;
}

export type EdgeTag = { key: string; text: string; color: string; edge: 'top' | 'bottom' };

/**
 * The labelled flat lines (targets, invalidations, levels) that lie above or below a `width` × `height` pane while some of
 * their bars are on screen: the overlay does not stretch the price scale to them, so a tag at that edge says where they went.
 */
export function edgeTags(segs: readonly PixelSegment[], width: number, height: number): EdgeTag[] {
  const out: EdgeTag[] = [];
  for (const s of segs) {
    const label = s.seg.label;
    if (label === undefined || s.y1 !== s.y2 || Math.max(s.x1, s.x2) < 0 || Math.min(s.x1, s.x2) > width) continue;
    if (s.y1 < 0) out.push({ key: s.seg.key, text: `↑ ${label}`, color: s.seg.color, edge: 'top' });
    else if (s.y1 > height) out.push({ key: s.seg.key, text: `↓ ${label}`, color: s.seg.color, edge: 'bottom' });
  }
  return out;
}
