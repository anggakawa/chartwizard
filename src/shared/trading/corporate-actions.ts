// Corporate actions on open paper positions: splits/bonus shares adjust quantity, lots and average cost without
// rewriting fills or trade history; cash dividends post a separate income cash entry that is not trading P&L. Pure.
import { dayOf } from '../bar-time';
import { currencyScale, calculateFeeBreakdown, notionalMinor } from './money';
import { minPriceFor, tickSizeFor } from './rulebook';
import type {
  EngineContext,
  EngineResult,
  TradingBook,
  TradingCashEntry,
  TradingEvent,
  TradingPosition,
  TradingTrade,
} from './types';

export type CorporateActionInput =
  | {
    id: string;
    code: string;
    type: 'split';
    /** New shares per old share (2 = 2:1 split, 0.5 = 1:2 reverse split). */
    ratio: number;
    exDate: number;
    source?: string;
  }
  | {
    id: string;
    code: string;
    type: 'dividend';
    /** Cash per share in major currency units. */
    amountPerShare: number;
    exDate: number;
    payDate?: number;
    /** Fraction withheld at source (0..1); resident-individual IDX dividends often have no withholding at source. */
    withholdingRate?: number;
    source?: string;
  };

export type CorporateActionResult = { applied: boolean };

const EPS = 1e-9;

function cloneBook(book: TradingBook): TradingBook {
  return {
    ...book,
    positions: book.positions.map(p => ({ ...p, lots: p.lots.map(l => ({ ...l })) })),
    orders: book.orders.map(o => ({ ...o, feeSchedule: { ...o.feeSchedule } })),
    trades: book.trades.map(t => ({ ...t })),
    fills: book.fills.map(f => ({ ...f, fees: { ...f.fees } })),
    cashEntries: book.cashEntries.map(c => ({ ...c })),
    lastCloses: { ...book.lastCloses },
    appliedActions: [...(book.appliedActions ?? [])],
  };
}

function event(type: TradingEvent['type'], occurredAt: number, nowMs: number, payload: Record<string, unknown>): TradingEvent {
  return { type, occurredAt, recordedAtMs: nowMs, payload };
}

/**
 * Applies `action` once to `book`. Lots acquired on or after the ex-date are not entitled, so only lots with
 * `acquiredDate < exDate` are adjusted (split) or paid (dividend). Returns the same book when the action is unknown
 * here (already applied or no eligible position), which lets the service record its idempotency key as a no-op.
 */
