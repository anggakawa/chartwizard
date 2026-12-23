// Pure v2 trading engine: books, orders, fills, positions, brackets, pending evaluation and valuation.
// No DOM, no Electron, no SQLite, no wall clock (timestamps come from caller context).
import { dayOf, isMinuteKey, laterKey } from '../bar-time';
import { marketOf } from '../markets';
import { idxDateOfEpochMs, idxSettlementDate } from './calendar';
import { calculateFeeBreakdown, currencyScale, notionalMinor, toMinor } from './money';
import {
  IDX_RULEBOOK_VERSION,
  getFeeSchedule,
  isValidLot,
  isValidTick,
  minPriceFor,
  priceLimitFor,
} from './rulebook';
import type {
  BookStatus,
  ClosePositionInput,
  CreateBookInput,
  EngineContext,
  EngineResult,
  EvaluateOptions,
  FeeBreakdown,
  FeeSchedule,
  IdxBoard,
  ModifyOrderInput,
  OhlcBar,
  PositionLot,
  TradingBook,
  TradingCashEntry,
  TradingEvent,
  TradingEventType,
  TradingExitReason,
  TradingFill,
  TradingFillKind,
  TradingOrder,
  TradingOrderInput,
  TradingOrderSide,
  TradingOrderType,
  TradingPosition,
  TradingPositionSide,
  TradingTrade,
  UpdateBracketsInput,
} from './types';
import { availableCashMinor, sellableQty } from './valuation';

export { settledCashMinor, reservedCashMinor, availableCashMinor, reservedSellQty, sellableQty, accountSummary } from './valuation';

export class TradingError extends Error {
  code: string;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'TradingError';
    this.code = code;
    if (details !== undefined) this.details = details;
    Object.setPrototypeOf(this, TradingError.prototype);
  }
}

const EPS = 1e-9;
const TOL = 1e-9;
const lte = (a: number, b: number): boolean => a <= b * (1 + TOL);
const gte = (a: number, b: number): boolean => a >= b * (1 - TOL);

type IdGen = () => string;
const defaultId: IdGen = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const nowOf = (ctx?: { nowMs?: number }): number => ctx?.nowMs ?? 0;

function makeEvent(
  type: TradingEventType,
  occurredAt: number,
  recordedAtMs: number,
  payload: Record<string, unknown>,
): TradingEvent {
  return { type, occurredAt, recordedAtMs, payload };
}

function assertActive(book: TradingBook): void {
  if (book.status !== 'active') {
    throw new TradingError('BOOK_ARCHIVED', `Book ${book.id} is archived`, { bookId: book.id, status: book.status });
  }
}

function assertPositiveQty(qty: number): void {
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new TradingError('INVALID_QTY', 'Quantity must be a positive finite number', { qty });
  }
}

function assertPositivePrice(price: number, label = 'Price'): void {
  if (!Number.isFinite(price) || price <= 0) {
    throw new TradingError('INVALID_PRICE', `${label} must be a positive finite number`, { price });
  }
}

function cloneBook(book: TradingBook): TradingBook {
  return {
    ...book,
    positions: book.positions.map(p => ({ ...p, lots: p.lots.map(l => ({ ...l })) })),
    orders: book.orders.map(o => ({ ...o, feeSchedule: { ...o.feeSchedule } })),
    trades: book.trades.map(t => ({ ...t })),
    fills: book.fills.map(f => ({ ...f, fees: { ...f.fees } })),
    cashEntries: book.cashEntries.map(c => ({ ...c })),
    lastCloses: { ...book.lastCloses },
    ...(book.appliedActions === undefined ? {} : { appliedActions: [...book.appliedActions] }),
  };
}

export function createBook(input: CreateBookInput, ctx?: EngineContext): TradingBook {
  const currency = input.currency;
  let startingCashMinor: number;
  if (typeof input.startingCashMinor === 'number' && Number.isFinite(input.startingCashMinor)) {
    startingCashMinor = input.startingCashMinor;
  } else if (typeof input.startingBalance === 'number' && Number.isFinite(input.startingBalance)) {
    startingCashMinor = toMinor(input.startingBalance, currency);
  } else {
    throw new TradingError('INVALID_CASH', 'startingCashMinor or startingBalance is required', {
      startingCashMinor: input.startingCashMinor,
      startingBalance: input.startingBalance,
    });
  }
  if (!Number.isFinite(startingCashMinor) || startingCashMinor < 0) {
    throw new TradingError('INVALID_CASH', 'Starting cash must be a non-negative finite amount', { startingCashMinor });
  }

  const kind = input.kind ?? 'paper';
  const status: BookStatus = 'active';
  const allowShort = input.allowShort ?? currency === 'USD';
  const settlementPolicy = input.settlementPolicy ?? (currency === 'IDR' ? 'cash-t2' : 'instant');
  const feeSchedule: FeeSchedule = input.feeSchedule
    ? { ...input.feeSchedule }
    : currency === 'IDR'
      ? getFeeSchedule('idx-online-standard')
      : getFeeSchedule('none');
  const rulebookVersion = input.rulebookVersion ?? IDX_RULEBOOK_VERSION;
  const board: IdxBoard = input.board ?? 'main';
  const createdAt = input.createdAt ?? ctx?.nowMs ?? 0;

  return {
    id: input.id,
    name: input.name,
    kind,
    currency,
    status,
    startingCashMinor,
    cashMinor: startingCashMinor,
    allowShort,
    settlementPolicy,
    feeSchedule,
    rulebookVersion,
    board,
    version: 0,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    positions: [],
    orders: [],
    trades: [],
    fills: [],
    cashEntries: [],
    lastCloses: {},
    appliedActions: [],
  };
}

export function archiveBook(book: TradingBook, nowMs?: number): TradingBook {
  if (book.status === 'archived') return book;
  const at = nowMs ?? book.updatedAt;
  return {
    ...book,
    status: 'archived',
    archivedAt: at,
    updatedAt: at,
    version: book.version + 1,
  };
}

/** Validates SL/TP against a reference price for a position side. Throws INVALID_BRACKETS on conflict. */
export function validateBrackets(
  side: TradingPositionSide,
  refPrice: number,
  sl: number | null,
  tp: number | null,
): void {
  if (!Number.isFinite(refPrice) || refPrice <= 0) {
    throw new TradingError('INVALID_BRACKETS', 'Reference price must be positive', { side, refPrice, sl, tp });
  }
  if (sl !== null) {
    if (!Number.isFinite(sl) || sl <= 0) {
      throw new TradingError('INVALID_BRACKETS', 'Stop loss must be a positive finite price', { side, refPrice, sl, tp });
    }
    if (side === 'long' && sl >= refPrice) {
      throw new TradingError('INVALID_BRACKETS', 'Long stop loss must be below the reference price', { side, refPrice, sl, tp });
    }
    if (side === 'short' && sl <= refPrice) {
      throw new TradingError('INVALID_BRACKETS', 'Short stop loss must be above the reference price', { side, refPrice, sl, tp });
    }
  }
  if (tp !== null) {
    if (!Number.isFinite(tp) || tp <= 0) {
      throw new TradingError('INVALID_BRACKETS', 'Take profit must be a positive finite price', { side, refPrice, sl, tp });
    }
    if (side === 'long' && tp <= refPrice) {
      throw new TradingError('INVALID_BRACKETS', 'Long take profit must be above the reference price', { side, refPrice, sl, tp });
    }
    if (side === 'short' && tp >= refPrice) {
      throw new TradingError('INVALID_BRACKETS', 'Short take profit must be below the reference price', { side, refPrice, sl, tp });
    }
  }
}

