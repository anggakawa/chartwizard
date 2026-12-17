// Pure paper-trading state transitions: market fills, position netting, SL/TP brackets, pending Limit/Stop orders.
import { laterKey } from './bar-time';
import { marketOf } from './markets';
import {
  currencyForCode,
  DEFAULT_FEE_BPS,
  DEFAULT_PAPER_BALANCE,
  type ClosePositionRequest,
  type ExitReason,
  type ModifyOrderRequest,
  type OrderSide,
  type PaperAccount,
  type PaperCurrency,
  type PaperOrder,
  type PaperPosition,
  type PaperState,
  type PaperTrade,
  type PendingOrderType,
  type PlaceOrderRequest,
  type PositionSide,
  type ResetAccountRequest,
  type UpdateBracketsRequest,
} from './paper';

const EPS = 1e-9;
export const IDX_LONG_ONLY_MESSAGE = 'IDX long-only mode is enabled (no short selling)';

export type IdGen = () => string;
const defaultId: IdGen = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Creates a fresh two-wallet paper-trading state (`IDR` and `USD`). */
export function createEmptyPaperState(nowMs = Date.now()): PaperState {
  const mk = (currency: PaperCurrency): PaperAccount => ({
    currency,
    startingBalance: DEFAULT_PAPER_BALANCE[currency],
    balance: DEFAULT_PAPER_BALANCE[currency],
    feeBps: DEFAULT_FEE_BPS,
    idxLongOnly: currency === 'IDR',
    respectLimits: currency === 'IDR',
    updatedAt: nowMs,
  });
  return {
    accounts: { IDR: mk('IDR'), USD: mk('USD') },
    positions: [],
    orders: [],
    trades: [],
  };
}

/** Direction multiplier: +1 for long, -1 for short. */
export const sideSign = (side: PositionSide): 1 | -1 => (side === 'long' ? 1 : -1);

/** Position side corresponding to an order side (`buy` -> `long`, `sell` -> `short`). */
export const orderToPositionSide = (side: OrderSide): PositionSide => (side === 'buy' ? 'long' : 'short');

/** Per-side commission for a notional fill value. */
export function calcFee(notional: number, feeBps: number): number {
  if (feeBps <= 0 || notional <= 0) return 0;
  return (notional * feeBps) / 10_000;
}

/** Effective sell-side fee in bps: `sellFeeBps` when set, else the legacy symmetric `feeBps`. */
export function effectiveSellFeeBps(account: Pick<PaperAccount, 'feeBps' | 'sellFeeBps'>): number {
  return account.sellFeeBps ?? account.feeBps;
}

/** Commission for a fill notional on `orderSide`, honouring asymmetric buy/sell fees. */
export function calcSideFee(notional: number, account: Pick<PaperAccount, 'feeBps' | 'sellFeeBps'>, orderSide: OrderSide): number {
  const bps = orderSide === 'buy' ? account.feeBps : effectiveSellFeeBps(account);
  return calcFee(notional, bps);
}

/** Merges unique journal tags preserving order. */
function mergeTags(existing: readonly string[] | undefined, incoming: readonly string[] | undefined): string[] | undefined {
  if (existing === undefined && incoming === undefined) return undefined;
  const out = [...(existing ?? [])];
  for (const tag of incoming ?? []) if (!out.includes(tag)) out.push(tag);
  return out;
}

/** Throws when a sell would open or extend a short on an IDX ticker under long-only mode. */
function assertLongOnlySell(state: PaperState, code: string, currency: PaperCurrency, account: PaperAccount, qty: number): void {
  if (marketOf(code) !== 'IDX' || account.idxLongOnly !== true) return;
  const existing = state.positions.find(p => p.code === code && p.currency === currency);
  if (!existing || existing.side !== 'long' || qty > existing.qty + EPS) throw new Error(IDX_LONG_ONLY_MESSAGE);
}

/** Unrealized P&L (currency amount and percentage of entry notional) at `markPrice`. */
export function unrealizedPnl(pos: Pick<PaperPosition, 'side' | 'qty' | 'avgEntry'>, markPrice: number): { pnl: number; pct: number } {
  if (!Number.isFinite(markPrice) || markPrice <= 0 || pos.avgEntry <= 0) return { pnl: 0, pct: 0 };
  const dir = sideSign(pos.side);
  const pnl = dir * (markPrice - pos.avgEntry) * pos.qty;
  const pct = dir * ((markPrice - pos.avgEntry) / pos.avgEntry) * 100;
  return { pnl, pct };
}

