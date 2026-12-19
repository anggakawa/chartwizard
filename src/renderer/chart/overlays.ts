// Pattern hits → what the chart tab draws and lists: line segments and zones in (bar index, price) space, candle
// markers, the pattern list. Pure geometry: the chart tab maps bar indexes to times and prices to screen positions.
import { isReversal } from '../../engine/index';
import type { Bar, Bias, PatternHit, PatternKind, PatternStatus, Pt } from '../../engine/index';
import type { ChartPayload } from '../../shared/ipc';
import { barLabel } from '../../shared/bar-time';
import { abbrev, fmtPrice, humanName } from '../format';
import { defaultRange } from './state';
import { COLORS, biasColor } from './theme';

export type Pane = 'price' | 'rsi';
export type Segment = { key: string; pane: Pane; x1: number; y1: number; x2: number; y2: number; color: string; width: number; dash: boolean; label?: string };
export type Zone = { key: string; x1: number; x2: number; top1: number; top2: number; bottom1: number; bottom2: number; color: string };
export type MarkerSpec = {
  key: string; idx: number; position: 'aboveBar' | 'belowBar'; shape: 'arrowUp' | 'arrowDown' | 'circle'; color: string; text: string;
  /** A focus-mode dot's size (lightweight-charts' marker size); other markers leave it out. */
  size?: number;
};
export type OverlayModel = { segments: Segment[]; zones: Zone[]; markers: MarkerSpec[] };
/** Focus draws each pattern as a dot and only the hovered or selected one in full; all draws every pattern in full. */
/** How the chart draws the patterns: not at all but the one selected or hovered in the list, as dots, or all in full. */
export type PatternMode = 'off' | 'focus' | 'all';

/** Alt+A: on to off, and off back to `last`, the mode the patterns were drawn in before. */
export function nextPatternMode(mode: PatternMode, last: Exclude<PatternMode, 'off'>): PatternMode {
  return mode === 'off' ? last : 'off';
}

/** The toolbar's Auto-detect switch, spelled out: how many patterns the filters and range leave, and how they are drawn. */
export function autoDetectTitle(mode: PatternMode, count: number): string {
  if (count === 0) return `Auto-detect${mode === 'off' ? ' is off' : ''}: no patterns in range. Alt+A ${mode === 'off' ? 'shows' : 'hides'} any that appear`;
  const n = `${count} pattern${count === 1 ? '' : 's'}`;
  const them = count === 1 ? 'it' : 'them';
  if (mode === 'off') return `Auto-detect is off: ${n} found, drawn only on hover in the list. Alt+A shows ${them}`;
  const how = mode === 'focus' ? ` drawn as ${count === 1 ? 'a dot' : 'dots'}, in full on hover` : ' drawn';
  return `Auto-detect: ${n}${how}. Alt+A hides ${them}`;
}
export type OverlayOptions = { mode: PatternMode; hoverKey: string | null };
/** How big a focus-mode dot is, against lightweight-charts' default marker size of 1. */
const DOT_SIZE = 0.6;
/** A focus-mode hit's glyph: an arrow the way its bias points, a dot when it has none. */
const GLYPH = { bullish: 'arrowUp', bearish: 'arrowDown', neutral: 'circle' } as const satisfies Record<PatternHit['bias'], MarkerSpec['shape']>;
export type ChartFilter = { kinds: Record<PatternKind, boolean>; minScore: number; reversalConfirmed: boolean };
export type PatternListItem = {
  key: string; title: string; kind: PatternKind; bias: Bias; status: PatternStatus; score: number; endDate: string;
  /** Formatted with thousands separators; absent when the hit has none. */
  target?: string; invalidation?: string; tooltip: string[];
  /** The hit's backtest record, as the short text and its spelled-out title; absent when the hit has none. */
  record?: { text: string; title: string };
  /** Sorted near price: how far its nearest level is from the last close (`0.8% away`, `At price`). */
  away?: string;
};
/** The pattern list's order: nearest level to the last close first, or the newest first. */
export type PatternSort = 'near' | 'new';

/**
 * How far a hit's nearest price is from `close`, as a share of it: the nearest of its invalidation, target, the ends of its
 * price lines and its last point. An RSI line's values are not prices, so they are left out.
 */
