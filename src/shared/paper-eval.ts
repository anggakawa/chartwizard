// Bar-by-bar conservative evaluator for paper positions (SL/TP) and pending orders (Limit/Stop). Pure.
// Mirrors the backtest's exit model: gap at open fills at open; if one bar touches both SL and TP, SL wins.
import { dayOf, isMinuteKey, laterKey, minuteKey } from './bar-time';
import { WIB_OFFSET_S } from './live-feed';
import { marketOf } from './markets';
import { barLockReason, type LimitLockReason } from './idx-rules';
import {
  currencyForCode,
  type EvaluateBarsRequest,
  type PaperEvalResult,
  type PaperFillEvent,
  type PaperOrder,
  type PaperPosition,
  type PaperState,
} from './paper';
import { closePosition, executeFill, type IdGen } from './paper-engine';

export type OhlcBar = { t: number; o: number; h: number; l: number; c: number; v?: number; prevClose?: number };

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
 * How recent the price of a chart is: the time of its last bar or, for a live IDX chart, the minute of its quote. A real-time
 * quote stands until the next one, so its price is as of now (`nowMs`); a provider's delayed quote is as of its own time.
 */
export function seenKey(
  code: string, lastBarTime: number, live: { asOf: number; source?: 'provider' | 'realtime' } | null, nowMs: number,
): number {
  if (live === null || marketOf(code) !== 'IDX') return lastBarTime;
  const asOf = live.source === 'realtime' ? Math.max(live.asOf, Math.floor(nowMs / 1000)) : live.asOf;
  return laterKey(lastBarTime, minuteKey(asOf, WIB_OFFSET_S));
}

export type EvaluateOptions = {
  idGen?: IdGen;
  nowMs?: number;
  /**
   * Bars from this time on may still change, or still get bars before them: they are checked, but never marked as evaluated, so
   * a low that forms later is checked too. Defaults to the last bar's time.
   */
  settledBefore?: number;
  /**
   * The time of the last bar's close (see `seenKey`). With it that close is also checked as the latest price, which covers the
   * rest of the bar an entry or a bracket was made in: that bar's high and low may be older than they are.
   */
  seenAt?: number;
  /** Block fills on IDX zero-volume / ARA / ARB locked bars. Defaults to the wallet's `respectLimits` flag, else false. */
  respectLimits?: boolean;
};

/**
 * Advances `state` across chronologically ordered `bars` for `code`, evaluating only bars strictly after
 * each position/order's `lastEvalBarTime`. Pure and idempotent: calling again with the same bars is a no-op.
 */
