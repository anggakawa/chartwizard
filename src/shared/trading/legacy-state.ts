// Read-only projections from v2 TradingBook state to the legacy PaperState shapes the existing chart/order UI renders.
// Pure: used by both the main-process service and the renderer's in-memory replay books.
import type {
  ExitReason,
  PaperAccount,
  PaperCurrency,
  PaperFillEvent,
  PaperOrder,
  PaperPosition,
  PaperState,
  PaperTrade,
  PositionSide,
} from '../paper';
import { fromMinor, toMinor } from './money';
import { IDX_RULEBOOK_VERSION, getFeeSchedule } from './rulebook';
import type { OrderPlan, TradingBook, TradingFill } from './types';

export function bookToLegacyAccount(book: TradingBook): PaperAccount {
  // Legacy renderer summaries define Balance as realized balance before open-position principal: equity is then
  // Balance + open P&L. v2 cash already pays for longs / receives short proceeds, so add signed open cost back here.
  const openCostMinor = book.positions.reduce(
    (sum, pos) => sum + (pos.side === 'long' ? 1 : -1) * pos.costMinor,
    0,
  );
  return {
    currency: book.currency,
    startingBalance: fromMinor(book.startingCashMinor, book.currency),
    balance: fromMinor(book.cashMinor + openCostMinor, book.currency),
    feeBps: book.feeSchedule.buyBps,
    updatedAt: book.updatedAt,
  };
}

/** The optional plan fields of an order, only those that are set. */
function planOf(o: OrderPlan & { armedAt?: number; checkedThrough?: number }): OrderPlan & { armedAt?: number; checkedThrough?: number } {
  const { trigger, armedAt, checkedThrough, cancelIfCloseBelow, expiresOn, targets, stopToEntry, tags, note, origin } = o;
  const all = { trigger, armedAt, checkedThrough, cancelIfCloseBelow, expiresOn, targets, stopToEntry, tags, note, origin };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}

export function legacyOrdersFor(book: TradingBook): PaperOrder[] {
  return book.orders
    .filter(o => o.status === 'open')
    .map(o => ({
      id: o.id,
      currency: book.currency,
      code: o.code,
      side: o.side,
      orderType: o.orderType === 'stop' ? 'stop' : 'limit',
      qty: o.qty,
      price: o.price,
      sl: o.sl,
      tp: o.tp,
      createdAt: o.createdAt,
      lastEvalBarTime: o.lastEvalBarTime,
      ...planOf(o),
    }));
}

export function legacyPositionsFor(book: TradingBook): PaperPosition[] {
  return book.positions.map(p => ({
    id: p.id,
    currency: book.currency,
    code: p.code,
    side: p.side,
    qty: p.qty,
    avgEntry: p.avgEntry,
    sl: p.sl,
    tp: p.tp,
    openedAt: p.openedAt,
    lastEvalBarTime: p.lastEvalBarTime,
    tradeId: p.tradeId,
    ...(p.targets === undefined ? {} : { targets: p.targets }),
    ...(p.stopToEntry === undefined ? {} : { stopToEntry: p.stopToEntry }),
  }));
}

export function legacyTradesFor(book: TradingBook): PaperTrade[] {
  return book.trades
    .filter(t => t.status === 'closed')
    .map(t => ({
      id: t.id,
      currency: book.currency,
      code: t.code,
      side: t.side,
      qty: t.closedQty,
      entryPrice: t.avgEntry,
      exitPrice: t.avgExit ?? t.avgEntry,
      entryTime: t.entryTime,
      exitTime: t.exitTime ?? t.entryTime,
      grossPnl: fromMinor(t.grossPnlMinor, book.currency),
      fees: fromMinor(t.feesMinor, book.currency),
      netPnl: fromMinor(t.netPnlMinor, book.currency),
      returnPct: t.returnPct,
      exitReason: (t.exitReason ?? 'manual') as ExitReason,
    }));
}

/**
 * Minimal TradingBook projection of a legacy PaperState for the renderer's live-quote planner. Only positions, open orders
 * and their evaluation watermarks matter to planning; no engine command runs on this view.
 */
