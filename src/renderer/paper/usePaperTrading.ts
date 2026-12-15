// Renderer state hook for Paper Trading: manages the persisted Live paper portfolio via IPC
// and seamlessly swaps to a sandboxed in-memory wallet during Bar Replay mode.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelPendingOrder, closePosition, createEmptyPaperState, modifyPendingOrder, placeOrder, resetAccount, updateBrackets,
} from '../../shared/paper-engine';
import { laterKey } from '../../shared/bar-time';
import { evaluateBars, planLiveEvaluation, seenKey, type LiveView, type OhlcBar } from '../../shared/paper-eval';
import { defaultOrderAmount, fmtPaperMoney, fmtPaperQty, unitOptionsForMarket } from '../../shared/paper-sizing';
import { activePaperCount } from '../../shared/paper-stats';
import type { Market } from '../../shared/markets';
import { marketOf } from '../../shared/markets';
import type { PaperEvalResponse } from '../../shared/ipc';
import type {
  ClosePositionRequest, ModifyOrderRequest, OrderSide, PaperCurrency, PaperFillEvent, PaperState, PendingOrderType,
  PlaceOrderRequest, ResetAccountRequest, SizeUnit, UpdateBracketsRequest,
} from '../../shared/paper';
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
  const [liveState, setLiveState] = useState<PaperState>(() => createEmptyPaperState());
  const [storedMarks, setStoredMarks] = useState<Record<string, number>>({});
  const [replayState, setReplayState] = useState<PaperState | null>(null);
  const [sizePrefs, setSizePrefs] = useState<OrderSizePrefs>(() => loadSizePrefs());
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const liveRef = useRef(liveState);
  liveRef.current = liveState;
  const replayRef = useRef(replayState);
  replayRef.current = replayState;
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

  // Load persisted live paper state on mount and whenever a sync updates stored data.
  useEffect(() => {
    let alive = true;
    api.paperGetState().then(
      snap => {
        if (!alive) return;
        setLiveState(snap.state);
        setStoredMarks(snap.markPrices);
      },
      () => {
        // Ignore if database isn't ready yet during startup
      },
    );
    return () => { alive = false; };
  }, [syncVersion]);

  /** The `seenAt` of a live request on `code`; none when no chart has shown it. */
  const seenAtOf = useCallback((code: string | undefined): { seenAt?: number } => {
    const view = code === undefined ? undefined : seenRef.current.get(code.toUpperCase());
    return view === undefined ? {} : { seenAt: viewSeenAt(view) };
  }, []);

  const placeOrderAction = useCallback(async (req: PlaceOrderRequest) => {
    try {
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? placeOrder(prev, req) : prev));
        return;
      }
      const snap = await api.paperPlaceOrder({ ...req, ...seenAtOf(req.code) });
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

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
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? updateBrackets(prev, req, req.currentPrice) : prev));
        return;
      }
      const snap = await api.paperUpdateBrackets({ ...req, ...seenAtOf(req.code) });
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

  const closePositionAction = useCallback(async (req: ClosePositionRequest) => {
    try {
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? closePosition(prev, req) : prev));
        return;
      }
      const snap = await api.paperClosePosition(req);
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

  const modifyOrderAction = useCallback(async (req: ModifyOrderRequest & { currentPrice?: number }) => {
    try {
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? modifyPendingOrder(prev, req, req.currentPrice) : prev));
        return;
      }
      const snap = await api.paperModifyOrder({ ...req, ...seenAtOf(liveRef.current.orders.find(o => o.id === req.id)?.code) });
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

  const cancelOrderAction = useCallback(async (id: string) => {
    try {
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? cancelPendingOrder(prev, id) : prev));
        return;
      }
      const snap = await api.paperCancelOrder(id);
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

  const resetAccountAction = useCallback(async (req: ResetAccountRequest) => {
    try {
      if (replayRef.current !== null) {
        setReplayState(prev => (prev ? resetAccount(prev, req) : prev));
        return;
      }
      const snap = await api.paperResetAccount(req);
      setLiveState(snap.state);
      setStoredMarks(snap.markPrices);
      showNotice('info', `${req.currency} paper account reset.`);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice]);

  const takeEvaluation = useCallback((res: PaperEvalResponse) => {
    setLiveState(res.state);
    setStoredMarks(res.markPrices);
    const ev = res.events[res.events.length - 1];
    if (ev !== undefined) showNotice('info', formatFillNotice(ev, marketOf(ev.code) === 'IDX' ? 'IDR' : 'USD'));
  }, [showNotice]);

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
    const req = planLiveEvaluation(liveRef.current, view, Date.now());
    if (req === null) return;
    api.paperEvaluateTicker(req).then(takeEvaluation, () => {
      // Ignore transient eval failures
    });
  }, [takeEvaluation]);

  const startReplayWallet = useCallback((initialBalance?: Partial<Record<PaperCurrency, number>>) => {
    const fresh = createEmptyPaperState();
    if (initialBalance?.IDR) {
      fresh.accounts.IDR.startingBalance = initialBalance.IDR;
      fresh.accounts.IDR.balance = initialBalance.IDR;
    }
    if (initialBalance?.USD) {
      fresh.accounts.USD.startingBalance = initialBalance.USD;
      fresh.accounts.USD.balance = initialBalance.USD;
    }
    // Preserve live wallet fee setting for realism in replay.
    fresh.accounts.IDR.feeBps = liveRef.current.accounts.IDR.feeBps;
    fresh.accounts.USD.feeBps = liveRef.current.accounts.USD.feeBps;
    replayRef.current = fresh;
    setReplayState(fresh);
  }, []);

  const evaluateReplayBar = useCallback((code: string, bar: OhlcBar): PaperFillEvent[] => {
    const cur = replayRef.current;
    if (!cur) return [];
    const { state: next, events } = evaluateBars(cur, code, [bar]);
    if (next !== cur) {
      replayRef.current = next;
      setReplayState(next);
    }
    if (events.length > 0) {
      const currency: PaperCurrency = marketOf(code) === 'IDX' ? 'IDR' : 'USD';
      showNotice('info', formatFillNotice(events[events.length - 1], currency));
    }
    return events;
  }, [showNotice]);

  const endReplayWallet = useCallback((): PaperState => {
    const snap = replayRef.current ?? createEmptyPaperState();
    replayRef.current = null;
    setReplayState(null);
    return snap;
  }, []);

  const isReplay = replayState !== null;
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
    evaluateLiveBars,
    startReplayWallet,
    evaluateReplayBar,
    endReplayWallet,
  };
}
