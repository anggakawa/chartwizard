// Small pure P&L, bracket and IDX price-snapping helpers shared by the chart overlays and legacy-shaped renderer views.
// No engine state here.
import type { PaperPosition, PositionSide } from '../paper';
import { marketOf } from '../markets';
import { ceilToTick, floorToTick, tickSizeFor } from './rulebook';

/** Direction multiplier: +1 for long, -1 for short. */
export const sideSign = (side: PositionSide): 1 | -1 => (side === 'long' ? 1 : -1);

/** Unrealized P&L (currency amount and percentage of entry notional) at `markPrice`. */
export function unrealizedPnl(
  pos: Pick<PaperPosition, 'side' | 'qty' | 'avgEntry'>,
  markPrice: number,
): { pnl: number; pct: number } {
  if (!Number.isFinite(markPrice) || markPrice <= 0 || pos.avgEntry <= 0) return { pnl: 0, pct: 0 };
  const dir = sideSign(pos.side);
  const pnl = dir * (markPrice - pos.avgEntry) * pos.qty;
  const pct = dir * ((markPrice - pos.avgEntry) / pos.avgEntry) * 100;
  return { pnl, pct };
}

/** Projected P&L if the position exits at `targetPrice`. */
export function projectedPnl(
  pos: Pick<PaperPosition, 'side' | 'qty' | 'avgEntry'>,
  targetPrice: number,
): { pnl: number; pct: number } {
  return unrealizedPnl(pos, targetPrice);
}

/** Default suggested SL or TP price when the user clicks +SL/+TP on a position pill. */
export function defaultBracketPrice(side: PositionSide, kind: 'sl' | 'tp', currentPrice: number): number {
  const offset = kind === 'sl' ? 0.03 : 0.06;
  const dir = side === 'long' ? 1 : -1;
  const mult = kind === 'sl' ? 1 - dir * offset : 1 + dir * offset;
  return Math.max(currentPrice * mult, Number.MIN_VALUE);
}

/** Snap a price to the nearest IDX tick on `date`; non-IDX codes pass through. */
export function snapIdxPrice(code: string, price: number, date: number, direction: 'down' | 'up' | 'nearest' = 'nearest'): number {
  if (!Number.isFinite(price) || price <= 0 || marketOf(code) !== 'IDX') return price;
  const tick = tickSizeFor(price, date);
  if (direction === 'down') return Math.max(1, floorToTick(price, tick));
  if (direction === 'up') return Math.max(1, ceilToTick(price, tick));
  return Math.max(1, Math.round(price / tick) * tick);
}

/** A valid prefilled limit/stop price for the order panel: 2% below/above the last price, on the IDX tick grid. */
export function prefillPendingPrice(
  code: string,
  side: 'buy' | 'sell',
  orderType: 'limit' | 'stop',
  currentPrice: number,
  date: number,
): number {
  const mult = orderType === 'limit' ? (side === 'buy' ? 0.98 : 1.02) : (side === 'buy' ? 1.02 : 0.98);
  const raw = currentPrice * mult;
  if (marketOf(code) !== 'IDX') return Number(raw.toPrecision(6));
  return snapPendingPrice(code, side, orderType, raw, currentPrice, date);
}

/**
 * Snap a stop-loss or take-profit level to the IDX tick grid and keep it on the correct side of `referencePrice`
 * (long SL / short TP below, long TP / short SL above). Other markets and invalid inputs pass through.
 */
export function snapBracketPrice(
  code: string,
  side: PositionSide,
  kind: 'sl' | 'tp',
  price: number,
  referencePrice: number,
  date: number,
): number {
  if (!Number.isFinite(price) || price <= 0 || marketOf(code) !== 'IDX') return price;
  const tick = tickSizeFor(price, date);
  let p = Math.max(1, Math.round(price / tick) * tick);
  const below = (side === 'long' && kind === 'sl') || (side === 'short' && kind === 'tp');
  if (below) {
    if (p >= referencePrice) p = floorToTick(Math.max(0, referencePrice - tick), tick);
  } else if (p <= referencePrice) {
    p = ceilToTick(referencePrice + tick, tick);
  }
  return Math.max(1, p);
}

/**
 * Snap a user-picked pending price to the IDX tick grid and nudge it to the correct side of `currentPrice` (Buy Limit
 * below, Sell Limit above, Buy Stop above, Sell Stop below). Non-IDX and invalid inputs pass through unchanged.
 */
export function snapPendingPrice(
  code: string,
  side: 'buy' | 'sell',
  orderType: 'limit' | 'stop',
  price: number,
  currentPrice: number,
  date: number,
): number {
  if (!Number.isFinite(price) || price <= 0 || marketOf(code) !== 'IDX') return price;
  const tick = tickSizeFor(price, date);
  let p = Math.max(1, Math.round(price / tick) * tick);
  const below = (orderType === 'limit' && side === 'buy') || (orderType === 'stop' && side === 'sell');
  if (below) {
    if (p >= currentPrice) p = floorToTick(Math.max(0, currentPrice - tick), tick);
  } else if (p <= currentPrice) {
    p = ceilToTick(currentPrice + tick, tick);
  }
  return Math.max(1, p);
}