export function nearDistance(h: PatternHit, close: number): number {
  const last = h.points.reduce<Pt | null>((a, p) => (a === null || p.idx >= a.idx ? p : a), null);
  const prices = [h.invalidation, h.target, last?.price, ...(h.lines ?? []).filter(l => l.role !== 'rsi').map(l => l.to.price)]
    .filter((p): p is number => p !== undefined && Number.isFinite(p));
  return prices.length === 0 || !(close > 0) ? Infinity : Math.min(...prices.map(p => Math.abs(p - close) / close));
}

const awayText = (d: number) => (d < 0.0005 ? 'At price' : `${(d * 100).toFixed(1)}% away`);

/** The list's rows in its order, with the failed patterns apart: the panel shows them folded at the bottom. */
export function splitFailed(items: readonly PatternListItem[]): { active: PatternListItem[]; failed: PatternListItem[] } {
  return { active: items.filter(i => i.status !== 'failed'), failed: items.filter(i => i.status === 'failed') };
}
/** What the pattern list asks for a hit's record: its text and title, or null when the hit has none. */
export type RecordOf = (h: PatternHit) => { text: string; title: string } | null;

type Line = { from: Pt; to: Pt; role: string };

/** How many bars the target and invalidation stubs run past the pattern's last bar. */
export const TARGET_SPAN = 10;

/**
 * Identifies a hit across re-renders: the chart's selection, the list's rows and the drawn shapes all use it. The points'
 * bars are part of it: two trendlines can share their anchor and their end bar.
 */
export function hitKey(h: PatternHit): string {
  return `${h.kind}:${h.name}:${h.startIdx}:${h.endIdx}:${h.points.map(p => p.idx).join('.')}`;
}

/** The hit's points as bars after its first: unlike bar indexes, they do not depend on where the series starts. */
export function pointOffsets(h: PatternHit): number[] {
  return h.points.map(p => p.idx - h.startIdx);
}

/** Hits of the toggled-on kinds with `score ≥ minScore`; with `reversalConfirmed`, only reversals that carry confluence. */
export function visibleHits(hits: readonly PatternHit[], f: ChartFilter): PatternHit[] {
  return hits.filter(h => f.kinds[h.kind] && h.score >= f.minScore
    && (!f.reversalConfirmed || (isReversal(h) && (h.confluence?.length ?? 0) > 0)));
}

/** How many of the latest bars the chart's Recent scope covers: about six months of daily bars. */
export const RECENT_BARS = 120;

/**
 * The hits that end within the last `span` of `barCount` bars, plus the selected one wherever it ends: the chart's default
 * scope, so a long history does not bury the live patterns under every pattern ever found.
 */
export function recentHits(hits: readonly PatternHit[], barCount: number, selectedKey: string | null, span = RECENT_BARS): PatternHit[] {
  return hits.filter(h => h.endIdx >= barCount - span || hitKey(h) === selectedKey);
}

/**
 * The chart message for a selected hit that is not drawn because the chart filters hide it (a scanner hit opened on a chart
 * that hides its kind, say), or null. `visible` is `visibleHits(hits, …)`.
 */
export function hiddenHitMessage(hits: readonly PatternHit[], visible: readonly PatternHit[], selectedKey: string | null): string | null {
  if (selectedKey === null || visible.some(h => hitKey(h) === selectedKey)) return null;
  const hit = hits.find(h => hitKey(h) === selectedKey);
  return hit ? `This pattern is hidden by the chart filters (${humanName(hit.name)}).` : null;
}

/** The line's price at bar `x` (a zero-length line has one price); exact at both ends. */
function priceAt(l: Line, x: number): number {
  if (l.to.idx === l.from.idx) return l.from.price;
  const t = (x - l.from.idx) / (l.to.idx - l.from.idx);
  return l.from.price * (1 - t) + l.to.price * t;
}

