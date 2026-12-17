// Renderer state hook for Paper Trading: manages the persisted Live paper portfolio via IPC
// and seamlessly swaps to a sandboxed in-memory wallet during Bar Replay mode.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { laterKey } from '../../shared/bar-time';
import { defaultOrderAmount, fmtPaperMoney, fmtPaperQty, unitOptionsForMarket } from '../../shared/paper-sizing';
import { activePaperCount } from '../../shared/paper-stats';
import type { Market } from '../../shared/markets';
import { marketOf } from '../../shared/markets';
import type { PaperEvalResponse, PaperSnapshot } from '../../shared/ipc';
import {
  DEFAULT_PAPER_BALANCE, currencyForCode,
  type ClosePositionRequest, type ModifyOrderRequest, type OrderSide, type PaperCurrency, type PaperFillEvent,
  type PaperState, type PendingOrderType, type PlaceOrderRequest, type ResetAccountRequest, type SizeUnit,
  type UpdateBracketsRequest,
} from '../../shared/paper';
import {
  cancelOrder as cancelBookOrder, closePosition as closeBookPosition, createBook,
  evaluateBars as evaluateBookBars, modifyOrder as modifyBookOrder, placeOrder as placeBookOrder,
  updateBrackets as updateBookBrackets,
} from '../../shared/trading/engine';
import { legacyFillEventsFromResult, legacyStateFromBooks, legacyStateToBook } from '../../shared/trading/legacy-state';
import { planLiveEvaluation, seenKey, type LiveView } from '../../shared/trading/live';
import { fromMinor, toMinor } from '../../shared/trading/money';
import { getFeeSchedule, legacyFeeSchedule } from '../../shared/trading/rulebook';
import type { EngineResult, FeeSchedule, OhlcBar, TradingBook } from '../../shared/trading/types';
import type { CreatePaperBookInput, PaperBookSettingsPatch, TradingBookInfo } from '../../shared/trading/views';
import { api } from '../api';
import { errorText, fmtPrice } from '../format';
import { readStorage, writeStorage } from '../storage';

const PAPER_ENABLED_KEY = 'idx-chart.paper.enabled';
const PAPER_DRAWER_KEY = 'idx-chart.paper.drawer';
const PAPER_SIZES_KEY = 'idx-chart.paper.sizes.v1';

export type OrderSizePrefs = Record<Market, { amount: string; unit: SizeUnit }>;

function defaultSizePrefs(): OrderSizePrefs {
  return {
    IDX: { amount: String(defaultOrderAmount('IDX', 'notional')), unit: 'notional' },
    US: { amount: String(defaultOrderAmount('US', 'notional')), unit: 'notional' },
    CC: { amount: String(defaultOrderAmount('CC', 'notional')), unit: 'notional' },
  };
}

function loadSizePrefs(): OrderSizePrefs {
  const fallback = defaultSizePrefs();
  const raw = readStorage(PAPER_SIZES_KEY);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<OrderSizePrefs>;
    for (const m of ['IDX', 'US', 'CC'] as const) {
      const entry = parsed[m];
      if (entry && typeof entry.amount === 'string' && unitOptionsForMarket(m).some(u => u.id === entry.unit)) {
        fallback[m] = { amount: entry.amount, unit: entry.unit };
      }
    }
  } catch {
    // ignore corrupt storage
  }
  return fallback;
}

export function formatFillNotice(ev: PaperFillEvent, currency: PaperCurrency): string {
  const qty = fmtPaperQty(ev.qty, ev.code);
  const px = fmtPrice(ev.price);
  if (ev.kind === 'sl' || ev.kind === 'tp') {
    const label = ev.kind === 'sl' ? 'Stop Loss' : 'Take Profit';
    const pnl = ev.netPnl !== undefined ? ` (${fmtPaperMoney(ev.netPnl, currency, true)})` : '';
    return `${ev.code} ${ev.side === 'long' ? 'Long' : 'Short'} closed by ${label} @ ${px}${pnl}`;
  }
  const typeLabel = ev.kind === 'limit' ? 'Limit' : 'Stop';
  const sideLabel = ev.side === 'buy' ? 'Buy' : 'Sell';
  return `${ev.code} ${sideLabel} ${typeLabel} filled (${qty} @ ${px})`;
}

const viewSeenAt = (v: LiveView): number => seenKey(v.code, v.bars[v.bars.length - 1].t, v.live, Date.now());

