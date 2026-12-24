// Shared paper-trading types, defaults and runtime validators. Pure: no DOM, no Electron, no SQLite.
import { isCode } from './codes';
import { marketOf, type Market } from './markets';
import type { LimitLockReason } from './idx-rules';
import type { FeePresetKind, OrderPlan, OrderTarget, OrderTrigger } from './trading/types';

/** The two virtual wallet currencies: IDR for IDX, USD for US and Crypto. */
export type PaperCurrency = 'IDR' | 'USD';
export const PAPER_CURRENCIES: readonly PaperCurrency[] = ['IDR', 'USD'];
export const isPaperCurrency = (v: unknown): v is PaperCurrency => v === 'IDR' || v === 'USD';

/** Currency for a ticker code's market. */
export const currencyForMarket = (market: Market): PaperCurrency => (market === 'IDX' ? 'IDR' : 'USD');
export const currencyForCode = (code: string): PaperCurrency => currencyForMarket(marketOf(code));

export type PositionSide = 'long' | 'short';
export type OrderSide = 'buy' | 'sell';
export type PendingOrderType = 'limit' | 'stop';
export type OrderType = 'market' | PendingOrderType;
export type ExitReason = 'manual' | 'sl' | 'tp' | 'reverse';
export type SizeUnit = 'notional' | 'lots' | 'units';

/** Default starting virtual balances per currency. */
export const DEFAULT_PAPER_BALANCE: Readonly<Record<PaperCurrency, number>> = {
  IDR: 100_000_000,
  USD: 10_000,
};

/** Default fee in basis points (0 = no simulated commission; e.g. 15 = 0.15%). Kept for legacy callers. */
export const DEFAULT_FEE_BPS = 0;
/** Realistic per-market buy/sell fee defaults (IDX buy 0.15% / sell 0.25% incl. 0.10% PPh Final). */
export const DEFAULT_PAPER_FEE_BPS: Readonly<Record<PaperCurrency, { buy: number; sell: number }>> = {
  IDR: { buy: 15, sell: 25 },
  USD: { buy: 0, sell: 0 },
};
export const MAX_FEE_BPS = 500; // 5%

/** Trade-journal validation bounds shared by the parsers and IPC boundary. */
export const MAX_TRADE_TAGS = 10;
export const MAX_TRADE_TAG_LEN = 40;
export const MAX_TRADE_NOTE_LEN = 500;

/** IDX standard board lot size: 1 lot = 100 shares. */
export const IDX_LOT_SIZE = 100;

export type PaperAccount = {
  currency: PaperCurrency;
  startingBalance: number;
  /** Realized cash balance (startingBalance + sum of closed trades' netPnl). */
  balance: number;
  /** Per-side commission in basis points (e.g. 15 = 0.15%). Used for buys and as the legacy sell fallback. */
  feeBps: number;
  /** Sell-side commission in basis points (when omitted, `feeBps` applies). */
  sellFeeBps?: number;
  /** Reject IDX sells that would open or increase a short (default true for IDR wallets). */
  idxLongOnly?: boolean;
  /** Block fills on IDX zero-volume / ARA / ARB limit-locked bars. */
  respectLimits?: boolean;
  updatedAt: number;
};

export type PaperPosition = {
  id: string;
  currency: PaperCurrency;
  code: string;
  side: PositionSide;
  /** Quantity in shares (IDX/US) or coin units (CC). Always > 0. */
  qty: number;
  avgEntry: number;
  sl: number | null;
  tp: number | null;
  /** Bar time key (`YYYYMMDD` or `YYYYMMDDHHMM`) when opened. */
  openedAt: number;
  /** Last bar time key already evaluated against this position's SL/TP. */
  lastEvalBarTime: number;
  /** Setup/mistake tags chosen at entry, carried to the closed trade. */
  entryTags?: string[];
  /** Optional journal note chosen at entry, carried to the closed trade. */
  entryNote?: string;
  /** The staged targets still ahead, `tp` being the first. */
  targets?: OrderTarget[];
  stopToEntry?: boolean;
  /** The journal's id of the trade this position belongs to; absent in the replay wallet. */
  tradeId?: string;
};