/** The band between a pattern's `upper` and `lower` lines over the span both cover, or null when they share none. */
function zoneOf(key: string, lines: readonly Line[], color: string): Zone | null {
  const upper = lines.find(l => l.role === 'upper'), lower = lines.find(l => l.role === 'lower');
  if (!upper || !lower) return null;
  const x1 = Math.max(upper.from.idx, lower.from.idx), x2 = Math.min(upper.to.idx, lower.to.idx);
  if (x2 <= x1) return null;
  return { key, x1, x2, top1: priceAt(upper, x1), top2: priceAt(upper, x2), bottom1: priceAt(lower, x1), bottom2: priceAt(lower, x2), color: `${color}1f` };
}

/**
 * Where a candle hit's marker sits: its last pattern bar, above or below the bar by the pattern's bias. On the chart a glyph
 * alone (▲ ▼ ● in the bias colour, grey once failed): letters such as `BE` or `TT` crowd the bars and need a key, and the
 * hover card names it. With `letters` (the pattern audit's crops, which have no hover) the abbreviation stays.
 */
function markerOf(key: string, h: PatternHit, color: string, letters: boolean): MarkerSpec | null {
  const bars = h.points.filter(p => p.role === 'bar');
  if (bars.length === 0) return null;
  const idx = bars.reduce((m, p) => Math.max(m, p.idx), -Infinity);
  const text = letters ? abbrev(h.name) : '';
  switch (h.bias) {
    case 'bullish': return { key, idx, position: 'belowBar', shape: 'arrowUp', color, text };
    case 'bearish': return { key, idx, position: 'aboveBar', shape: 'arrowDown', color, text };
    case 'neutral': return { key, idx, position: 'aboveBar', shape: 'circle', color, text };
  }
}

/** How many of the newest hits that held keep their callouts in Show all, besides the selected and hovered ones. */
export const CALLOUTS = 2;

/**
 * The hits whose lines carry their callouts (name and status, target, invalidation): the selected and the hovered one, and in
 * Show all the `CALLOUTS` newest that did not fail. Null without `opts`, where every hit keeps them, as the pattern audit's
 * crops need. The rest keep their lines; the hover card says what they are.
 */
function calloutKeys(hits: readonly PatternHit[], selectedKey: string | null, opts: OverlayOptions | undefined): Set<string> | null {
  if (opts === undefined) return null;
  const keys = new Set<string>();
  if (selectedKey !== null) keys.add(selectedKey);
  if (opts.hoverKey !== null) keys.add(opts.hoverKey);
  if (opts.mode === 'all') {
    const newest = hits.filter(h => h.status !== 'failed').sort((a, b) => b.endIdx - a.endIdx).slice(0, CALLOUTS);
    for (const h of newest) keys.add(hitKey(h));
  }
  return keys;
}

/**
 * The drawing for `hits`, in input order. A failed hit is muted and its label says so; the selected hit is drawn
 * one step thicker. Classic hits draw their target and invalidation stubs on every chart; any other hit only
 * while selected (the pattern list's tooltip shows them for every hit).
 *
 * With `opts.mode` 'focus', every hit but the selected one is a small arrow (a dot when neutral) at its last bar, above it
 * when bearish and below otherwise, and only the selected and the hovered hit are drawn in full; the hovered one's markers stay as
 * they were, its dot alone, so hovering never moves a marker. With 'off' those two are
 * drawn the same way and the rest not at all, not even as dots: the chart shows the candles. Without `opts` it draws
 * every hit in full, as the pattern audit's crops need.
 */
