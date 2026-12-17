// Renderer state hook for Paper Trading: manages the persisted Live paper portfolio via IPC
// and seamlessly swaps to a sandboxed in-memory wallet during Bar Replay mode.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelPendingOrder, closePosition, createEmptyPaperState, modifyPendingOrder, placeOrder, resetAccount, updateBrackets,
  updateTradeJournal as updateTradeJournalEngine,
} from '../../shared/paper-engine';
import { barLabel, laterKey } from '../../shared/bar-time';
import { evaluateBars, type OhlcBar } from '../../shared/paper-eval';
import { IDX_DEFAULT_BUY_BPS, IDX_DEFAULT_SELL_BPS } from '../../shared/idx-rules';
import { defaultOrderAmount, fmtPaperMoney, fmtPaperQty, unitOptionsForMarket } from '../../shared/paper-sizing';
import { activePaperCount } from '../../shared/paper-stats';
import type { Market } from '../../shared/markets';
import { marketOf } from '../../shared/markets';
import type { PaperEvalResponse, PaperSnapshot } from '../../shared/ipc';
import {
  DEFAULT_PAPER_BALANCE, DEFAULT_PAPER_FEE_BPS, currencyForCode,
  type ClosePositionRequest, type ModifyOrderRequest, type OrderSide, type PaperCurrency, type PaperFillEvent,
  type PaperState, type PendingOrderType, type PlaceOrderRequest, type ResetAccountRequest, type SizeUnit,
  type UpdateBracketsRequest,
} from '../../shared/paper';
import { createBook } from '../../shared/trading/engine';
import { legacyStateFromBooks, legacyStateToBook } from '../../shared/trading/legacy-state';
import { planLiveEvaluation, seenKey, type LiveView } from '../../shared/trading/live';
import { toMinor } from '../../shared/trading/money';
import type { CreatePaperBookInput, PaperBookSettingsPatch, TradingBookInfo } from '../../shared/trading/views';
import { api } from '../api';
import { errorText, fmtPrice } from '../format';
import { readStorage, writeStorage } from '../storage';

const PAPER_ENABLED_KEY = 'idx-chart.paper.enabled';
const PAPER_DRAWER_KEY = 'idx-chart.paper.drawer';
const PAPER_SIZES_KEY = 'idx-chart.paper.sizes.v1';
const REPLAY_PRESET_KEY = 'idx-chart.paper.replay-preset.v1';

export type ReplayWalletOptions = {
  initialBalance?: Partial<Record<PaperCurrency, number>>;
  buyFeeBps?: number;
  sellFeeBps?: number;
  idxLongOnly?: boolean;
  respectLimits?: boolean;
};

type ReplayPreset = {
  buyFeeBps?: number;
  sellFeeBps?: number;
  idxLongOnly?: boolean;
  respectLimits?: boolean;
  startingBalance?: number;
};

function readReplayPreset(): ReplayPreset {
  const raw = readStorage(REPLAY_PRESET_KEY);
  if (!raw) return {};
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    const out: ReplayPreset = {};
    if (typeof p.buyFeeBps === 'number' && Number.isFinite(p.buyFeeBps) && p.buyFeeBps >= 0) out.buyFeeBps = p.buyFeeBps;
    if (typeof p.sellFeeBps === 'number' && Number.isFinite(p.sellFeeBps) && p.sellFeeBps >= 0) out.sellFeeBps = p.sellFeeBps;
    if (typeof p.idxLongOnly === 'boolean') out.idxLongOnly = p.idxLongOnly;
    if (typeof p.respectLimits === 'boolean') out.respectLimits = p.respectLimits;
    if (typeof p.startingBalance === 'number' && Number.isFinite(p.startingBalance) && p.startingBalance > 0) out.startingBalance = p.startingBalance;
    return out;
  } catch {
    return {};
  }
}

function writeReplayPreset(patch: ReplayPreset): void {
  const next = { ...readReplayPreset(), ...patch };
  writeStorage(REPLAY_PRESET_KEY, JSON.stringify(next));
}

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
  if (ev.kind === 'blocked') {
    const reason = ev.lockReason === 'arb_locked' ? 'locked ARB'
      : ev.lockReason === 'ara_locked' ? 'locked ARA'
        : ev.lockReason === 'zero_volume' ? 'zero volume' : 'fill locked';
    const what = ev.side === 'long' || ev.side === 'short'
      ? 'Stop Loss / Take Profit deferred'
      : `${ev.side === 'buy' ? 'Buy' : 'Sell'} order deferred`;
    return `${ev.code} ${reason} on ${barLabel(ev.barTime)} — ${what}`;
  }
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
  startReplayWallet(opts?: ReplayWalletOptions): void;
  restoreReplayWallet(state: PaperState): void;
  /** Current sandboxed replay wallet synchronously (null when not replaying). */
  getReplayState(): PaperState | null;
  evaluateReplayBar(code: string, bar: OhlcBar, prevClose?: number | null, maskSymbol?: boolean): PaperFillEvent[];
  endReplayWallet(): PaperState;
  updateTradeJournal(tradeId: string, patch: { tags?: string[]; note?: string }): Promise<void>;
  updateReplaySettings(patch: {
    buyFeeBps?: number; sellFeeBps?: number; idxLongOnly?: boolean; respectLimits?: boolean; startingBalance?: number;
  }): void;
};

