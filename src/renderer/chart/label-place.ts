// Places chart tags and pattern labels clear of other tags and candlesticks so labels stay readable without hiding price action.
export type TagRect = { x: number; y: number; w: number; h: number };
export type PlacedLabel = { rect: TagRect; shifted: boolean };

/** The gap kept between two stacked tags, in pixels. */
const GAP = 2;
/** Breathing room kept between a pattern label and a candle's wick/body box, in pixels. */
const CANDLE_GAP = 3;
/** How far from the pane edges a placed label stays, in pixels. */
const MARGIN = 4;
/** How far the pane's top edge a stacked edge tag may go. */
const TOP = 2;

const overlapsWith = (a: TagRect, b: TagRect, gap: number): boolean =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const overlaps = (a: TagRect, b: TagRect): boolean => overlapsWith(a, b, GAP);

/** `rect`, or the nearest spot above it (else below it) in steps of its height, where it overlaps none of `placed`. */
export function placeClear(rect: TagRect, placed: readonly TagRect[]): TagRect {
  const step = rect.h + GAP;
  for (const dir of [-1, 1]) {
    for (let k = 0; k < 8; k++) {
      const y = rect.y + dir * k * step;
      if (y < TOP) break;
      const at = { ...rect, y };
      if (!placed.some(p => overlaps(at, p))) return at;
    }
  }
  return rect;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/**
 * Places a pattern label of size `(w, h)` anchored at `(anchor.x, anchor.y)` inside `(bounds.width, bounds.height)` so it
 * covers neither candles nor already-placed labels:
 * 1. Default spot to the right of the anchor (`anchor.x + 6`, vertically centred on `anchor.y`), when clear.
 * 2. Shifted right past any blocking candles at the same price level (ideal for breakouts with retest candles before the right margin).
 * 3. Closest clear spot above or below the blocking candles, or left of the anchor.
 * 4. Fallback to the default spot when it does not overlap another placed label, or null when crowded out.
 */
export function placeLabelClear(
  anchor: { x: number; y: number },
  size: { w: number; h: number },
  bounds: { width: number; height: number },
  candles: readonly TagRect[],
  placed: readonly TagRect[],
): PlacedLabel | null {
  const { w, h } = size;
  const { width, height } = bounds;
  if (anchor.y < -h / 2 || anchor.y > height + h / 2) return null;
  if (width < w + MARGIN * 2 || height < h + MARGIN * 2) return null;

  const inBounds = (r: TagRect): boolean =>
    r.x >= MARGIN && r.x + r.w <= width - MARGIN && r.y >= MARGIN && r.y + r.h <= height - MARGIN;
  const hitsPlaced = (r: TagRect): boolean => placed.some(p => overlapsWith(r, p, GAP));
  const hitsCandles = (r: TagRect): boolean => candles.some(c => overlapsWith(r, c, CANDLE_GAP));
  const isFree = (r: TagRect): boolean => inBounds(r) && !hitsPlaced(r) && !hitsCandles(r);

  const baseX = clamp(anchor.x + 6, MARGIN, width - w - MARGIN);
  const baseY = clamp(anchor.y - h / 2, MARGIN, height - h - MARGIN);
  const def: TagRect = { x: baseX, y: baseY, w, h };

  // 1. Default spot when completely clear.
  if (isFree(def)) return { rect: def, shifted: false };

  // 2. Slide right past blocking candles at the same price level (keeps neckline/level alignment in the right margin).
  const maxRightShift = Math.max(240, width * 0.45);
  let rx = anchor.x + 6;
  for (let step = 0; step < 64; step++) {
    const probe: TagRect = { x: rx, y: baseY, w, h };
    if (rx + w > width - MARGIN || rx - anchor.x > maxRightShift) break;
    let nextX = -Infinity;
    for (const c of candles) {
      if (overlapsWith(probe, c, CANDLE_GAP)) nextX = Math.max(nextX, c.x + c.w + CANDLE_GAP);
    }
    if (nextX === -Infinity) {
      if (!hitsPlaced(probe) && inBounds(probe)) return { rect: probe, shifted: true };
      // Candles are clear here, only another placed label is at this y: stack above/below in the same clear column.
      const stepY = h + GAP;
      for (let k = 1; k <= 4; k++) {
        for (const dir of [-1, 1]) {
          const stacked: TagRect = { x: rx, y: baseY + dir * k * stepY, w, h };
          if (isFree(stacked)) return { rect: stacked, shifted: true };
        }
      }
      break;
    }
    rx = nextX;
  }

  // 3. Closest clear spot: above candles, below candles, or left of anchor.
  const candidates: { rect: TagRect; cost: number }[] = [];

  // 3a. Up from baseY at baseX.
  let uy = baseY;
  for (let step = 0; step < 32 && uy >= MARGIN; step++) {
    const probe: TagRect = { x: baseX, y: uy, w, h };
    let nextY = Infinity;
    for (const c of candles) if (overlapsWith(probe, c, CANDLE_GAP)) nextY = Math.min(nextY, c.y - h - CANDLE_GAP);
    for (const p of placed) if (overlapsWith(probe, p, GAP)) nextY = Math.min(nextY, p.y - h - GAP);
    if (nextY === Infinity) {
      if (inBounds(probe)) candidates.push({ rect: probe, cost: Math.abs(uy - baseY) });
      break;
    }
    uy = nextY;
  }

  // 3b. Down from baseY at baseX.
  let dy = baseY;
  for (let step = 0; step < 32 && dy + h <= height - MARGIN; step++) {
    const probe: TagRect = { x: baseX, y: dy, w, h };
    let nextY = -Infinity;
    for (const c of candles) if (overlapsWith(probe, c, CANDLE_GAP)) nextY = Math.max(nextY, c.y + c.h + CANDLE_GAP);
    for (const p of placed) if (overlapsWith(probe, p, GAP)) nextY = Math.max(nextY, p.y + p.h + GAP);
    if (nextY === -Infinity) {
      if (inBounds(probe)) candidates.push({ rect: probe, cost: Math.abs(dy - baseY) });
      break;
    }
    dy = nextY;
  }

  // 3c. Left of anchor at baseY (useful when the breakout sits right beside the right edge and the pattern interior is open).
  let lx = anchor.x - w - 6;
  for (let step = 0; step < 32 && lx >= MARGIN && anchor.x - (lx + w) <= 120; step++) {
    const probe: TagRect = { x: lx, y: baseY, w, h };
    let nextX = Infinity;
    for (const c of candles) if (overlapsWith(probe, c, CANDLE_GAP)) nextX = Math.min(nextX, c.x - w - CANDLE_GAP);
    for (const p of placed) if (overlapsWith(probe, p, GAP)) nextX = Math.min(nextX, p.x - w - GAP);
    if (nextX === Infinity) {
      if (inBounds(probe)) candidates.push({ rect: probe, cost: Math.abs(anchor.x - (lx + w)) * 0.85 });
      break;
    }
    lx = nextX;
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.cost - b.cost);
    return { rect: candidates[0].rect, shifted: true };
  }

  // 4. Fallback when the whole pane is packed: avoid overlapping another label at minimum.
  return hitsPlaced(def) ? null : { rect: def, shifted: false };
}