export function applyCorporateAction(
  book: TradingBook,
  action: CorporateActionInput,
  ctx?: EngineContext,
): EngineResult<CorporateActionResult> {
  const appliedKey = action.id;
  if ((book.appliedActions ?? []).includes(appliedKey)) {
    return { book, events: [], fills: [], trades: [], value: { applied: false } };
  }
  if (book.status !== 'active') {
    throw new Error(`Book ${book.id} is archived and cannot receive corporate actions`);
  }
  const code = action.code.trim().toUpperCase();
  const posIdx = book.positions.findIndex(p => p.code === code);
  if (posIdx < 0) {
    return { book, events: [], fills: [], trades: [], value: { applied: false } };
  }
  const pos = book.positions[posIdx];
  const eligibleLots = pos.lots.filter(l => l.acquiredDate < action.exDate);
  const eligibleQty = eligibleLots.reduce((s, l) => s + l.qty, 0);
  if (eligibleQty <= EPS) {
    return { book, events: [], fills: [], trades: [], value: { applied: false } };
  }
  const nowMs = ctx?.nowMs ?? book.updatedAt;
  const scale = 10 ** currencyScale(book.currency);
  const next = cloneBook(book);
  const target = next.positions[posIdx];
  const events: TradingEvent[] = [];
  const trades: TradingTrade[] = [];

  if (action.type === 'split') {
    if (!Number.isFinite(action.ratio) || action.ratio <= 0) throw new Error('Split ratio must be positive');
    const oldQty = target.qty;
    for (const lot of target.lots) {
      if (lot.acquiredDate >= action.exDate) continue;
      const newLotQty = Math.round(lot.qty * action.ratio * 1e6) / 1e6;
      const factor = lot.qty > 0 ? lot.qty / newLotQty : 1;
      lot.qty = newLotQty;
      lot.price = lot.price * factor;
    }
    const newQty = target.lots.reduce((s, l) => s + l.qty, 0);
    if (newQty <= EPS) throw new Error('Split would leave no shares in the position');
    const priceFactor = oldQty / newQty;
    const qtyFactor = newQty / oldQty;
    target.qty = newQty;
    target.avgEntry = target.costMinor / (newQty * scale);
    if (target.sl !== null) target.sl = target.sl * priceFactor;
    if (target.tp !== null) target.tp = target.tp * priceFactor;
    if (target.targets !== undefined) {
      target.targets = target.targets.map(t => ({ price: t.price * priceFactor, qty: Math.round(t.qty * qtyFactor) }));
      target.tp = target.targets[0].price;
    }
    if (target.initialStop !== null) target.initialStop = target.initialStop * priceFactor;
    const trade = next.trades.find(t => t.id === target.tradeId);
    if (trade !== undefined) {
      trade.qty = trade.qty * qtyFactor;
      trade.closedQty = trade.closedQty * qtyFactor;
      trade.avgEntry = target.avgEntry;
      if (trade.initialStop !== null) trade.initialStop = trade.initialStop * priceFactor;
      if (trade.lowestPrice !== null) trade.lowestPrice = trade.lowestPrice * priceFactor;
      if (trade.highestPrice !== null) trade.highestPrice = trade.highestPrice * priceFactor;
      trade.maeMinor = null;
      trade.mfeMinor = null;
      trades.push(trade);
    }
    if (next.lastCloses[code] !== undefined) next.lastCloses[code] *= priceFactor;
    // Open orders accepted before the ex-date are adjusted like the position; orders placed on/after the ex-date are
    // already quoted post-split and stay untouched.
    const roundTick = (value: number): number => {
      const tick = tickSizeFor(value, action.exDate);
      return Math.max(minPriceFor(action.exDate), Math.round(value / tick) * tick);
    };
    for (const order of next.orders) {
      if (order.code !== code || order.status !== 'open') continue;
      if (dayOf(order.createdAt) >= action.exDate) continue;
      const newOrderQty = Math.max(1, Math.round(order.qty * qtyFactor));
      const newOrderPrice = roundTick(order.price * priceFactor);
      order.qty = newOrderQty;
      order.price = newOrderPrice;
      if (order.sl !== null) order.sl = roundTick(order.sl * priceFactor);
      if (order.tp !== null) order.tp = roundTick(order.tp * priceFactor);
      if (order.trigger !== undefined && order.trigger.kind !== 'reversal-up') {
        order.trigger = { ...order.trigger, price: order.trigger.price * priceFactor };
      }
      if (order.cancelIfCloseBelow !== undefined) order.cancelIfCloseBelow *= priceFactor;
      if (order.targets !== undefined) {
        order.targets = order.targets.map(t => ({ price: roundTick(t.price * priceFactor), qty: Math.round(t.qty * qtyFactor) }));
        order.tp = order.targets[0].price;
      }
      if (order.side === 'buy') {
        const n = notionalMinor(order.qty, order.price, next.currency);
        order.reserveMinor = n + calculateFeeBreakdown(n, 'buy', order.feeSchedule).total;
      }
      order.updatedAtMs = nowMs;
      events.push(event('order.modified', action.exDate, nowMs, {
        orderId: order.id,
        code,
        side: order.side,
        orderType: order.orderType,
        qty: order.qty,
        price: order.price,
        sl: order.sl,
        tp: order.tp,
        corporateAction: 'split',
        ratio: action.ratio,
      }));
    }
    events.push(event('position.updated', action.exDate, nowMs, {
      positionId: target.id,
      tradeId: target.tradeId,
      code,
      side: target.side,
      qty: target.qty,
      avgEntry: target.avgEntry,
      corporateAction: 'split',
      ratio: action.ratio,
      exDate: action.exDate,
    }));
  } else {
    if (!Number.isFinite(action.amountPerShare) || action.amountPerShare < 0) {
      throw new Error('Dividend per share must be non-negative');
    }
    const grossMinor = notionalMinor(eligibleQty, action.amountPerShare, book.currency);
    const rate = Math.min(1, Math.max(0, action.withholdingRate ?? 0));
    const taxMinor = Math.round(grossMinor * rate);
    const netMinor = grossMinor - taxMinor;
    if (netMinor > 0) {
      next.cashMinor += netMinor;
      const entry: TradingCashEntry = {
        id: ctx?.idGen ? ctx.idGen() : `div-${action.id}`,
        bookId: next.id,
        kind: 'dividend',
        amountMinor: netMinor,
        tradeDate: action.exDate,
        settleDate: action.payDate ?? null,
        fillId: null,
        tradeId: target.tradeId,
        recordedAtMs: nowMs,
        note: `Dividend ${code} ${eligibleQty} sh @ ${action.amountPerShare}${action.source ? ` (${action.source})` : ''}`,
      };
      next.cashEntries.push(entry);
      events.push(event('cash.entry', action.exDate, nowMs, {
        entryId: entry.id,
        kind: entry.kind,
        amountMinor: netMinor,
        grossMinor,
        taxMinor,
        tradeDate: entry.tradeDate,
        settleDate: entry.settleDate,
        note: entry.note,
      }));
    }
    events.push(event('corp_action.applied', action.exDate, nowMs, {
      kind: 'dividend',
      code,
      exDate: action.exDate,
      eligibleQty,
      grossMinor,
      taxMinor,
      netMinor,
    }));
  }

  next.appliedActions = [...(next.appliedActions ?? []), appliedKey];
  next.version = book.version + 1;
  next.updatedAt = nowMs;
  events.unshift(event('corp_action.applied', action.exDate, nowMs, {
    kind: action.type,
    code,
    exDate: action.exDate,
    actionId: action.id,
  }));
  return { book: next, events, fills: [], trades, value: { applied: true } };
}