/** Validates a pending Limit or Stop trigger price relative to the current market price. Throws INVALID_PRICE. */
export function validatePendingPrice(
  side: TradingOrderSide,
  orderType: TradingOrderType,
  orderPrice: number,
  currentPrice: number,
): void {
  if (!Number.isFinite(orderPrice) || orderPrice <= 0) {
    throw new TradingError('INVALID_PRICE', 'Order price must be positive', { side, orderType, orderPrice, currentPrice });
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    throw new TradingError('INVALID_PRICE', 'Current price must be positive', { side, orderType, orderPrice, currentPrice });
  }
  if (orderType === 'limit') {
    if (side === 'buy' && orderPrice >= currentPrice) {
      throw new TradingError('INVALID_PRICE', 'Buy Limit must be below the current price', { side, orderType, orderPrice, currentPrice });
    }
    if (side === 'sell' && orderPrice <= currentPrice) {
      throw new TradingError('INVALID_PRICE', 'Sell Limit must be above the current price', { side, orderType, orderPrice, currentPrice });
    }
  } else if (orderType === 'stop') {
    if (side === 'buy' && orderPrice <= currentPrice) {
      throw new TradingError('INVALID_PRICE', 'Buy Stop must be above the current price', { side, orderType, orderPrice, currentPrice });
    }
    if (side === 'sell' && orderPrice >= currentPrice) {
      throw new TradingError('INVALID_PRICE', 'Sell Stop must be below the current price', { side, orderType, orderPrice, currentPrice });
    }
  }
}

/**
 * Whether `barTime` is strictly after `lastEvalTime`, even when switching between daily (YYYYMMDD)
 * and intraday (YYYYMMDDHHMM) timeframes on the same stock.
 */
export function isBarAfter(barTime: number, lastEvalTime: number): boolean {
  const barMin = isMinuteKey(barTime);
  const lastMin = isMinuteKey(lastEvalTime);
  if (barMin && lastMin) return barTime > lastEvalTime;
  return dayOf(barTime) > dayOf(lastEvalTime);
}

/** IDX tick and minimum-price check for an order or bracket price; replay charts may carry adjusted prices. */
function validateIdxPriceTerms(book: TradingBook, code: string, price: number, date: number, label: string): void {
  if (marketOf(code) !== 'IDX' || book.kind === 'replay') return;
  const minPrice = minPriceFor(date);
  if (Number.isFinite(minPrice) && price < minPrice) {
    throw new TradingError('MIN_PRICE', `${label} ${price} is below the minimum price ${minPrice}`, { code, price, minPrice, tradeDate: date });
  }
  if (!isValidTick(price, date)) {
    throw new TradingError('TICK_SIZE', `${label} ${price} is not on a valid IDX tick on ${date}`, { code, price, tradeDate: date });
  }
}

/** Direction validation plus IDX tick/min-price validation for attached stop-loss and take-profit levels. */
function validateBracketTerms(
  book: TradingBook,
  code: string,
  side: TradingPositionSide,
  refPrice: number,
  sl: number | null,
  tp: number | null,
  date: number,
): void {
  validateBrackets(side, refPrice, sl, tp);
  if (sl !== null) validateIdxPriceTerms(book, code, sl, date, 'Stop loss');
  if (tp !== null) validateIdxPriceTerms(book, code, tp, date, 'Take profit');
}

