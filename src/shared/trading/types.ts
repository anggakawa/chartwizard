// Shared vocabulary for the v2 trading engine. Pure: no DOM, no Electron, no SQLite, no wall clock.
// Money is held as integer minor units (IDR rupiah, USD cents); prices are major units per share.
import type { PaperCurrency } from '../paper';

export const TRADING_ENGINE_VERSION = '2.0.0';
export const TRADING_RULEBOOK_VERSION = 'idx-2026-12-17';

export type Currency = PaperCurrency;
export type TradingMode = 'paper' | 'replay' | 'imported';
export type BookStatus = 'active' | 'archived';
export type SettlementPolicy = 'cash-t2' | 'day-trade' | 'instant';
export type IdxBoard = 'main' | 'development' | 'new-economy' | 'acceleration' | 'watchlist';
export type TradingOrderSide = 'buy' | 'sell';
export type TradingOrderType = 'market' | 'limit' | 'stop';
export type TradingOrderStatus = 'open' | 'filled' | 'cancelled' | 'rejected' | 'expired';
export type TradingPositionSide = 'long' | 'short';
export type TradingExitReason = 'manual' | 'sl' | 'tp' | 'reverse';
export type FeePresetKind = 'idx-online-standard' | 'idx-component' | 'custom-bps' | 'legacy-bps' | 'none';
export type TradingSessionKind = 'pre-open' | 'session-1' | 'session-2' | 'pre-closing' | 'post-trading' | 'closed';

/** An effective-dated commission/levy/tax schedule. Bps are fractions of notional in basis points (100 = 1%). */
export type FeeSchedule = {
  id: FeePresetKind;
  label: string;
  buyBps: number;
  sellBps: number;
  /** When true, the statutory IDX/KPEI/KSEI/VAT/PPh components are added to the broker bps above (idx-component only). */
  statutory: boolean;
  /** Broker commission in bps used for the breakdown; defaults to buyBps/sellBps. */
  brokerBuyBps?: number;
  brokerSellBps?: number;
  /** yyyymmdd date from which this schedule applies; informational for a book's captured schedule. */
  effectiveFrom: number;
  source: string;
  verifiedAt: string;
};

/** Every amount is integer minor units of the book's currency. */
export type FeeBreakdown = {
  broker: number;
  exchange: number;
  clearing: number;
  ksei: number;
  guarantee: number;
  vat: number;
  salesTax: number;
  total: number;
};

export type PositionLot = {
  qty: number;
  price: number;
  /** yyyymmdd trade date on which the lot was acquired. */
  acquiredDate: number;
  /** yyyymmdd date on which the lot settles; <= acquiredDate for instant markets. */
  settleDate: number;
};

/** What a waiting order needs before it may fill; checked on finished daily bars after the day the order was made. */
export type OrderTrigger =
  /** A close above the bar's open and above the previous close. */
  | { kind: 'reversal-up' }
  | { kind: 'close-above'; price: number }
  | { kind: 'close-below'; price: number };

/** One step of a staged exit: `qty` leaves at `price`. The last step takes whatever is left. */
export type OrderTarget = { price: number; qty: number };

/** The plan an order may carry beyond its price and brackets. Every field is optional: books stored earlier have none. */
export type OrderPlan = {
  trigger?: OrderTrigger;
  /** Cancels the order when a finished daily bar closes below this before it fills. */
  cancelIfCloseBelow?: number;
  /** The last session (yyyymmdd) the order may fill on. */
  expiresOn?: number;
  /** Rising staged targets of a buy; `tp` is then the first one's price. */
  targets?: OrderTarget[];
  /** Moves the stop to the entry price once the first staged target fills. */
  stopToEntry?: boolean;
  tags?: string[];
  note?: string;
  /** 'agent' when an AI agent placed the order over MCP. */
  origin?: 'agent';
};