/** Projected P&L if `pos` exits at `targetPrice`. */
export function projectedPnl(pos: Pick<PaperPosition, 'side' | 'qty' | 'avgEntry'>, targetPrice: number): { pnl: number; pct: number } {
  return unrealizedPnl(pos, targetPrice);
}

/** Validates SL and TP prices against the position side and reference price (throws with a human message on conflict). */
export function validateBrackets(side: PositionSide, refPrice: number, sl: number | null, tp: number | null): void {
  if (sl !== null) {
    if (!Number.isFinite(sl) || sl <= 0) throw new Error('Stop loss must be positive');
    if (side === 'long' && sl >= refPrice) throw new Error('Long stop loss must be below current price');
    if (side === 'short' && sl <= refPrice) throw new Error('Short stop loss must be above current price');
  }
  if (tp !== null) {
    if (!Number.isFinite(tp) || tp <= 0) throw new Error('Take profit must be positive');
    if (side === 'long' && tp <= refPrice) throw new Error('Long take profit must be above current price');
    if (side === 'short' && tp >= refPrice) throw new Error('Short take profit must be below current price');
  }
}

/** Validates a pending Limit or Stop order price against the current market price. */
export function validatePendingPrice(side: OrderSide, orderType: PendingOrderType, orderPrice: number, currentPrice: number): void {
  if (!Number.isFinite(orderPrice) || orderPrice <= 0) throw new Error('Order price must be positive');
  if (orderType === 'limit') {
    if (side === 'buy' && orderPrice >= currentPrice) throw new Error('Buy Limit must be below current price');
    if (side === 'sell' && orderPrice <= currentPrice) throw new Error('Sell Limit must be above current price');
  } else {
    if (side === 'buy' && orderPrice <= currentPrice) throw new Error('Buy Stop must be above current price');
    if (side === 'sell' && orderPrice >= currentPrice) throw new Error('Sell Stop must be below current price');
  }
}

/** Default suggested SL or TP price when the user clicks `+SL` or `+TP` on a position pill. */
export function defaultBracketPrice(side: PositionSide, kind: 'sl' | 'tp', currentPrice: number): number {
  const offset = kind === 'sl' ? 0.03 : 0.06;
  const dir = side === 'long' ? 1 : -1;
  const mult = kind === 'sl' ? 1 - dir * offset : 1 + dir * offset;
  return Math.max(currentPrice * mult, Number.MIN_VALUE);
}

/**
 * Executes an immediate fill at `fillPrice` on `barTime`, handling netted positions:
 * - Flat -> opens a new position
 * - Same side -> scales in (weighted average entry)
 * - Opposite side (smaller qty) -> partial close, realizes P&L
 * - Opposite side (equal qty) -> full close, realizes P&L
 * - Opposite side (larger qty) -> closes existing position (`reverse`) and opens remainder on the opposite side
 */