/** A fresh v2 in-memory replay book. IDR replay allows same-bar exits like the old sandbox; fees follow the live book. */
function makeReplayBook(currency: PaperCurrency, startingBalance?: number, feeSchedule?: FeeSchedule): TradingBook {
  const balance = startingBalance ?? DEFAULT_PAPER_BALANCE[currency];
  return createBook(
    {
      id: `replay-${currency}`,
      name: `Replay ${currency}`,
      kind: 'replay',
      currency,
      startingCashMinor: Math.round(balance * 10 ** (currency === 'USD' ? 2 : 0)),
      startingBalance: balance,
      allowShort: currency !== 'IDR',
      settlementPolicy: currency === 'IDR' ? 'day-trade' : 'instant',
      feeSchedule: feeSchedule ?? (currency === 'IDR' ? getFeeSchedule('idx-online-standard') : getFeeSchedule('none')),
      createdAt: 0,
    },
    { nowMs: 0 },
  );
}

function defaultReplayBooks(liveBooks?: Record<PaperCurrency, TradingBookInfo>): Record<PaperCurrency, TradingBook> {
  return {
    IDR: makeReplayBook('IDR', undefined, liveBooks?.IDR?.feeSchedule),
    USD: makeReplayBook('USD', undefined, liveBooks?.USD?.feeSchedule),
  };
}

/** Placeholder live state shown for the first frame before paperGetState() answers. */
function emptyLiveState(): PaperState {
  const idr = createBook({ id: 'empty-IDR', name: 'Paper IDR', kind: 'paper', currency: 'IDR', startingCashMinor: toMinor(DEFAULT_PAPER_BALANCE.IDR, 'IDR'), startingBalance: DEFAULT_PAPER_BALANCE.IDR });
  const usd = createBook({ id: 'empty-USD', name: 'Paper USD', kind: 'paper', currency: 'USD', startingCashMinor: toMinor(DEFAULT_PAPER_BALANCE.USD, 'USD'), startingBalance: DEFAULT_PAPER_BALANCE.USD, allowShort: true });
  return legacyStateFromBooks(idr, usd);
}

export type PaperController = {
  /** Whether the chart's paper-trading quick-order card & controls are enabled. */
  enabled: boolean;
  setEnabled(on: boolean): void;
  /** Whether the bottom Trade Drawer is expanded. */
  drawerOpen: boolean;
  setDrawerOpen(on: boolean): void;
  toggleTradeMode(): void;
  /** True while Bar Replay is active (uses the sandboxed replayState instead of SQLite liveState). */
  isReplay: boolean;
  /** Active state (replay wallet while replaying, else persisted live wallet). */
  state: PaperState;
  /** Stored latest closes from SQLite, merged with live chart marks by the caller. */
  storedMarks: Record<string, number>;
  /** v2 book metadata (fees, settlement policy, summary) per wallet currency. */
  books?: Record<PaperCurrency, TradingBookInfo>;
  archivedCounts?: Record<PaperCurrency, number>;
  /** Total open positions + pending orders in the active wallet. */
  activeCount: number;
  /** Per-market quick-order sizing preferences. */
  sizePrefs: OrderSizePrefs;
  setSizePref(market: Market, patch: Partial<{ amount: string; unit: SizeUnit }>): void;
  /** Last error or fill notification banner text (auto-clears). */
  notice: { kind: 'info' | 'error'; text: string } | null;
  clearNotice(): void;
  /** Actions (automatically route to live IPC or sandboxed replay wallet). */
  placeOrder(req: PlaceOrderRequest): Promise<void>;
  placeQuickPending(params: {
    code: string; side: OrderSide; orderType: PendingOrderType; qty: number; price: number; currentPrice: number; barTime: number;
  }): Promise<void>;
  updateBrackets(req: UpdateBracketsRequest & { currentPrice?: number }): Promise<void>;
  closePosition(req: ClosePositionRequest): Promise<void>;
  modifyOrder(req: ModifyOrderRequest & { currentPrice?: number }): Promise<void>;
  cancelOrder(id: string): Promise<void>;
  resetAccount(req: ResetAccountRequest): Promise<void>;
  /** v2 live-book settings; no-ops while a sandboxed replay wallet is active. */
  updateBookSettings(patch: PaperBookSettingsPatch): Promise<void>;
  createBook(input: CreatePaperBookInput): Promise<void>;
  activateBook(id: string): Promise<void>;
  archiveBook(id: string): Promise<void>;
  /** Live-mode evaluation of what a pane shows, live quote included; called whenever that changes. */
  evaluateLiveBars(view: LiveView): void;
  /** Replay-mode helpers called by useBarReplay. */
  startReplayWallet(initialBalance?: Partial<Record<PaperCurrency, number>>): void;
  evaluateReplayBar(code: string, bar: OhlcBar): PaperFillEvent[];
  endReplayWallet(): PaperState;
};