export type PaperOrder = Omit<OrderPlan, 'tags' | 'note'> & {
  /** The bar whose close met the order's condition; absent while it still waits. */
  armedAt?: number;
  checkedThrough?: number;
  id: string;
  currency: PaperCurrency;
  code: string;
  side: OrderSide;
  orderType: PendingOrderType;
  qty: number;
  price: number;
  sl: number | null;
  tp: number | null;
  createdAt: number;
  lastEvalBarTime: number;
  /** Optional setup/mistake tags attached to the pending order, carried into the position on fill. */
  tags?: string[];
  /** Optional journal note attached to the pending order, carried into the position on fill. */
  note?: string;
};

export type PaperTrade = {
  id: string;
  currency: PaperCurrency;
  code: string;
  side: PositionSide;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  returnPct: number;
  exitReason: ExitReason;
  /** Setup/mistake tags editable on closed trades. */
  tags?: string[];
  /** Free-form one-line journal note editable on closed trades. */
  note?: string;
};

export type PaperState = {
  accounts: Record<PaperCurrency, PaperAccount>;
  positions: PaperPosition[];
  orders: PaperOrder[];
  trades: PaperTrade[];
};

/** One fill or close event produced by evaluating unseen bars. */
export type PaperFillEvent = {
  kind: 'sl' | 'tp' | 'limit' | 'stop' | 'blocked';
  code: string;
  side: PositionSide | OrderSide;
  qty: number;
  price: number;
  netPnl?: number;
  barTime: number;
  /** Why a fill was blocked on an IDX zero-volume / ARA / ARB locked bar (`kind: 'blocked'`). */
  lockReason?: LimitLockReason;
};

export type PaperEvalResult = {
  state: PaperState;
  events: PaperFillEvent[];
};

export type PlaceOrderRequest = Omit<OrderPlan, 'tags' | 'note'> & {
  code: string;
  side: OrderSide;
  orderType: OrderType;
  /** Quantity in shares/units (must be > 0). */
  qty: number;
  /** Execution price for market orders, or trigger/limit price for pending orders. */
  price: number;
  /** Current market price at order placement (used to validate Limit vs Stop side). */
  currentPrice: number;
  /** Current bar time key (`YYYYMMDD` or `YYYYMMDDHHMM`). */
  barTime: number;
  sl?: number | null;
  tp?: number | null;
  /** Optional setup/mistake tags attached to the position and its closed trade. */
  tags?: string[];
  /** Optional one-line journal note attached to the position and its closed trade. */
  note?: string;
  /** The time of the price on screen when this was sent (see `seenKey`): price action up to it never triggers the order or bracket. */
  seenAt?: number;
};

export type UpdateBracketsRequest = {
  code: string;
  sl: number | null;
  tp: number | null;
  /** The time of the price on screen when this was sent (see `seenKey`): price action up to it never triggers the order or bracket. */
  seenAt?: number;
};

export type ClosePositionRequest = {
  code: string;
  price: number;
  barTime: number;
  /** Optional partial close qty; omit to close the entire position. */
  qty?: number;
};

export type ModifyOrderRequest = {
  id: string;
  price?: number;
  qty?: number;
  sl?: number | null;
  tp?: number | null;
  /** The time of the price on screen when this was sent (see `seenKey`): price action up to it never triggers the order or bracket. */
  seenAt?: number;
};

export type ResetAccountRequest = {
  currency: PaperCurrency;
  startingBalance?: number;
  feeBps?: number;
  sellFeeBps?: number;
  idxLongOnly?: boolean;
  respectLimits?: boolean;
  /** New v2 book options; legacy callers may keep sending only startingBalance/feeBps. */
  feePreset?: FeePresetKind;
  buyBps?: number;
  sellBps?: number;
  dayTrade?: boolean;
};