export function executeFill(
  state: PaperState,
  params: {
    code: string;
    side: OrderSide;
    qty: number;
    fillPrice: number;
    barTime: number;
    sl?: number | null;
    tp?: number | null;
    tags?: string[];
    note?: string;
    closeReason?: ExitReason;
    /** When the fill happened if that is known better than `barTime`, its bar's open: nothing up to it triggers SL/TP. */
    seenAt?: number;
  },
  opts?: { idGen?: IdGen; nowMs?: number },
): PaperState {
  const idGen = opts?.idGen ?? defaultId;
  const nowMs = opts?.nowMs ?? Date.now();
  const code = params.code.toUpperCase();
  const currency = currencyForCode(code);
  const account = state.accounts[currency];
  const { qty, fillPrice, barTime } = params;
  const filledAt = params.seenAt === undefined ? barTime : laterKey(barTime, params.seenAt);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity must be positive');
  if (!Number.isFinite(fillPrice) || fillPrice <= 0) throw new Error('Fill price must be positive');

  const incomingSide = orderToPositionSide(params.side);
  const existing = state.positions.find(p => p.code === code && p.currency === currency) ?? null;
  if (params.side === 'sell') assertLongOnlySell(state, code, currency, account, qty);

  let nextBalance = account.balance;
  let nextPositions = state.positions.filter(p => !(p.code === code && p.currency === currency));
  let nextTrades = state.trades;

  if (!existing) {
    // Open fresh position from flat; validate any attached brackets against fill price.
    const sl = params.sl ?? null;
    const tp = params.tp ?? null;
    validateBrackets(incomingSide, fillPrice, sl, tp);
    const entryFee = calcSideFee(qty * fillPrice, account, params.side);
    nextBalance -= entryFee;
    nextPositions = [
      ...nextPositions,
      {
        id: idGen(),
        currency,
        code,
        side: incomingSide,
        qty,
        avgEntry: fillPrice,
        sl,
        tp,
        openedAt: barTime,
        lastEvalBarTime: filledAt,
        ...(params.tags !== undefined ? { entryTags: [...params.tags] } : {}),
        ...(params.note !== undefined ? { entryNote: params.note } : {}),
      },
    ];
  } else if (existing.side === incomingSide) {
    // Scale in on the same side: weighted-average entry price.
    const totalQty = existing.qty + qty;
    const avgEntry = (existing.avgEntry * existing.qty + fillPrice * qty) / totalQty;
    const sl = params.sl !== undefined ? params.sl : existing.sl;
    const tp = params.tp !== undefined ? params.tp : existing.tp;
    // Keep existing brackets only if still valid relative to fillPrice; drop invalid ones silently on scale-in.
    const validSl = sl !== null && ((existing.side === 'long' && sl < fillPrice) || (existing.side === 'short' && sl > fillPrice)) ? sl : null;
    const validTp = tp !== null && ((existing.side === 'long' && tp > fillPrice) || (existing.side === 'short' && tp < fillPrice)) ? tp : null;
    const entryFee = calcSideFee(qty * fillPrice, account, params.side);
    nextBalance -= entryFee;
    const tags = mergeTags(existing.entryTags, params.tags);
    const note = existing.entryNote && existing.entryNote !== '' ? existing.entryNote : params.note;
    nextPositions = [
      ...nextPositions,
      {
        ...existing,
        qty: totalQty,
        avgEntry,
        sl: validSl,
        tp: validTp,
        lastEvalBarTime: laterKey(existing.lastEvalBarTime, filledAt),
        ...(tags !== undefined ? { entryTags: tags } : {}),
        ...(note !== undefined ? { entryNote: note } : {}),
      },
    ];
  } else {
    // Opposite side: reduce, close, or flip.
    const closingQty = Math.min(existing.qty, qty);
    const remainingOld = existing.qty - closingQty;
    const overflowNew = qty - closingQty;
    const dir = sideSign(existing.side);
    const grossPnl = dir * (fillPrice - existing.avgEntry) * closingQty;
    const exitFee = calcSideFee(closingQty * fillPrice, account, params.side);
    const entryFeePortion = calcSideFee(closingQty * existing.avgEntry, account, existing.side === 'long' ? 'buy' : 'sell');
    // Entry fee was already deducted from cash balance on open; cash changes by grossPnl - exitFee.
    // Trade record reports full round-trip fees for accurate net P&L statistics.
    nextBalance += grossPnl - exitFee;
    const totalFees = entryFeePortion + exitFee;
    const netPnl = grossPnl - totalFees;
    const entryNotional = existing.avgEntry * closingQty;
    const returnPct = entryNotional > 0 ? (netPnl / entryNotional) * 100 : 0;
    const reason: ExitReason = params.closeReason ?? (overflowNew > EPS ? 'reverse' : 'manual');

    const trade: PaperTrade = {
      id: idGen(),
      currency,
      code,
      side: existing.side,
      qty: closingQty,
      entryPrice: existing.avgEntry,
      exitPrice: fillPrice,
      entryTime: existing.openedAt,
      exitTime: barTime,
      grossPnl,
      fees: totalFees,
      netPnl,
      returnPct,
      exitReason: reason,
      ...(existing.entryTags !== undefined ? { tags: [...existing.entryTags] } : {}),
      ...(existing.entryNote !== undefined ? { note: existing.entryNote } : {}),
    };
    nextTrades = [trade, ...nextTrades];

    if (remainingOld > EPS) {
      nextPositions = [
        ...nextPositions,
        {
          ...existing,
          qty: remainingOld,
          lastEvalBarTime: laterKey(existing.lastEvalBarTime, filledAt),
        },
      ];
    } else if (overflowNew > EPS) {
      const sl = params.sl ?? null;
      const tp = params.tp ?? null;
      validateBrackets(incomingSide, fillPrice, sl, tp);
      const flipEntryFee = calcSideFee(overflowNew * fillPrice, account, params.side);
      nextBalance -= flipEntryFee;
      nextPositions = [
        ...nextPositions,
        {
          id: idGen(),
          currency,
          code,
          side: incomingSide,
          qty: overflowNew,
          avgEntry: fillPrice,
          sl,
          tp,
          openedAt: barTime,
          lastEvalBarTime: filledAt,
          ...(params.tags !== undefined ? { entryTags: [...params.tags] } : {}),
          ...(params.note !== undefined ? { entryNote: params.note } : {}),
        },
      ];
    }
  }

  return {
    ...state,
    accounts: {
      ...state.accounts,
      [currency]: { ...account, balance: nextBalance, updatedAt: nowMs },
    },
    positions: nextPositions,
    trades: nextTrades,
  };
}