export function buildOverlays(hits: readonly PatternHit[], selectedKey: string | null, opts?: OverlayOptions): OverlayModel {
  const segments: Segment[] = [], zones: Zone[] = [], markers: MarkerSpec[] = [];
  const focus = opts?.mode === 'focus', off = opts?.mode === 'off';
  const callouts = calloutKeys(hits, selectedKey, opts);
  for (const h of hits) {
    const key = hitKey(h);
    const labelled = callouts === null || callouts.has(key);
    const color = h.status === 'failed' ? COLORS.muted : biasColor(h.bias);
    const selected = key === selectedKey, bold = selected ? 1 : 0;
    // The hovered hit keeps its dot under its full drawing: without it the mouse would no longer be on a dot, the hover
    // would end and the drawing would flicker off, and a click could not select it.
    if (off && !selected && key !== opts?.hoverKey) continue;
    if (focus && !selected) {
      markers.push({ key, idx: h.endIdx, position: h.bias === 'bearish' ? 'aboveBar' : 'belowBar', shape: GLYPH[h.bias], color, text: '', size: DOT_SIZE });
      if (key !== opts?.hoverKey) continue;
    }
    const lines = h.lines ?? [];
    const first = segments.length;

    for (const l of lines) {
      segments.push({
        key, pane: l.role === 'rsi' ? 'rsi' : 'price', x1: l.from.idx, y1: l.from.price, x2: l.to.idx, y2: l.to.price,
        color, width: 2 + bold, dash: l.role === 'neckline' || l.role === 'level',
      });
    }
    if (h.kind === 'classic') {
      const zone = zoneOf(key, lines, color);
      if (zone) zones.push(zone);
      else {
        const pts = [...h.points].sort((a, b) => a.idx - b.idx);        // a copy: the engine's hit stays as it is
        const isElliott = h.name.startsWith('elliott_');
        for (let i = 1; i < pts.length; i++) {
          const waveTag = isElliott && labelled ? pts[i].role.replace(/^w/, '').toUpperCase() : undefined;
          segments.push({
            key, pane: 'price', x1: pts[i - 1].idx, y1: pts[i - 1].price, x2: pts[i].idx, y2: pts[i].price, color, width: 1 + bold, dash: false,
            ...(waveTag !== undefined ? { label: waveTag } : {}),
          });
        }
      }
    }
    if (segments.length > first && labelled) segments[first].label = `${humanName(h.name)} · ${h.status}`;

    if (h.kind === 'classic' || selected) {
      const stub = (y: number, stubColor: string, label: string) => segments.push({
        key, pane: 'price', x1: h.endIdx, y1: y, x2: h.endIdx + TARGET_SPAN, y2: y, color: stubColor, width: 1, dash: true, ...(labelled && { label }),
      });
      if (h.target !== undefined) stub(h.target, color, `Target ${fmtPrice(h.target)}`);
      if (h.invalidation !== undefined) stub(h.invalidation, COLORS.muted, `Invalidation ${fmtPrice(h.invalidation)}`);
    }

    // A hit only hovered in focus mode keeps its dot as its one marker: a second one would join the dots stacked on its bar,
    // push them along, move the hovered dot from under the mouse and pass the hover to a neighbour, round and round.
    if (h.kind === 'candle' && !(focus && !selected)) {
      const marker = markerOf(key, h, color, opts === undefined);
      if (marker) markers.push(marker);
    }
  }
  markers.sort((a, b) => a.idx - b.idx);                                   // stable: equal bars keep input order
  return { segments, zones, markers };
}

/** The bar range to show for a pattern: its span plus 20 % each side, at least 5 bars. */
export function zoomRange(h: PatternHit): { from: number; to: number } {
  const max = (h.lines ?? []).reduce((m, l) => Math.max(m, l.to.idx), h.endIdx);
  const pad = Math.max(5, Math.round(0.2 * (max - h.startIdx)));
  return { from: h.startIdx - pad, to: max + pad };
}

type Range = { from: number; to: number };

/**
 * Where to move the view to show a picked pattern without zooming in on it, or null to leave the view where it is (the
 * pattern is already on screen). A pattern in the latest bars gets the normal view; an older one is centred in a window as
 * wide as the normal view, or as wide as the pattern when it is longer.
 */
export function focusRange(h: PatternHit, bars: number, current: Range | null): Range | null {
  const span = zoomRange(h);
  if (current !== null && span.from >= current.from && span.to <= current.to) return null;
  const normal = defaultRange(bars);
  if (span.from >= normal.from && span.to <= normal.to) return normal;
  const width = Math.max(normal.to - normal.from, span.to - span.from);
  const from = Math.round((span.from + span.to - width) / 2);
  return { from, to: from + width };
}