export function usePaperTrading(syncVersion: string): PaperController {
  const [enabled, setEnabledState] = useState(() => readStorage(PAPER_ENABLED_KEY) === 'on');
  const [drawerOpen, setDrawerOpenState] = useState(() => readStorage(PAPER_DRAWER_KEY) === 'on');
  const [liveState, setLiveState] = useState<PaperState>(() => emptyLiveState());
  const [storedMarks, setStoredMarks] = useState<Record<string, number>>({});
  const [books, setBooks] = useState<Record<PaperCurrency, TradingBookInfo> | undefined>(undefined);
  const [archivedCounts, setArchivedCounts] = useState<Record<PaperCurrency, number> | undefined>(undefined);
  const [replayBooks, setReplayBooks] = useState<Record<PaperCurrency, TradingBook> | null>(null);
  const [sizePrefs, setSizePrefs] = useState<OrderSizePrefs>(() => loadSizePrefs());
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const liveRef = useRef(liveState);
  liveRef.current = liveState;
  const booksRef = useRef(books);
  booksRef.current = books;
  const replayRef = useRef<Record<PaperCurrency, TradingBook> | null>(replayBooks);
  replayRef.current = replayBooks;
  const replayState = useMemo<PaperState | null>(
    () => (replayBooks === null ? null : legacyStateFromBooks(replayBooks.IDR, replayBooks.USD)),
    [replayBooks],
  );
  /** What each ticker's chart last showed, so an order or bracket is stamped with the time of the price it was made at. */
  const seenRef = useRef(new Map<string, LiveView>());
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((kind: 'info' | 'error', text: string) => {
    setNotice({ kind, text });
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 5000);
  }, []);

  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  const setEnabled = useCallback((on: boolean) => {
    setEnabledState(on);
    writeStorage(PAPER_ENABLED_KEY, on ? 'on' : 'off');
  }, []);

  const setDrawerOpen = useCallback((on: boolean) => {
    setDrawerOpenState(on);
    writeStorage(PAPER_DRAWER_KEY, on ? 'on' : 'off');
  }, []);

  const toggleTradeMode = useCallback(() => {
    setEnabledState(prev => {
      const next = !prev;
      writeStorage(PAPER_ENABLED_KEY, next ? 'on' : 'off');
      if (!next) {
        setDrawerOpenState(false);
        writeStorage(PAPER_DRAWER_KEY, 'off');
      }
      return next;
    });
  }, []);

  const setSizePref = useCallback((market: Market, patch: Partial<{ amount: string; unit: SizeUnit }>) => {
    setSizePrefs(prev => {
      const cur = prev[market];
      const nextUnit = patch.unit ?? cur.unit;
      // When switching unit (e.g. IDR -> Lots), replace with a sensible default unless caller supplied amount.
      const nextAmount = patch.amount !== undefined
        ? patch.amount
        : patch.unit && patch.unit !== cur.unit
          ? String(defaultOrderAmount(market, nextUnit))
          : cur.amount;
      const next = { ...prev, [market]: { amount: nextAmount, unit: nextUnit } };
      writeStorage(PAPER_SIZES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const applySnapshot = useCallback((snap: PaperSnapshot) => {
    setLiveState(snap.state);
    setStoredMarks(snap.markPrices);
    if (snap.books !== undefined) setBooks(snap.books);
    if (snap.archivedCounts !== undefined) setArchivedCounts(snap.archivedCounts);
  }, []);

  // Load persisted live paper state on mount and whenever a sync updates stored data.
  useEffect(() => {
    let alive = true;
    api.paperGetState().then(
      snap => {
        if (!alive) return;
        applySnapshot(snap);
      },
      () => {
        // Ignore if database isn't ready yet during startup
      },
    );
    return () => { alive = false; };
  }, [syncVersion, applySnapshot]);

  /** The `seenAt` of a live request on `code`; none when no chart has shown it. */
  const seenAtOf = useCallback((code: string | undefined): { seenAt?: number } => {
    const view = code === undefined ? undefined : seenRef.current.get(code.toUpperCase());
    return view === undefined ? {} : { seenAt: viewSeenAt(view) };
  }, []);

  const commitReplay = useCallback((next: Record<PaperCurrency, TradingBook> | null) => {
    replayRef.current = next;
    setReplayBooks(next);
  }, []);

  const runReplay = useCallback(<T,>(book: TradingBook, fn: (b: TradingBook) => EngineResult<T>): EngineResult<T> | null => {
    const cur = replayRef.current;
    if (cur === null) return null;
    const result = fn(book);
    if (result.book !== book) commitReplay({ ...cur, [book.currency]: result.book });
    return result;
  }, [commitReplay]);

  const placeOrderAction = useCallback(async (req: PlaceOrderRequest) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const currency = currencyForCode(req.code);
        runReplay(replay[currency], b => placeBookOrder(b, {
          code: req.code, side: req.side, orderType: req.orderType, qty: req.qty, price: req.price,
          currentPrice: req.currentPrice, barTime: req.barTime, seenAt: req.seenAt,
          sl: req.sl ?? null, tp: req.tp ?? null,
        }, { nowMs: Date.now() }));
        return;
      }
      const snap = await api.paperPlaceOrder({ ...req, ...seenAtOf(req.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, runReplay]);

  const placeQuickPending = useCallback(async (params: {
    code: string; side: OrderSide; orderType: PendingOrderType; qty: number; price: number; currentPrice: number; barTime: number;
  }) => {
    await placeOrderAction({
      code: params.code,
      side: params.side,
      orderType: params.orderType,
      qty: params.qty,
      price: params.price,
      currentPrice: params.currentPrice,
      barTime: params.barTime,
    });
  }, [placeOrderAction]);

  const updateBracketsAction = useCallback(async (req: UpdateBracketsRequest & { currentPrice?: number }) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const currency = currencyForCode(req.code);
        runReplay(replay[currency], b => updateBookBrackets(b, {
          code: req.code, sl: req.sl, tp: req.tp, seenAt: req.seenAt,
        }, req.currentPrice, { nowMs: Date.now() }));
        return;
      }
      const snap = await api.paperUpdateBrackets({ ...req, ...seenAtOf(req.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, runReplay]);

  const closePositionAction = useCallback(async (req: ClosePositionRequest) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const currency = currencyForCode(req.code);
        runReplay(replay[currency], b => closeBookPosition(b, {
          code: req.code, price: req.price, barTime: req.barTime, qty: req.qty,
        }, { nowMs: Date.now() }));
        return;
      }
      const snap = await api.paperClosePosition(req);
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, runReplay]);

  const modifyOrderAction = useCallback(async (req: ModifyOrderRequest & { currentPrice?: number }) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const book = replay.IDR.orders.some(o => o.id === req.id) ? replay.IDR
          : replay.USD.orders.some(o => o.id === req.id) ? replay.USD : null;
        if (book === null) throw new Error('Pending order not found');
        runReplay(book, b => modifyBookOrder(b, {
          id: req.id, price: req.price, qty: req.qty, sl: req.sl, tp: req.tp, seenAt: req.seenAt,
        }, req.currentPrice, { nowMs: Date.now() }));
        return;
      }
      const snap = await api.paperModifyOrder({ ...req, ...seenAtOf(liveRef.current.orders.find(o => o.id === req.id)?.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, runReplay]);

  const cancelOrderAction = useCallback(async (id: string) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const book = replay.IDR.orders.some(o => o.id === id) ? replay.IDR
          : replay.USD.orders.some(o => o.id === id) ? replay.USD : null;
        if (book === null) throw new Error('Pending order not found');
        runReplay(book, b => cancelBookOrder(b, id, { nowMs: Date.now() }));
        return;
      }
      const snap = await api.paperCancelOrder(id);
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, runReplay]);

  const resetAccountAction = useCallback(async (req: ResetAccountRequest) => {
    try {
      const replay = replayRef.current;
      if (replay !== null) {
        const prev = replay[req.currency];
        const feeSchedule = req.feePreset !== undefined
          ? getFeeSchedule(req.feePreset, { buyBps: req.buyBps ?? req.feeBps, sellBps: req.sellBps ?? req.feeBps, feeBps: req.feeBps })
          : req.feeBps !== undefined
            ? legacyFeeSchedule(req.feeBps)
            : prev.feeSchedule;
        const starting = req.startingBalance ?? fromMinor(prev.startingCashMinor, req.currency);
        commitReplay({ ...replay, [req.currency]: makeReplayBook(req.currency, starting, feeSchedule) });
        return;
      }
      const snap = await api.paperResetAccount(req);
      applySnapshot(snap);
      showNotice('info', `${req.currency} book archived and a new one started.`);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, commitReplay]);

  const updateBookSettingsAction = useCallback(async (patch: PaperBookSettingsPatch) => {
    if (replayRef.current !== null) return;
    try {
      const snap = await api.paperUpdateBookSettings(patch);
      applySnapshot(snap);
      showNotice('info', 'Book settings saved.');
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot]);

  const createBookAction = useCallback(async (input: CreatePaperBookInput) => {
    if (replayRef.current !== null) return;
    try {
      const snap = await api.paperCreateBook(input);
      applySnapshot(snap);
      showNotice('info', 'New paper book created.');
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot]);

  const activateBookAction = useCallback(async (id: string) => {
    if (replayRef.current !== null) return;
    try {
      const snap = await api.paperActivateBook(id);
      applySnapshot(snap);
      showNotice('info', 'Paper book activated.');
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot]);

  const archiveBookAction = useCallback(async (id: string) => {
    if (replayRef.current !== null) return;
    try {
      const snap = await api.paperArchiveBook(id);
      applySnapshot(snap);
      showNotice('info', 'Paper book archived.');
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot]);

  const takeEvaluation = useCallback((res: PaperEvalResponse) => {
    applySnapshot(res);
    const ev = res.events[res.events.length - 1];
    if (ev !== undefined) showNotice('info', formatFillNotice(ev, marketOf(ev.code) === 'IDX' ? 'IDR' : 'USD'));
  }, [showNotice, applySnapshot]);

  // Fills the main process made from live quotes, of tickers no chart shows too.
  useEffect(() => api.onPaper(takeEvaluation), [takeEvaluation]);

  const evaluateLiveBars = useCallback((view: LiveView) => {
    if (replayRef.current !== null || view.bars.length === 0) return;
    const upper = view.code.toUpperCase();
    // Two panes can show one ticker, one of them from older data: the fresher price is the one an order is made at.
    const held = seenRef.current.get(upper);
    const at = viewSeenAt(view);
    if (held === undefined || laterKey(at, viewSeenAt(held)) === at) seenRef.current.set(upper, view);
    // Runs on every quote, so the main process is asked only when its stored state would change.
    const previewBook = legacyStateToBook(liveRef.current, currencyForCode(upper));
    const req = planLiveEvaluation(previewBook, view, Date.now());
    if (req === null) return;
    api.paperEvaluateTicker(req).then(takeEvaluation, () => {
      // Ignore transient eval failures
    });
  }, [takeEvaluation]);

  const startReplayWallet = useCallback((initialBalance?: Partial<Record<PaperCurrency, number>>) => {
    const liveBooks = booksRef.current;
    const fresh: Record<PaperCurrency, TradingBook> = {
      IDR: makeReplayBook('IDR', initialBalance?.IDR, liveBooks?.IDR?.feeSchedule),
      USD: makeReplayBook('USD', initialBalance?.USD, liveBooks?.USD?.feeSchedule),
    };
    commitReplay(fresh);
  }, [commitReplay]);

  const evaluateReplayBar = useCallback((code: string, bar: OhlcBar): PaperFillEvent[] => {
    const cur = replayRef.current;
    if (!cur) return [];
    const currency = currencyForCode(code);
    const result = runReplay(cur[currency], b => evaluateBookBars(b, code, [bar], { nowMs: Date.now() }));
    if (!result) return [];
    const events = legacyFillEventsFromResult(result.book, result.fills);
    if (events.length > 0) {
      showNotice('info', formatFillNotice(events[events.length - 1], currency));
    }
    return events;
  }, [showNotice, runReplay]);

  const endReplayWallet = useCallback((): PaperState => {
    const cur = replayRef.current;
    commitReplay(null);
    const booksEnd = cur ?? defaultReplayBooks(booksRef.current);
    return legacyStateFromBooks(booksEnd.IDR, booksEnd.USD);
  }, [commitReplay]);

  const isReplay = replayBooks !== null;
  const activeState = replayState ?? liveState;
  const activeCount = useMemo(() => activePaperCount(activeState), [activeState]);

  return {
    enabled,
    setEnabled,
    drawerOpen,
    setDrawerOpen,
    toggleTradeMode,
    isReplay,
    state: activeState,
    storedMarks,
    books: isReplay ? undefined : books,
    archivedCounts: isReplay ? undefined : archivedCounts,
    activeCount,
    sizePrefs,
    setSizePref,
    notice,
    clearNotice: useCallback(() => setNotice(null), []),
    placeOrder: placeOrderAction,
    placeQuickPending,
    updateBrackets: updateBracketsAction,
    closePosition: closePositionAction,
    modifyOrder: modifyOrderAction,
    cancelOrder: cancelOrderAction,
    resetAccount: resetAccountAction,
    updateBookSettings: updateBookSettingsAction,
    createBook: createBookAction,
    activateBook: activateBookAction,
    archiveBook: archiveBookAction,
    evaluateLiveBars,
    startReplayWallet,
    evaluateReplayBar,
    endReplayWallet,
  };
}