/** Places a Market, Limit, or Stop order. Market fills immediately; Limit/Stop is queued in `state.orders`. */
export function placeOrder(
  state: PaperState,
  req: PlaceOrderRequest,
  opts?: { idGen?: IdGen; nowMs?: number },
): PaperState {
  const code = req.code.toUpperCase();
  const currency = currencyForCode(code);
  const account = state.accounts[currency];
  if (req.side === 'sell') assertLongOnlySell(state, code, currency, account, req.qty);

  if (req.orderType === 'market') {
    return executeFill(
      state,
      {
        code: req.code,
        side: req.side,
        qty: req.qty,
        fillPrice: req.price,
        barTime: req.barTime,
        sl: req.sl,
        tp: req.tp,
        tags: req.tags,
        note: req.note,
        seenAt: req.seenAt,
      },
      opts,
    );
  }

  validatePendingPrice(req.side, req.orderType, req.price, req.currentPrice);
  const posSide = orderToPositionSide(req.side);
  validateBrackets(posSide, req.price, req.sl ?? null, req.tp ?? null);

  const idGen = opts?.idGen ?? defaultId;
  const order: PaperOrder = {
    id: idGen(),
    currency,
    code,
    side: req.side,
    orderType: req.orderType,
    qty: req.qty,
    price: req.price,
    sl: req.sl ?? null,
    tp: req.tp ?? null,
    createdAt: req.barTime,
    lastEvalBarTime: req.seenAt === undefined ? req.barTime : laterKey(req.barTime, req.seenAt),
    ...(req.tags !== undefined ? { tags: [...req.tags] } : {}),
    ...(req.note !== undefined ? { note: req.note } : {}),
  };
  return { ...state, orders: [order, ...state.orders] };
}

/** `last` moved up to `seenAt`, so a level just set is not triggered by what the price did before it was set. */
const evaluatedTo = (last: number, seenAt: number | undefined): number => (seenAt === undefined ? last : laterKey(last, seenAt));

/** Updates SL and/or TP on an open position (validating against `currentPrice` when provided, else `avgEntry`). */
export function updateBrackets(state: PaperState, req: UpdateBracketsRequest, currentPrice?: number): PaperState {
  const code = req.code.toUpperCase();
  const currency = currencyForCode(code);
  const pos = state.positions.find(p => p.code === code && p.currency === currency);
  if (!pos) throw new Error(`No open position on ${code}`);
  const ref = currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : pos.avgEntry;
  validateBrackets(pos.side, ref, req.sl, req.tp);
  return {
    ...state,
    positions: state.positions.map(p => (p.id === pos.id
      ? { ...p, sl: req.sl, tp: req.tp, lastEvalBarTime: evaluatedTo(p.lastEvalBarTime, req.seenAt) }
      : p)),
  };
}