export type EvaluateBarsRequest = {
  code: string;
  bars: readonly { t: number; o: number; h: number; l: number; c: number; v?: number; prevClose?: number }[];
  /** See `EvaluateOptions` in paper-eval.ts. */
  settledBefore?: number;
  seenAt?: number;
};

const isPositiveFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isOptionalPrice = (v: unknown): v is number | null | undefined => v === undefined || v === null || isPositiveFinite(v);
const isBarTime = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 19_000_101;
/** An optional bar time of a request, as a spreadable field. */
function optionalBarTime<K extends 'seenAt' | 'settledBefore'>(r: Record<string, unknown>, key: K): { [P in K]?: number } {
  const v = r[key];
  if (v === undefined) return {};
  if (!isBarTime(v)) throw new Error('Invalid bar time');
  return { [key]: v } as { [P in K]?: number };
}
const isOrderSide = (v: unknown): v is OrderSide => v === 'buy' || v === 'sell';
const isOrderType = (v: unknown): v is OrderType => v === 'market' || v === 'limit' || v === 'stop';

/** Validates and trims a journal tag list (max 10 tags, 1..40 chars each). */
export function parseTradeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('Trade tags must be an array of strings');
  if (raw.length > MAX_TRADE_TAGS) throw new Error(`At most ${MAX_TRADE_TAGS} trade tags are allowed`);
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('Trade tags must be strings');
    const tag = item.trim();
    if (tag === '') throw new Error('Trade tags must not be empty');
    if (tag.length > MAX_TRADE_TAG_LEN) throw new Error(`Trade tags must be at most ${MAX_TRADE_TAG_LEN} characters`);
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

export function parseTradeNote(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Trade note must be a string');
  if (raw.length > MAX_TRADE_NOTE_LEN) throw new Error(`Trade note must be at most ${MAX_TRADE_NOTE_LEN} characters`);
  return raw;
}

function isOptionalFeeBps(v: unknown): v is number | undefined {
  return v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_FEE_BPS);
}

function parseTrigger(v: unknown): OrderTrigger {
  const { kind, price } = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  if (kind === 'reversal-up') return { kind };
  if ((kind === 'close-above' || kind === 'close-below') && isPositiveFinite(price)) return { kind, price };
  throw new Error('Invalid order condition');
}

/** The optional plan fields of an order request, only those that are set. The engine checks them against the order. */
function parseOrderPlan(r: Record<string, unknown>): Omit<OrderPlan, 'tags' | 'note'> {
  const plan: Omit<OrderPlan, 'tags' | 'note'> = {};
  if (r.trigger !== undefined) plan.trigger = parseTrigger(r.trigger);
  if (r.cancelIfCloseBelow !== undefined) {
    if (!isPositiveFinite(r.cancelIfCloseBelow)) throw new Error('Cancel level must be positive');
    plan.cancelIfCloseBelow = r.cancelIfCloseBelow;
  }
  if (r.expiresOn !== undefined) {
    if (!isBarTime(r.expiresOn) || r.expiresOn > 99_991_231) throw new Error('Invalid expiry date');
    plan.expiresOn = r.expiresOn;
  }
  if (r.targets !== undefined) {
    if (!Array.isArray(r.targets)) throw new Error('Staged targets must be a list');
    plan.targets = r.targets.map((t: unknown): OrderTarget => {
      const { price, qty } = (typeof t === 'object' && t !== null ? t : {}) as Record<string, unknown>;
      if (!isPositiveFinite(price) || !isPositiveFinite(qty)) throw new Error('A staged target needs a price and a quantity');
      return { price, qty };
    });
  }
  if (r.stopToEntry !== undefined) {
    if (typeof r.stopToEntry !== 'boolean') throw new Error('Stop to entry must be true or false');
    plan.stopToEntry = r.stopToEntry;
  }
  if (r.origin !== undefined) {
    if (r.origin !== 'agent') throw new Error('Invalid order origin');
    plan.origin = r.origin;
  }
  return plan;
}