export function evaluateBars(
  state: PaperState,
  code: string,
  bars: readonly OhlcBar[],
  opts?: EvaluateOptions,
): PaperEvalResult {
  const upper = code.toUpperCase();
  const currency = currencyForCode(upper);
  const hasAny = state.positions.some(p => p.code === upper && p.currency === currency)
    || state.orders.some(o => o.code === upper && o.currency === currency);
  if (!hasAny || bars.length === 0) return { state, events: [] };

  const last = bars[bars.length - 1];
  const settledBefore = opts?.settledBefore ?? last.t;
  const account = state.accounts[currency];
  const respectLimits = opts?.respectLimits ?? account.respectLimits ?? false;
  const guardLimits = respectLimits && marketOf(upper) === 'IDX';
  let cur = state;
  const events: PaperFillEvent[] = [];

  const lockOf = (bar: OhlcBar, prevClose: number | null, side: 'buy' | 'sell'): LimitLockReason | null =>
    guardLimits ? barLockReason(bar, prevClose, side) : null;

  /** Checks one bar against what `due` says is open to it. `lockBar` is the real OHLCV bar checked for ARA/ARB/0-vol limits. */
  function step(
    bar: OhlcBar,
    due: (lastEvalTime: number) => boolean,
    settled: boolean,
    prevClose: number | null,
    seenAt?: number,
    lockBar: OhlcBar = bar,
  ): void {
    // 1. Evaluate open position SL/TP first.
    const pos = cur.positions.find(p => p.code === upper && p.currency === currency);
    if (pos && due(pos.lastEvalBarTime)) {
      const hit = checkPositionBar(pos, bar);
      const exitSide = pos.side === 'long' ? 'sell' : 'buy';
      const lock = hit ? lockOf(lockBar, prevClose, exitSide) : null;
      if (hit && lock) {
        // Locked ARB/ARA or zero-volume: defer the fill and surface why.
        events.push({
          kind: 'blocked',
          code: upper,
          side: pos.side,
          qty: pos.qty,
          price: 0,
          barTime: laterKey(bar.t, pos.openedAt),
          lockReason: lock,
        });
        if (settled) {
          cur = {
            ...cur,
            positions: cur.positions.map(p => (p.id === pos.id ? { ...p, lastEvalBarTime: bar.t } : p)),
          };
        }
      } else if (hit) {
        // A coarser chart's bar can open before the entry it holds.
        const barTime = laterKey(bar.t, pos.openedAt);
        const beforeTrades = cur.trades.length;
        cur = closePosition(cur, { code: upper, price: hit.price, barTime }, { ...opts, reason: hit.reason });
        const closed = cur.trades.length > beforeTrades ? cur.trades[0] : null;
        events.push({
          kind: hit.reason,
          code: upper,
          side: pos.side,
          qty: pos.qty,
          price: hit.price,
          netPnl: closed?.netPnl,
          barTime,
        });
      } else if (settled) {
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
      if (!liveOrder || !due(liveOrder.lastEvalBarTime)) continue;
      const fillPrice = checkOrderBar(liveOrder, bar);
      const lock = fillPrice !== null ? lockOf(lockBar, prevClose, liveOrder.side) : null;
      if (fillPrice !== null && lock) {
        events.push({
          kind: 'blocked',
          code: upper,
          side: liveOrder.side,
          qty: liveOrder.qty,
          price: 0,
          barTime: laterKey(bar.t, liveOrder.createdAt),
          lockReason: lock,
        });
        if (settled) {
          cur = {
            ...cur,
            orders: cur.orders.map(o => (o.id === liveOrder.id ? { ...o, lastEvalBarTime: bar.t } : o)),
          };
        }
      } else if (fillPrice !== null) {
        const acc = cur.accounts[currency];
        const held = cur.positions.find(p => p.code === upper && p.currency === currency);
        if (marketOf(upper) === 'IDX' && acc.idxLongOnly === true && liveOrder.side === 'sell'
          && (!held || held.side !== 'long' || liveOrder.qty > held.qty + 1e-9)) {
          // An orphaned sell could not be filled under IDX long-only: drop it rather than flip short.
          cur = { ...cur, orders: cur.orders.filter(o => o.id !== liveOrder.id) };
          continue;
        }
        cur = { ...cur, orders: cur.orders.filter(o => o.id !== liveOrder.id) };
        const barTime = laterKey(bar.t, liveOrder.createdAt);
        const fill = {
          code: upper, side: liveOrder.side, qty: liveOrder.qty, fillPrice, barTime, seenAt,
          ...(liveOrder.tags !== undefined ? { tags: liveOrder.tags } : {}),
          ...(liveOrder.note !== undefined ? { note: liveOrder.note } : {}),
        };
        try {
          cur = executeFill(cur, { ...fill, sl: liveOrder.sl, tp: liveOrder.tp }, opts);
        } catch {
          // If attached SL/TP became invalid after a large gap fill, fill without brackets rather than losing the fill.
          cur = executeFill(cur, { ...fill, sl: null, tp: null }, opts);
        }
        events.push({
          kind: liveOrder.orderType,
          code: upper,
          side: liveOrder.side,
          qty: liveOrder.qty,
          price: fillPrice,
          barTime,
        });
      } else if (settled) {
        cur = {
          ...cur,
          orders: cur.orders.map(o => (o.id === liveOrder.id ? { ...o, lastEvalBarTime: bar.t } : o)),
        };
      }
    }
  }

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const prevClose = bar.prevClose ?? (i > 0 ? bars[i - 1].c : null);
    step(bar, lastEval => isBarAfter(bar.t, lastEval), bar.t < settledBefore, prevClose, bar === last ? opts?.seenAt : undefined);
  }
  const seenAt = opts?.seenAt;
  // After a fill above, the next price decides: this one may be the very price that filled.
  if (seenAt !== undefined && events.length === 0) {
    const c = last.c;
    const lastPrevClose = last.prevClose ?? (bars.length > 1 ? bars[bars.length - 2].c : null);
    // A price older than the entry or the bracket (a chart still showing earlier data) says nothing about it.
    // Evaluate triggers at the latest close point, but check ARA/ARB & zero-volume locks against the real `last` OHLCV bar.
    step({ t: last.t, o: c, h: c, l: c, c }, lastEval => laterKey(seenAt, lastEval) === seenAt, false, lastPrevClose, seenAt, last);
  }

  return { state: cur, events };
}

/** What a chart showing `code` can tell its open position or orders. */
export type LiveView = {
  code: string;
  /** The bars on screen, live quote included. */
  bars: readonly OhlcBar[];
  /** The last of the bars that were loaded, before the live quote was laid over them; undefined when none were. */
  loadedTo: number | undefined;
  live: { asOf: number; source?: 'provider' | 'realtime' } | null;
};

/**
 * The evaluation the main process must run and store for `view`, or null while it would change nothing, as most quotes do.
 * Only loaded bars settle: a delayed provider fills the minutes between its last bar and the live quote in later.
 */
export function planLiveEvaluation(state: PaperState, view: LiveView, nowMs: number): EvaluateBarsRequest | null {
  const { bars } = view;
  if (bars.length === 0) return null;
  const code = view.code.toUpperCase();
  const from = [...state.positions, ...state.orders].filter(x => x.code === code).map(x => x.lastEvalBarTime);
  if (from.length === 0) return null;
  const first = bars.findIndex(b => from.some(t => isBarAfter(b.t, t)));
  // The last bar always goes along: its close is the latest price.
  const start = first === -1 ? bars.length - 1 : first;
  const unseen = bars.slice(start).map((b, i) => {
    const prev = bars[start + i - 1];
    return {
      t: b.t, o: b.o, h: b.h, l: b.l, c: b.c,
      ...(b.v !== undefined ? { v: b.v } : {}),
      ...(prev !== undefined ? { prevClose: prev.c } : {}),
    };
  });
  const req: EvaluateBarsRequest = {
    code, bars: unseen, settledBefore: view.loadedTo ?? bars[0].t, seenAt: seenKey(code, bars[bars.length - 1].t, view.live, nowMs),
  };
  const { state: next } = evaluateBars(state, code, unseen, { nowMs, settledBefore: req.settledBefore, seenAt: req.seenAt });
  return next === state ? null : req;
}