export type TradingPosition = {
  id: string;
  bookId: string;
  code: string;
  side: TradingPositionSide;
  qty: number;
  avgEntry: number;
  sl: number | null;
  tp: number | null;
  openedAt: number;
  lastEvalBarTime: number;
  tradeId: string;
  /** Stop attached at the first fill, if any. Later edits do not rewrite it. */
  initialStop: number | null;
  /** Price risk (minor units) frozen at the first fill; null when no stop was attached then. */
  initialRiskMinor: number | null;
  /** Remaining entry fees attributed to this open quantity. */
  entryFeesMinor: number;
  /** The staged targets still ahead, `tp` being the first; absent when the whole position leaves at `tp`. */
  targets?: OrderTarget[];
  stopToEntry?: boolean;
  /** Cost of the open quantity excluding fees, in minor units. */
  costMinor: number;
  lots: PositionLot[];
};

export type TradingOrder = OrderPlan & {
  /** The bar whose close met the trigger; the order may fill on later bars. */
  armedAt?: number;
  /** The last daily bar whose close was checked against the trigger and the cancel level. */
  checkedThrough?: number;
  id: string;
  bookId: string;
  code: string;
  side: TradingOrderSide;
  orderType: TradingOrderType;
  qty: number;
  price: number;
  sl: number | null;
  tp: number | null;
  status: TradingOrderStatus;
  createdAt: number;
  createdAtMs: number;
  updatedAtMs: number;
  /** Last bar time already evaluated against this order (legacy seenAt semantics). */
  lastEvalBarTime: number;
  filledQty: number;
  avgFillPrice: number | null;
  filledAt: number | null;
  closedAtMs: number | null;
  rejectReason: string | null;
  board: IdxBoard;
  rulebookVersion: string;
  /** Fee schedule captured when the order was accepted; fills of pending orders use this snapshot. */
  feeSchedule: FeeSchedule;
  /** Estimated cash reserved while the order is open, in minor units (buy orders only). */
  reserveMinor: number;
};

export type TradingFillKind = 'entry' | 'exit-pending' | 'exit-manual' | 'exit-sl' | 'exit-tp' | 'exit-reverse';

export type TradingFill = {
  id: string;
  bookId: string;
  orderId: string | null;
  tradeId: string;
  code: string;
  side: TradingOrderSide;
  qty: number;
  price: number;
  notionalMinor: number;
  fees: FeeBreakdown;
  feesMinor: number;
  kind: TradingFillKind;
  barTime: number;
  filledAtMs: number;
  rulebookVersion: string;
  feeScheduleId: FeePresetKind;
};

export type TradingTradeStatus = 'open' | 'closed';

export type TradingTrade = {
  id: string;
  bookId: string;
  code: string;
  side: TradingPositionSide;
  status: TradingTradeStatus;
  /** Initial quantity of the episode (sum of opening fills). */
  qty: number;
  closedQty: number;
  avgEntry: number;
  avgExit: number | null;
  entryTime: number;
  exitTime: number | null;
  entryNotionalMinor: number;
  exitNotionalMinor: number;
  entryFeesMinor: number;
  exitFeesMinor: number;
  grossPnlMinor: number;
  feesMinor: number;
  netPnlMinor: number;
  returnPct: number;
  exitReason: TradingExitReason | null;
  initialStop: number | null;
  initialRiskMinor: number | null;
  rMultiple: number | null;
  lowestPrice: number | null;
  highestPrice: number | null;
  maeMinor: number | null;
  mfeMinor: number | null;
};

export type CashEntryKind =
  | 'deposit'
  | 'withdrawal'
  | 'trade-buy'
  | 'trade-sell'
  | 'dividend'
  | 'adjustment';

export type TradingCashEntry = {
  id: string;
  bookId: string;
  kind: CashEntryKind;
  /** Signed minor units. Deposits and sale proceeds positive; buys and withdrawals negative. */
  amountMinor: number;
  /** yyyymmdd trade date. */
  tradeDate: number;
  /** yyyymmdd date on which the cash becomes settled/available; null means already settled. */
  settleDate: number | null;
  fillId: string | null;
  tradeId: string | null;
  recordedAtMs: number;
  note: string;
};