export function parsePlaceOrderRequest(raw: unknown): PlaceOrderRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid order request');
  const r = raw as Record<string, unknown>;
  if (!isCode(r.code)) throw new Error('Invalid ticker code');
  if (!isOrderSide(r.side)) throw new Error('Order side must be buy or sell');
  if (!isOrderType(r.orderType)) throw new Error('Order type must be market, limit or stop');
  if (!isPositiveFinite(r.qty)) throw new Error('Order quantity must be positive');
  if (!isPositiveFinite(r.price)) throw new Error('Order price must be positive');
  if (!isPositiveFinite(r.currentPrice)) throw new Error('Current price must be positive');
  if (!isBarTime(r.barTime)) throw new Error('Invalid bar time');
  if (!isOptionalPrice(r.sl)) throw new Error('Stop loss must be positive or empty');
  if (!isOptionalPrice(r.tp)) throw new Error('Take profit must be positive or empty');
  return {
    code: r.code.toUpperCase(),
    side: r.side,
    orderType: r.orderType,
    qty: r.qty,
    price: r.price,
    currentPrice: r.currentPrice,
    barTime: r.barTime,
    sl: r.sl ?? null,
    tp: r.tp ?? null,
    ...(r.tags !== undefined ? { tags: parseTradeTags(r.tags) } : {}),
    ...(r.note !== undefined ? { note: parseTradeNote(r.note) } : {}),
    ...parseOrderPlan(r),
    ...optionalBarTime(r, 'seenAt'),
  };
}

/** Validates a trade-journal patch `{ tags?, note? }`. */
export function parseTradeJournalPatch(raw: unknown): { tags?: string[]; note?: string } {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid trade journal update');
  const r = raw as Record<string, unknown>;
  const patch: { tags?: string[]; note?: string } = {};
  if (r.tags !== undefined) patch.tags = parseTradeTags(r.tags);
  if (r.note !== undefined) patch.note = parseTradeNote(r.note);
  return patch;
}

export function parseUpdateBracketsRequest(raw: unknown): UpdateBracketsRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid bracket update');
  const r = raw as Record<string, unknown>;
  if (!isCode(r.code)) throw new Error('Invalid ticker code');
  if (r.sl !== null && !isPositiveFinite(r.sl)) throw new Error('Stop loss must be positive or empty');
  if (r.tp !== null && !isPositiveFinite(r.tp)) throw new Error('Take profit must be positive or empty');
  return { code: r.code.toUpperCase(), sl: r.sl, tp: r.tp, ...optionalBarTime(r, 'seenAt') };
}

export function parseClosePositionRequest(raw: unknown): ClosePositionRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid close request');
  const r = raw as Record<string, unknown>;
  if (!isCode(r.code)) throw new Error('Invalid ticker code');
  if (!isPositiveFinite(r.price)) throw new Error('Close price must be positive');
  if (!isBarTime(r.barTime)) throw new Error('Invalid bar time');
  if (r.qty !== undefined && !isPositiveFinite(r.qty)) throw new Error('Close quantity must be positive');
  return { code: r.code.toUpperCase(), price: r.price, barTime: r.barTime, qty: r.qty };
}

export function parseModifyOrderRequest(raw: unknown): ModifyOrderRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid order edit');
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id.trim() === '') throw new Error('Order ID is required');
  if (r.price !== undefined && !isPositiveFinite(r.price)) throw new Error('Order price must be positive');
  if (r.qty !== undefined && !isPositiveFinite(r.qty)) throw new Error('Order quantity must be positive');
  if (!isOptionalPrice(r.sl)) throw new Error('Stop loss must be positive or empty');
  if (!isOptionalPrice(r.tp)) throw new Error('Take profit must be positive or empty');
  return {
    id: r.id,
    ...(r.price !== undefined ? { price: r.price } : {}),
    ...(r.qty !== undefined ? { qty: r.qty } : {}),
    ...(r.sl !== undefined ? { sl: r.sl } : {}),
    ...(r.tp !== undefined ? { tp: r.tp } : {}),
    ...optionalBarTime(r, 'seenAt'),
  };
}