/** The pattern list: newest first (ties by score), each row with the tooltip lines the sidebar shows on hover, and its record where `recordOf` gives one. */
export function patternListItems(hits: readonly PatternHit[], bars: readonly Bar[], recordOf?: RecordOf, sort: PatternSort = 'new'): PatternListItem[] {
  const close = bars.at(-1)?.c ?? NaN;
  const hasClose = close > 0;
  const near = sort === 'near' && hasClose;
  const dist = new Map(hasClose ? hits.map(h => [h, nearDistance(h, close)] as const) : []);
  const newest = (a: PatternHit, b: PatternHit) => b.endIdx - a.endIdx || b.score - a.score;
  const order = near ? (a: PatternHit, b: PatternHit) => dist.get(a)! - dist.get(b)! || newest(a, b) : newest;
  return [...hits].sort(order).map(h => {
    const record = recordOf?.(h) ?? null;
    const tooltip = [`Score ${h.score.toFixed(2)} · ${h.status}`];
    if (h.target !== undefined) tooltip.push(`Target ${fmtPrice(h.target)}`);
    if (h.invalidation !== undefined) tooltip.push(`Invalidation ${fmtPrice(h.invalidation)}`);
    if (h.confluence?.length) tooltip.push(`Confluence: ${h.confluence.map(c => humanName(c.name)).join(', ')}`);
    const d = dist.get(h);
    return {
      key: hitKey(h), title: humanName(h.name), kind: h.kind, bias: h.bias, status: h.status, score: h.score,
      endDate: barLabel(bars[h.endIdx].t), tooltip,
      ...(h.target !== undefined && { target: fmtPrice(h.target) }),
      ...(h.invalidation !== undefined && { invalidation: fmtPrice(h.invalidation) }),
      ...(record !== null && { record }),
      ...(d !== undefined && Number.isFinite(d) && { away: awayText(d) }),
    };
  });
}

/**
 * The hit a scanner row refers to: same name, its first and last bars fall on the row's dates, and its points on the same offsets.
 * With null offsets (a backtest signal, which stores none and whose hit may end later once it resolved) the first hit with the
 * same name and start date matches, whatever its end date and points.
 */
export function findMatchingHit(
  hits: readonly PatternHit[], bars: readonly Bar[], t: { name: string; startDate: number; endDate: number; offsets: readonly number[] | null },
): PatternHit | null {
  const offsets = t.offsets;
  if (offsets === null) return hits.find(h => h.name === t.name && bars[h.startIdx]?.t === t.startDate) ?? null;
  return hits.find(h => h.name === t.name && bars[h.startIdx]?.t === t.startDate && bars[h.endIdx]?.t === t.endDate
    && h.points.length === offsets.length && h.points.every((p, i) => p.idx - h.startIdx === offsets[i])) ?? null;
}

/** Which hits the chart draws and lists: those of the last `RECENT_BARS` bars, or every one in the history. */
export type Scope = 'recent' | 'all';
/** What one chart pane draws and lists for its payload; `hidden` is the message for a selected hit the filters hide. */
export type PaneView = { visible: PatternHit[]; model: OverlayModel; items: PatternListItem[]; selected: PatternHit | null; hidden: string | null };

const EMPTY_VIEW: PaneView = { visible: [], model: buildOverlays([], null), items: [], selected: null, hidden: null };

/**
 * A pane's hits through the filter and the scope, then its drawing, its pattern list, its selected hit and its hidden-hit message.
 * `recordOf` gives the list rows their backtest record.
 */
export function paneView(
  payload: ChartPayload | null, filter: ChartFilter, scope: Scope, selectedKey: string | null, opts?: OverlayOptions, recordOf?: RecordOf,
  sort?: PatternSort,
): PaneView {
  if (!payload) return EMPTY_VIEW;
  const hits = visibleHits(payload.hits, filter);
  const visible = scope === 'recent' ? recentHits(hits, payload.bars.length, selectedKey) : hits;
  return {
    visible, model: buildOverlays(visible, selectedKey, opts), items: patternListItems(visible, payload.bars, recordOf, sort),
    selected: visible.find(h => hitKey(h) === selectedKey) ?? null, hidden: hiddenHitMessage(payload.hits, visible, selectedKey),
  };
}

/**
 * Whether hit `key` is drawn faded: hovering a pattern isolates only that hovered pattern (dimming all others to 15%);
 * otherwise, selecting a pattern isolates only the selected one.
 */
export function isFaded(key: string, selectedKey: string | null, hoverKey: string | null): boolean {
  if (hoverKey !== null) return key !== hoverKey;
  return selectedKey !== null && key !== selectedKey;
}
