// Interactive on-chart pills for open positions, draggable SL/TP brackets, draggable pending Limit/Stop orders,
// and the price-axis `+` quick-order button. Synced imperatively to PaperTradePrimitive for 60fps zero-rerender feel.
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { dayOf } from '../../shared/bar-time';
import { snapToIdxTick } from '../../shared/idx-rules';
import { marketOf } from '../../shared/markets';
import { validateBrackets, validatePendingPrice } from '../../shared/paper-engine';
import { idxDateOfEpochMs } from '../../shared/trading/calendar';
import { defaultBracketPrice, projectedPnl, snapBracketPrice, unrealizedPnl } from '../../shared/trading/math';
import {
  fmtPaperQty, fmtPillPnl, fmtSignedPct, paperCurrencyOf, resolveOrderSize,
} from '../../shared/paper-sizing';
import type { OrderSide, PaperOrder, PaperPosition, PendingOrderType, SizeUnit } from '../../shared/paper';
import type { PaperLayoutSnapshot, PaperLineKind, PaperTradePrimitive } from '../chart/PaperTradePrimitive';
import { COLORS } from '../chart/theme';
import { fmtAxisPrice, fmtPrice } from '../format';
import { CloseIcon, GripIcon, PlusIcon } from '../icons';

type DragKind =
  | { kind: 'sl' | 'tp'; lineId: string; isNew: boolean }
  | { kind: 'order'; lineId: string; order: PaperOrder };

type QuickMenu = { price: number; y: number };

type Props = {
  code: string;
  markPrice: number | null;
  barTime: number | null;
  position: PaperPosition | null;
  orders: readonly PaperOrder[];
  paperEnabled: boolean;
  suppressQuickAdd: boolean;
  amount: string;
  unit: SizeUnit;
  primitiveRef: RefObject<PaperTradePrimitive | null>;
  chartElRef: RefObject<HTMLDivElement | null>;
  onUpdateBrackets(sl: number | null, tp: number | null): void;
  onClosePosition(): void;
  onModifyOrder(id: string, price: number): void;
  onCancelOrder(id: string): void;
  onPlaceQuickPending(side: OrderSide, orderType: PendingOrderType, qty: number, price: number): void;
};

const DRAG_THRESHOLD_PX = 5;
const MIN_PILL_GAP = 25;

/** Nudges pills vertically when two lines sit within `MIN_PILL_GAP` pixels so pills never overlap each other. */
function spreadPillYs(entries: { id: string; y: number; priority: number }[], paneHeight: number): Map<string, number> {
  const sorted = [...entries].sort((a, b) => a.y - b.y || a.priority - b.priority);
  const placed: { id: string; y: number }[] = [];
  for (const e of sorted) {
    let y = Math.max(14, Math.min(paneHeight - 14, e.y));
    if (placed.length > 0) {
      const prev = placed[placed.length - 1];
      if (y - prev.y < MIN_PILL_GAP) y = Math.min(paneHeight - 14, prev.y + MIN_PILL_GAP);
    }
    placed.push({ id: e.id, y });
  }
  // Second pass upward in case clamping against bottom bunched the last two pills.
  for (let i = placed.length - 2; i >= 0; i--) {
    if (placed[i + 1].y - placed[i].y < MIN_PILL_GAP) {
      placed[i].y = Math.max(14, placed[i + 1].y - MIN_PILL_GAP);
    }
  }
  return new Map(placed.map(p => [p.id, p.y]));
}