function validateIdxTerms(
  book: TradingBook,
  params: {
    code: string;
    side: TradingOrderSide;
    qty: number;
    price: number;
    tradeDate: number;
    board: IdxBoard;
    previousClose: number | undefined;
    position: TradingPosition | null;
  },
): void {
  const { code, side, qty, price, tradeDate, board, position } = params;
  if (marketOf(code) !== 'IDX') return;

  const reduceOnlyOddSell = side === 'sell'
    && position !== null
    && position.side === 'long'
    && qty <= position.qty + EPS;
  if (!reduceOnlyOddSell && !isValidLot(qty, tradeDate)) {
    throw new TradingError('LOT_SIZE', `Quantity ${qty} is not a valid IDX lot on ${tradeDate}`, { code, qty, tradeDate });
  }

  // Replay follows the prices the chart shows, which may be adjusted for dividends/splits (and so not on a tick grid).
  // Lot sizing still applies; live/paper books stay strict on the exchange tick and minimum price.
  if (book.kind !== 'replay') {
    const minPrice = minPriceFor(tradeDate);
    if (Number.isFinite(minPrice) && price < minPrice) {
      throw new TradingError('MIN_PRICE', `Price ${price} is below the minimum price ${minPrice}`, { code, price, minPrice, tradeDate });
    }
    if (!isValidTick(price, tradeDate)) {
      throw new TradingError('TICK_SIZE', `Price ${price} is not on a valid tick on ${tradeDate}`, { code, price, tradeDate });
    }
  }

  const previousClose = params.previousClose ?? book.lastCloses[code];
  if (previousClose !== undefined && Number.isFinite(previousClose) && previousClose > 0) {
    const limit = priceLimitFor({ price, board, previousClose, date: tradeDate });
    if (limit && (price < limit.lower || price > limit.upper)) {
      throw new TradingError(
        'PRICE_LIMIT',
        `Price ${price} is outside the ${board} board price limit [${limit.lower}, ${limit.upper}]`,
        { code, price, lower: limit.lower, upper: limit.upper, previousClose, board, date: tradeDate },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Fill application
// ---------------------------------------------------------------------------

type FillState = {
  draft: TradingBook;
  events: TradingEvent[];
  fills: TradingFill[];
  touchedTradeIds: Set<string>;
};

type ApplyFillParams = {
  code: string;
  side: TradingOrderSide;
  qty: number;
  price: number;
  barTime: number;
  tradeDate: number;
  nowMs: number;
  idGen: IdGen;
  orderId: string | null;
  fillKind: TradingFillKind;
  reason: TradingExitReason | null;
  sl: number | null;
  tp: number | null;
  feeSchedule: FeeSchedule;
  seenAt?: number;
  /** If true, attached brackets that became invalid against the fill price are dropped instead of rejecting. */
  dropInvalidBrackets?: boolean;
};

function safeBrackets(
  side: TradingPositionSide,
  refPrice: number,
  sl: number | null,
  tp: number | null,
): { sl: number | null; tp: number | null } {
  if (sl === null && tp === null) return { sl: null, tp: null };
  try {
    validateBrackets(side, refPrice, sl, tp);
    return { sl, tp };
  } catch {
    return { sl: null, tp: null };
  }
}

function validStop(side: TradingPositionSide, price: number, sl: number | null): number | null {
  if (sl === null || !Number.isFinite(sl) || sl <= 0) return null;
  if (side === 'long') return sl < price ? sl : null;
  return sl > price ? sl : null;
}

function validTarget(side: TradingPositionSide, price: number, tp: number | null): number | null {
  if (tp === null || !Number.isFinite(tp) || tp <= 0) return null;
  if (side === 'long') return tp > price ? tp : null;
  return tp < price ? tp : null;
}

function excursion(
  trade: Pick<TradingTrade, 'side' | 'avgEntry' | 'lowestPrice' | 'highestPrice'>,
  qty: number,
  currency: TradingBook['currency'],
): { maeMinor: number | null; mfeMinor: number | null } {
  if (trade.lowestPrice === null || trade.highestPrice === null) return { maeMinor: null, mfeMinor: null };
  const dir = trade.side === 'long' ? 1 : -1;
  const scale = 10 ** currencyScale(currency);
  const adverse = trade.side === 'long' ? trade.lowestPrice : trade.highestPrice;
  const favorable = trade.side === 'long' ? trade.highestPrice : trade.lowestPrice;
  return {
    maeMinor: Math.round(dir * (adverse - trade.avgEntry) * qty * scale),
    mfeMinor: Math.round(dir * (favorable - trade.avgEntry) * qty * scale),
  };
}

/** Splits a fill's fee breakdown between the closing quantity and the flipped overflow quantity, to the minor unit. */
function splitFeeBreakdown(fees: FeeBreakdown, closeQty: number, totalQty: number): { close: FeeBreakdown; open: FeeBreakdown } {
  if (totalQty <= 0 || closeQty >= totalQty - EPS) {
    return {
      close: { ...fees },
      open: { broker: 0, exchange: 0, clearing: 0, ksei: 0, guarantee: 0, vat: 0, salesTax: 0, total: 0 },
    };
  }
  const ratio = closeQty / totalQty;
  const closeFields = {} as Omit<FeeBreakdown, 'total'>;
  const openFields = {} as Omit<FeeBreakdown, 'total'>;
  let closeTotal = 0;
  let openTotal = 0;
  for (const key of ['broker', 'exchange', 'clearing', 'ksei', 'guarantee', 'vat', 'salesTax'] as const) {
    const c = Math.round(fees[key] * ratio);
    const o = fees[key] - c;
    closeFields[key] = c;
    openFields[key] = o;
    closeTotal += c;
    openTotal += o;
  }
  return {
    close: { ...closeFields, total: closeTotal },
    open: { ...openFields, total: openTotal },
  };
}

function consumeLots(lots: readonly PositionLot[], qty: number): PositionLot[] {
  let remaining = qty;
  const out: PositionLot[] = [];
  for (const lot of lots) {
    if (remaining <= EPS) {
      out.push({ ...lot });
      continue;
    }
    if (lot.qty <= remaining + EPS) {
      remaining -= lot.qty;
      continue;
    }
    out.push({ ...lot, qty: lot.qty - remaining });
    remaining = 0;
  }
  return out;
}

function applyFill(state: FillState, params: ApplyFillParams): TradingFill {
  const { draft, events, fills, touchedTradeIds } = state;
  const code = params.code;
  const currency = draft.currency;
  const scale = 10 ** currencyScale(currency);
  const isIdx = marketOf(code) === 'IDX';
  const qty = params.qty;
  const price = params.price;
  const notional = notionalMinor(qty, price, currency);
  const fees: FeeBreakdown = calculateFeeBreakdown(notional, params.side, params.feeSchedule);
  const feesMinor = fees.total;
  const incomingSide: TradingPositionSide = params.side === 'buy' ? 'long' : 'short';
  const existingIdx = draft.positions.findIndex(p => p.code === code);
  const existing = existingIdx >= 0 ? draft.positions[existingIdx] : null;
  const filledAt = params.seenAt === undefined ? params.barTime : laterKey(params.barTime, params.seenAt);
  const lotSettleDate = isIdx ? idxSettlementDate(params.tradeDate) : params.tradeDate;

  const fillId = params.idGen();
  let tradeIdForFill: string;
  let newTradeIdForOpen: string | null = null;
  if (existing) {
    tradeIdForFill = existing.tradeId;
  } else {
    newTradeIdForOpen = params.idGen();
    tradeIdForFill = newTradeIdForOpen;
  }

  const fill: TradingFill = {
    id: fillId,
    bookId: draft.id,
    orderId: params.orderId,
    tradeId: tradeIdForFill,
    code,
    side: params.side,
    qty,
    price,
    notionalMinor: notional,
    fees,
    feesMinor,
    kind: params.fillKind,
    barTime: params.barTime,
    filledAtMs: params.nowMs,
    rulebookVersion: draft.rulebookVersion,
    feeScheduleId: params.feeSchedule.id,
  };
  draft.fills.push(fill);
  fills.push(fill);
  const fillEvent = makeEvent('fill', params.barTime, params.nowMs, {
    fillId: fill.id,
    orderId: fill.orderId,
    tradeId: fill.tradeId,
    code,
    side: fill.side,
    qty,
    price,
    notionalMinor: notional,
    feesMinor,
    kind: fill.kind,
  });
  events.push(fillEvent);

  const settleDate = params.side === 'sell' && isIdx && draft.settlementPolicy === 'cash-t2'
    ? idxSettlementDate(params.tradeDate)
    : null;
  const amountMinor = params.side === 'buy' ? -(notional + feesMinor) : notional - feesMinor;
  draft.cashMinor += amountMinor;
  const cashEntry: TradingCashEntry = {
    id: params.idGen(),
    bookId: draft.id,
    kind: params.side === 'buy' ? 'trade-buy' : 'trade-sell',
    amountMinor,
    tradeDate: params.tradeDate,
    settleDate,
    fillId: fill.id,
    tradeId: tradeIdForFill,
    recordedAtMs: params.nowMs,
    note: `${params.side} ${qty} ${code} @ ${price}`,
  };
  draft.cashEntries.push(cashEntry);
  const cashEvent = makeEvent('cash.entry', params.barTime, params.nowMs, {
    entryId: cashEntry.id,
    kind: cashEntry.kind,
    amountMinor,
    tradeDate: cashEntry.tradeDate,
    settleDate,
    fillId: fill.id,
    tradeId: tradeIdForFill,
  });
  events.push(cashEvent);

  if (!existing) {
    // Flat -> open a new position and trade episode.
    let sl = params.sl;
    let tp = params.tp;
    if (sl !== null || tp !== null) {
      if (params.dropInvalidBrackets) {
        const safe = safeBrackets(incomingSide, price, sl, tp);
        sl = safe.sl;
        tp = safe.tp;
      } else {
        validateBrackets(incomingSide, price, sl, tp);
      }
    }
    const tradeId = newTradeIdForOpen as string;
    const positionId = params.idGen();
    const initialRiskMinor = sl !== null
      ? Math.round(Math.abs(price - sl) * qty * scale)
      : null;

    const position: TradingPosition = {
      id: positionId,
      bookId: draft.id,
      code,
      side: incomingSide,
      qty,
      avgEntry: price,
      sl,
      tp,
      openedAt: params.barTime,
      lastEvalBarTime: filledAt,
      tradeId,
      initialStop: sl,
      initialRiskMinor,
      entryFeesMinor: feesMinor,
      costMinor: notional,
      lots: [{ qty, price, acquiredDate: params.tradeDate, settleDate: lotSettleDate }],
    };
    draft.positions.push(position);

    const trade: TradingTrade = {
      id: tradeId,
      bookId: draft.id,
      code,
      side: incomingSide,
      status: 'open',
      qty,
      closedQty: 0,
      avgEntry: price,
      avgExit: null,
      entryTime: params.barTime,
      exitTime: null,
      entryNotionalMinor: notional,
      exitNotionalMinor: 0,
      entryFeesMinor: feesMinor,
      exitFeesMinor: 0,
      grossPnlMinor: 0,
      feesMinor: 0,
      netPnlMinor: 0,
      returnPct: 0,
      exitReason: null,
      initialStop: sl,
      initialRiskMinor,
      rMultiple: null,
      lowestPrice: price,
      highestPrice: price,
      maeMinor: 0,
      mfeMinor: 0,
    };
    draft.trades.push(trade);
    touchedTradeIds.add(tradeId);

    events.push(makeEvent('position.opened', params.barTime, params.nowMs, {
      positionId,
      tradeId,
      code,
      side: incomingSide,
      qty,
      avgEntry: price,
      price,
      sl,
      tp,
    }));
    events.push(makeEvent('trade.opened', params.barTime, params.nowMs, {
      tradeId,
      code,
      side: incomingSide,
      qty,
      avgEntry: price,
      price,
    }));
    return fill;
  }

  if (existing.side === incomingSide) {
    // Same-side add: weighted-average entry and push a lot.
    const newQty = existing.qty + qty;
    const newAvgEntry = (existing.avgEntry * existing.qty + price * qty) / newQty;
    const newSl = validStop(existing.side, price, params.sl !== null ? params.sl : existing.sl);
    const newTp = validTarget(existing.side, price, params.tp !== null ? params.tp : existing.tp);

    existing.qty = newQty;
    existing.avgEntry = newAvgEntry;
    existing.costMinor += notional;
    existing.entryFeesMinor += feesMinor;
    existing.lots.push({ qty, price, acquiredDate: params.tradeDate, settleDate: lotSettleDate });
    existing.sl = newSl;
    existing.tp = newTp;
    existing.lastEvalBarTime = laterKey(existing.lastEvalBarTime, filledAt);

    const trade = draft.trades.find(t => t.id === existing.tradeId);
    if (trade) {
      trade.qty += qty;
      trade.entryNotionalMinor += notional;
      trade.entryFeesMinor += feesMinor;
      trade.avgEntry = trade.qty > 0 ? trade.entryNotionalMinor / (trade.qty * scale) : trade.avgEntry;
      if (trade.lowestPrice === null || price < trade.lowestPrice) trade.lowestPrice = price;
      if (trade.highestPrice === null || price > trade.highestPrice) trade.highestPrice = price;
      const ex = excursion(trade, trade.qty, currency);
      trade.maeMinor = ex.maeMinor;
      trade.mfeMinor = ex.mfeMinor;
      touchedTradeIds.add(trade.id);
    }

    events.push(makeEvent('position.updated', params.barTime, params.nowMs, {
      positionId: existing.id,
      tradeId: existing.tradeId,
      code,
      side: existing.side,
      qty: newQty,
      avgEntry: newAvgEntry,
      price,
      sl: newSl,
      tp: newTp,
    }));
    events.push(makeEvent('trade.updated', params.barTime, params.nowMs, {
      tradeId: existing.tradeId,
      code,
      side: existing.side,
      status: 'open',
      qty: trade ? trade.qty : newQty,
      avgEntry: trade ? trade.avgEntry : newAvgEntry,
    }));
    return fill;
  }

  // Opposite side: reduce, close, or flip.
  const closingQty = Math.min(existing.qty, qty);
  const overflowQty = qty - closingQty;
  const hasOverflow = overflowQty > EPS;
  const fullClose = existing.qty - closingQty <= EPS;
  const dir = existing.side === 'long' ? 1 : -1;
  const grossMinor = Math.round(dir * (price - existing.avgEntry) * closingQty * scale);
  const entryFeeAllocated = fullClose
    ? existing.entryFeesMinor
    : Math.round(existing.entryFeesMinor * closingQty / existing.qty);

  const feeSplit = hasOverflow
    ? splitFeeBreakdown(fees, closingQty, qty)
    : { close: { ...fees }, open: { broker: 0, exchange: 0, clearing: 0, ksei: 0, guarantee: 0, vat: 0, salesTax: 0, total: 0 } };
  const closeFee = feeSplit.close.total;
  const openFee = feeSplit.open.total;
  let closeNotional: number;
  let overflowNotional: number;
  if (hasOverflow) {
    closeNotional = Math.round(notional * closingQty / qty);
    overflowNotional = notional - closeNotional;
  } else {
    closeNotional = notionalMinor(closingQty, price, currency);
    overflowNotional = 0;
  }

  const reason: TradingExitReason = params.reason ?? (hasOverflow ? 'reverse' : 'manual');
  const trade = draft.trades.find(t => t.id === existing.tradeId);
  if (trade) {
    trade.closedQty += closingQty;
    trade.exitNotionalMinor += closeNotional;
    trade.exitFeesMinor += closeFee;
    trade.grossPnlMinor += grossMinor;
    trade.feesMinor += entryFeeAllocated + closeFee;
    trade.netPnlMinor = trade.grossPnlMinor - trade.feesMinor;
    trade.avgExit = trade.closedQty > 0 ? trade.exitNotionalMinor / (trade.closedQty * scale) : null;
    trade.exitTime = params.barTime;
    if (fullClose) {
      trade.exitReason = reason;
      trade.status = 'closed';
    }
    const basis = trade.avgEntry * trade.closedQty * scale;
    trade.returnPct = basis > 0 ? (trade.netPnlMinor / basis) * 100 : 0;
    trade.rMultiple = trade.initialRiskMinor !== null && trade.initialRiskMinor > 0
      ? trade.netPnlMinor / trade.initialRiskMinor
      : null;
    const ex = excursion(trade, trade.closedQty, currency);
    trade.maeMinor = ex.maeMinor;
    trade.mfeMinor = ex.mfeMinor;
    touchedTradeIds.add(trade.id);
  }

  if (fullClose) {
    draft.positions.splice(existingIdx, 1);
    events.push(makeEvent('position.closed', params.barTime, params.nowMs, {
      positionId: existing.id,
      tradeId: existing.tradeId,
      code,
      side: existing.side,
      qty: existing.qty,
      avgEntry: existing.avgEntry,
      price,
      reason,
    }));
  } else {
    existing.qty -= closingQty;
    existing.costMinor -= Math.round(existing.avgEntry * closingQty * scale);
    existing.entryFeesMinor = Math.max(0, existing.entryFeesMinor - entryFeeAllocated);
    existing.lots = consumeLots(existing.lots, closingQty);
    existing.lastEvalBarTime = laterKey(existing.lastEvalBarTime, filledAt);
    events.push(makeEvent('position.updated', params.barTime, params.nowMs, {
      positionId: existing.id,
      tradeId: existing.tradeId,
      code,
      side: existing.side,
      qty: existing.qty,
      avgEntry: existing.avgEntry,
      price,
      closedQty: closingQty,
    }));
  }

  if (trade) {
    if (fullClose) {
      events.push(makeEvent('trade.closed', params.barTime, params.nowMs, {
        tradeId: trade.id,
        code,
        side: trade.side,
        qty: trade.qty,
        closedQty: trade.closedQty,
        avgEntry: trade.avgEntry,
        avgExit: trade.avgExit,
        grossPnlMinor: trade.grossPnlMinor,
        feesMinor: trade.feesMinor,
        netPnlMinor: trade.netPnlMinor,
        returnPct: trade.returnPct,
        rMultiple: trade.rMultiple,
        exitReason: trade.exitReason,
      }));
    } else {
      events.push(makeEvent('trade.updated', params.barTime, params.nowMs, {
        tradeId: trade.id,
        code,
        side: trade.side,
        status: trade.status,
        qty: trade.qty,
        closedQty: trade.closedQty,
        avgExit: trade.avgExit,
        realizedNetPnlMinor: trade.netPnlMinor,
      }));
    }
  }

  if (hasOverflow) {
    const safe = safeBrackets(incomingSide, price, params.sl, params.tp);
    const newTradeId = params.idGen();
    const newPositionId = params.idGen();
    const initialRiskMinor = safe.sl !== null
      ? Math.round(Math.abs(price - safe.sl) * overflowQty * scale)
      : null;

    const position: TradingPosition = {
      id: newPositionId,
      bookId: draft.id,
      code,
      side: incomingSide,
      qty: overflowQty,
      avgEntry: price,
      sl: safe.sl,
      tp: safe.tp,
      openedAt: params.barTime,
      lastEvalBarTime: filledAt,
      tradeId: newTradeId,
      initialStop: safe.sl,
      initialRiskMinor,
      entryFeesMinor: openFee,
      costMinor: overflowNotional,
      lots: [{ qty: overflowQty, price, acquiredDate: params.tradeDate, settleDate: lotSettleDate }],
    };
    draft.positions.push(position);

    const newTrade: TradingTrade = {
      id: newTradeId,
      bookId: draft.id,
      code,
      side: incomingSide,
      status: 'open',
      qty: overflowQty,
      closedQty: 0,
      avgEntry: price,
      avgExit: null,
      entryTime: params.barTime,
      exitTime: null,
      entryNotionalMinor: overflowNotional,
      exitNotionalMinor: 0,
      entryFeesMinor: openFee,
      exitFeesMinor: 0,
      grossPnlMinor: 0,
      feesMinor: 0,
      netPnlMinor: 0,
      returnPct: 0,
      exitReason: null,
      initialStop: safe.sl,
      initialRiskMinor,
      rMultiple: null,
      lowestPrice: price,
      highestPrice: price,
      maeMinor: 0,
      mfeMinor: 0,
    };
    draft.trades.push(newTrade);
    touchedTradeIds.add(newTradeId);

    // Audit split: the closing quantity belongs to the old trade and the overflow opens the new trade. Both fills and
    // both cash entries add up to the original single fill/notional/fees, so cash reconciles unchanged.
    fill.qty = closingQty;
    fill.notionalMinor = closeNotional;
    fill.fees = feeSplit.close;
    fill.feesMinor = closeFee;
    fill.kind = 'exit-reverse';
    fillEvent.payload = {
      ...fillEvent.payload,
      tradeId: existing.tradeId,
      qty: closingQty,
      notionalMinor: closeNotional,
      feesMinor: closeFee,
      kind: 'exit-reverse',
    };
    const openFillId = params.idGen();
    const openFill: TradingFill = {
      ...fill,
      id: openFillId,
      tradeId: newTradeId,
      qty: overflowQty,
      notionalMinor: overflowNotional,
      fees: feeSplit.open,
      feesMinor: openFee,
      kind: 'entry',
    };
    draft.fills.push(openFill);
    fills.push(openFill);
    events.push(makeEvent('fill', params.barTime, params.nowMs, {
      fillId: openFillId,
      orderId: openFill.orderId,
      tradeId: newTradeId,
      code,
      side: openFill.side,
      qty: overflowQty,
      price,
      notionalMinor: overflowNotional,
      feesMinor: openFee,
      kind: 'entry',
    }));
    const closeCash = params.side === 'buy' ? -(closeNotional + closeFee) : closeNotional - closeFee;
    cashEntry.amountMinor = closeCash;
    cashEntry.tradeId = existing.tradeId;
    cashEntry.fillId = fillId;
    cashEntry.note = `${params.side} ${closingQty} ${code} @ ${price} (close)`;
    cashEvent.payload = {
      ...cashEvent.payload,
      amountMinor: closeCash,
      tradeId: existing.tradeId,
      fillId,
    };
    const openCash = amountMinor - closeCash;
    const openCashEntry: TradingCashEntry = {
      ...cashEntry,
      id: params.idGen(),
      amountMinor: openCash,
      tradeId: newTradeId,
      fillId: openFillId,
      note: `${params.side} ${overflowQty} ${code} @ ${price} (open)`,
    };
    draft.cashEntries.push(openCashEntry);
    events.push(makeEvent('cash.entry', params.barTime, params.nowMs, {
      entryId: openCashEntry.id,
      kind: openCashEntry.kind,
      amountMinor: openCash,
      tradeDate: openCashEntry.tradeDate,
      settleDate: openCashEntry.settleDate,
      fillId: openFillId,
      tradeId: newTradeId,
    }));

    events.push(makeEvent('position.opened', params.barTime, params.nowMs, {
      positionId: newPositionId,
      tradeId: newTradeId,
      code,
      side: incomingSide,
      qty: overflowQty,
      avgEntry: price,
      price,
      sl: safe.sl,
      tp: safe.tp,
      reason: 'reverse',
    }));
    events.push(makeEvent('trade.opened', params.barTime, params.nowMs, {
      tradeId: newTradeId,
      code,
      side: incomingSide,
      qty: overflowQty,
      avgEntry: price,
      price,
      reason: 'reverse',
    }));
  }

  return fill;
}

function classifyOrderFill(
  posBefore: TradingPosition | null,
  incomingSide: TradingPositionSide,
  side: TradingOrderSide,
  qty: number,
  pending: boolean,
): { fillKind: TradingFillKind; reason: TradingExitReason | null } {
  if (!posBefore || posBefore.side === incomingSide) {
    return { fillKind: 'entry', reason: null };
  }
  if (qty > posBefore.qty + EPS) {
    return { fillKind: 'exit-reverse', reason: 'reverse' };
  }
  if (pending) return { fillKind: 'exit-pending', reason: 'manual' };
  void side;
  return { fillKind: 'exit-manual', reason: 'manual' };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function placeOrder(
  book: TradingBook,
  req: TradingOrderInput,
  ctx?: EngineContext,
): EngineResult<{ order: TradingOrder }> {
  assertActive(book);
  const idGen: IdGen = ctx?.idGen ?? defaultId;
  const nowMs = nowOf(ctx);
  const code = req.code.trim().toUpperCase();
  const side = req.side;
  const orderType = req.orderType;

  assertPositiveQty(req.qty);
  assertPositivePrice(req.price);
  assertPositivePrice(req.currentPrice, 'Current price');

  const tradeDate = ctx?.tradeDate ?? req.tradeDate ?? dayOf(req.barTime);
  const board: IdxBoard = req.board ?? book.board;
  const existingPos = book.positions.find(p => p.code === code) ?? null;
  const orderPosSide: TradingPositionSide = side === 'buy' ? 'long' : 'short';

  validateIdxTerms(book, {
    code,
    side,
    qty: req.qty,
    price: req.price,
    tradeDate,
    board,
    previousClose: req.previousClose,
    position: existingPos,
  });

  if (orderType !== 'market') {
    validatePendingPrice(side, orderType, req.price, req.currentPrice);
  }
  validateBracketTerms(book, code, orderPosSide, req.price, req.sl ?? null, req.tp ?? null, tradeDate);

  const schedule = book.feeSchedule;
  const notional = notionalMinor(req.qty, req.price, book.currency);
  const fee = calculateFeeBreakdown(notional, side, schedule);
  const required = notional + fee.total;

  if (side === 'buy') {
    const available = availableCashMinor(book, tradeDate);
    if (available < required) {
      throw new TradingError('INSUFFICIENT_CASH', `Insufficient available cash: need ${required}, have ${available}`, {
        code,
        required,
        available,
        tradeDate,
      });
    }
  } else if (!book.allowShort) {
    const sellable = sellableQty(book, code, tradeDate);
    if (req.qty > sellable + EPS) {
      throw new TradingError('INSUFFICIENT_POSITION', `Insufficient sellable quantity: want ${req.qty}, have ${sellable}`, {
        code,
        qty: req.qty,
        sellable,
        tradeDate,
      });
    }
  }

  const lastEval = req.seenAt === undefined ? req.barTime : laterKey(req.barTime, req.seenAt);
  const orderId = idGen();
  const baseOrder = {
    id: orderId,
    bookId: book.id,
    code,
    side,
    orderType,
    qty: req.qty,
    price: req.price,
    sl: req.sl ?? null,
    tp: req.tp ?? null,
    createdAt: req.barTime,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    lastEvalBarTime: lastEval,
    filledQty: 0,
    avgFillPrice: null,
    filledAt: null,
    closedAtMs: null,
    rejectReason: null,
    board,
    rulebookVersion: book.rulebookVersion,
    feeSchedule: { ...schedule },
    reserveMinor: 0,
  } as const;

  const placedPayload = {
    orderId,
    code,
    side,
    orderType,
    qty: req.qty,
    price: req.price,
    sl: req.sl ?? null,
    tp: req.tp ?? null,
  };

  if (orderType !== 'market') {
    const order: TradingOrder = {
      ...baseOrder,
      sl: req.sl ?? null,
      tp: req.tp ?? null,
      status: 'open',
      reserveMinor: side === 'buy' ? required : 0,
    };
    const next = cloneBook(book);
    next.orders.push(order);
    next.version = book.version + 1;
    next.updatedAt = ctx?.nowMs ?? book.updatedAt;
    const events: TradingEvent[] = [
      makeEvent('order.placed', req.barTime, nowMs, placedPayload),
    ];
    return { book: next, events, fills: [], trades: [], value: { order } };
  }

  // Market order: accept and fill immediately at req.price.
  const order: TradingOrder = {
    ...baseOrder,
    sl: req.sl ?? null,
    tp: req.tp ?? null,
    status: 'filled',
    filledQty: req.qty,
    avgFillPrice: req.price,
    filledAt: req.barTime,
    closedAtMs: nowMs,
    reserveMinor: 0,
  };

  const next = cloneBook(book);
  next.orders.push(order);
  next.version = book.version + 1;
  next.updatedAt = ctx?.nowMs ?? book.updatedAt;

  const events: TradingEvent[] = [
    makeEvent('order.placed', req.barTime, nowMs, placedPayload),
    makeEvent('order.filled', req.barTime, nowMs, {
      orderId,
      code,
      side,
      orderType,
      qty: req.qty,
      price: req.price,
      avgFillPrice: req.price,
      feesMinor: fee.total,
    }),
  ];
  const fills: TradingFill[] = [];
  const touchedTradeIds = new Set<string>();
  const classification = classifyOrderFill(existingPos, orderPosSide, side, req.qty, false);
  applyFill(
    { draft: next, events, fills, touchedTradeIds },
    {
      code,
      side,
      qty: req.qty,
      price: req.price,
      barTime: req.barTime,
      tradeDate,
      nowMs,
      idGen,
      orderId,
      fillKind: classification.fillKind,
      reason: classification.reason,
      sl: order.sl,
      tp: order.tp,
      feeSchedule: order.feeSchedule,
      seenAt: req.seenAt,
    },
  );

  const trades = next.trades.filter(t => touchedTradeIds.has(t.id));
  return { book: next, events, fills, trades, value: { order } };
}

export function modifyOrder(
  book: TradingBook,
  req: ModifyOrderInput,
  currentPrice?: number,
  ctx?: EngineContext,
): EngineResult<{ order: TradingOrder }> {
  assertActive(book);
  const nowMs = nowOf(ctx);
  const orderIdx = book.orders.findIndex(o => o.id === req.id);
  if (orderIdx < 0) {
    throw new TradingError('ORDER_NOT_FOUND', `Order ${req.id} not found`, { orderId: req.id });
  }
  const order = book.orders[orderIdx];
  if (order.status !== 'open') {
    throw new TradingError('ORDER_NOT_OPEN', `Order ${order.id} is ${order.status}, not open`, {
      orderId: order.id,
      status: order.status,
    });
  }

  const price = req.price ?? order.price;
  const qty = req.qty ?? order.qty;
  const sl = req.sl !== undefined ? req.sl : order.sl;
  const tp = req.tp !== undefined ? req.tp : order.tp;

  assertPositiveQty(qty);
  assertPositivePrice(price);

  const tradeDate = ctx?.tradeDate ?? req.tradeDate
    ?? (ctx?.nowMs !== undefined ? idxDateOfEpochMs(ctx.nowMs) : dayOf(order.createdAt));
  const existingPos = book.positions.find(p => p.code === order.code) ?? null;
  validateIdxTerms(book, {
    code: order.code,
    side: order.side,
    qty,
    price,
    tradeDate,
    board: order.board,
    previousClose: req.previousClose,
    position: existingPos,
  });

  if (currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0) {
    validatePendingPrice(order.side, order.orderType, price, currentPrice);
  }

  const posSide: TradingPositionSide = order.side === 'buy' ? 'long' : 'short';
  validateBracketTerms(book, order.code, posSide, price, sl, tp, tradeDate);

  let newReserve = 0;
  if (order.side === 'buy') {
    const notional = notionalMinor(qty, price, book.currency);
    newReserve = notional + calculateFeeBreakdown(notional, 'buy', order.feeSchedule).total;
    const available = availableCashMinor(book, tradeDate) + order.reserveMinor;
    if (available < newReserve) {
      throw new TradingError('INSUFFICIENT_CASH', `Insufficient available cash for modified order: need ${newReserve}, have ${available}`, {
        orderId: order.id,
        required: newReserve,
        available,
      });
    }
  } else if (!book.allowShort) {
    const availableQty = sellableQty(book, order.code, tradeDate) + order.qty;
    if (qty > availableQty + EPS) {
      throw new TradingError('INSUFFICIENT_POSITION', `Insufficient sellable quantity for modified order: want ${qty}, have ${availableQty}`, {
        orderId: order.id,
        qty,
        available: availableQty,
      });
    }
  }

  const next = cloneBook(book);
  const target = next.orders[orderIdx];
  target.price = price;
  target.qty = qty;
  target.sl = sl;
  target.tp = tp;
  target.reserveMinor = newReserve;
  target.lastEvalBarTime = req.seenAt === undefined
    ? order.lastEvalBarTime
    : laterKey(order.lastEvalBarTime, req.seenAt);
  target.updatedAtMs = nowMs;
  next.version = book.version + 1;
  next.updatedAt = ctx?.nowMs ?? book.updatedAt;

  const events: TradingEvent[] = [
    makeEvent('order.modified', req.seenAt ?? ctx?.nowMs ?? 0, nowMs, {
      orderId: target.id,
      code: target.code,
      side: target.side,
      orderType: target.orderType,
      qty,
      price,
      sl,
      tp,
      reserveMinor: newReserve,
    }),
  ];
  return { book: next, events, fills: [], trades: [], value: { order: target } };
}

export function cancelOrder(
  book: TradingBook,
  orderId: string,
  ctx?: EngineContext,
): EngineResult<{ order: TradingOrder }> {
  assertActive(book);
  const nowMs = nowOf(ctx);
  const orderIdx = book.orders.findIndex(o => o.id === orderId);
  if (orderIdx < 0) {
    throw new TradingError('ORDER_NOT_FOUND', `Order ${orderId} not found`, { orderId });
  }
  const order = book.orders[orderIdx];
  if (order.status !== 'open') {
    throw new TradingError('ORDER_NOT_OPEN', `Order ${order.id} is ${order.status}, not open`, {
      orderId: order.id,
      status: order.status,
    });
  }

  const next = cloneBook(book);
  const target = next.orders[orderIdx];
  target.status = 'cancelled';
  target.updatedAtMs = nowMs;
  target.closedAtMs = nowMs;
  next.version = book.version + 1;
  next.updatedAt = ctx?.nowMs ?? book.updatedAt;

  const events: TradingEvent[] = [
    makeEvent('order.cancelled', ctx?.nowMs ?? 0, nowMs, {
      orderId: target.id,
      code: target.code,
      side: target.side,
      qty: target.qty,
      price: target.price,
    }),
  ];
  return { book: next, events, fills: [], trades: [], value: { order: target } };
}

export function updateBrackets(
  book: TradingBook,
  req: UpdateBracketsInput,
  currentPrice?: number,
  ctx?: EngineContext,
): EngineResult {
  assertActive(book);
  const nowMs = nowOf(ctx);
  const code = req.code.trim().toUpperCase();
  const posIdx = book.positions.findIndex(p => p.code === code);
  if (posIdx < 0) {
    throw new TradingError('NO_POSITION', `No open position on ${code}`, { code });
  }
  const pos = book.positions[posIdx];
  const ref = currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0
    ? currentPrice
    : pos.avgEntry;
  const bracketDate = ctx?.tradeDate ?? req.tradeDate
    ?? (ctx?.nowMs !== undefined ? idxDateOfEpochMs(ctx.nowMs) : dayOf(pos.openedAt));
  validateBracketTerms(book, code, pos.side, ref, req.sl, req.tp, bracketDate);

  const next = cloneBook(book);
  const target = next.positions[posIdx];
  target.sl = req.sl;
  target.tp = req.tp;
  if (req.seenAt !== undefined) {
    target.lastEvalBarTime = laterKey(target.lastEvalBarTime, req.seenAt);
  }
  next.version = book.version + 1;
  next.updatedAt = ctx?.nowMs ?? book.updatedAt;

  const events: TradingEvent[] = [
    makeEvent('brackets.updated', req.seenAt ?? ctx?.nowMs ?? 0, nowMs, {
      positionId: target.id,
      code,
      side: target.side,
      sl: req.sl,
      tp: req.tp,
      refPrice: ref,
    }),
  ];
  return { book: next, events, fills: [], trades: [], value: undefined };
}

export function closePosition(
  book: TradingBook,
  req: ClosePositionInput,
  ctx?: EngineContext,
): EngineResult {
  assertActive(book);
  const idGen: IdGen = ctx?.idGen ?? defaultId;
  const nowMs = nowOf(ctx);
  const code = req.code.trim().toUpperCase();
  const posIdx = book.positions.findIndex(p => p.code === code);
  if (posIdx < 0) {
    throw new TradingError('NO_POSITION', `No open position on ${code}`, { code });
  }
  const pos = book.positions[posIdx];
  if (req.qty !== undefined) assertPositiveQty(req.qty);
  assertPositivePrice(req.price);
  const qty = req.qty !== undefined ? Math.min(req.qty, pos.qty) : pos.qty;
  const tradeDate = ctx?.tradeDate ?? req.tradeDate ?? dayOf(req.barTime);

  if (marketOf(code) === 'IDX' && book.settlementPolicy === 'cash-t2' && pos.side === 'long') {
    const sellable = sellableQty(book, code, tradeDate);
    if (qty > sellable + EPS) {
      throw new TradingError('INSUFFICIENT_POSITION', `Insufficient settled/sellable quantity: want ${qty}, have ${sellable}`, {
        code,
        qty,
        sellable,
        tradeDate,
      });
    }
  }

  const next = cloneBook(book);
  next.version = book.version + 1;
  next.updatedAt = ctx?.nowMs ?? book.updatedAt;
  const events: TradingEvent[] = [];
  const fills: TradingFill[] = [];
  const touchedTradeIds = new Set<string>();
  const side: TradingOrderSide = pos.side === 'long' ? 'sell' : 'buy';

  applyFill(
    { draft: next, events, fills, touchedTradeIds },
    {
      code,
      side,
      qty,
      price: req.price,
      barTime: req.barTime,
      tradeDate,
      nowMs,
      idGen,
      orderId: null,
      fillKind: 'exit-manual',
      reason: 'manual',
      sl: null,
      tp: null,
      feeSchedule: next.feeSchedule,
      seenAt: req.seenAt,
    },
  );

  const trades = next.trades.filter(t => touchedTradeIds.has(t.id));
  return { book: next, events, fills, trades, value: undefined };
}

function checkPositionBar(
  pos: TradingPosition,
  bar: OhlcBar,
): { reason: 'sl' | 'tp'; price: number } | null {
  if (pos.sl === null && pos.tp === null) return null;
  if (pos.side === 'long') {
    if (pos.sl !== null && lte(bar.o, pos.sl)) return { reason: 'sl', price: bar.o };
    if (pos.tp !== null && gte(bar.o, pos.tp)) return { reason: 'tp', price: bar.o };
    if (pos.sl !== null && lte(bar.l, pos.sl)) return { reason: 'sl', price: pos.sl };
    if (pos.tp !== null && gte(bar.h, pos.tp)) return { reason: 'tp', price: pos.tp };
    return null;
  }
  if (pos.sl !== null && gte(bar.o, pos.sl)) return { reason: 'sl', price: bar.o };
  if (pos.tp !== null && lte(bar.o, pos.tp)) return { reason: 'tp', price: bar.o };
  if (pos.sl !== null && gte(bar.h, pos.sl)) return { reason: 'sl', price: pos.sl };
  if (pos.tp !== null && lte(bar.l, pos.tp)) return { reason: 'tp', price: pos.tp };
  return null;
}

function checkOrderBar(order: TradingOrder, bar: OhlcBar): number | null {
  if (order.orderType === 'limit') {
    if (order.side === 'buy') {
      if (lte(bar.o, order.price)) return bar.o;
      if (lte(bar.l, order.price)) return order.price;
      return null;
    }
    if (gte(bar.o, order.price)) return bar.o;
    if (gte(bar.h, order.price)) return order.price;
    return null;
  }
  if (order.side === 'buy') {
    if (gte(bar.o, order.price)) return bar.o;
    if (gte(bar.h, order.price)) return order.price;
    return null;
  }
  if (lte(bar.o, order.price)) return bar.o;
  if (lte(bar.l, order.price)) return order.price;
  return null;
}

export function evaluateBars(
  book: TradingBook,
  code: string,
  bars: readonly OhlcBar[],
  opts?: EvaluateOptions,
): EngineResult {
  const upper = code.trim().toUpperCase();
  const hasAny = book.positions.some(p => p.code === upper)
    || book.orders.some(o => o.code === upper && o.status === 'open');
  if (!hasAny || bars.length === 0) {
    return { book, events: [], fills: [], trades: [], value: undefined };
  }

  const last = bars[bars.length - 1];
  const settledBefore = opts?.settledBefore ?? last.t;
  const nowMs = opts?.nowMs ?? 0;
  const idGen: IdGen = opts?.idGen ?? defaultId;
  const draft = cloneBook(book);
  const events: TradingEvent[] = [];
  const fills: TradingFill[] = [];
  const touchedTradeIds = new Set<string>();
  const state: FillState = { draft, events, fills, touchedTradeIds };
  let changed = false;

  /**
   * When `bar` was hit. A live view leads with the session as one day bar, which has no time of day: the first of its minutes
   * that is hit too says when. Without one (the app opened later) only the day is known.
   */
  function hitTime(bar: OhlcBar, hits: (b: OhlcBar) => boolean): number {
    if (isMinuteKey(bar.t)) return bar.t;
    return bars.find(b => isMinuteKey(b.t) && dayOf(b.t) === bar.t && hits(b))?.t ?? bar.t;
  }

  function step(
    bar: OhlcBar,
    due: (lastEvalTime: number) => boolean,
    settled: boolean,
    seenAt?: number,
  ): void {
    // 1. Evaluate open position SL/TP first.
    const pos = draft.positions.find(p => p.code === upper) ?? null;
    if (pos && due(pos.lastEvalBarTime)) {
      const hit = checkPositionBar(pos, bar);
      if (settled) {
        const trade = draft.trades.find(t => t.id === pos.tradeId && t.status === 'open');
        if (trade) {
          let touched = false;
          if (trade.lowestPrice === null || bar.l < trade.lowestPrice) {
            trade.lowestPrice = bar.l;
            touched = true;
          }
          if (trade.highestPrice === null || bar.h > trade.highestPrice) {
            trade.highestPrice = bar.h;
            touched = true;
          }
          if (touched) {
            const ex = excursion(trade, trade.qty, draft.currency);
            trade.maeMinor = ex.maeMinor;
            trade.mfeMinor = ex.mfeMinor;
            touchedTradeIds.add(trade.id);
            changed = true;
          }
        }
      }
      if (hit) {
        const barTime = laterKey(hitTime(bar, b => checkPositionBar(pos, b)?.reason === hit.reason), pos.openedAt);
        const tradeDate = opts?.tradeDate ?? dayOf(barTime);
        applyFill(state, {
          code: upper,
          side: pos.side === 'long' ? 'sell' : 'buy',
          qty: pos.qty,
          price: hit.price,
          barTime,
          tradeDate,
          nowMs,
          idGen,
          orderId: null,
          fillKind: hit.reason === 'sl' ? 'exit-sl' : 'exit-tp',
          reason: hit.reason,
          sl: null,
          tp: null,
          feeSchedule: draft.feeSchedule,
        });
        changed = true;
      } else if (settled) {
        pos.lastEvalBarTime = bar.t;
        changed = true;
      }
    }

    // 2. Evaluate pending Limit/Stop orders for this ticker.
    const pending = draft.orders.filter(o => o.code === upper && o.status === 'open');
    for (const snapshot of pending) {
      const liveOrder = draft.orders.find(o => o.id === snapshot.id);
      if (!liveOrder || liveOrder.status !== 'open') continue;
      if (!due(liveOrder.lastEvalBarTime)) continue;
      const fillPrice = checkOrderBar(liveOrder, bar);
      if (fillPrice !== null) {
        const barTime = laterKey(hitTime(bar, b => checkOrderBar(liveOrder, b) !== null), liveOrder.createdAt);
        const tradeDate = opts?.tradeDate ?? dayOf(barTime);
        const posBefore = draft.positions.find(p => p.code === upper) ?? null;
        const incomingSide: TradingPositionSide = liveOrder.side === 'buy' ? 'long' : 'short';

        let sl = liveOrder.sl;
        let tp = liveOrder.tp;
        try {
          validateBrackets(incomingSide, fillPrice, sl, tp);
        } catch (err) {
          if (err instanceof TradingError && err.code === 'INVALID_BRACKETS') {
            sl = null;
            tp = null;
          } else {
            throw err;
          }
        }
        // A pending order is not a guarantee: re-check cash and sellable shares at the actual fill price. A sell
        // whose position was closed by a stop earlier on this bar must be rejected, never flipped into a short on a
        // long-only book; a buy-stop gapping above its reserve must not drive available cash negative.
        const fillNotional = notionalMinor(liveOrder.qty, fillPrice, draft.currency);
        const fillFees = calculateFeeBreakdown(fillNotional, liveOrder.side, liveOrder.feeSchedule);
        let rejectReason: string | null = null;
        if (liveOrder.side === 'buy') {
          const available = availableCashMinor(draft, tradeDate) + liveOrder.reserveMinor;
          if (available + EPS < fillNotional + fillFees.total) rejectReason = 'INSUFFICIENT_CASH';
        } else if (!draft.allowShort) {
          const posNow = draft.positions.find(p => p.code === upper && p.side === 'long');
          if (!posNow || liveOrder.qty > posNow.qty + EPS) {
            rejectReason = 'INSUFFICIENT_POSITION';
          } else if (marketOf(upper) === 'IDX' && draft.settlementPolicy === 'cash-t2') {
            const settledQty = posNow.lots.filter(l => l.settleDate <= tradeDate).reduce((s, l) => s + l.qty, 0);
            if (liveOrder.qty > settledQty + EPS) rejectReason = 'INSUFFICIENT_POSITION';
          }
        }
        if (rejectReason !== null) {
          liveOrder.status = 'rejected';
          liveOrder.rejectReason = rejectReason;
          liveOrder.updatedAtMs = nowMs;
          liveOrder.closedAtMs = nowMs;
          events.push(makeEvent('order.rejected', barTime, nowMs, {
            orderId: liveOrder.id,
            code: upper,
            side: liveOrder.side,
            orderType: liveOrder.orderType,
            qty: liveOrder.qty,
            price: fillPrice,
            reason: rejectReason,
          }));
          changed = true;
          continue;
        }
        const classification = classifyOrderFill(posBefore, incomingSide, liveOrder.side, liveOrder.qty, true);

        liveOrder.status = 'filled';
        liveOrder.filledQty = liveOrder.qty;
        liveOrder.avgFillPrice = fillPrice;
        liveOrder.filledAt = barTime;
        liveOrder.updatedAtMs = nowMs;
        liveOrder.closedAtMs = nowMs;
        liveOrder.lastEvalBarTime = barTime;

        events.push(makeEvent('order.filled', barTime, nowMs, {
          orderId: liveOrder.id,
          code: upper,
          side: liveOrder.side,
          orderType: liveOrder.orderType,
          qty: liveOrder.qty,
          price: fillPrice,
          avgFillPrice: fillPrice,
          feesMinor: fillFees.total,
        }));

        applyFill(state, {
          code: upper,
          side: liveOrder.side,
          qty: liveOrder.qty,
          price: fillPrice,
          barTime,
          tradeDate,
          nowMs,
          idGen,
          orderId: liveOrder.id,
          fillKind: classification.fillKind,
          reason: classification.reason,
          sl,
          tp,
          feeSchedule: liveOrder.feeSchedule,
          seenAt,
          dropInvalidBrackets: true,
        });
        changed = true;
      } else if (settled) {
        liveOrder.lastEvalBarTime = bar.t;
        changed = true;
      }
    }
  }

  for (const bar of bars) {
    step(
      bar,
      lastEval => isBarAfter(bar.t, lastEval),
      bar.t < settledBefore,
      bar === last ? opts?.seenAt : undefined,
    );
  }
  const seenAt = opts?.seenAt;
  // After a fill above, the next price decides: this one may be the very price that filled.
  if (seenAt !== undefined && events.length === 0) {
    const c = last.c;
    step(
      { t: last.t, o: c, h: c, l: c, c },
      lastEval => laterKey(seenAt, lastEval) === seenAt,
      false,
      seenAt,
    );
  }

  if (book.lastCloses[upper] !== last.c) {
    draft.lastCloses[upper] = last.c;
    changed = true;
  }

  if (!changed) {
    return { book, events: [], fills: [], trades: [], value: undefined };
  }
  draft.version = book.version + 1;
  draft.updatedAt = opts?.nowMs ?? book.updatedAt;
  return {
    book: draft,
    events,
    fills,
    trades: draft.trades.filter(t => touchedTradeIds.has(t.id)),
    value: undefined,
  };
}