export function legacyStateToBook(state: PaperState, currency: PaperCurrency): TradingBook {
  const account = state.accounts[currency];
  const bookId = `legacy-view-${currency}`;
  const feeSchedule = getFeeSchedule('none');
  return {
    id: bookId,
    name: `Live ${currency}`,
    kind: 'paper',
    currency,
    status: 'active',
    startingCashMinor: toMinor(account.startingBalance, currency),
    cashMinor: toMinor(account.balance, currency),
    allowShort: true,
    settlementPolicy: 'instant',
    feeSchedule,
    rulebookVersion: IDX_RULEBOOK_VERSION,
    board: 'main',
    version: 0,
    createdAt: 0,
    updatedAt: account.updatedAt,
    archivedAt: null,
    positions: state.positions.filter(p => p.currency === currency).map(p => ({
      id: p.id,
      bookId,
      code: p.code,
      side: p.side,
      qty: p.qty,
      avgEntry: p.avgEntry,
      sl: p.sl,
      tp: p.tp,
      openedAt: p.openedAt,
      lastEvalBarTime: p.lastEvalBarTime,
      tradeId: `trade-${p.id}`,
      initialStop: null,
      initialRiskMinor: null,
      entryFeesMinor: 0,
      costMinor: 0,
      lots: [],
      ...(p.targets === undefined ? {} : { targets: p.targets }),
      ...(p.stopToEntry === undefined ? {} : { stopToEntry: p.stopToEntry }),
    })),
    orders: state.orders.filter(o => o.currency === currency).map(o => ({
      ...planOf(o),
      id: o.id,
      bookId,
      code: o.code,
      side: o.side,
      orderType: o.orderType,
      qty: o.qty,
      price: o.price,
      sl: o.sl,
      tp: o.tp,
      status: 'open',
      createdAt: o.createdAt,
      createdAtMs: 0,
      updatedAtMs: 0,
      lastEvalBarTime: o.lastEvalBarTime,
      filledQty: 0,
      avgFillPrice: null,
      filledAt: null,
      closedAtMs: null,
      rejectReason: null,
      board: 'main',
      rulebookVersion: IDX_RULEBOOK_VERSION,
      feeSchedule,
      reserveMinor: 0,
    })),
    trades: [],
    fills: [],
    cashEntries: [],
    lastCloses: {},
    appliedActions: [],
  };
}

export function legacyStateFromBooks(idr: TradingBook, usd: TradingBook): PaperState {
  const accounts: Record<PaperCurrency, PaperAccount> = {
    IDR: bookToLegacyAccount(idr),
    USD: bookToLegacyAccount(usd),
  };
  const positions = [...legacyPositionsFor(idr), ...legacyPositionsFor(usd)];
  const orders = [...legacyOrdersFor(idr), ...legacyOrdersFor(usd)];
  const trades = [...legacyTradesFor(idr), ...legacyTradesFor(usd)].sort((a, b) => b.exitTime - a.exitTime);
  return { accounts, positions, orders, trades };
}

/** Maps v2 fills that came from evaluating bars/pending orders to the legacy on-chart fill notices. */
export function legacyFillEventsFromResult(book: TradingBook, fills: readonly TradingFill[]): PaperFillEvent[] {
  const out: PaperFillEvent[] = [];
  for (const fill of fills) {
    const trade = book.trades.find(t => t.id === fill.tradeId);
    const order = fill.orderId === null ? undefined : book.orders.find(o => o.id === fill.orderId);
    let kind: PaperFillEvent['kind'];
    let side: PositionSide | PaperFillEvent['side'];
    if (fill.kind === 'exit-sl') {
      kind = 'sl';
      side = trade?.side ?? 'long';
    } else if (fill.kind === 'exit-tp') {
      kind = 'tp';
      side = trade?.side ?? 'long';
    } else if (order !== undefined) {
      kind = order.orderType === 'stop' ? 'stop' : 'limit';
      side = order.side;
    } else {
      continue;
    }
    out.push({
      kind,
      code: fill.code,
      side,
      qty: fill.qty,
      price: fill.price,
      netPnl: trade === undefined ? undefined : fromMinor(trade.netPnlMinor, book.currency),
      barTime: fill.barTime,
    });
  }
  return out;
}
