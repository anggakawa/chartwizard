// The mouse and keyboard side of the drawing tools: placing a drawing point by point (or by dragging), selecting one,
// dragging it or one of its points, deleting it, and feeding the painter its model. The drawing being placed and the
// points being dragged live in refs and go straight to the painter on every mouse move (the chart paints them in its next
// frame, with the crosshair), so a mouse move never re-renders the chart; React hears of it only when the action ends.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { Bar } from '../../engine/index';
import {
  anchorDate, anchorToLogical, drawnOn, logicalToAnchor, shiftPoints, snapToBar, toolDef, type Anchor, type Drawing, type ToolId,
} from './drawings';
import type { DrawItem, DrawingsPrimitive } from './DrawingsPrimitive';

type ChartParts = { chart: IChartApi; candles: ISeriesApi<'Candlestick'>; drawings: DrawingsPrimitive };
type Options = {
  parts: RefObject<ChartParts | null>; el: RefObject<HTMLDivElement | null>; bars: readonly Bar[]; chartKey: string;
  drawings: Drawing[]; onChange(list: Drawing[]): void;
  /** The tool picked in the toolbar, or null for the cursor; `onToolDone` puts the cursor back once a drawing is placed. */
  tool: ToolId | null; onToolDone(): void; magnet: boolean; hidden: boolean;
  /** Whether this chart is the active pane: only the active pane takes Escape, Delete and Backspace. */
  active: boolean;
};
type Pending = { tool: ToolId; points: Anchor[]; cursor: Anchor };
type Drag = { id: string; handle: number | null; startLogical: number; startPrice: number; orig: Anchor[] };