export function PaperOverlay({
  code, markPrice, barTime, position, orders, paperEnabled, suppressQuickAdd, amount, unit,
  primitiveRef, chartElRef, onUpdateBrackets, onClosePosition, onModifyOrder, onCancelOrder, onPlaceQuickPending,
}: Props) {
  const [showPct, setShowPct] = useState(false);
  const [quickMenu, setQuickMenu] = useState<QuickMenu | null>(null);
  const pillRefs = useRef(new Map<string, HTMLDivElement>());
  const previewPillRef = useRef<HTMLDivElement | null>(null);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const plusPriceRef = useRef<number | null>(null);
  const plusYRef = useRef<number>(0);
  const rightOffsetRef = useRef<number>(64);
  const placedYsRef = useRef<number[]>([]);
  const dragRef = useRef<{
    target: DragKind;
    startY: number;
    moved: boolean;
    lastPrice: number;
    color: string;
    lineKind: PaperLineKind;
  } | null>(null);

  const currency = paperCurrencyOf(code);

  const setPillRef = (id: string) => (el: HTMLDivElement | null) => {
    if (el) pillRefs.current.set(id, el);
    else pillRefs.current.delete(id);
  };

  // Sync all pill positions imperatively on every PaperTradePrimitive frame with collision avoidance.
  useEffect(() => {
    const prim = primitiveRef.current;
    if (!prim) return;
    const applyLayout = (snap: PaperLayoutSnapshot) => {
      const chartWidth = chartElRef.current?.clientWidth ?? 0;
      const rightPad = Math.max(52, chartWidth - snap.paneWidth + 4);
      rightOffsetRef.current = rightPad;

      const visibleEntries: { id: string; y: number; priority: number }[] = [];
      for (const [id, el] of pillRefs.current) {
        const y = snap.coords.get(id) ?? null;
        if (y === null || y < 10 || y > snap.paneHeight - 10) {
          el.style.visibility = 'hidden';
        } else {
          visibleEntries.push({ id, y, priority: id.startsWith('pos:') ? 0 : 1 });
        }
      }

      const spread = spreadPillYs(visibleEntries, snap.paneHeight);
      placedYsRef.current = [...spread.values()];
      for (const [id, y] of spread) {
        const el = pillRefs.current.get(id);
        if (!el) continue;
        el.style.visibility = 'visible';
        el.style.right = `${rightPad}px`;
        el.style.transform = `translate3d(0, ${Math.round(y)}px, 0) translateY(-50%)`;
      }

      const prevEl = previewPillRef.current;
      if (prevEl && dragRef.current) {
        const y = snap.coords.get(dragRef.current.target.lineId) ?? null;
        if (y !== null && y >= 10 && y <= snap.paneHeight - 10) {
          prevEl.style.visibility = 'visible';
          prevEl.style.right = `${rightPad}px`;
          prevEl.style.transform = `translate3d(0, ${Math.round(y)}px, 0) translateY(-50%)`;
        }
      }
    };
    prim.setLayoutListener(applyLayout);
    return () => prim.setLayoutListener(null);
  }, [primitiveRef, chartElRef, position, orders]);

  const quickMenuRef = useRef(quickMenu);
  quickMenuRef.current = quickMenu;
  const hasMark = markPrice !== null;

  // Show a `+` button beside the right price scale on hover (auto-hides near existing pills). It carries no price of its
  // own: the crosshair's label on the axis beside it already shows that price.
  useEffect(() => {
    const el = chartElRef.current;
    const btn = plusRef.current;
    if (!el || !btn) return;
    if (!paperEnabled || suppressQuickAdd || !hasMark) {
      btn.style.visibility = 'hidden';
      return;
    }
    // Cache chart bounding box and coalesce pointer updates to 1 rAF so mousemove never triggers synchronous reflow.
    let cachedRect: DOMRect | null = null;
    const invalidateRect = () => { cachedRect = null; };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(invalidateRect) : null;
    ro?.observe(el);
    window.addEventListener('resize', invalidateRect);
    window.addEventListener('scroll', invalidateRect, true);

    let rafId = 0;
    let pendingX = 0;
    let pendingY = 0;
    let lastShownY = -1;

    const hidePlus = () => {
      if (btn.style.visibility !== 'hidden') btn.style.visibility = 'hidden';
      plusPriceRef.current = null;
      lastShownY = -1;
    };

    const flushMove = () => {
      rafId = 0;
      const prim = primitiveRef.current;
      if (!prim || dragRef.current) {
        hidePlus();
        return;
      }
      const rect = (cachedRect ??= el.getBoundingClientRect());
      const x = pendingX - rect.left;
      const y = pendingY - rect.top;
      const h = prim.paneHeight();
      const w = prim.paneWidth();
      // Only show `+ <price>` when hovering inside the price pane and not colliding with a position/bracket pill.
      const nearPill = placedYsRef.current.some(py => Math.abs(py - y) < 16);
      if (x < 0 || x > rect.width || y < 16 || y > h - 16 || nearPill) {
        hidePlus();
        return;
      }
      const px = prim.coordinateToPrice(y);
      if (px === null || !Number.isFinite(px) || px <= 0) {
        hidePlus();
        return;
      }
      plusPriceRef.current = px;
      plusYRef.current = y;
      const roundedY = Math.round(y);
      const scaleW = Math.max(48, rect.width - w);
      if (roundedY !== lastShownY) {
        lastShownY = roundedY;
        btn.style.right = `${scaleW + 4}px`;
        btn.style.transform = `translate3d(0, ${roundedY}px, 0) translateY(-50%)`;
      }
      if (btn.style.visibility !== 'visible') btn.style.visibility = 'visible';
    };

    const onMove = (e: MouseEvent) => {
      pendingX = e.clientX;
      pendingY = e.clientY;
      if (rafId === 0) rafId = requestAnimationFrame(flushMove);
    };
    const onEnter = () => { cachedRect = null; };
    // The button lies over the chart, so moving onto it leaves the chart: it stays, or it could never be clicked.
    const onLeave = (e: MouseEvent) => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (e.relatedTarget instanceof Node && btn.contains(e.relatedTarget)) return;
      if (!quickMenuRef.current) hidePlus();
    };
    const onPlusLeave = (e: MouseEvent) => {
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
      if (!quickMenuRef.current) hidePlus();
    };
    el.addEventListener('mouseenter', onEnter);
    el.addEventListener('mousemove', onMove, { passive: true });
    el.addEventListener('mouseleave', onLeave);
    btn.addEventListener('mouseleave', onPlusLeave);
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', invalidateRect);
      window.removeEventListener('scroll', invalidateRect, true);
      el.removeEventListener('mouseenter', onEnter);
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      btn.removeEventListener('mouseleave', onPlusLeave);
    };
  }, [chartElRef, primitiveRef, paperEnabled, suppressQuickAdd, hasMark]);

  useEffect(() => {
    if (!quickMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setQuickMenu(null); };
    const onDown = () => setQuickMenu(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [quickMenu]);

  /**
   * Snaps a dragged IDX price to a Fraksi Harga tick only when the snapped price remains a valid bracket/order level
   * (preserving raw precision on deep pre-split adjusted bars instead of collapsing SL onto entry).
   */
  function snapDragPrice(raw: number, target: DragKind): number {
    if (marketOf(code) !== 'IDX' || !Number.isFinite(raw) || raw <= 0) return raw;
    const snapped = snapToIdxTick(raw, 'nearest');
    if (target.kind === 'order') {
      const ref = markPrice ?? target.order.price;
      try {
        validatePendingPrice(target.order.side, target.order.orderType, snapped, ref);
        return snapped;
      } catch {
        return raw;
      }
    }
    if (!position) return raw;
    const ref = markPrice ?? position.avgEntry;
    try {
      validateBrackets(
        position.side,
        ref,
        target.kind === 'sl' ? snapped : position.sl,
        target.kind === 'tp' ? snapped : position.tp,
      );
      if (snapped === position.avgEntry) return raw;
      return snapped;
    } catch {
      return raw;
    }
  }

  function startDrag(e: PointerEvent<HTMLElement>, target: DragKind, initialPrice: number, color: string, lineKind: PaperLineKind) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { target, startY: e.clientY, moved: false, lastPrice: initialPrice, color, lineKind };
  }

  function moveDrag(e: PointerEvent<HTMLElement>) {
    const d = dragRef.current;
    const prim = primitiveRef.current;
    const chartEl = chartElRef.current;
    if (!d || !prim || !chartEl) return;
    e.stopPropagation();
    if (!d.moved && Math.abs(e.clientY - d.startY) >= DRAG_THRESHOLD_PX) d.moved = true;
    if (!d.moved) return;
    const rect = chartEl.getBoundingClientRect();
    const y = Math.max(8, Math.min(prim.paneHeight() - 8, e.clientY - rect.top));
    const pxRaw = prim.coordinateToPrice(y);
    if (pxRaw === null || !Number.isFinite(pxRaw) || pxRaw <= 0) return;
    const px = snapDragPrice(pxRaw, d.target);
    d.lastPrice = px;
    prim.setDragOverride({ id: d.target.lineId, price: px, color: d.color, kind: d.lineKind, dashed: true });

    const pill = d.target.kind !== 'order' && d.target.isNew
      ? previewPillRef.current
      : pillRefs.current.get(d.target.lineId) ?? null;
    if (pill) {
      const valSpan = pill.querySelector<HTMLElement>('[data-drag-val]');
      if (valSpan) {
        if (d.target.kind === 'order') {
          valSpan.textContent = fmtPrice(px);
        } else if (position) {
          const proj = projectedPnl(position, px);
          valSpan.textContent = `${fmtPrice(px)} · ${fmtPillPnl(proj.pnl, currency)}`;
        }
      }
      if (d.target.kind !== 'order' && d.target.isNew) {
        const tagSpan = pill.querySelector<HTMLElement>('[data-drag-tag]');
        if (tagSpan) tagSpan.textContent = d.target.kind === 'sl' ? 'SL' : 'TP';
        pill.dataset.tone = d.target.kind === 'sl' ? 'bear' : 'bull';
        pill.style.visibility = 'visible';
        pill.style.right = `${rightOffsetRef.current}px`;
        pill.style.transform = `translate3d(0, ${Math.round(y)}px, 0) translateY(-50%)`;
      }
    }
  }

  function endDrag(e: PointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    dragRef.current = null;
    primitiveRef.current?.setDragOverride(null);
    if (previewPillRef.current) previewPillRef.current.style.visibility = 'hidden';

    if (d.target.kind === 'order') {
      if (d.moved) onModifyOrder(d.target.order.id, d.lastPrice);
      return;
    }

    if (!position) return;
    const refPrice = markPrice ?? position.avgEntry;
    if (d.target.isNew && !d.moved) {
      const ruleDate = barTime !== null ? dayOf(barTime) : idxDateOfEpochMs(Date.now());
      const suggested = snapBracketPrice(
        code, position.side, d.target.kind,
        defaultBracketPrice(position.side, d.target.kind, refPrice), refPrice, ruleDate,
      );
      if (d.target.kind === 'sl') onUpdateBrackets(suggested, position.tp);
      else onUpdateBrackets(position.sl, suggested);
      return;
    }
    if (d.moved) {
      if (d.target.kind === 'sl') onUpdateBrackets(d.lastPrice, position.tp);
      else onUpdateBrackets(position.sl, d.lastPrice);
    }
  }

  function handlePlusClick(e: React.MouseEvent) {
    e.stopPropagation();
    let px = plusPriceRef.current;
    if (px === null || markPrice === null) return;
    if (marketOf(code) === 'IDX') {
      const snapped = snapToIdxTick(px, 'nearest');
      if (snapped !== markPrice && (snapped < markPrice) === (px < markPrice)) px = snapped;
    }
    setQuickMenu({ price: px, y: plusYRef.current });
  }

  function placeFromQuickMenu(side: OrderSide, orderType: PendingOrderType) {
    if (!quickMenu || markPrice === null || barTime === null) return;
    const resolved = resolveOrderSize(code, Number(amount.replace(/,/g, '')), unit, quickMenu.price);
    if (!resolved.ok) return;
    onPlaceQuickPending(side, orderType, resolved.qty, quickMenu.price);
    setQuickMenu(null);
  }

  const live = position && markPrice !== null ? unrealizedPnl(position, markPrice) : null;
  const posProfit = (live?.pnl ?? 0) >= 0;
  const slProj = position && position.sl !== null ? projectedPnl(position, position.sl) : null;
  const tpProj = position && position.tp !== null ? projectedPnl(position, position.tp) : null;

  const quickResolved = quickMenu ? resolveOrderSize(code, Number(amount.replace(/,/g, '')), unit, quickMenu.price) : null;
  const menuBelow = quickMenu !== null && markPrice !== null && quickMenu.price < markPrice;

  return (
    <div className="paper-overlay" data-testid="paper-overlay">
      {/* Position pill: [Long/Short] [qty] [P&L] [%] [+SL] [+TP] [×] */}
      {position && (
        <div
          ref={setPillRef(`pos:${position.id}`)}
          className={`paper-pill paper-pill-pos ${posProfit ? 'is-profit' : 'is-loss'}`}
          data-testid="paper-position-pill"
          style={{ visibility: 'hidden' }}
          onMouseDown={e => e.stopPropagation()}
        >
          <span className="paper-pill-side">{position.side === 'long' ? 'Long' : 'Short'}</span>
          <span className="paper-pill-qty" data-testid="paper-position-qty">{fmtPaperQty(position.qty, code)}</span>
          <span className="paper-pill-pnl" data-testid="paper-position-pnl">
            {live ? (showPct ? fmtSignedPct(live.pct) : fmtPillPnl(live.pnl, currency)) : '—'}
          </span>
          <button
            type="button"
            className={`paper-pill-btn${showPct ? ' is-active' : ''}`}
            title="Toggle P&L between currency and %"
            aria-label="Toggle P&L display mode"
            onClick={() => setShowPct(s => !s)}
          >
            %
          </button>
          {position.sl === null && (
            <button
              type="button"
              className="paper-pill-btn paper-pill-sl-add"
              data-testid="paper-add-sl"
              title="Click to add Stop Loss, or drag vertically onto chart"
              onPointerDown={e => startDrag(e, { kind: 'sl', lineId: 'preview:sl', isNew: true }, markPrice ?? position.avgEntry, COLORS.bear, 'sl')}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              +SL
            </button>
          )}
          {position.tp === null && (
            <button
              type="button"
              className="paper-pill-btn paper-pill-tp-add"
              data-testid="paper-add-tp"
              title="Click to add Take Profit, or drag vertically onto chart"
              onPointerDown={e => startDrag(e, { kind: 'tp', lineId: 'preview:tp', isNew: true }, markPrice ?? position.avgEntry, COLORS.bull, 'tp')}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              +TP
            </button>
          )}
          <button
            type="button"
            className="paper-pill-btn paper-pill-close"
            data-testid="paper-close-position"
            title="Close position at market"
            aria-label="Close position"
            onClick={onClosePosition}
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Draggable Stop Loss pill with subtle drag grip */}
      {position && position.sl !== null && (
        <div
          ref={setPillRef(`sl:${position.id}`)}
          className="paper-pill paper-pill-bracket is-sl"
          data-testid="paper-sl-pill"
          style={{ visibility: 'hidden' }}
          title={`Stop Loss @ ${fmtPrice(position.sl)} — drag vertically to adjust`}
          onMouseDown={e => e.stopPropagation()}
          onPointerDown={e => startDrag(e, { kind: 'sl', lineId: `sl:${position.id}`, isNew: false }, position.sl!, COLORS.bear, 'sl')}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <span className="paper-pill-tag">
            <GripIcon size={10} />SL
          </span>
          <span className="paper-pill-val" data-drag-val="">
            {slProj ? fmtPillPnl(slProj.pnl, currency) : fmtPrice(position.sl)}
          </span>
          <button
            type="button"
            className="paper-pill-btn paper-pill-close"
            title="Remove Stop Loss"
            aria-label="Remove Stop Loss"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onUpdateBrackets(null, position.tp); }}
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Draggable Take Profit pill with subtle drag grip */}
      {position && position.tp !== null && (
        <div
          ref={setPillRef(`tp:${position.id}`)}
          className="paper-pill paper-pill-bracket is-tp"
          data-testid="paper-tp-pill"
          style={{ visibility: 'hidden' }}
          title={`Take Profit @ ${fmtPrice(position.tp)} — drag vertically to adjust`}
          onMouseDown={e => e.stopPropagation()}
          onPointerDown={e => startDrag(e, { kind: 'tp', lineId: `tp:${position.id}`, isNew: false }, position.tp!, COLORS.bull, 'tp')}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <span className="paper-pill-tag">
            <GripIcon size={10} />TP
          </span>
          <span className="paper-pill-val" data-drag-val="">
            {tpProj ? fmtPillPnl(tpProj.pnl, currency) : fmtPrice(position.tp)}
          </span>
          <button
            type="button"
            className="paper-pill-btn paper-pill-close"
            title="Remove Take Profit"
            aria-label="Remove Take Profit"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onUpdateBrackets(position.sl, null); }}
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Live drag preview pill when pulling off +SL / +TP */}
      <div
        ref={previewPillRef}
        className="paper-pill paper-pill-bracket paper-pill-preview"
        style={{ visibility: 'hidden' }}
      >
        <span className="paper-pill-tag" data-drag-tag="">SL</span>
        <span className="paper-pill-val" data-drag-val="" />
      </div>

      {/* Draggable Pending Limit / Stop Order pills */}
      {orders.map(order => {
        const isBuy = order.side === 'buy';
        const color = isBuy ? COLORS.bull : COLORS.bear;
        const label = `${isBuy ? 'Buy' : 'Sell'} ${order.orderType === 'limit' ? 'Limit' : 'Stop'}`;
        return (
          <div
            key={order.id}
            ref={setPillRef(`ord:${order.id}`)}
            className={`paper-pill paper-pill-order ${isBuy ? 'is-buy' : 'is-sell'}`}
            data-testid="paper-order-pill"
            style={{ visibility: 'hidden' }}
            title={`${label} @ ${fmtPrice(order.price)} — drag vertically to adjust`}
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => startDrag(e, { kind: 'order', lineId: `ord:${order.id}`, order }, order.price, color, order.orderType)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <span className="paper-pill-tag">
              <GripIcon size={10} />{label}
            </span>
            <span className="paper-pill-qty">{fmtPaperQty(order.qty, code)}</span>
            <span className="paper-pill-val" data-drag-val="">{fmtPrice(order.price)}</span>
            <button
              type="button"
              className="paper-pill-btn paper-pill-close"
              title="Cancel pending order"
              aria-label="Cancel pending order"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); onCancelOrder(order.id); }}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        );
      })}

      {/* Price-axis `+` hover button: a pending order at the crosshair's price, which the axis label beside it shows */}
      <button
        ref={plusRef}
        type="button"
        className="paper-axis-plus"
        data-testid="paper-axis-plus"
        aria-label="Place pending order at cursor price"
        title="Place an order at this price"
        style={{ visibility: 'hidden' }}
        onMouseDown={e => e.stopPropagation()}
        onClick={handlePlusClick}
      >
        <PlusIcon size={10} />
      </button>

      {/* Price-axis quick-order popover */}
      {quickMenu && markPrice !== null && (
        <div
          className="paper-quick-menu"
          data-testid="paper-quick-menu"
          style={{ top: `${Math.max(12, quickMenu.y - 26)}px`, right: `${rightOffsetRef.current + 12}px` }}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <div className="paper-quick-menu-head">
            <span>Order @ {fmtAxisPrice(quickMenu.price)}</span>
            {quickResolved && quickResolved.ok && (
              <span className="paper-quick-menu-qty">{fmtPaperQty(quickResolved.qty, code)}</span>
            )}
          </div>
          {quickResolved && !quickResolved.ok ? (
            <div className="paper-quick-menu-err">{quickResolved.error}</div>
          ) : menuBelow ? (
            <>
              <button type="button" className="is-buy" onClick={() => placeFromQuickMenu('buy', 'limit')}>
                Buy Limit @ {fmtAxisPrice(quickMenu.price)}
              </button>
              <button type="button" className="is-sell" onClick={() => placeFromQuickMenu('sell', 'stop')}>
                Sell Stop @ {fmtAxisPrice(quickMenu.price)}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="is-sell" onClick={() => placeFromQuickMenu('sell', 'limit')}>
                Sell Limit @ {fmtAxisPrice(quickMenu.price)}
              </button>
              <button type="button" className="is-buy" onClick={() => placeFromQuickMenu('buy', 'stop')}>
                Buy Stop @ {fmtAxisPrice(quickMenu.price)}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