/** Closes an open position (fully or partially) at `req.price`. */
export function closePosition(
  state: PaperState,
  req: ClosePositionRequest,
  opts?: { idGen?: IdGen; nowMs?: number; reason?: ExitReason },
): PaperState {
  const code = req.code.toUpperCase();
  const currency = currencyForCode(code);
  const pos = state.positions.find(p => p.code === code && p.currency === currency);
  if (!pos) throw new Error(`No open position on ${code}`);
  const closeQty = req.qty !== undefined ? Math.min(req.qty, pos.qty) : pos.qty;
  const oppositeSide: OrderSide = pos.side === 'long' ? 'sell' : 'buy';
  return executeFill(
    state,
    {
      code,
      side: oppositeSide,
      qty: closeQty,
      fillPrice: req.price,
      barTime: req.barTime,
      closeReason: opts?.reason ?? 'manual',
    },
    opts,
  );
}

/** Modifies an existing pending Limit/Stop order's trigger price, qty, or attached brackets. */
export function modifyPendingOrder(state: PaperState, req: ModifyOrderRequest, currentPrice?: number): PaperState {
  const order = state.orders.find(o => o.id === req.id);
  if (!order) throw new Error('Pending order not found');
  const price = req.price ?? order.price;
  const qty = req.qty ?? order.qty;
  const sl = req.sl !== undefined ? req.sl : order.sl;
  const tp = req.tp !== undefined ? req.tp : order.tp;
  if (currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0) {
    validatePendingPrice(order.side, order.orderType, price, currentPrice);
  }
  if (order.side === 'sell') {
    assertLongOnlySell(state, order.code, order.currency, state.accounts[order.currency], qty);
  }
  validateBrackets(orderToPositionSide(order.side), price, sl, tp);
  return {
    ...state,
    orders: state.orders.map(o => (o.id === req.id
      ? { ...o, price, qty, sl, tp, lastEvalBarTime: evaluatedTo(o.lastEvalBarTime, req.seenAt) }
      : o)),
  };
}

/** Cancels a pending order by ID. */
export function cancelPendingOrder(state: PaperState, id: string): PaperState {
  const exists = state.orders.some(o => o.id === id);
  if (!exists) throw new Error('Pending order not found');
  return { ...state, orders: state.orders.filter(o => o.id !== id) };
}

/** Resets one currency's virtual wallet, clearing its positions, pending orders and trade history. */
export function resetAccount(state: PaperState, req: ResetAccountRequest, nowMs = Date.now()): PaperState {
  const prev = state.accounts[req.currency];
  const startingBalance = req.startingBalance ?? prev.startingBalance;
  const feeBps = req.feeBps ?? prev.feeBps;
  const sellFeeBps = req.sellFeeBps ?? prev.sellFeeBps;
  const isIdr = req.currency === 'IDR';
  const idxLongOnly = req.idxLongOnly ?? prev.idxLongOnly ?? isIdr;
  const respectLimits = req.respectLimits ?? prev.respectLimits ?? isIdr;
  return {
    accounts: {
      ...state.accounts,
      [req.currency]: {
        currency: req.currency,
        startingBalance,
        balance: startingBalance,
        feeBps,
        ...(sellFeeBps !== undefined ? { sellFeeBps } : {}),
        idxLongOnly,
        respectLimits,
        updatedAt: nowMs,
      },
    },
    positions: state.positions.filter(p => p.currency !== req.currency),
    orders: state.orders.filter(o => o.currency !== req.currency),
    trades: state.trades.filter(t => t.currency !== req.currency),
  };
}

/** Edits tags and/or note on a closed trade, returning a new immutable state. */
export function updateTradeJournal(
  state: PaperState,
  tradeId: string,
  patch: { tags?: string[]; note?: string },
): PaperState {
  const trade = state.trades.find(t => t.id === tradeId);
  if (!trade) throw new Error(`Trade not found: ${tradeId}`);
  const next: PaperTrade = {
    ...trade,
    ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
  };
  return {
    ...state,
    trades: state.trades.map(t => (t.id === tradeId ? next : t)),
  };
}

/** Updates one wallet's fee setting without clearing open positions or trade history. */
export function updateAccountFee(state: PaperState, currency: PaperCurrency, feeBps: number, nowMs = Date.now()): PaperState {
  const prev = state.accounts[currency];
  return {
    ...state,
    accounts: {
      ...state.accounts,
      [currency]: { ...prev, feeBps, updatedAt: nowMs },
    },
  };
}