/** A mouse press that moves further than this places a two-point drawing on release, as a drag. */
const DRAG_PX = 5;
/** How near an open, high, low or close must be, in pixels, for the magnet to pull a point onto it. */
const MAGNET_PX = 14;
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function useDrawingTools(o: Options): { selectedId: string | null } {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** The drawing being placed, and the points of the drawing being dragged until the release saves them. */
  const pending = useRef<Pending | null>(null);
  const draft = useRef<{ id: string; points: Anchor[] } | null>(null);
  const drag = useRef<Drag | null>(null);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  // The listeners are attached once and read the latest values from here.
  const live = useRef({ ...o, selectedId });
  live.current = { ...o, selectedId };

  /** Hands the painter the drawings as they stand, with the dragged one's points and the one being placed. */
  const push = useRef(() => {
    const { bars, drawings, parts, hidden, selectedId: sel } = live.current;
    const prim = parts.current?.drawings;
    if (!prim) return;
    const toItem = (id: string, tool: ToolId, points: Anchor[]): DrawItem =>
      ({ id, tool, points: points.map(a => ({ logical: anchorToLogical(bars, a), price: a.price, date: anchorDate(bars, a) })) });
    const dr = draft.current, pend = pending.current;
    // A drawing on a day before an intraday chart's first bar, or individually hidden in the Object Tree, is not handed over.
    const items = drawings
      .filter(d => !d.hidden && drawnOn(bars, d))
      .map(d => toItem(d.id, d.tool, dr?.id === d.id ? dr.points : d.points));
    const preview = pend && toItem('preview', pend.tool, [...pend.points, pend.cursor]);
    prim.setModel({ items, preview, selectedId: sel, hidden });
    // What is being placed, for the smoke test: the tool and each point's bar position and price, or nothing.
    const el = live.current.el.current;
    if (el) el.dataset.preview = preview ? `${preview.tool} ${preview.points.map(p => `${p.logical}@${p.price.toFixed(2)}`).join(' ')}` : '';
  }).current;

  // A new chart or another tool (or none) drops what was half placed; a new chart also drops the selection.
  useEffect(() => { pending.current = null; setSelectedId(null); push(); }, [o.chartKey]);
  useEffect(() => { pending.current = null; push(); }, [o.tool]);
  // Delete and Escape only reach the active pane, so a selection left on another one could not be removed.
  useEffect(() => { if (!o.active) setSelectedId(null); }, [o.active]);

  useEffect(push, [o.drawings, o.bars, selectedId, o.hidden, o.parts]);

  // The chart pans on a pressed mouse move; that is off while a tool is placing points, so a drag draws instead.
  useEffect(() => {
    o.parts.current?.chart.applyOptions({ handleScroll: { pressedMouseMove: o.tool === null } });
  }, [o.tool, o.parts]);

  useEffect(() => {
    const el = o.el.current;
    if (!el) return;

    /** The mouse in the price pane's pixels, its bar position and price; null outside the price pane. */
    function locate(e: MouseEvent, anywhere = false) {
      const p = live.current.parts.current, box = el!.getBoundingClientRect();
      if (!p) return null;
      const x = e.clientX - box.left, y = e.clientY - box.top;
      const inPane = x >= 0 && x <= p.chart.timeScale().width() && y >= 0 && y <= p.chart.panes()[0].getHeight();
      if (!inPane && !anywhere) return null;
      const logical = p.chart.timeScale().coordinateToLogical(x), price = p.candles.coordinateToPrice(y);
      if (logical === null || price === null) return null;
      return { x, y, logical: logical as number, price };
    }

    /** The anchor under the mouse at pixel height `y`; the magnet pulls it onto an OHLC price within MAGNET_PX of it. */
    function anchorAt(logical: number, price: number, y: number): Anchor {
      const { bars, magnet, parts } = live.current;
      if (!magnet) return logicalToAnchor(bars, logical, price);
      const other = parts.current?.candles.coordinateToPrice(y + MAGNET_PX) ?? null;
      const reach = other === null ? 0 : Math.abs(price - other);
      return logicalToAnchor(bars, logical, snapToBar(bars, logical, price, reach));
    }

    function commit(tool: ToolId, points: Anchor[]) {
      const { drawings, onChange, onToolDone } = live.current;
      const d: Drawing = { id: newId(), tool, points };
      pending.current = null;
      onChange([...drawings, d]);
      setSelectedId(d.id);
      onToolDone();
    }

    function onDown(e: MouseEvent) {
      if (e.button !== 0) return;
      const at = locate(e);
      if (!at) return;
      const { tool, parts } = live.current;
      if (tool !== null) {
        // The chart must not see this press: it would start a pan or a click of its own.
        e.stopPropagation();
        e.preventDefault();
        const a = anchorAt(at.logical, at.price, at.y), need = toolDef(tool).points;
        const points = [...(pending.current?.points ?? []), a];
        if (points.length >= need) commit(tool, points.slice(0, need));
        else {
          pending.current = { tool, points, cursor: a };
          downAt.current = { x: at.x, y: at.y };
          push();
        }
        return;
      }
      const hit = parts.current?.drawings.hit(at.x, at.y) ?? null;
      setSelectedId(hit?.id ?? null);
      if (!hit) return;
      e.stopPropagation();
      e.preventDefault();
      const d = live.current.drawings.find(x => x.id === hit.id);
      if (!d || d.locked) return;
      drag.current = { id: d.id, handle: hit.handle, startLogical: at.logical, startPrice: at.price, orig: d.points };
      parts.current?.chart.applyOptions({ handleScroll: { pressedMouseMove: false } });
    }

    function onMove(e: MouseEvent) {
      const pend = pending.current, g = drag.current;
      if (!pend && !g) return;
      const at = locate(e, true);
      if (!at) return;
      if (pend) pending.current = { ...pend, cursor: anchorAt(at.logical, at.price, at.y) };
      if (g) {
        const points = g.handle === null
          ? shiftPoints(live.current.bars, g.orig, Math.round(at.logical - g.startLogical), at.price - g.startPrice)
          : g.orig.map((a, i) => (i === g.handle ? anchorAt(at.logical, at.price, at.y) : a));
        draft.current = { id: g.id, points };
      }
      push();
    }

    function onUp(e: MouseEvent) {
      const { drawings, onChange, parts, tool } = live.current;
      const pend = pending.current;
      // A press-drag-release with a two-point tool places the drawing at the release point.
      if (pend && pend.points.length === 1 && toolDef(pend.tool).points === 2 && downAt.current) {
        const box = el!.getBoundingClientRect();
        if (Math.hypot(e.clientX - box.left - downAt.current.x, e.clientY - box.top - downAt.current.y) > DRAG_PX) {
          commit(pend.tool, [pend.points[0], pend.cursor]);
        }
      }
      downAt.current = null;
      if (drag.current) {
        const dr = draft.current;
        drag.current = null;
        draft.current = null;
        if (dr) onChange(drawings.map(d => (d.id === dr.id ? { ...d, points: dr.points } : d)));
        else push();
        parts.current?.chart.applyOptions({ handleScroll: { pressedMouseMove: tool === null } });
      }
    }

    function onKey(e: KeyboardEvent) {
      if (el!.offsetParent === null || !live.current.active) return;          // the chart tab is hidden, or this is not the active pane
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const { tool, selectedId: sel, drawings, onChange, onToolDone } = live.current;
      if (e.key === 'Escape') {
        if (pending.current) {
          pending.current = null;
          push();
        } else if (tool !== null) onToolDone();
        else setSelectedId(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel !== null) {
        const targetDrawing = drawings.find(d => d.id === sel);
        if (targetDrawing?.locked) return;
        e.preventDefault();
        onChange(drawings.filter(d => d.id !== sel));
        setSelectedId(null);
      }
    }

    // Capture: this runs before the chart's own handlers, so a press on a drawing can be kept from them.
    el.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKey);
    };
  }, [o.el]);

  return { selectedId };
}