export type TradingBook = {
  id: string;
  name: string;
  kind: TradingMode;
  currency: Currency;
  status: BookStatus;
  startingCashMinor: number;
  /** Realized cash including unsettled sale proceeds (current ledger balance). */
  cashMinor: number;
  allowShort: boolean;
  settlementPolicy: SettlementPolicy;
  feeSchedule: FeeSchedule;
  rulebookVersion: string;
  board: IdxBoard;
  version: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  positions: TradingPosition[];
  orders: TradingOrder[];
  trades: TradingTrade[];
  fills: TradingFill[];
  cashEntries: TradingCashEntry[];
  /** Last close seen for a code, used for ARA/ARB reference when no explicit previousClose is supplied. */
  lastCloses: Record<string, number>;
  /** Keys of corporate actions already applied to this book; keeps the pure action command idempotent. */
  appliedActions?: string[];
};

export type CreateBookInput = {
  id: string;
  name: string;
  kind?: TradingMode;
  currency: Currency;
  startingCashMinor: number;
  startingBalance?: number;
  allowShort?: boolean;
  settlementPolicy?: SettlementPolicy;
  feeSchedule?: FeeSchedule;
  rulebookVersion?: string;
  board?: IdxBoard;
  createdAt?: number;
};

export type EngineContext = {
  idGen?: () => string;
  nowMs?: number;
  /** Overrides the trade date derived from barTime (yyyymmdd), for tests and settlement. */
  tradeDate?: number;
};

export type TradingOrderInput = OrderPlan & {
  code: string;
  side: TradingOrderSide;
  orderType: TradingOrderType;
  qty: number;
  price: number;
  currentPrice: number;
  barTime: number;
  seenAt?: number;
  sl?: number | null;
  tp?: number | null;
  board?: IdxBoard;
  /** Previous session close for ARA/ARB validation; falls back to the book's last close for the code. */
  previousClose?: number;
  /** Trade date override used for settlement and rule selection; derived from barTime otherwise. */
  tradeDate?: number;
};

export type ModifyOrderInput = {
  id: string;
  price?: number;
  qty?: number;
  sl?: number | null;
  tp?: number | null;
  seenAt?: number;
  previousClose?: number;
  /** Current trade date for rule/limit validation; defaults to the WIB date of ctx.nowMs when available. */
  tradeDate?: number;
};

export type UpdateBracketsInput = {
  code: string;
  sl: number | null;
  tp: number | null;
  seenAt?: number;
  tradeDate?: number;
};

export type ClosePositionInput = {
  code: string;
  price: number;
  barTime: number;
  qty?: number;
  tradeDate?: number;
  seenAt?: number;
};

export type OhlcBar = {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
};

export type EvaluateOptions = {
  settledBefore?: number;
  seenAt?: number;
  nowMs?: number;
  idGen?: () => string;
  /** Trade date override for matching; defaults to the bar's date. */
  tradeDate?: number;
};

export type TradingEventType =
  | 'book.created'
  | 'book.updated'
  | 'book.archived'
  | 'order.placed'
  | 'order.modified'
  | 'order.cancelled'
  | 'order.rejected'
  | 'order.expired'
  | 'order.armed'
  | 'order.filled'
  | 'brackets.updated'
  | 'position.opened'
  | 'position.updated'
  | 'position.closed'
  | 'fill'
  | 'trade.opened'
  | 'trade.updated'
  | 'trade.closed'
  | 'cash.entry'
  | 'corp_action.applied';

export type TradingEvent = {
  type: TradingEventType;
  occurredAt: number;
  recordedAtMs: number;
  payload: Record<string, unknown>;
};

export type EngineResult<T = undefined> = {
  book: TradingBook;
  events: TradingEvent[];
  fills: TradingFill[];
  trades: TradingTrade[];
  value: T;
};

export type FeeQuoteInput = {
  code: string;
  side: TradingOrderSide;
  qty: number;
  price: number;
  feeSchedule: FeeSchedule;
  currency: Currency;
};

export type BookSummary = {
  currency: Currency;
  startingBalance: number;
  balance: number;
  settledBalance: number;
  unsettledBalance: number;
  reservedCash: number;
  availableCash: number;
  unrealizedPnl: number;
  unrealizedPnlNet: number;
  equity: number;
  realizedPnl: number;
  totalReturnPct: number;
  openCount: number;
  pendingCount: number;
  tradeCount: number;
  winRate: number | null;
  profitFactor: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  expectancy: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
  feesTotal: number;
};