export function parseResetAccountRequest(raw: unknown): ResetAccountRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid account reset request');
  const r = raw as Record<string, unknown>;
  if (!isPaperCurrency(r.currency)) throw new Error('Currency must be IDR or USD');
  if (r.startingBalance !== undefined && !isPositiveFinite(r.startingBalance)) {
    throw new Error('Starting balance must be positive');
  }
  if (!isOptionalFeeBps(r.feeBps)) throw new Error(`Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(1)}%`);
  if (!isOptionalFeeBps(r.sellFeeBps)) throw new Error(`Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(1)}%`);
  if (r.idxLongOnly !== undefined && typeof r.idxLongOnly !== 'boolean') throw new Error('IDX long-only flag must be true or false');
  if (r.respectLimits !== undefined && typeof r.respectLimits !== 'boolean') throw new Error('Limit-lock flag must be true or false');
  const presets: readonly FeePresetKind[] = ['idx-online-standard', 'idx-component', 'custom-bps', 'legacy-bps', 'none'];
  if (r.feePreset !== undefined && (typeof r.feePreset !== 'string' || !(presets as readonly string[]).includes(r.feePreset))) {
    throw new Error('Unknown fee preset');
  }
  for (const key of ['buyBps', 'sellBps'] as const) {
    if (!isOptionalFeeBps(r[key])) {
      throw new Error(`Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(1)}%`);
    }
  }
  if (r.dayTrade !== undefined && typeof r.dayTrade !== 'boolean') throw new Error('Day trade must be true or false');
  return {
    currency: r.currency,
    ...(r.startingBalance !== undefined ? { startingBalance: r.startingBalance } : {}),
    ...(r.feeBps !== undefined ? { feeBps: r.feeBps } : {}),
    ...(r.sellFeeBps !== undefined ? { sellFeeBps: r.sellFeeBps } : {}),
    ...(r.idxLongOnly !== undefined ? { idxLongOnly: r.idxLongOnly } : {}),
    ...(r.respectLimits !== undefined ? { respectLimits: r.respectLimits } : {}),
    ...(r.feePreset !== undefined ? { feePreset: r.feePreset as FeePresetKind } : {}),
    ...(r.buyBps !== undefined ? { buyBps: r.buyBps as number } : {}),
    ...(r.sellBps !== undefined ? { sellBps: r.sellBps as number } : {}),
    ...(r.dayTrade !== undefined ? { dayTrade: r.dayTrade } : {}),
  };
}

export function parseEvaluateBarsRequest(raw: unknown): EvaluateBarsRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid evaluation request');
  const r = raw as Record<string, unknown>;
  if (!isCode(r.code)) throw new Error('Invalid ticker code');
  if (!Array.isArray(r.bars)) throw new Error('Bars must be an array');
  const bars: { t: number; o: number; h: number; l: number; c: number; v?: number; prevClose?: number }[] = [];
  for (const item of r.bars) {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid bar');
    const b = item as Record<string, unknown>;
    if (!isBarTime(b.t) || !isPositiveFinite(b.o) || !isPositiveFinite(b.h) || !isPositiveFinite(b.l) || !isPositiveFinite(b.c)) {
      throw new Error('Invalid bar OHLC values');
    }
    if (b.v !== undefined && (typeof b.v !== 'number' || !Number.isFinite(b.v) || b.v < 0)) throw new Error('Invalid bar volume');
    if (b.prevClose !== undefined && !isPositiveFinite(b.prevClose)) throw new Error('Invalid bar prevClose');
    bars.push({
      t: b.t, o: b.o, h: b.h, l: b.l, c: b.c,
      ...(b.v !== undefined ? { v: b.v } : {}),
      ...(b.prevClose !== undefined ? { prevClose: b.prevClose } : {}),
    });
  }
  return { code: r.code.toUpperCase(), bars, ...optionalBarTime(r, 'settledBefore'), ...optionalBarTime(r, 'seenAt') };
}
