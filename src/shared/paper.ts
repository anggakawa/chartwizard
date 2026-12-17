// Shared paper-trading types, defaults and runtime validators. Pure: no DOM, no Electron, no SQLite.
import { isCode } from './codes';
import { marketOf, type Market } from './markets';
import type { FeePresetKind } from './trading/types';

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

/** Default fee in basis points (0 = no simulated commission; e.g. 15 = 0.15%). */
export const DEFAULT_FEE_BPS = 0;
export const MAX_FEE_BPS = 500; // 5%

/** IDX standard board lot size: 1 lot = 100 shares. */
export const IDX_LOT_SIZE = 100;

export type PaperAccount = {
  currency: PaperCurrency;
  startingBalance: number;
  /** Realized cash balance (startingBalance + sum of closed trades' netPnl). */
  balance: number;
  /** Per-side commission in basis points (e.g. 15 = 0.15%). */
  feeBps: number;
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
};

export type PaperOrder = {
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
};

export type PaperState = {
  accounts: Record<PaperCurrency, PaperAccount>;
  positions: PaperPosition[];
  orders: PaperOrder[];
  trades: PaperTrade[];
};

/** One fill or close event produced by evaluating unseen bars. */
export type PaperFillEvent = {
  kind: 'sl' | 'tp' | 'limit' | 'stop';
  code: string;
  side: PositionSide | OrderSide;
  qty: number;
  price: number;
  netPnl?: number;
  barTime: number;
};

export type PaperEvalResult = {
  state: PaperState;
  events: PaperFillEvent[];
};

export type PlaceOrderRequest = {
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
  /** New v2 book options; legacy callers may keep sending only startingBalance/feeBps. */
  feePreset?: FeePresetKind;
  buyBps?: number;
  sellBps?: number;
  dayTrade?: boolean;
};

export type EvaluateBarsRequest = {
  code: string;
  bars: readonly { t: number; o: number; h: number; l: number; c: number }[];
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
    ...optionalBarTime(r, 'seenAt'),
  };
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
  if (r.feeBps !== undefined && (typeof r.feeBps !== 'number' || !Number.isFinite(r.feeBps) || r.feeBps < 0 || r.feeBps > MAX_FEE_BPS)) {
    throw new Error(`Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(1)}%`);
  }
  const presets: readonly FeePresetKind[] = ['idx-online-standard', 'idx-component', 'custom-bps', 'legacy-bps', 'none'];
  if (r.feePreset !== undefined && (typeof r.feePreset !== 'string' || !(presets as readonly string[]).includes(r.feePreset))) {
    throw new Error('Unknown fee preset');
  }
  for (const key of ['buyBps', 'sellBps'] as const) {
    const v = r[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_FEE_BPS)) {
      throw new Error(`Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(1)}%`);
    }
  }
  if (r.dayTrade !== undefined && typeof r.dayTrade !== 'boolean') throw new Error('Day trade must be true or false');
  return {
    currency: r.currency,
    ...(r.startingBalance !== undefined ? { startingBalance: r.startingBalance } : {}),
    ...(r.feeBps !== undefined ? { feeBps: r.feeBps } : {}),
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
  const bars: { t: number; o: number; h: number; l: number; c: number }[] = [];
  for (const item of r.bars) {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid bar');
    const b = item as Record<string, unknown>;
    if (!isBarTime(b.t) || !isPositiveFinite(b.o) || !isPositiveFinite(b.h) || !isPositiveFinite(b.l) || !isPositiveFinite(b.c)) {
      throw new Error('Invalid bar OHLC values');
    }
    bars.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
  }
  return { code: r.code.toUpperCase(), bars, ...optionalBarTime(r, 'settledBefore'), ...optionalBarTime(r, 'seenAt') };
}