export function usePaperTrading(syncVersion: string): PaperController {
  const [enabled, setEnabledState] = useState(() => readStorage(PAPER_ENABLED_KEY) === 'on');
  const [drawerOpen, setDrawerOpenState] = useState(() => readStorage(PAPER_DRAWER_KEY) === 'on');
  const [liveState, setLiveState] = useState<PaperState>(() => emptyLiveState());
  const [storedMarks, setStoredMarks] = useState<Record<string, number>>({});
  const [books, setBooks] = useState<Record<PaperCurrency, TradingBookInfo> | undefined>(undefined);
  const [archivedCounts, setArchivedCounts] = useState<Record<PaperCurrency, number> | undefined>(undefined);
  const [replayState, setReplayState] = useState<PaperState | null>(null);
  const [sizePrefs, setSizePrefs] = useState<OrderSizePrefs>(() => loadSizePrefs());
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const liveRef = useRef(liveState);
  liveRef.current = liveState;
  const replayRef = useRef<PaperState | null>(replayState);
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

  /** Applies an immutable replay-wallet transition synchronously to the ref and React state. */
  const updateReplay = useCallback((fn: (cur: PaperState) => PaperState): void => {
    const cur = replayRef.current;
    if (cur === null) return;
    const next = fn(cur);
    replayRef.current = next;
    setReplayState(next);
  }, []);

  const placeOrderAction = useCallback(async (req: PlaceOrderRequest) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => placeOrder(prev, req));
        return;
      }
      const snap = await api.paperPlaceOrder({ ...req, ...seenAtOf(req.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay, seenAtOf]);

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
        updateReplay(prev => updateBrackets(prev, req, req.currentPrice));
        return;
      }
      const snap = await api.paperUpdateBrackets({ ...req, ...seenAtOf(req.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay, seenAtOf]);

  const closePositionAction = useCallback(async (req: ClosePositionRequest) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => closePosition(prev, req));
        return;
      }
      const snap = await api.paperClosePosition(req);
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay]);

  const modifyOrderAction = useCallback(async (req: ModifyOrderRequest & { currentPrice?: number }) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => modifyPendingOrder(prev, req, req.currentPrice));
        return;
      }
      const snap = await api.paperModifyOrder({ ...req, ...seenAtOf(liveRef.current.orders.find(o => o.id === req.id)?.code) });
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay, seenAtOf]);

  const cancelOrderAction = useCallback(async (id: string) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => cancelPendingOrder(prev, id));
        return;
      }
      const snap = await api.paperCancelOrder(id);
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay]);

  const resetAccountAction = useCallback(async (req: ResetAccountRequest) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => resetAccount(prev, req));
        return;
      }
      const snap = await api.paperResetAccount(req);
      applySnapshot(snap);
      showNotice('info', `${req.currency} book archived and a new one started.`);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay]);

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

  const startReplayWallet = useCallback((opts?: ReplayWalletOptions) => {
    const rawOpts = opts as (ReplayWalletOptions & Partial<Record<PaperCurrency, number>>) | undefined;
    const legacyInitial = rawOpts && (typeof rawOpts.IDR === 'number' || typeof rawOpts.USD === 'number')
      ? { IDR: rawOpts.IDR, USD: rawOpts.USD }
      : undefined;
    const initial = opts?.initialBalance ?? legacyInitial;
    const preset = readReplayPreset();
    const fresh = createEmptyPaperState();
    const buy = opts?.buyFeeBps ?? preset.buyFeeBps ?? IDX_DEFAULT_BUY_BPS;
    const sell = opts?.sellFeeBps ?? preset.sellFeeBps ?? IDX_DEFAULT_SELL_BPS;
    const idxLongOnly = opts?.idxLongOnly ?? preset.idxLongOnly ?? true;
    const respectLimits = opts?.respectLimits ?? preset.respectLimits ?? true;
    fresh.accounts.IDR = {
      ...fresh.accounts.IDR,
      feeBps: buy,
      sellFeeBps: sell,
      idxLongOnly,
      respectLimits,
    };
    fresh.accounts.USD = {
      ...fresh.accounts.USD,
      feeBps: DEFAULT_PAPER_FEE_BPS.USD.buy,
      sellFeeBps: DEFAULT_PAPER_FEE_BPS.USD.sell,
      idxLongOnly: false,
      respectLimits: false,
    };
    const idrStart = initial?.IDR ?? preset.startingBalance;
    if (idrStart !== undefined && Number.isFinite(idrStart) && idrStart > 0) {
      fresh.accounts.IDR.startingBalance = idrStart;
      fresh.accounts.IDR.balance = idrStart;
    }
    const usdStart = initial?.USD;
    if (usdStart !== undefined && Number.isFinite(usdStart) && usdStart > 0) {
      fresh.accounts.USD.startingBalance = usdStart;
      fresh.accounts.USD.balance = usdStart;
    }
    replayRef.current = fresh;
    setReplayState(fresh);
  }, []);

  const restoreReplayWallet = useCallback((state: PaperState) => {
    replayRef.current = state;
    setReplayState(state);
  }, []);

  const getReplayState = useCallback((): PaperState | null => replayRef.current, []);

  const evaluateReplayBar = useCallback((code: string, bar: OhlcBar, prevClose?: number | null, maskSymbol = false): PaperFillEvent[] => {
    const cur = replayRef.current;
    if (!cur) return [];
    const evalBar: OhlcBar = prevClose !== undefined && prevClose !== null && Number.isFinite(prevClose) && prevClose > 0
      ? { ...bar, prevClose }
      : bar;
    const { state: next, events } = evaluateBars(cur, code, [evalBar], { settledBefore: evalBar.t + 1 });
    if (next !== cur) {
      replayRef.current = next;
      setReplayState(next);
    }
    if (events.length > 0) {
      const currency: PaperCurrency = marketOf(code) === 'IDX' ? 'IDR' : 'USD';
      const ev = events[events.length - 1];
      const shown = maskSymbol ? { ...ev, code: '••••' } : ev;
      showNotice('info', formatFillNotice(shown, currency));
    }
    return events;
  }, [showNotice]);

  const endReplayWallet = useCallback((): PaperState => {
    const snap = replayRef.current ?? createEmptyPaperState();
    replayRef.current = null;
    setReplayState(null);
    return snap;
  }, []);

  const updateTradeJournalAction = useCallback(async (tradeId: string, patch: { tags?: string[]; note?: string }) => {
    try {
      if (replayRef.current !== null) {
        updateReplay(prev => updateTradeJournalEngine(prev, tradeId, patch));
        return;
      }
      const snap = await api.paperUpdateTradeJournal(tradeId, patch);
      applySnapshot(snap);
    } catch (e) {
      showNotice('error', errorText(e));
    }
  }, [showNotice, applySnapshot, updateReplay]);

  const updateReplaySettings = useCallback((patch: {
    buyFeeBps?: number; sellFeeBps?: number; idxLongOnly?: boolean; respectLimits?: boolean; startingBalance?: number;
  }) => {
    const clean: ReplayPreset = {};
    if (patch.buyFeeBps !== undefined && Number.isFinite(patch.buyFeeBps) && patch.buyFeeBps >= 0) clean.buyFeeBps = patch.buyFeeBps;
    if (patch.sellFeeBps !== undefined && Number.isFinite(patch.sellFeeBps) && patch.sellFeeBps >= 0) clean.sellFeeBps = patch.sellFeeBps;
    if (patch.idxLongOnly !== undefined) clean.idxLongOnly = patch.idxLongOnly;
    if (patch.respectLimits !== undefined) clean.respectLimits = patch.respectLimits;
    if (patch.startingBalance !== undefined && Number.isFinite(patch.startingBalance) && patch.startingBalance > 0) {
      clean.startingBalance = patch.startingBalance;
    }
    if (Object.keys(clean).length === 0) return;
    writeReplayPreset(clean);
    const cur = replayRef.current;
    if (!cur) return;
    const idr = cur.accounts.IDR;
    const nextIdr = { ...idr, updatedAt: Date.now() };
    if (clean.buyFeeBps !== undefined) nextIdr.feeBps = clean.buyFeeBps;
    if (clean.sellFeeBps !== undefined) nextIdr.sellFeeBps = clean.sellFeeBps;
    if (clean.idxLongOnly !== undefined) nextIdr.idxLongOnly = clean.idxLongOnly;
    if (clean.respectLimits !== undefined) nextIdr.respectLimits = clean.respectLimits;
    if (clean.startingBalance !== undefined && cur.trades.length === 0 && cur.positions.length === 0) {
      nextIdr.startingBalance = clean.startingBalance;
      nextIdr.balance = clean.startingBalance;
    }
    const next: PaperState = { ...cur, accounts: { ...cur.accounts, IDR: nextIdr } };
    replayRef.current = next;
    setReplayState(next);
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
    restoreReplayWallet,
    getReplayState,
    evaluateReplayBar,
    endReplayWallet,
    updateTradeJournal: updateTradeJournalAction,
    updateReplaySettings,
  };
}
