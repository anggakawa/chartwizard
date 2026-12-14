// Bar-by-bar conservative evaluator for paper positions (SL/TP) and pending orders (Limit/Stop). Pure.
// Mirrors the backtest's exit model: gap at open fills at open; if one bar touches both SL and TP, SL wins.
import { dayOf, isMinuteKey } from './bar-time';
import {
  currencyForCode,
  type PaperEvalResult,
  type PaperFillEvent,
  type PaperOrder,
  type PaperPosition,
  type PaperState,
} from './paper';
import { closePosition, executeFill, type IdGen } from './paper-engine';

export type OhlcBar = { t: number; o: number; h: number; l: number; c: number };

const TOL = 1e-9;
const lte = (a: number, b: number): boolean => a <= b * (1 + TOL);
const gte = (a: number, b: number): boolean => a >= b * (1 - TOL);

/**
 * Whether `barTime` is strictly after `lastEvalTime`, even when switching between daily (`YYYYMMDD`)
 * and intraday (`YYYYMMDDHHMM`) timeframes on the same stock.
 */
export function isBarAfter(barTime: number, lastEvalTime: number): boolean {
  const barMin = isMinuteKey(barTime);
  const lastMin = isMinuteKey(lastEvalTime);
  if (barMin && lastMin) return barTime > lastEvalTime;
  return dayOf(barTime) > dayOf(lastEvalTime);
}

/**
 * Checks whether `bar` triggers `pos`'s SL or TP.
 * Order: open gap SL -> open gap TP -> intrabar SL -> intrabar TP (SL always wins ties).
 */
function checkPositionBar(pos: PaperPosition, bar: OhlcBar): { reason: 'sl' | 'tp'; price: number } | null {
  if (pos.sl === null && pos.tp === null) return null;
  if (pos.side === 'long') {
    if (pos.sl !== null && lte(bar.o, pos.sl)) return { reason: 'sl', price: bar.o };
    if (pos.tp !== null && gte(bar.o, pos.tp)) return { reason: 'tp', price: bar.o };
    if (pos.sl !== null && lte(bar.l, pos.sl)) return { reason: 'sl', price: pos.sl };
    if (pos.tp !== null && gte(bar.h, pos.tp)) return { reason: 'tp', price: pos.tp };
    return null;
  }
  // Short: SL is above entry, TP is below entry.
  if (pos.sl !== null && gte(bar.o, pos.sl)) return { reason: 'sl', price: bar.o };
  if (pos.tp !== null && lte(bar.o, pos.tp)) return { reason: 'tp', price: bar.o };
  if (pos.sl !== null && gte(bar.h, pos.sl)) return { reason: 'sl', price: pos.sl };
  if (pos.tp !== null && lte(bar.l, pos.tp)) return { reason: 'tp', price: pos.tp };
  return null;
}

/**
 * Checks whether `bar` triggers a pending Limit or Stop order.
 * Gap through the order price fills at `bar.o`; intrabar touch fills at `order.price`.
 */
function checkOrderBar(order: PaperOrder, bar: OhlcBar): number | null {
  if (order.orderType === 'limit') {
    if (order.side === 'buy') {
      if (lte(bar.o, order.price)) return bar.o;
      if (lte(bar.l, order.price)) return order.price;
      return null;
    }
    // Sell Limit: fills when price rises to or above order.price
    if (gte(bar.o, order.price)) return bar.o;
    if (gte(bar.h, order.price)) return order.price;
    return null;
  }
  // Stop order: Buy Stop triggers on upward cross; Sell Stop triggers on downward cross
  if (order.side === 'buy') {
    if (gte(bar.o, order.price)) return bar.o;
    if (gte(bar.h, order.price)) return order.price;
    return null;
  }
  if (lte(bar.o, order.price)) return bar.o;
  if (lte(bar.l, order.price)) return order.price;
  return null;
}

/**
 * Advances `state` across chronologically ordered `bars` for `code`, evaluating only bars strictly after
 * each position/order's `lastEvalBarTime`. Pure and idempotent: calling again with the same bars is a no-op.
 */
export function evaluateBars(
  state: PaperState,
  code: string,
  bars: readonly OhlcBar[],
  opts?: { idGen?: IdGen; nowMs?: number },
): PaperEvalResult {
  const upper = code.toUpperCase();
  const currency = currencyForCode(upper);
  const hasAny = state.positions.some(p => p.code === upper && p.currency === currency)
    || state.orders.some(o => o.code === upper && o.currency === currency);
  if (!hasAny || bars.length === 0) return { state, events: [] };

  let cur = state;
  const events: PaperFillEvent[] = [];

  for (const bar of bars) {
    // 1. Evaluate open position SL/TP first.
    const pos = cur.positions.find(p => p.code === upper && p.currency === currency);
    if (pos && isBarAfter(bar.t, pos.lastEvalBarTime)) {
      const hit = checkPositionBar(pos, bar);
      if (hit) {
        const beforeTrades = cur.trades.length;
        cur = closePosition(cur, { code: upper, price: hit.price, barTime: bar.t }, { ...opts, reason: hit.reason });
        const closed = cur.trades.length > beforeTrades ? cur.trades[0] : null;
        events.push({
          kind: hit.reason,
          code: upper,
          side: pos.side,
          qty: pos.qty,
          price: hit.price,
          netPnl: closed?.netPnl,
          barTime: bar.t,
        });
      } else {
        cur = {
          ...cur,
          positions: cur.positions.map(p => (p.id === pos.id ? { ...p, lastEvalBarTime: bar.t } : p)),
        };
      }
    }

    // 2. Evaluate pending Limit/Stop orders for this ticker.
    const pending = cur.orders.filter(o => o.code === upper && o.currency === currency);
    for (const order of pending) {
      // Order might have been removed earlier in the loop; confirm still present.
      const liveOrder = cur.orders.find(o => o.id === order.id);
      if (!liveOrder || !isBarAfter(bar.t, liveOrder.lastEvalBarTime)) continue;
      const fillPrice = checkOrderBar(liveOrder, bar);
      if (fillPrice !== null) {
        cur = { ...cur, orders: cur.orders.filter(o => o.id !== liveOrder.id) };
        try {
          cur = executeFill(
            cur,
            {
              code: upper,
              side: liveOrder.side,
              qty: liveOrder.qty,
              fillPrice,
              barTime: bar.t,
              sl: liveOrder.sl,
              tp: liveOrder.tp,
            },
            opts,
          );
          events.push({
            kind: liveOrder.orderType,
            code: upper,
            side: liveOrder.side,
            qty: liveOrder.qty,
            price: fillPrice,
            barTime: bar.t,
          });
        } catch {
          // If attached SL/TP became invalid after a large gap fill, fill without brackets rather than losing the fill.
          cur = executeFill(
            cur,
            {
              code: upper,
              side: liveOrder.side,
              qty: liveOrder.qty,
              fillPrice,
              barTime: bar.t,
              sl: null,
              tp: null,
            },
            opts,
          );
          events.push({
            kind: liveOrder.orderType,
            code: upper,
            side: liveOrder.side,
            qty: liveOrder.qty,
            price: fillPrice,
            barTime: bar.t,
          });
        }
      } else {
        cur = {
          ...cur,
          orders: cur.orders.map(o => (o.id === liveOrder.id ? { ...o, lastEvalBarTime: bar.t } : o)),
        };
      }
    }
  }

  return { state: cur, events };
}
