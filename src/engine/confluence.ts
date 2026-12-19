// Confluence (spec §5.6): after every detector has run, a hit lists in `confluence` the other hits that confirm it
// at the same structural point (within ±windowBars) or at an older S/R level, and gains a score bonus per entry.
import type { Bar, PatternHit, PatternKind } from '../shared/types';
import { REVERSAL_CANDLES } from './candles/detector';
import type { SeriesContext } from './context';

/** The classic patterns that reverse the move before them. */
const CLASSIC_REVERSALS: ReadonlySet<string> = new Set([
  'double_top', 'double_bottom', 'head_and_shoulders', 'inverse_head_and_shoulders', 'rising_wedge', 'falling_wedge',
  'elliott_impulse_bull', 'elliott_impulse_bear', 'elliott_zigzag_bull', 'elliott_zigzag_bear',
]);

/** Whether `hit` reverses the move before it: a reversal candle, a classic reversal or a regular divergence, never a level. */
export function isReversal(hit: PatternHit): boolean {
  switch (hit.kind) {
    case 'candle': return REVERSAL_CANDLES.has(hit.name);
    case 'classic': return CLASSIC_REVERSALS.has(hit.name);
    case 'divergence': return hit.name.startsWith('regular_');
    case 'level': return false;
  }
}

/** Support or resistance hit `id`: its price and its earliest touch. */
type Level = { id: number; price: number; first: number };

/** The bars a hit is tied to: the idx of each point, then endIdx. */
const anchorsOf = (h: PatternHit): number[] => [...h.points.map(p => p.idx), h.endIdx];

/** Each hit of `ids` listed under every bar it is anchored to. */
function byAnchor(ids: number[], anchors: number[][]): Map<number, number[]> {
  const at = new Map<number, number[]>();
  for (const i of ids) {
    for (const x of anchors[i]) {
      const list = at.get(x);
      if (!list) at.set(x, [i]);
      else if (list[list.length - 1] !== i) list.push(i);   // a hit's pushes are consecutive, so this drops its repeats
    }
  }
  return at;
}

/** Lowest low (bullish) or highest high (bearish) over `[startIdx, endIdx]`. */
function extreme(bars: Bar[], h: PatternHit): number {
  let e = h.bias === 'bullish' ? Infinity : -Infinity;
  for (let x = h.startIdx; x <= h.endIdx; x++) e = h.bias === 'bullish' ? Math.min(e, bars[x].l) : Math.max(e, bars[x].h);
  return e;
}

/**
 * The hits in input order, each a new object; a confirmed primary also carries `confluence` (one entry per
 * distinct confirmer name and kind, in input order) and `score + bonus × entries`, capped at 1. Confirmers link by:
 * 1–2. a regular divergence of the same bias near a classic hit or a trendline breakout;
 * 3. a reversal candle of the same bias near a regular divergence (a hidden divergence signals continuation,
 *    so it takes part in neither rule);
 * 4. a support (bullish) or resistance (bearish) level within `sr.clusterTolAtr` ATR of a non-level reversal's
 *    extreme, touched more than `windowBars` before the reversal starts, so it is not built from its own pivots.
 * Near: some anchor of each is at most `windowBars` apart. Rules read only the input hits, so bonuses never chain.
 */
export function applyConfluence(hits: PatternHit[], bars: Bar[], ctx: SeriesContext): PatternHit[] {
  const { windowBars: w, bonus } = ctx.cfg.confluence, tolAtr = ctx.cfg.sr.clusterTolAtr;
  const anchors = hits.map(anchorsOf), links: number[][] = hits.map(() => []);
  const nearDivergence: number[] = [], regularDivergences: number[] = [], reversalCandles: number[] = [];
  const supports: Level[] = [], resistances: Level[] = [];
  hits.forEach((h, i) => {
    if (h.kind === 'classic' || (h.kind === 'level' && h.name.startsWith('trendline_') && h.status === 'breakout')) nearDivergence.push(i);
    else if (h.kind === 'divergence' && isReversal(h)) regularDivergences.push(i);
    else if (h.kind === 'candle' && isReversal(h)) reversalCandles.push(i);
    else if (h.kind === 'level' && (h.name === 'support' || h.name === 'resistance') && h.lines?.length) {
      const first = h.points.reduce((m, p) => Math.min(m, p.idx), Infinity);
      (h.name === 'support' ? supports : resistances).push({ id: i, price: h.lines[0].from.price, first });
    }
  });

  /** Links to `p` every hit of `at` with p's bias anchored within ±w bars of an anchor of `p`. */
  const linkNear = (p: number, at: Map<number, number[]>) => {
    for (const a of anchors[p]) {
      for (let x = a - w; x <= a + w; x++) for (const c of at.get(x) ?? []) if (hits[c].bias === hits[p].bias) links[p].push(c);
    }
  };
  if (regularDivergences.length > 0) {
    const divAt = byAnchor(regularDivergences, anchors);
    for (const p of nearDivergence) linkNear(p, divAt);                                  // rows 1–2
  }
  if (reversalCandles.length > 0) {
    const candleAt = byAnchor(reversalCandles, anchors);
    for (const p of regularDivergences) linkNear(p, candleAt);                           // row 3
  }
  if (supports.length + resistances.length > 0) {                                        // row 4
    hits.forEach((h, p) => {
      const levels = h.bias === 'bullish' ? supports : h.bias === 'bearish' ? resistances : [];
      if (levels.length === 0 || !isReversal(h)) return;
      const e = extreme(bars, h), tol = tolAtr * ctx.atr[h.endIdx];
      for (const lv of levels) if (Math.abs(e - lv.price) <= tol && lv.first < h.startIdx - w) links[p].push(lv.id);
    });
  }

  return hits.map((h, i) => {
    if (links[i].length === 0) return { ...h };
    const seen = new Set<string>(), confluence: { name: string; kind: PatternKind }[] = [];
    for (const c of links[i].sort((a, b) => a - b)) {
      const { name, kind } = hits[c], key = `${kind}:${name}`;
      if (!seen.has(key)) { seen.add(key); confluence.push({ name, kind }); }
    }
    return { ...h, confluence, score: Math.min(1, h.score + bonus * confluence.length) };
  });
}
