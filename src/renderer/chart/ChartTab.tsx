// The chart tab: toolbar, the grid of chart panes and the sidebar, wired to the chart reducer and `api.loadChart`.
import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import type { Bar, PatternHit, PatternKind } from '../../engine/index';
import type { BacktestSummary } from '../../shared/backtest';
import { isIntradayTf } from '../../shared/intraday';
import { TF_LABEL, type AppStatus, type ChartPayload, type ChartTf, type TickerItem } from '../../shared/ipc';
import type { ChartOrderflow } from '../../shared/orderflow';
import { isProState } from '../../shared/license';
import { intradayAccess } from './intraday-access';
import { applyLiveQuoteToPayload, type LiveTickerQuote } from '../../shared/live-feed';
import { applyCryptoQuote } from '../../shared/crypto-chart';
import { NEEDS_CRYPTO_LIVE, utcDay } from '../../shared/crypto-live';
import { bareCode, MARKET_LABEL, marketOf } from '../../shared/markets';
import { IDX_LOT_SIZE, type OrderSide, type PaperOrder, type PaperPosition, type PaperTrade, type PendingOrderType } from '../../shared/paper';
import { accountSummary } from '../../shared/paper-stats';
import { paperCurrencyOf, resolveOrderSize, roundQtyForMarket } from '../../shared/paper-sizing';
import { dayOf } from '../../shared/bar-time';
import { snapBracketPrice, snapPendingPrice } from '../../shared/trading/math';
import { providerInfo } from '../../shared/providers';
import { analyzeSignalSetup, type TradeMode, type TradePlan } from '../../shared/signal-check';
import { BACKTEST_HIT_GONE, HIT_CHANGED, INTRADAY_LOCKED_TITLE, INTRADAY_PROVIDER_TITLE } from '../copy';
import { recordFor, recordLine, recordTitle } from '../backtest/record';
import { top3BidShare } from '../../shared/book-pressure';
import { api } from '../api';
import { useAddonContributions } from '../addons-store';
import { AddonPanelHost } from '../AddonPanelHost';
import { useBookReadings } from '../book-feed';
import { useOrderflowLive } from '../status-store';
import { readStorage, writeStorage } from '../storage';
import {
  BoltIcon, BuildingIcon, ChevronDownIcon, CloseIcon, CompareIcon, FxIcon, LayersIcon, Layout1Icon, Layout2Icon, Layout4Icon, LinkIcon,
  ListIcon, LockIcon, OrderbookIcon, ReplayIcon, SearchIcon, TradeIcon,
} from '../icons';
import {
  useCryptoLive, useLatestLiveAlert, useLiveBooksForCodes, useLiveOrderbook, useLiveOrderbookList, useLiveQuotesForCodes, useLiveTicks,
} from '../live-feed';
import { paperMarks } from '../paper/marks';
import { OrderPanel } from '../paper/OrderPanel';
import { QuickOrderCard } from '../paper/QuickOrderCard';
import { slicePayloadForReplay } from '../paper/replay';
import { ReplayBar } from '../paper/ReplayBar';
import { ReplaySummaryModal } from '../paper/ReplaySummaryModal';
import { useBarReplay } from '../paper/useBarReplay';
import { usePaperTrading } from '../paper/usePaperTrading';
import { TRADE_DRAWINGS_KEY, captureDrawings, parseTradeDrawings } from '../journal/trade-drawings';
import '../paper/paper.css';
import { withLiveBook } from './book-indicators';
import { useThrottled } from './live-throttle';
import { BrokersPanel } from './BrokersPanel';
import type { FlowTarget } from '../rotation/view';
import { ChartPane } from './ChartPane';
import { CommandPalette } from './CommandPalette';
import { compareBenchmarks, MAX_COMPARE } from './compare';
import {
  createCrosshairBus, createRangeBus, parseSyncOptions, type CrosshairBus, type RangeBus, type SyncOptions,
} from './crosshair-sync';
import { DrawingToolbar } from './DrawingToolbar';
import { DRAWINGS_KEY, TOOLS, drawnOn, parseSavedDrawings, type Drawing, type ToolId } from './drawings';
import { IndicatorSettings } from './IndicatorSettings';
import { FLOW_ENSURE_DEBOUNCE_MS, flowCodes } from './flow-ensure';
import { IndicatorsDialog } from './IndicatorsDialog';
import { INDICATORS, defaultParams, distinctStyles, indicatorDef, searchIndicators, type LineStyles, type ParamValues } from './indicators';
import { LAYER_ORDER_KEY, moveLayer, parseLayerOrder, resolveLayerOrder } from './layers';
import { SHORTCUTS, matchShortcut, type CommandItem } from './keymap';
import { ObjectTreePanel } from './ObjectTreePanel';
import { OrderbookPanel, type OrderDraftRequest } from './OrderbookPanel';
import { RECENT_BARS, autoDetectTitle, findMatchingHit, hitKey, nextPatternMode, paneView, type PatternMode, type PatternSort, type Scope } from './overlays';
import { searchTickers, suggestTickers, type MarketFilter } from './search';
import { CHART_TYPES, isChartType, type ChartType } from './series-data';
import { Sidebar, type SidebarTab } from './Sidebar';
import { VOLUME_SIGNAL_DEFAULTS } from './volume-signals';
import type { PaneToken } from './pane-loader';
import { loadingText, noBarsText, paneError } from './pane-notice';
import {
  activePane, chartKey, chartReducer, dataVersion, initChartState, paneRequest, pendingPayload, serializeLayout, type Layout, type PendingHit,
} from './state';
import { cryptoVersion, refreshVersion } from './intraday-tick';
import { NO_COMPARE, useCompareSymbols } from './useCompareSymbols';
import { useIndicators } from './useIndicators';
import { useIntradayTick } from './useIntradayTick';
import { usePaneLoads } from './usePaneLoads';

/** A request from another tab (the scanner) to show a chart; a new `seq` opens it again even for the same code. */
export type OpenRequest = { code: string; tf: ChartTf; pending?: PendingHit; seq: number };
/** `onUnlock` opens Settings, where a licence is entered: a locked intraday button calls it. */
type Props = {
  tickers: TickerItem[]; status: AppStatus | null; openRequest: OpenRequest | null; onUnlock(): void;
  /** Opens a stock or a broker in the Broker flow tab; absent on the free plan, where that tab is locked. */
  onFlow?: (target: FlowTarget) => void;
  /** The backtest's records, null without Pro or before they load: the pattern list shows no record then. */
  summary: BacktestSummary | null;
  /** `AppStatus.orderflowLive`: moves every few seconds, so it is passed apart from `status`, which no other tab should see change with it. */
  orderflowLive?: number;
};

const TIMEFRAMES: { tf: ChartTf; label: string; title: string }[] = [
  { tf: '1m', label: TF_LABEL['1m'], title: '1-minute bars' },
  { tf: '5m', label: TF_LABEL['5m'], title: '5-minute bars' }, { tf: '15m', label: TF_LABEL['15m'], title: '15-minute bars' },
  { tf: '30m', label: TF_LABEL['30m'], title: '30-minute bars' }, { tf: '1h', label: TF_LABEL['1h'], title: '1-hour bars' },
  { tf: '4h', label: TF_LABEL['4h'], title: '4-hour bars' },
  { tf: 'D', label: '1D', title: 'Daily bars' }, { tf: 'W', label: '1W', title: 'Weekly bars' },
];
const MARKET_FILTERS: { id: MarketFilter; label: string }[] = [
  { id: 'ALL', label: 'All' }, { id: 'IDX', label: MARKET_LABEL.IDX }, { id: 'US', label: MARKET_LABEL.US }, { id: 'CC', label: MARKET_LABEL.CC },
];
const NO_DRAWINGS: Drawing[] = [];
const NO_ORDERS: readonly PaperOrder[] = [];
const NO_TRADES: readonly PaperTrade[] = [];

/** Where the magnet setting is kept. */
const MAGNET_KEY = 'idx-chart.magnet';
/** Whether the unusual-volume dots are on. */
const VOLUME_SIGNALS_KEY = 'idx-chart.volume-signals';
/** Whether the Brokers panel is open. */
const BROKERS_KEY = 'chart.brokers';
/** Focus or Show all, for the pattern drawing. */
const PATTERN_MODE_KEY = 'idx-chart.pattern-mode';
/** The mode Alt+A turns the pattern drawings back on in. */
const PATTERN_ON_KEY = 'idx-chart.pattern-mode-on';
const PATTERN_SORT_KEY = 'idx-chart.pattern-sort';
/** The layout, the active pane and each pane's ticker and timeframe, so the charts come back as they were left. */
const LAYOUT_KEY = 'idx-chart.layout.v1';
const CHART_TYPE_KEY = 'idx-chart.chart-type';
const SYNC_KEY = 'idx-chart.sync.v1';
const TRADE_MODE_KEY = 'idx-chart.trade-mode';
const AUTO_BRACKET_KEY = 'idx-chart.auto-bracket';
const SIDEBAR_TAB_KEY = 'idx-chart.sidebar-tab';
const SHOW_TRADE_MARKERS_KEY = 'idx-chart.show-trade-markers';
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const CMD_HINT = IS_MAC ? '⌘K' : 'Ctrl+K';
const LAYOUT_BUTTONS: { layout: Layout; title: string; Icon: typeof Layout1Icon }[] = [
  { layout: 1, title: '1 chart', Icon: Layout1Icon }, { layout: 2, title: '2 charts side by side', Icon: Layout2Icon },
  { layout: 4, title: '4 charts', Icon: Layout4Icon },
];

const PATTERN_MODES: readonly (readonly [PatternMode, string])[] = [['off', 'Off'], ['focus', 'Focus'], ['all', 'Show all']];
const SYNC_LABELS = [
  ['crosshair', 'Crosshair'], ['range', 'Time range & zoom'], ['symbol', 'Symbol'], ['timeframe', 'Timeframe'],
] as const;

const KINDS: { kind: PatternKind; label: string }[] = [
  { kind: 'classic', label: 'Classic' }, { kind: 'level', label: 'S/R' }, { kind: 'candle', label: 'Candles' }, { kind: 'divergence', label: 'Divergence' },
];
const ORDERFLOW_INDICATOR_IDS = new Set(['delta', 'flowLevels', 'bigTrades']);
/** Module-level open checks for `useIntradayTick`, so its effect only restarts when the kind of pane changes. */
const ALWAYS_OPEN = (): boolean => true;
const NEVER_OPEN = (): boolean => false;

export const ChartTab = memo(function ChartTab({ tickers, status, openRequest, onUnlock, onFlow, summary, orderflowLive: orderflowLiveProp = 0 }: Props) {
  const orderflowLive = useOrderflowLive(orderflowLiveProp);
  const cryptoLiveState = useCryptoLive();
  const [state, dispatch] = useReducer(chartReducer, null, () => initChartState(readStorage(LAYOUT_KEY)));
  const saved = serializeLayout(state);
  useEffect(() => writeStorage(LAYOUT_KEY, saved), [saved]);
  const { adjusted, filter } = state;
  const pane = activePane(state);
  const { code, tf, selectedKey } = pane;
  const activeMarket = marketOf(code);
  const focusPanesKey = `${state.layout}|${state.panes.slice(0, state.layout).map(p => `${p.code}|${p.tf}`).join(',')}`;
  // The Arthara add-on's stream follows the active pane, and the exchanges stream crypto for every visible pane (the main
  // process drops codes it cannot carry, and does nothing while the add-on is off); nothing once the chart tab goes away.
  // Sent again only when the active pane, a visible pane's code or timeframe, or the layout changes.
  useEffect(() => {
    const panes = state.panes.slice(0, state.layout).map(p => ({ code: p.code, tf: p.tf }));
    api.setLiveFocus({ code, tf, bookCode: null, panes }).catch(() => {});
  }, [code, tf, focusPanesKey]);
  useEffect(() => () => { api.setLiveFocus({ code: null, tf: 'D', bookCode: null }).catch(() => {}); }, []);
  /** The `seq` of the request that last opened a chart in each pane: a new one loads that pane again, even for the same code. */
  const [openSeqs, setOpenSeqs] = useState<[number, number, number, number]>([0, 0, 0, 0]);
  /** Per-pane counter bumped on every explicit symbol open so clicking any code (even the current one) refreshes & recenters. */
  const [resetSeqs, setResetSeqs] = useState<[number, number, number, number]>([0, 0, 0, 0]);
  // New final bars, a live refresh and a pruned live day all change the bars `loadChart` returns.
  // Live orderflow ticks are patched lightweight via `api.getChartOrderflow` instead of reloading full charts every 10s.
  const version = dataVersion(status);
  // New engine thresholds change the hits `loadChart` returns, so a save reloads the chart as new bars do.
  const engineVersion = status?.engineVersion ?? null;
  // Intraday charts are a Pro feature, and only a provider with intraday bars serves them; the add-on serving them lifts both.
  const pro = isProState(status?.license.state ?? 'none');
  const canIntraday = status !== null && providerInfo(status.provider).has.intraday;
  // An intraday pane loads again each minute of the session (see `refreshVersion`); daily and weekly panes ignore the tick.
  // The flag is part of an intraday pane's version, so accepting the provider's data notice reloads a pane it refused.
  const hasCryptoPane = state.panes.slice(0, state.layout).some(p => marketOf(p.code) === 'CC');
  const tick = useIntradayTick();
  // Crypto trades around the clock: a crypto pane follows its own tick each visible minute and the UTC day on D and W.
  const cryptoTick = useIntradayTick(hasCryptoPane ? ALWAYS_OPEN : NEVER_OPEN);
  const cryptoDay = utcDay(Date.now());
  // With the add-on serving intraday, Pro, the provider and its notice do not matter.
  const addonIntraday = status?.addonIntraday ?? false;
  const intradaySource = addonIntraday ? 'addon' : 'provider';
  const cryptoLive = status?.cryptoLive ?? false;
  const accessOpts = { pro: true, canIntraday, noticeAccepted: status?.noticeAccepted ?? false, addonIntraday };
  const providerAccess = intradayAccess(accessOpts);
  const access = intradayAccess({ ...accessOpts, market: activeMarket, cryptoLive });
  const intradayOn = providerAccess.on;
  const tokens = useMemo<(PaneToken | null)[]>(
    () => state.panes.map((p, i) => (i < state.layout
      ? {
          req: paneRequest(state, i),
          version: `${version}|${engineVersion}|${openSeqs[i]}${marketOf(p.code) === 'CC'
            ? cryptoVersion(p.tf, cryptoTick, cryptoLive, cryptoDay)
            : refreshVersion(p.tf, tick, intradayOn, intradaySource)}`,
        }
      : null)),
    [state.panes, state.layout, state.adjusted, version, engineVersion, openSeqs, tick, intradayOn, intradaySource, cryptoTick, cryptoLive, cryptoDay],
  );
  const { loads, lastLoad } = usePaneLoads(tokens);
  const [liveOrderflows, setLiveOrderflows] = useState<Readonly<Record<string, { raw: ChartPayload; orderflow: ChartOrderflow }>>>({});
  const { loaded } = loads[state.active];
  // Only the error of the chart the pane asks for now: an earlier chart's stops showing once another is asked for.
  const loadError = paneError(paneRequest(state, state.active), loads[state.active]);
  const rawPayload = loaded?.payload ?? null;

  // Paper Trading (Live persisted wallet + sandboxed Replay wallet) & interactive Bar Replay.
  const paper = usePaperTrading(version);
  const replay = useBarReplay(state.active, rawPayload, paper, {
    onOpenTicker: (c, t) => open(c, t),
    engineVersion,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const addonContribs = useAddonContributions();
  const [activeAddonSidebar, setActiveAddonSidebar] = useState<{ addonId: string; id: string; title: string } | null>(null);
  const [compareQuery, setCompareQuery] = useState('');
  const [chartType, setChartType] = useState<ChartType>(() => {
    const s = readStorage(CHART_TYPE_KEY);
    return isChartType(s) ? s : 'candles';
  });
  useEffect(() => writeStorage(CHART_TYPE_KEY, chartType), [chartType]);
  const [syncOpts, setSyncOpts] = useState<SyncOptions>(() => parseSyncOptions(readStorage(SYNC_KEY)));
  useEffect(() => writeStorage(SYNC_KEY, JSON.stringify(syncOpts)), [syncOpts]);
  const compare = useCompareSymbols(tf, adjusted, `${version}|${activeMarket === 'CC'
    ? cryptoVersion(tf, cryptoTick, cryptoLive, cryptoDay)
    : refreshVersion(tf, tick, intradayOn, intradaySource)}`, tickers);
  const [showChartWidget, setShowChartWidget] = useState(true);
  const [showTradeMarkers, setShowTradeMarkers] = useState(() => readStorage(SHOW_TRADE_MARKERS_KEY) !== 'off');
  useEffect(() => writeStorage(SHOW_TRADE_MARKERS_KEY, showTradeMarkers ? 'on' : 'off'), [showTradeMarkers]);
  const focusSeqRef = useRef(0);
  const [focusTrade, setFocusTrade] = useState<{ trade: PaperTrade; seq: number } | null>(null);
  const focusTradeOnChart = useCallback((trade: PaperTrade) => {
    if (trade.code.toUpperCase() !== code.toUpperCase()) open(trade.code);
    focusSeqRef.current += 1;
    setFocusTrade({ trade, seq: focusSeqRef.current });
  }, [code]);
  const [tradeMode, setTradeMode] = useState<TradeMode>(() => (readStorage(TRADE_MODE_KEY) === 'swing' ? 'swing' : 'scalp'));
  useEffect(() => writeStorage(TRADE_MODE_KEY, tradeMode), [tradeMode]);
  const [autoBracket, setAutoBracket] = useState(() => readStorage(AUTO_BRACKET_KEY) === 'on');
  useEffect(() => writeStorage(AUTO_BRACKET_KEY, autoBracket ? 'on' : 'off'), [autoBracket]);
  const [orderDraft, setOrderDraft] = useState<(OrderDraftRequest & { seq: number }) | null>(null);
  const draftSeqRef = useRef(0);
  /** Which panel is open on the right edge (swapped via the slim icon rail; null = full-width chart). */
  type RightPanel = 'patterns' | 'trade' | 'brokers' | 'objects' | 'orderbook' | null;
  const [rightPanel, setRightPanel] = useState<RightPanel>(() => (readStorage(BROKERS_KEY) === 'on' ? 'brokers' : 'patterns'));
  useEffect(() => writeStorage(BROKERS_KEY, rightPanel === 'brokers' ? 'on' : 'off'), [rightPanel]);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(() => {
    const saved = readStorage(SIDEBAR_TAB_KEY);
    return saved === 'watchlist' || saved === 'patterns' || saved === 'split' ? saved : 'patterns';
  });
  useEffect(() => writeStorage(SIDEBAR_TAB_KEY, sidebarTab), [sidebarTab]);
  const showSidebarTab = useCallback((tab: SidebarTab) => {
    setSidebarTab(tab);
    setRightPanel('patterns');
  }, []);

  // Close the Filters, Compare, or Sync popover on Escape or outside click.
  useEffect(() => {
    if (!filtersOpen && !compareOpen && !syncOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { setFiltersOpen(false); setCompareOpen(false); setSyncOpen(false); }
    };
    const onDown = () => { setFiltersOpen(false); setCompareOpen(false); setSyncOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [filtersOpen, compareOpen, syncOpen]);

  function toggleRightPanel(panel: Exclude<RightPanel, null>) {
    setRightPanel(cur => {
      const next = cur === panel ? null : panel;
      if (next === 'trade') paper.setEnabled(true);
      return next;
    });
  }

  function handleTradeToolbarClick() {
    if (rightPanel === 'trade') {
      setRightPanel('patterns');
      paper.setEnabled(false);
    } else {
      paper.setEnabled(true);
      setRightPanel('trade');
    }
  }

  // Subscribe only to local live-feed quotes for the visible panes so ticks on other tickers never re-render ChartTab.
  const visibleCodes = useMemo(() => state.panes.slice(0, state.layout).map(p => p.code), [state.panes, state.layout]);
  // Taken at most every LIVE_CHART_MS: each change rebuilds the pane payloads below and the indicators that read them.
  const liveQuotes = useThrottled(useLiveQuotesForCodes(visibleCodes));
  const liveBooks = useThrottled(useLiveBooksForCodes(visibleCodes));
  const bookReadings = useThrottled(useBookReadings(visibleCodes));
  /** Each pane's payload with its live quote applied, kept while the payload, quote and tick stay the same. */
  const quoted = useRef<({ raw: ChartPayload; quote: LiveTickerQuote | undefined; tick: number; out: ChartPayload } | undefined)[]>([]);
  const liveBookCodes = useLiveOrderbookList();
  // Only subscribe to live orderbook/ticks/alerts for signal setup scoring when a consumer panel is actually open,
  // and throttle updates so 160ms orderbook bursts never re-render the entire ChartTab unthrottled.
  const needSetup = rightPanel === 'orderbook' || rightPanel === 'trade' || paper.enabled || paper.isReplay;
  // Only IDX books are the local feed's lots; a crypto book has other units.
  const setupCode = needSetup && activeMarket === 'IDX' ? code : '';
  const activeLiveBook = useThrottled(useLiveOrderbook(setupCode), 500);
  const activeLiveTicks = useThrottled(useLiveTicks(setupCode), 500);
  const activeLiveAlert = useLatestLiveAlert(setupCode);

  // During Bar Replay ('ready'), slice the replay pane's payload once so candles, indicators and patterns have zero lookahead.
  // Otherwise, overlay real-time local-feed ticks/quotes onto the latest bar.
  const panePayloads = useMemo(
    () => state.panes.map((_, i) => {
      const raw = loads[i].loaded?.payload ?? null;
      if (!raw) return null;
      if (replay.phase === 'ready' && replay.pane === i) {
        return slicePayloadForReplay(raw, replay.cutIdx, replay.hidePatterns, replay.replayHits);
      }
      const key = bareCode(raw.code).toUpperCase();
      const q = liveQuotes[key];
      const isCrypto = marketOf(raw.code) === 'CC';
      const paneTick = isCrypto ? cryptoTick : tick;
      // An order-book frame alone keeps the bars array: copying it would recompute every indicator over all bars.
      const prev = quoted.current[i];
      let withQuote: ChartPayload;
      if (prev !== undefined && prev.raw === raw && prev.quote === q && prev.tick === paneTick) withQuote = prev.out;
      else {
        withQuote = q ? (isCrypto ? applyCryptoQuote(raw, q) : applyLiveQuoteToPayload(raw, q, Date.now())) : raw;
        quoted.current[i] = { raw, quote: q, tick: paneTick, out: withQuote };
      }
      const patched = liveOrderflows[chartKey({ code: raw.code, tf: raw.tf, adjusted: raw.adjusted })];
      const withOf = patched && patched.raw === raw ? { ...withQuote, orderflow: patched.orderflow } : withQuote;
      return withLiveBook(withOf, bookReadings[key], liveBooks[key]);
    }),
    [loads, state.panes, replay.phase, replay.pane, replay.cutIdx, replay.hidePatterns, replay.replayHits, liveQuotes, bookReadings, liveBooks, liveOrderflows, tick, cryptoTick],
  );
  const payload = panePayloads[state.active];

  // Memoize positions and orders by ticker so ChartPane receives referentially stable props (preventing PaperOverlay/primitive thrashing).
  const posByCode = useMemo(() => {
    const map = new Map<string, PaperPosition>();
    for (const pos of paper.state.positions) map.set(pos.code, pos);
    return map;
  }, [paper.state.positions]);
  const ordersByCode = useMemo(() => {
    const map = new Map<string, PaperOrder[]>();
    for (const ord of paper.state.orders) {
      let arr = map.get(ord.code);
      if (!arr) { arr = []; map.set(ord.code, arr); }
      arr.push(ord);
    }
    return map;
  }, [paper.state.orders]);
  const tradesByCode = useMemo(() => {
    const map = new Map<string, PaperTrade[]>();
    for (const tr of paper.state.trades) {
      const key = tr.code.toUpperCase();
      let arr = map.get(key);
      if (!arr) { arr = []; map.set(key, arr); }
      arr.push(tr);
    }
    return map;
  }, [paper.state.trades]);
  const activatePane = useCallback((slot: number) => dispatch({ type: 'activate', pane: slot }), []);

  // Evaluate live paper positions / pending orders against what the visible panes show. The live quote must be in it: the loaded
  // bars alone can be a provider's, minutes behind the price on screen.
  useEffect(() => {
    if (paper.isReplay) return;
    for (let i = 0; i < state.layout; i++) {
      const shown = panePayloads[i];
      if (shown) paper.evaluateLiveBars({ code: shown.code, bars: shown.bars, loadedTo: loads[i].loaded?.payload.bars.at(-1)?.t, live: shown.live });
    }
  }, [panePayloads, loads, paper.state, paper.isReplay, paper.evaluateLiveBars, state.layout]);

  // Mark prices for all open positions, the stocks no pane shows included. Bar Replay has no live prices.
  const heldIdxCodes = useMemo(
    () => (paper.isReplay ? [] : paper.state.positions.map(p => p.code).filter(c => marketOf(c) === 'IDX')),
    [paper.state.positions, paper.isReplay],
  );
  const heldQuotes = useLiveQuotesForCodes(heldIdxCodes);
  const markPrices = useMemo(
    () => paperMarks({ stored: paper.storedMarks, quotes: heldQuotes, panes: panePayloads.slice(0, state.layout), nowMs: Date.now() }),
    [paper.storedMarks, heldQuotes, panePayloads, state.layout],
  );
  /** Shares the crosshair date and visible time window between the chart panes; made once and kept for the life of the tab. */
  const sync = useRef<CrosshairBus | null>(null);
  const bus = (sync.current ??= createCrosshairBus());
  const rangeSyncRef = useRef<RangeBus | null>(null);
  const rangeBus = (rangeSyncRef.current ??= createRangeBus());
  const [watchError, setWatchError] = useState<string | null>(null);
  const watchlistRef = useRef<readonly string[]>([]);
  const handleWatchlistChange = useCallback((codes: readonly string[]) => { watchlistRef.current = codes; }, []);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchIdx, setSearchIdx] = useState(0);
  /** The search list's market buttons; kept while the tab lives. */
  const [marketFilter, setMarketFilter] = useState<MarketFilter>('ALL');
  /** Recent draws and lists only the patterns of the last `RECENT_BARS` bars, so a long history stays readable. */
  const [scope, setScope] = useState<Scope>('recent');
  /**
   * Show all draws every pattern in full, the default; Focus draws them as dots and only the hovered or selected one in full;
   * Off draws only the hovered or selected one. Alt+A switches between Off and the mode before it (`patternOn`).
   */
  const [patternMode, setPatternMode] = useState<PatternMode>(() => {
    const saved = readStorage(PATTERN_MODE_KEY);
    return saved === 'focus' || saved === 'off' ? saved : 'all';
  });
  const [patternOn, setPatternOn] = useState<Exclude<PatternMode, 'off'>>(() => (readStorage(PATTERN_ON_KEY) === 'focus' ? 'focus' : 'all'));
  useEffect(() => {
    writeStorage(PATTERN_MODE_KEY, patternMode);
    if (patternMode !== 'off') setPatternOn(patternMode);
  }, [patternMode]);
  useEffect(() => writeStorage(PATTERN_ON_KEY, patternOn), [patternOn]);
  /** The pattern list's order: what is in play at the last close first (the default), or the newest first. */
  const [patternSort, setPatternSort] = useState<PatternSort>(() => (readStorage(PATTERN_SORT_KEY) === 'new' ? 'new' : 'near'));
  useEffect(() => writeStorage(PATTERN_SORT_KEY, patternSort), [patternSort]);
  /** The pattern row under the mouse in the sidebar: the active pane draws it in full. */
  const [rowHover, setRowHover] = useState<string | null>(null);
  const selectHit = useCallback((key: string) => dispatch({ type: 'select', key }), []);
  const ind = useIndicators();
  const indicators = ind.saved;
  const [savedLayerOrder, setSavedLayerOrder] = useState<string[]>(() => parseLayerOrder(readStorage(LAYER_ORDER_KEY)));
  const layerOrder = useMemo(() => resolveLayerOrder(savedLayerOrder, indicators), [savedLayerOrder, indicators]);
  const handleMoveLayer = useCallback((id: string, dir: -1 | 1) => {
    setSavedLayerOrder(prev => {
      const next = moveLayer(resolveLayerOrder(prev, indicators), id, dir);
      writeStorage(LAYER_ORDER_KEY, JSON.stringify(next));
      return next;
    });
  }, [indicators]);
  // Lightweight 10s live orderflow refresh: only queries `getChartOrderflow` when at least one orderflow indicator is active,
  // avoiding full `loadChart` reloads + pattern worker rescans across all panes.
  const hasOrderflowInd = useMemo(
    () => indicators.some(i => !i.hidden && ORDERFLOW_INDICATOR_IDS.has(i.id)),
    [indicators],
  );
  const loadsRef = useRef(loads);
  loadsRef.current = loads;
  useEffect(() => {
    if (orderflowLive <= 0 || !hasOrderflowInd || typeof api.getChartOrderflow !== 'function') return;
    let live = true;
    const targets: { key: string; raw: ChartPayload }[] = [];
    for (let i = 0; i < state.layout; i++) {
      const raw = loadsRef.current[i].loaded?.payload ?? null;
      if (!raw || raw.bars.length === 0 || marketOf(raw.code) !== 'IDX') continue;
      targets.push({ key: chartKey({ code: raw.code, tf: raw.tf, adjusted: raw.adjusted }), raw });
    }
    if (targets.length === 0) return;
    void Promise.all(targets.map(async ({ key, raw }) => {
      try {
        const orderflow = await api.getChartOrderflow({
          code: raw.code, tf: raw.tf, adjusted: raw.adjusted, times: raw.bars.map(b => b.t),
        });
        return { key, raw, orderflow };
      } catch {
        return null;
      }
    })).then(results => {
      if (!live) return;
      const updates: Record<string, { raw: ChartPayload; orderflow: ChartOrderflow }> = {};
      let any = false;
      for (const r of results) {
        if (r) { updates[r.key] = { raw: r.raw, orderflow: r.orderflow }; any = true; }
      }
      if (any) setLiveOrderflows(prev => ({ ...prev, ...updates }));
    });
    return () => { live = false; };
  }, [orderflowLive, hasOrderflowInd, state.layout]);
  // Net Foreign asks for each shown stock's exact flow once per change of the list: a status push or a reload does not. It asks
  // only once the list has stood for FLOW_ENSURE_DEBOUNCE_MS, so a stock passed over while arrowing through a list is never asked for.
  const flowList = flowCodes(state.panes.slice(0, state.layout), indicators).join(' ');
  useEffect(() => {
    if (flowList === '') return;
    const timer = setTimeout(() => {
      for (const c of flowList.split(' ')) api.ensureForeignFlow(c).catch(() => {});
    }, FLOW_ENSURE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [flowList]);
  // The first chart carries the engine's RSI period, which the old fixed RSI pane drew: the migrated RSI takes it.
  const rsiPeriod = payload?.rsiPeriod ?? null;
  const { adoptRsiPeriod } = ind;
  useEffect(() => {
    if (rsiPeriod !== null) adoptRsiPeriod(rsiPeriod);
  }, [rsiPeriod, adoptRsiPeriod]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** The uid of the indicator whose settings dialog is open. */
  const [editing, setEditing] = useState<string | null>(null);
  const [allDrawings, setAllDrawings] = useState<Record<string, Drawing[]>>(() => parseSavedDrawings(readStorage(DRAWINGS_KEY)));
  const [tool, setTool] = useState<ToolId | null>(null);
  const [magnet, setMagnet] = useState(() => readStorage(MAGNET_KEY) !== 'off');
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [volumeSignals, setVolumeSignals] = useState(() => readStorage(VOLUME_SIGNALS_KEY) === 'on');
  useEffect(() => writeStorage(VOLUME_SIGNALS_KEY, volumeSignals ? 'on' : 'off'), [volumeSignals]);
  useEffect(() => writeStorage(DRAWINGS_KEY, JSON.stringify(allDrawings)), [allDrawings]);
  useEffect(() => writeStorage(MAGNET_KEY, magnet ? 'on' : 'off'), [magnet]);
  const drawings = allDrawings[code] ?? NO_DRAWINGS;
  // A copy of the ticker's drawings for each position as it opens, which the Journal draws on the trade's chart snippets.
  const allDrawingsRef = useRef(allDrawings);
  allDrawingsRef.current = allDrawings;
  useEffect(() => {
    if (paper.isReplay) return;
    const text = readStorage(TRADE_DRAWINGS_KEY);
    const next = captureDrawings(parseTradeDrawings(text), paper.state.positions, allDrawingsRef.current, text === null);
    if (next !== null) writeStorage(TRADE_DRAWINGS_KEY, JSON.stringify(next));
    else if (text === null && paper.books !== undefined) writeStorage(TRADE_DRAWINGS_KEY, '{}');
  }, [paper.isReplay, paper.state.positions, paper.books]);
  /** Saves `list` as the drawings on ticker `c`: each pane saves under its own ticker, so panes on one ticker share them. */
  const setDrawings = useCallback((c: string, list: Drawing[]) => setAllDrawings(all => {
    const next = { ...all };
    if (list.length > 0) next[c] = list; else delete next[c];
    return next;
  }), []);
  const toolDone = useCallback(() => setTool(null), []);

  // Stable per-pane callbacks backed by refs so memoized ChartPane / ChartView skip re-rendering on unrelated ChartTab updates.
  const paneMetaRef = useRef<{ codes: string[]; lasts: (Bar | null)[]; paper: typeof paper; setDrawings: typeof setDrawings }>({
    codes: state.panes.map(p => p.code),
    lasts: panePayloads.map(pl => (pl && pl.bars.length > 0 ? pl.bars[pl.bars.length - 1] : null)),
    paper,
    setDrawings,
  });
  paneMetaRef.current = {
    codes: state.panes.map(p => p.code),
    lasts: panePayloads.map(pl => (pl && pl.bars.length > 0 ? pl.bars[pl.bars.length - 1] : null)),
    paper,
    setDrawings,
  };
  const paneHandlers = useMemo(() => Array.from({ length: 4 }, (_, i) => ({
    onDrawingsChange: (list: Drawing[]) => paneMetaRef.current.setDrawings(paneMetaRef.current.codes[i], list),
    onPaperUpdateBrackets: (sl: number | null, tp: number | null) => {
      const m = paneMetaRef.current;
      const last = m.lasts[i];
      const pos = m.paper.state.positions.find(p => p.code === m.codes[i]);
      let snappedSl = sl;
      let snappedTp = tp;
      if (last && pos) {
        const ruleDate = dayOf(last.t);
        if (sl !== null) snappedSl = snapBracketPrice(m.codes[i], pos.side, 'sl', sl, last.c, ruleDate);
        if (tp !== null) snappedTp = snapBracketPrice(m.codes[i], pos.side, 'tp', tp, last.c, ruleDate);
      }
      void m.paper.updateBrackets({ code: m.codes[i], sl: snappedSl, tp: snappedTp, currentPrice: last?.c });
    },
    onPaperClosePosition: () => {
      const m = paneMetaRef.current;
      const last = m.lasts[i];
      if (!last) return;
      void m.paper.closePosition({ code: m.codes[i], price: last.c, barTime: last.t });
    },
    onPaperModifyOrder: (id: string, px: number) => {
      const m = paneMetaRef.current;
      const last = m.lasts[i];
      if (!last) return;
      const order = m.paper.state.orders.find(o => o.id === id);
      const snapped = order === undefined
        ? px
        : snapPendingPrice(m.codes[i], order.side, order.orderType, px, last.c, dayOf(last.t));
      void m.paper.modifyOrder({ id, price: snapped, currentPrice: last.c });
    },
    onPaperCancelOrder: (id: string) => { void paneMetaRef.current.paper.cancelOrder(id); },
    onPaperQuickPending: (side: OrderSide, orderType: PendingOrderType, qty: number, px: number) => {
      const m = paneMetaRef.current;
      const last = m.lasts[i];
      if (!last) return;
      const snapped = snapPendingPrice(m.codes[i], side, orderType, px, last.c, dayOf(last.t));
      void m.paper.placeQuickPending({
        code: m.codes[i], side, orderType, qty, price: snapped, currentPrice: last.c, barTime: last.t,
      });
    },
  })), []);

  function pickTool(t: ToolId | null) {
    setTool(t);
    if (t !== null) setDrawingsHidden(false);       // drawing while they are hidden would draw blind
  }

  // An intraday chart's short history leaves out the drawings on days before it (see `drawnOn`): the toolbar counts and
  // clears only the ones the active chart shows, and the others are kept for the timeframes that show them.
  const shownDrawings = useMemo(() => (payload ? drawings.filter(d => drawnOn(payload.bars, d)) : drawings), [payload, drawings]);
  function clearDrawings() {
    if (!window.confirm(`Remove all ${shownDrawings.length} drawings on ${code}?`)) return;
    setDrawings(code, drawings.filter(d => !shownDrawings.includes(d)));
  }
  const toggleDrawingHidden = useCallback((id: string) => {
    setDrawings(code, drawings.map(d => (d.id === id ? { ...d, hidden: !d.hidden } : d)));
  }, [code, drawings, setDrawings]);
  const toggleDrawingLocked = useCallback((id: string) => {
    setDrawings(code, drawings.map(d => (d.id === id ? { ...d, locked: !d.locked } : d)));
  }, [code, drawings, setDrawings]);
  const deleteDrawing = useCallback((id: string) => {
    setDrawings(code, drawings.filter(d => d.id !== id || d.locked));
  }, [code, drawings, setDrawings]);

  const indicatorCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of indicators) m.set(i.id, (m.get(i.id) ?? 0) + 1);
    return m;
  }, [indicators]);
  const editingInst = indicators.find(i => i.uid === editing) ?? null;
  const editingDef = editingInst ? indicatorDef(editingInst.id) : undefined;

  /** Adds the indicator and opens its settings over the picker; closing them goes back to the picker, to add another. */
  function addIndicator(id: string) {
    const uid = ind.add(id);
    if (uid !== null) setEditing(uid);
  }
  /** One-click toggle for quick-access chart indicators (Trend channel / Auto trendlines) from the Filters popover. */
  function toggleQuickIndicator(id: 'autoChannel' | 'autoTrendline') {
    const existing = indicators.find(i => i.id === id);
    if (!existing) ind.add(id);
    else if (existing.hidden) ind.toggle(existing.uid);
    else ind.remove(existing.uid);
  }
  const closePicker = useCallback(() => setPickerOpen(false), []);
  // Cancel, Escape, the close button and a backdrop click all put the saved settings back.
  const { setPreview } = ind;
  const closeSettings = useCallback(() => {
    setPreview(null);
    setEditing(null);
  }, [setPreview]);

  // A new request is opened first, in the same render as the active pane's `openSeqs` entry, so the pane loads once, for the opened chart.
  // A pending hit remembers the last load the pane started before it: the load the open triggers is a later one.
  const requestSeq = openRequest?.seq ?? null;
  useEffect(() => {
    if (!openRequest) return;
    const pendingOpen = openRequest.pending && { hit: openRequest.pending, afterLoad: lastLoad(state.active) };
    dispatch({ type: 'open', code: openRequest.code, tf: openRequest.tf, pending: pendingOpen });
    setOpenSeqs(seqs => seqs.map((s, i) => (i === state.active ? openRequest.seq : s)) as [number, number, number, number]);
    setResetSeqs(seqs => seqs.map((s, i) => (i === state.active ? s + 1 : s)) as [number, number, number, number]);
  }, [requestSeq]);

  // Only against the payload the open's own load produced: never the previous ticker's, nor the one already shown.
  useEffect(() => {
    for (let i = 0; i < state.layout; i++) {
      const waiting = state.panes[i].pending;
      const p = pendingPayload(waiting, paneRequest(state, i), loads[i].loaded);
      if (!p || !waiting) continue;
      const hit = findMatchingHit(p.hits, p.bars, waiting.hit);
      dispatch({ type: 'resolvePending', pane: i, key: hit ? hitKey(hit) : null });
    }
  }, [loads, state.panes, state.layout, state.adjusted]);

  // The active pane's pattern list and hidden-hit message; each pane draws its own view.
  // The list's rows carry the backtest record of the payload's own stock and timeframe, so a chart on its way never shows the last one's.
  const hitRecord = useCallback((h: PatternHit, c: string, t: ChartTf) => {
    const e = recordFor(summary, h, c, t);
    return e === null ? null : { text: recordLine(h, e), title: recordTitle(h, e) };
  }, [summary]);
  const { items, hidden } = useMemo(() => paneView(payload, filter, scope, selectedKey, undefined,
    h => (payload === null ? null : hitRecord(h, payload.code, payload.tf)), patternSort), [payload, filter, scope, selectedKey, hitRecord, patternSort]);
  // Nothing typed yet: the popular tickers, so a market can be browsed without knowing its codes.
  const suggesting = query.trim() === '';
  const results = useMemo(
    () => (suggesting ? suggestTickers(tickers, marketFilter) : searchTickers(tickers, query, 20, marketFilter)),
    [tickers, query, suggesting, marketFilter],
  );
  const compareBench = useMemo(
    () => compareBenchmarks(code, tickers, compare.codes),
    [code, tickers, compare.codes],
  );
  const compareMatches = useMemo(() => {
    const q = compareQuery.trim();
    if (!q) return [];
    const skip = new Set([code.toUpperCase(), ...compare.codes]);
    return searchTickers(tickers, q, 12, 'ALL').filter(t => !skip.has(t.code.toUpperCase()));
  }, [tickers, compareQuery, code, compare.codes]);
  /** The market buttons only help when the list holds more than IDX (US and crypto need the EODHD provider). */
  const multiMarket = useMemo(() => tickers.some(t => t.market !== 'IDX'), [tickers]);

  function open(c: string, preferredTf?: ChartTf) {
    dispatch({ type: 'open', code: c, tf: preferredTf, syncAll: syncOpts.symbol });
    const syncAll = syncOpts.symbol && state.layout > 1;
    setResetSeqs(seqs => seqs.map((s, i) => ((syncAll ? i < state.layout : i === state.active) ? s + 1 : s)) as [number, number, number, number]);
    setQuery('');
    setSearchIdx(0);
  }

  function stepWatchlist(delta: -1 | 1) {
    const list = watchlistRef.current;
    if (list.length === 0) return;
    const idx = list.indexOf(code);
    const next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : (idx + delta + list.length) % list.length;
    open(list[next]);
  }

  function selectTf(nextTf: ChartTf) {
    if (isIntradayTf(nextTf) && access.locked) { onUnlock(); return; }
    if (isIntradayTf(nextTf) && access.off) return;
    dispatch({ type: 'setTf', tf: nextTf, syncAll: syncOpts.timeframe });
  }

  const prefillOrder = useCallback((draft: OrderDraftRequest) => {
    draftSeqRef.current += 1;
    paper.setEnabled(true);
    setOrderDraft({ ...draft, seq: draftSeqRef.current });
    setRightPanel('trade');
  }, [paper]);

  // Global KeymapManager shortcuts (Ctrl+K command palette, Alt+I indicators, Alt+O object tree, Alt+M magnet, Alt+P paper, Alt+R replay, Alt+[/] watchlist, Alt+T/H/F/C/L/S/B tools).
  const tabElRef = useRef<HTMLDivElement>(null);
  const shortcutRef = useRef({
    pickTool,
    toggleMagnet: () => setMagnet(m => !m),
    toggleObjects: () => toggleRightPanel('objects'),
    openIndicators: () => setPickerOpen(true),
    togglePatterns: () => setPatternMode(m => nextPatternMode(m, patternOn)),
    togglePaper: handleTradeToolbarClick,
    toggleReplay: () => {
      if (!rawPayload || rawPayload.bars.length < 3) return;
      if (replay.phase === 'off') replay.enterPicking(); else replay.exitReplay();
    },
    stepWatchlist,
    showSidebarTab,
  });
  shortcutRef.current = {
    pickTool,
    toggleMagnet: () => setMagnet(m => !m),
    toggleObjects: () => toggleRightPanel('objects'),
    openIndicators: () => setPickerOpen(true),
    togglePatterns: () => setPatternMode(m => nextPatternMode(m, patternOn)),
    togglePaper: handleTradeToolbarClick,
    toggleReplay: () => {
      if (!rawPayload || rawPayload.bars.length < 3) return;
      if (replay.phase === 'off') replay.enterPicking(); else replay.exitReplay();
    },
    stepWatchlist,
    showSidebarTab,
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (tabElRef.current?.offsetParent == null) return;
      const hit = matchShortcut(e);
      if (!hit) return;
      if (hit === 'palette') {
        e.preventDefault();
        setPaletteOpen(o => !o);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      e.preventDefault();
      const s = shortcutRef.current;
      if (hit === 'indicators') s.openIndicators();
      else if (hit === 'objects') s.toggleObjects();
      else if (hit === 'magnet') s.toggleMagnet();
      else if (hit === 'patterns') s.togglePatterns();
      else if (hit === 'paper') s.togglePaper();
      else if (hit === 'replay') s.toggleReplay();
      else if (hit === 'watch:prev') s.stepWatchlist(-1);
      else if (hit === 'watch:next') s.stepWatchlist(1);
      else if (hit === 'sidebar:watchlist') s.showSidebarTab('watchlist');
      else if (hit === 'sidebar:patterns') s.showSidebarTab('patterns');
      else if (hit.startsWith('tool:')) s.pickTool(hit.slice(5) as ToolId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Build command palette entries lazily only while the palette is open.
  const paletteItems = useMemo<CommandItem[]>(() => {
    if (!paletteOpen) return [];
    const hintOf = (id: string) => SHORTCUTS.find(s => s.id === id)?.hint;
    const out: CommandItem[] = [
      { id: 'act:indicators', group: 'Actions', label: 'Add Indicator…', shortcut: hintOf('indicators'), keywords: 'study fx overlay', run: () => setPickerOpen(true) },
      { id: 'act:compare', group: 'Actions', label: 'Compare Symbol (% scale)', keywords: 'benchmark ihsg overlay relative', run: () => setCompareOpen(true) },
      { id: 'act:objects', group: 'Actions', label: 'Toggle Object Tree', shortcut: hintOf('objects'), keywords: 'layers drawings hide lock', run: () => toggleRightPanel('objects') },
      { id: 'act:orderbook', group: 'Actions', label: 'Toggle Live Order Book & Radar', keywords: 'local live feed bid offer depth tape radar bridge', run: () => toggleRightPanel('orderbook') },
      { id: 'act:replay', group: 'Actions', label: replay.phase === 'off' ? 'Start Bar Replay' : 'Exit Bar Replay', shortcut: hintOf('replay'), keywords: 'backtest practice simulate', run: () => (replay.phase === 'off' ? replay.enterPicking() : replay.exitReplay()) },
      { id: 'act:trade', group: 'Actions', label: 'Toggle Paper Trading Panel', shortcut: hintOf('paper'), keywords: 'order position wallet', run: handleTradeToolbarClick },
      { id: 'act:watch-next', group: 'Actions', label: 'Next Watchlist Symbol', shortcut: hintOf('watch:next'), keywords: 'step cycle ticker', run: () => stepWatchlist(1) },
      { id: 'act:watch-prev', group: 'Actions', label: 'Previous Watchlist Symbol', shortcut: hintOf('watch:prev'), keywords: 'step cycle ticker', run: () => stepWatchlist(-1) },
      { id: 'act:tab-watchlist', group: 'Actions', label: 'Sidebar: Watchlist', shortcut: hintOf('sidebar:watchlist'), keywords: 'symbols quotes sidebar', run: () => showSidebarTab('watchlist') },
      { id: 'act:tab-patterns', group: 'Actions', label: 'Sidebar: Patterns', shortcut: hintOf('sidebar:patterns'), keywords: 'signals setups sidebar', run: () => showSidebarTab('patterns') },
      { id: 'act:magnet', group: 'Actions', label: `${magnet ? 'Disable' : 'Enable'} Drawing Magnet`, shortcut: hintOf('magnet'), keywords: 'snap ohlc', run: () => setMagnet(m => !m) },
      { id: 'act:patterns', group: 'Actions', label: `${patternMode === 'off' ? 'Show' : 'Hide'} Pattern Drawings`, shortcut: hintOf('patterns'), keywords: 'auto detect clean declutter', run: () => setPatternMode(m => nextPatternMode(m, patternOn)) },
      { id: 'act:adjusted', group: 'Actions', label: `Switch to ${adjusted ? 'Raw' : 'Adjusted'} Prices`, keywords: 'splits dividends basis', run: () => dispatch({ type: 'toggleAdjusted' }) },
      { id: 'act:layout1', group: 'Actions', label: 'Layout: 1 Chart', keywords: 'single grid', run: () => dispatch({ type: 'setLayout', layout: 1 }) },
      { id: 'act:layout2', group: 'Actions', label: 'Layout: 2 Charts Side by Side', keywords: 'split dual grid', run: () => dispatch({ type: 'setLayout', layout: 2 }) },
      { id: 'act:layout4', group: 'Actions', label: 'Layout: 4 Charts Grid', keywords: 'quad multi grid', run: () => dispatch({ type: 'setLayout', layout: 4 }) },
    ];
    for (const ct of CHART_TYPES) {
      out.push({
        id: `type:${ct.id}`, group: 'Chart Type', label: ct.label,
        detail: chartType === ct.id ? 'Active' : undefined,
        keywords: 'style price chart',
        run: () => setChartType(ct.id),
      });
    }
    for (const t of TIMEFRAMES) {
      const locked = isIntradayTf(t.tf) && access.locked;
      const off = isIntradayTf(t.tf) && access.off;
      if (off) continue;
      out.push({
        id: `tf:${t.tf}`, group: 'Timeframes', label: `Timeframe: ${t.label}`, detail: t.title,
        keywords: `${t.tf} interval period`,
        run: () => (locked ? onUnlock() : dispatch({ type: 'setTf', tf: t.tf, syncAll: syncOpts.timeframe })),
      });
    }
    for (const t of TOOLS) {
      out.push({
        id: `tool:${t.id}`, group: 'Drawing Tools', label: t.name,
        shortcut: hintOf(`tool:${t.id}`),
        keywords: `${t.group} draw`,
        run: () => pickTool(t.id),
      });
    }
    for (const d of searchIndicators('', null)) {
      out.push({
        id: `ind:${d.id}`, group: 'Indicators', label: d.name, detail: d.category,
        keywords: `${d.short} ${d.description}`,
        run: () => { addIndicator(d.id); },
      });
    }
    for (const cmd of addonContribs.commands) {
      out.push({
        id: `addon-cmd:${cmd.addonId}:${cmd.id}`,
        group: 'Add-ons',
        label: cmd.label,
        detail: cmd.detail ?? cmd.addonId,
        shortcut: cmd.shortcut,
        keywords: `${cmd.addonId} ${cmd.id} addon extension`,
        run: () => {
          void api.invokeAddonAction(cmd.addonId, cmd.action, { ticker: code, tf }).catch(() => {});
        },
      });
    }
    for (const panel of addonContribs.panels.filter(p => p.placement === 'chart-sidebar')) {
      out.push({
        id: `addon-panel:${panel.addonId}:${panel.id}`,
        group: 'Add-ons',
        label: `Toggle Panel: ${panel.title}`,
        detail: panel.addonId,
        keywords: `${panel.addonId} panel widget sidebar`,
        run: () => setActiveAddonSidebar(prev => (prev?.addonId === panel.addonId && prev?.id === panel.id ? null : { addonId: panel.addonId, id: panel.id, title: panel.title })),
      });
    }
    for (const t of tickers) {
      out.push({
        id: `sym:${t.code}`, group: 'Symbols', label: bareCode(t.code), detail: t.name,
        keywords: `${t.code} ${MARKET_LABEL[t.market]}`,
        run: () => open(t.code),
      });
    }
    return out;
  }, [paletteOpen, magnet, patternMode, patternOn, adjusted, chartType, access.locked, access.off, replay.phase, tickers, syncOpts.symbol, syncOpts.timeframe, addonContribs, code, tf]);

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setQuery('');
      setSearchIdx(0);
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      setSearchIdx(i => (i + 1) % results.length);
      return;
    }
    if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      setSearchIdx(i => (i - 1 + results.length) % results.length);
      return;
    }
    if (e.key !== 'Enter') return;
    // The list may still be loading, or the code may not be stored yet: then open what was typed.
    const typed = query.trim().toUpperCase();
    const picked = results[searchIdx] ?? results[0];
    if (typed !== '' || picked) open(picked?.code ?? typed);
  }

  const messages: string[] = [];
  if (loadError) messages.push(loadError);
  if (watchError) messages.push(watchError);
  if (payload?.notice) messages.push(payload.notice);
  else if (payload && payload.bars.length === 0) messages.push(noBarsText(payload.code, payload.tf, payload.historyVendor));
  if (payload && payload.detectorErrors.length > 0) messages.push(`Some detectors failed: ${payload.detectorErrors.join(', ')}`);
  if (hidden) messages.push(hidden);
  // An opened intraday Scanner hit, or a backtest signal, the chart no longer has. A hit always opens in the active pane, and the
  // message stays with it. Only a backtest open marks a daily or weekly pane missed.
  if (pane.missed) messages.push(isIntradayTf(pane.tf) ? HIT_CHANGED : BACKTEST_HIT_GONE);
  if (paper.notice) messages.push(paper.notice.text);
  if (activeMarket === 'CC') {
    const problem = cryptoLiveState.problems[bareCode(code).toUpperCase()];
    if (problem !== undefined && problem !== '' && !messages.includes(problem)) messages.push(problem);
  }

  const activeLastBar = payload && payload.bars.length > 0 ? payload.bars[payload.bars.length - 1] : null;
  const activeEquity = useMemo(
    () => accountSummary(paper.state, paperCurrencyOf(code), markPrices).equity,
    [paper.state, code, markPrices],
  );
  const activePref = paper.sizePrefs[activeMarket];

  // Live Scalp/Swing signal & chart technical verification for the active pane (computed only when a consumer panel is open).
  const activeSetup = useMemo(() => {
    if (!needSetup || !payload || payload.bars.length === 0) return null;
    let tapeHakaPct: number | null = null;
    if (activeLiveTicks.length > 0) {
      let buyVal = 0;
      let sellVal = 0;
      for (const t of activeLiveTicks) {
        if (t.side === 'BUY') buyVal += t.value;
        else if (t.side === 'SELL') sellVal += t.value;
      }
      if (buyVal + sellVal > 0) tapeHakaPct = (buyVal / (buyVal + sellVal)) * 100;
    }
    let foreign5d: number | null = activeLiveAlert?.cw?.foreign5d ?? null;
    if (foreign5d === null && payload.flow.state === 'ok' && payload.flow.points.length > 0) {
      const recent = payload.flow.points.slice(-5);
      let net = 0;
      for (const r of recent) net += r.net;
      if (Number.isFinite(net) && net !== 0) foreign5d = net;
    }
    const alertTech = activeLiveAlert?.cw?.tech;
    const htfTrend = isIntradayTf(payload.tf) && alertTech
      ? { dir: alertTech.dir, zone: alertTech.zone, maStack: alertTech.maStack }
      : null;

    return analyzeSignalSetup({
      code: payload.code,
      bars: payload.bars,
      sentiment: activeLiveAlert?.sentiment ?? 'bullish',
      hits: payload.hits,
      topPattern: activeLiveAlert?.cw?.pattern ?? null,
      foreign5d,
      orderbook: activeLiveBook
        ? {
            vwap: activeLiveBook.vwap,
            ara: activeLiveBook.ara,
            arb: activeLiveBook.arb,
            top3BidShare: activeLiveBook.summary?.top3BidShare ?? top3BidShare(activeLiveBook) ?? undefined,
            netVal60s: activeLiveBook.summary?.netVal60s,
            buyVal60s: activeLiveBook.summary?.buyVal60s,
            sellVal60s: activeLiveBook.summary?.sellVal60s,
            prints60s: activeLiveBook.summary?.prints60s,
            whaleBidPrices: activeLiveBook.summary?.whaleBidPrices,
            events: activeLiveBook.events,
          }
        : null,
      tapeHakaPct,
      htfTrend,
    });
  }, [needSetup, payload, activeLiveBook, activeLiveTicks, activeLiveAlert]);

  const activeModeEval = activeSetup ? (tradeMode === 'scalp' ? activeSetup.scalp : activeSetup.swing) : null;
  const activePlan = activeModeEval?.plan ?? null;

  const quickTradePlan = useCallback((plan: TradePlan) => {
    if (!activeLastBar) return;
    paper.setEnabled(true);
    const riskPerUnit = Math.abs(plan.entry - plan.sl);
    let qty = 0;
    if (riskPerUnit > 0 && activeEquity > 0) {
      const riskMoney = (activeEquity * plan.riskPctDefault) / 100;
      const rawUnits = riskMoney / riskPerUnit;
      if (activeMarket === 'IDX') {
        const lots = Math.floor(rawUnits / IDX_LOT_SIZE);
        if (lots >= 1) qty = lots * IDX_LOT_SIZE;
      } else {
        qty = roundQtyForMarket(rawUnits, activeMarket);
      }
    }
    if (qty <= 0) {
      const fallback = resolveOrderSize(code, Number(activePref.amount.replace(/,/g, '')), activePref.unit, activeLastBar.c);
      if (fallback.ok) qty = fallback.qty;
    }
    if (qty <= 0) return;
    const posSide = plan.side === 'buy' ? 'long' : 'short';
    const ruleDate = dayOf(activeLastBar.t);
    void paper.placeOrder({
      code,
      side: plan.side,
      orderType: 'market',
      qty,
      price: activeLastBar.c,
      currentPrice: activeLastBar.c,
      barTime: activeLastBar.t,
      sl: snapBracketPrice(code, posSide, 'sl', plan.sl, activeLastBar.c, ruleDate),
      tp: snapBracketPrice(code, posSide, 'tp', plan.tp1, activeLastBar.c, ruleDate),
    });
  }, [activeLastBar, activeEquity, activeMarket, activePref.amount, activePref.unit, code, paper]);

  const activePosition = posByCode.get(code) ?? null;
  const activeQuickOrder = useMemo(() => {
    if (!showChartWidget || !(paper.enabled || paper.isReplay)) return undefined;
    return (
      <QuickOrderCard
        code={code}
        price={activeLastBar?.c ?? null}
        barTime={activeLastBar?.t ?? null}
        equity={activeEquity}
        isReplay={paper.isReplay}
        amount={activePref.amount}
        unit={activePref.unit}
        tradeMode={tradeMode}
        onTradeModeChange={setTradeMode}
        autoBracket={autoBracket}
        onAutoBracketChange={setAutoBracket}
        setupEval={activeModeEval}
        position={activePosition}
        onClosePosition={activeLastBar ? () => {
          void paper.closePosition({ code, price: activeLastBar.c, barTime: activeLastBar.t });
        } : undefined}
        onAmountChange={amt => paper.setSizePref(activeMarket, { amount: amt })}
        onUnitChange={u => paper.setSizePref(activeMarket, { unit: u })}
        onMarketOrder={(side, qty, brackets) => {
          if (!activeLastBar) return;
          void paper.placeOrder({
            code,
            side,
            orderType: 'market',
            qty,
            price: activeLastBar.c,
            currentPrice: activeLastBar.c,
            barTime: activeLastBar.t,
            sl: brackets?.sl ?? null,
            tp: brackets?.tp ?? null,
          });
        }}
      />
    );
  }, [
    showChartWidget, paper.enabled, paper.isReplay, paper.setSizePref, paper.placeOrder, paper.closePosition,
    code, activeLastBar, activeEquity, activeMarket, activePref.amount, activePref.unit,
    tradeMode, autoBracket, activeModeEval, activePosition,
  ]);
  const autoChannelOn = indicators.some(i => i.id === 'autoChannel' && !i.hidden);
  const autoTrendlineOn = indicators.some(i => i.id === 'autoTrendline' && !i.hidden);
  // Count active non-default filter toggles to show a clean badge on the Filters button.
  const activeFilterCount = useMemo(() => {
    let n = 0;
    for (const k of KINDS) if (!filter.kinds[k.kind]) n += 1;
    if (scope !== 'recent') n += 1;
    if (filter.minScore > 0) n += 1;
    if (filter.reversalConfirmed) n += 1;
    if (volumeSignals) n += 1;
    if (autoChannelOn) n += 1;
    if (autoTrendlineOn) n += 1;
    if (!adjusted) n += 1;
    return n;
  }, [filter, scope, volumeSignals, autoChannelOn, autoTrendlineOn, adjusted]);

  const extraSyncCount = (syncOpts.range ? 1 : 0) + (syncOpts.symbol ? 1 : 0) + (syncOpts.timeframe ? 1 : 0);
  const currentLayout = LAYOUT_BUTTONS.find(b => b.layout === state.layout) ?? LAYOUT_BUTTONS[0];
  const syncSummary = SYNC_LABELS.filter(([key]) => syncOpts[key]).map(([, label]) => label.toLowerCase()).join(', ') || 'nothing';

  return (
    <div className="chart-tab" ref={tabElRef}>
      <div className="toolbar chart-toolbar">
        <div className="search">
          <SearchIcon />
          <input data-testid="ticker-search" type="search" placeholder={replay.phase !== 'off' && replay.hideSymbol ? '••••' : code} aria-label="Search ticker" value={query} spellCheck={false}
            onChange={e => { setQuery(e.target.value); setSearchIdx(0); }} onKeyDown={onSearchKey} onFocus={() => { setSearching(true); setSearchIdx(0); }} onBlur={() => setSearching(false)} />
          <button
            type="button"
            className="search-kbd-btn"
            data-testid="open-palette"
            title={`Command palette (${CMD_HINT})`}
            aria-label="Command palette"
            onMouseDown={e => e.preventDefault()}
            onClick={() => setPaletteOpen(true)}
          >
            <kbd>{CMD_HINT}</kbd>
          </button>
          {searching && (results.length > 0 || multiMarket) && (
            <ul className="search-results">
              {multiMarket && (
                <li className="search-filter">
                  <div className="seg" role="group" aria-label="Market">
                    {MARKET_FILTERS.map(f => (
                      // mousedown would blur the input and close the list
                      <button key={f.id} type="button" aria-pressed={marketFilter === f.id} onMouseDown={e => e.preventDefault()}
                        onClick={() => { setMarketFilter(f.id); setSearchIdx(0); }}>{f.label}</button>
                    ))}
                  </div>
                </li>
              )}
              {suggesting && results.length > 0 && <li className="search-heading">Popular</li>}
              {results.length === 0 && <li className="search-empty">{suggesting ? 'Type a code or a name' : 'No matches'}</li>}
              {results.map((t, idx) => (
                <li key={t.code}>
                  {/* mousedown would blur the input and close the list before the click lands */}
                  <button type="button" className={idx === searchIdx ? 'is-active' : undefined} onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => setSearchIdx(idx)} onClick={() => open(t.code)}>
                    <span className="result-code">{bareCode(t.code)}</span><span className="result-name">{t.name}</span>
                    <span className="result-exchange">{MARKET_LABEL[t.market]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <span className="divider" />
        <div className="seg" role="group" aria-label="Timeframe">
          {TIMEFRAMES.map(t => {
            // Without Pro the button shows the lock and opens Settings; with Pro but a provider without intraday bars it is off.
            // A pane left on an intraday timeframe that can no longer load still shows its button pressed.
            const locked = isIntradayTf(t.tf) && access.locked;
            const off = isIntradayTf(t.tf) && access.off;
            return (
              <button key={t.tf} type="button" title={locked ? INTRADAY_LOCKED_TITLE : off ? (activeMarket === 'CC' ? NEEDS_CRYPTO_LIVE : INTRADAY_PROVIDER_TITLE) : t.title}
                aria-pressed={tf === t.tf} disabled={off} onClick={() => (locked ? onUnlock() : dispatch({ type: 'setTf', tf: t.tf, syncAll: syncOpts.timeframe }))}>
                {t.label}{locked && <LockIcon size={12} />}
              </button>
            );
          })}
        </div>
        <select
          className="chart-type-select"
          data-testid="chart-type"
          aria-label="Chart type"
          title="Chart type (Candles, Hollow, Heikin Ashi, Line, Area, Baseline)"
          value={chartType}
          onChange={e => { if (isChartType(e.target.value)) setChartType(e.target.value); }}
        >
          {CHART_TYPES.map(ct => (
            <option key={ct.id} value={ct.id}>{ct.short}</option>
          ))}
        </select>
        <span className="divider" />
        {/* One button for the layout and, with more than one chart, what the panes share: the layout is set once a session. */}
        <div className="sync-wrap" onMouseDown={e => e.stopPropagation()}>
          <button
            type="button"
            className="tool-btn layout-tool-btn"
            data-testid="open-layout"
            aria-expanded={syncOpen}
            aria-label="Layout"
            title={state.layout > 1 ? `${currentLayout.title}, synced: ${syncSummary}` : 'Layout: 1, 2 or 4 charts'}
            onClick={() => { setSyncOpen(o => !o); setFiltersOpen(false); setCompareOpen(false); }}
          >
            <currentLayout.Icon />
            {state.layout > 1 && extraSyncCount > 0 && <LinkIcon size={12} />}
            <ChevronDownIcon size={12} />
          </button>
          {syncOpen && (
            <div className="filters-popover sync-popover" data-testid="layout-popover" onClick={e => e.stopPropagation()}>
              <div className="fp-label">Layout</div>
              <div className="seg layout-seg" role="group" aria-label="Layout">
                {LAYOUT_BUTTONS.map(({ layout, title, Icon }) => (
                  <button key={layout} type="button" title={title} aria-label={title} aria-pressed={state.layout === layout}
                    onClick={() => dispatch({ type: 'setLayout', layout })}><Icon /></button>
                ))}
              </div>
              {state.layout > 1 && (<>
                <div className="fp-label">Sync across panes</div>
                {SYNC_LABELS.map(([key, label]) => (
                  <label key={key} className="sync-row">
                    <input
                      type="checkbox"
                      checked={syncOpts[key]}
                      onChange={() => setSyncOpts(s => ({ ...s, [key]: !s[key] }))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </>)}
            </div>
          )}
        </div>
        <span className="divider" />
        <button type="button" className="tool-btn" data-testid="open-indicators" onClick={() => setPickerOpen(true)}>
          <FxIcon size={17} />Indicators{indicators.length > 0 && <span className="count">{indicators.length}</span>}
        </button>
        <div className="compare-wrap" onMouseDown={e => e.stopPropagation()}>
          <button
            type="button"
            className="tool-btn"
            data-testid="open-compare"
            aria-expanded={compareOpen}
            aria-label="Compare"
            title="Compare symbol (% scale overlay)"
            onClick={() => { setCompareOpen(o => !o); setFiltersOpen(false); setSyncOpen(false); }}
          >
            <CompareIcon size={15} /><span>Compare</span>{compare.codes.length > 0 && <span className="count">{compare.codes.length}</span>}
          </button>
          {compareOpen && (
            <div className="filters-popover compare-popover" data-testid="compare-popover" onClick={e => e.stopPropagation()}>
              <div className="fp-section">
                <div className="compare-head">
                  <span className="fp-label">Compare symbol (% scale)</span>
                  {compare.codes.length > 0 && (
                    <button type="button" className="link-btn" onClick={compare.clear}>Clear all</button>
                  )}
                </div>
                <div className="compare-search">
                  <SearchIcon size={14} />
                  <input
                    type="search"
                    placeholder={compare.codes.length >= MAX_COMPARE ? `Max ${MAX_COMPARE} symbols` : 'Add ticker (e.g. IHSG, BBRI)'}
                    aria-label="Compare ticker search"
                    disabled={compare.codes.length >= MAX_COMPARE}
                    value={compareQuery}
                    spellCheck={false}
                    onChange={e => setCompareQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        const target = compareMatches[0]?.code ?? compareQuery.trim().toUpperCase();
                        if (target && target !== code.toUpperCase()) {
                          compare.add(target);
                          setCompareQuery('');
                        }
                      }
                    }}
                  />
                </div>
              </div>
              {compareMatches.length > 0 && (
                <ul className="compare-list">
                  {compareMatches.map(t => (
                    <li key={t.code}>
                      <button type="button" onClick={() => { compare.add(t.code); setCompareQuery(''); }}>
                        <span className="result-code">{bareCode(t.code)}</span>
                        <span className="result-name">{t.name}</span>
                        <span className="result-exchange">{MARKET_LABEL[t.market]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {compare.series.length > 0 && (
                <div className="fp-section">
                  <div className="fp-label">Active</div>
                  <div className="compare-active">
                    {compare.series.map(c => (
                      <span key={c.code} className="compare-chip">
                        <span className="compare-swatch" style={{ background: c.color }} />
                        <span>{bareCode(c.code)}</span>
                        <button type="button" aria-label={`Remove ${bareCode(c.code)}`} onClick={() => compare.remove(c.code)}>
                          <CloseIcon size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {compareBench.length > 0 && compare.codes.length < MAX_COMPARE && (
                <div className="fp-section">
                  <div className="fp-label">Quick add</div>
                  <div className="chips">
                    {compareBench.map(t => (
                      <button key={t.code} type="button" className="chip" onClick={() => compare.add(t.code)}>
                        {bareCode(t.code)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="tool-btn replay-tool-btn"
          data-testid="toggle-replay"
          aria-pressed={replay.phase !== 'off'}
          disabled={!rawPayload || rawPayload.bars.length < 3}
          title="Bar Replay: practice trading bar-by-bar on historical candles"
          onClick={() => (replay.phase === 'off' ? replay.enterPicking() : replay.exitReplay())}
        >
          <ReplayIcon size={15} />Replay
        </button>
        <span className="divider" />
        {/* Auto-detect: a switch for the pattern drawings (Alt+A), with the count the filters leave, and the filters behind
            its chevron. The detection always runs; the switch only says whether the chart draws it. */}
        <div className="filters-wrap auto-detect" onMouseDown={e => e.stopPropagation()}>
          <button
            type="button"
            className="tool-btn auto-detect-switch"
            data-testid="auto-detect"
            role="switch"
            aria-checked={patternMode !== 'off'}
            title={autoDetectTitle(patternMode, items.length)}
            onClick={() => setPatternMode(m => nextPatternMode(m, patternOn))}
          >
            <BoltIcon size={13} />
            <span>Auto-detect</span>
            <span className="count" data-testid="auto-detect-count">{items.length}</span>
            <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          </button>
          <button
            type="button"
            className="tool-btn auto-detect-more"
            data-testid="open-filters"
            aria-expanded={filtersOpen}
            aria-label="Auto-detect settings"
            title={activeFilterCount > 0 ? `Auto-detect settings: ${activeFilterCount} changed from the default` : 'Auto-detect settings: pattern kinds, range, score and overlays'}
            onClick={() => { setFiltersOpen(o => !o); setCompareOpen(false); setSyncOpen(false); }}
          >
            <ChevronDownIcon size={12} />
            {activeFilterCount > 0 && <span className="changed-dot" aria-hidden="true" />}
          </button>
          {filtersOpen && (
            <div className="filters-popover" data-testid="filters-popover" onClick={e => e.stopPropagation()}>
              <div className="fp-row">
                <span className="fp-label">Draw</span>
                <div className="seg" role="group" aria-label="Draw detected patterns">
                  {PATTERN_MODES.map(([m, label]) => (
                    <button key={m} type="button" aria-pressed={patternMode === m} onClick={() => setPatternMode(m)}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="fp-section">
                <div className="fp-label">Pattern kinds</div>
                <div className="chips" role="group" aria-label="Pattern kinds">
                  {KINDS.map(k => (
                    <button key={k.kind} type="button" className={`chip kind-${k.kind}`} aria-pressed={filter.kinds[k.kind]}
                      onClick={() => dispatch({ type: 'toggleKind', kind: k.kind })}>{k.label}</button>
                  ))}
                  <button type="button" className="chip" aria-pressed={filter.reversalConfirmed} title="Reversal + confirmation: only reversal patterns that carry a confirmation"
                    onClick={() => dispatch({ type: 'toggleReversal' })}>Reversal + conf.</button>
                </div>
              </div>
              <div className="fp-row">
                <span className="fp-label">Pattern range</span>
                <div className="seg" role="group" aria-label="Pattern range">
                  <button type="button" aria-pressed={scope === 'recent'} title={`Patterns that ended in the last ${RECENT_BARS} bars`}
                    onClick={() => setScope('recent')}>Recent</button>
                  <button type="button" aria-pressed={scope === 'all'} title="Every pattern in the history" onClick={() => setScope('all')}>All</button>
                </div>
              </div>
              <div className="fp-row">
                <span className="fp-label">Min score</span>
                <label className="score" title="Minimum pattern score">
                  <input type="range" min={0} max={1} step={0.05} value={filter.minScore} aria-label="Min score"
                    onChange={e => dispatch({ type: 'setMinScore', value: Number(e.target.value) })} />
                  <span className="score-value">{filter.minScore.toFixed(2)}</span>
                </label>
              </div>
              <div className="fp-section">
                <div className="fp-label">Also detect</div>
                <div className="chips">
                  <button type="button" className="chip" data-testid="toggle-volume-signals" aria-pressed={volumeSignals}
                    title={`Unusual volume: ${VOLUME_SIGNAL_DEFAULTS.mult}× the ${VOLUME_SIGNAL_DEFAULTS.length}-day average with a small body (absorption, orange) or a close in the top third (blue)`}
                    onClick={() => setVolumeSignals(v => !v)}>Unusual vol</button>
                  <button type="button" className="chip" data-testid="toggle-auto-channel" aria-pressed={autoChannelOn}
                    title="Auto Trend Channel: recent linear regression channel showing uptrend, downtrend, or sideways direction"
                    onClick={() => toggleQuickIndicator('autoChannel')}>Trend channel</button>
                  <button type="button" className="chip" data-testid="toggle-auto-trendline" aria-pressed={autoTrendlineOn}
                    title="Auto Trendlines: connects the cleanest recent swing highs and lows into active support/resistance lines"
                    onClick={() => toggleQuickIndicator('autoTrendline')}>Auto trendlines</button>
                </div>
              </div>
              <div className="fp-row">
                <span className="fp-label">Prices</span>
                <button type="button" className="chip" aria-pressed={adjusted} title="Prices adjusted for splits and dividends"
                  onClick={() => dispatch({ type: 'toggleAdjusted' })}>Adjusted</button>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          className={`trade-tool-btn${paper.enabled || rightPanel === 'trade' ? ' is-on' : ''}`}
          data-testid="toggle-paper-trading"
          aria-pressed={rightPanel === 'trade'}
          title="Open Paper Trading Order Panel"
          onClick={handleTradeToolbarClick}
        >
          <TradeIcon size={14} />
          <span>Trade</span>
          {/* Paper is the only kind of trading here, so only the replay wallet needs naming. */}
          {paper.isReplay && <span className="trade-pill-badge is-replay">Replay</span>}
          {paper.activeCount > 0 && <span className="trade-count-badge" data-testid="paper-active-count">{paper.activeCount}</span>}
        </button>
      </div>
      {messages.length > 0 && (
        <div className="messages" role="status">{messages.map((m, i) => <div key={i}>{m}</div>)}</div>
      )}
      <div className="chart-body">
        <DrawingToolbar tool={tool} onTool={pickTool} magnet={magnet} onMagnet={() => setMagnet(m => !m)}
          hidden={drawingsHidden} onHidden={() => setDrawingsHidden(h => !h)} count={shownDrawings.length} onClear={clearDrawings} />
        <div className={`chart-grid layout-${state.layout}`}>
          {state.panes.slice(0, state.layout).map((p, i) => {
            const isReplayPane = replay.phase !== 'off' && replay.pane === i;
            const panePayload = panePayloads[i];
            const panePos = posByCode.get(p.code) ?? null;
            const paneOrders = ordersByCode.get(p.code) ?? NO_ORDERS;
            const paneMarket = marketOf(p.code);
            const panePref = paper.sizePrefs[paneMarket];
            const handlers = paneHandlers[i];
            const req = paneRequest(state, i);
            const paneTrades = tradesByCode.get(p.code.toUpperCase()) ?? NO_TRADES;
            return (
              <ChartPane key={i} pane={i} code={p.code} expectedKey={chartKey(req)} resetSeq={resetSeqs[i]} error={paneError(req, loads[i])} loading={loadingText(req, loads[i])}
                active={i === state.active} outlined={state.layout > 1 && i === state.active} compact={state.layout === 4}
                payload={panePayload} filter={filter} scope={scope} selectedKey={p.selectedKey} indicators={ind.shown}
                patternMode={patternMode} rowHover={i === state.active ? rowHover : null} onSelectHit={selectHit} recordFor={hitRecord}
                onToggleIndicator={ind.toggle} onRemoveIndicator={ind.remove} onMoveIndicator={ind.move}
                onEditIndicator={setEditing} drawings={allDrawings[p.code] ?? NO_DRAWINGS} onDrawingsChange={handlers.onDrawingsChange}
                tool={i === state.active ? tool : null} onToolDone={toolDone} magnet={magnet} drawingsHidden={drawingsHidden}
                volumeSignals={volumeSignals} sync={bus} syncCrosshair={syncOpts.crosshair} rangeSync={rangeBus} syncRange={syncOpts.range}
                chartType={chartType} layerOrder={layerOrder} onActivate={activatePane}
                comparisons={i === state.active ? compare.series : NO_COMPARE}
                onRemoveCompare={compare.remove}
                paperEnabled={paper.enabled || paper.isReplay}
                paperPosition={panePos}
                paperOrders={paneOrders}
                paperAmount={panePref.amount}
                paperUnit={panePref.unit}
                quickOrder={i === state.active ? activeQuickOrder : undefined}
                replayPicking={isReplayPane && replay.phase === 'picking'}
                onPickReplayBar={replay.pickBar}
                onPaperUpdateBrackets={handlers.onPaperUpdateBrackets}
                onPaperClosePosition={handlers.onPaperClosePosition}
                onPaperModifyOrder={handlers.onPaperModifyOrder}
                onPaperCancelOrder={handlers.onPaperCancelOrder}
                onPaperQuickPending={handlers.onPaperQuickPending}
                paperTrades={paneTrades}
                showTradeMarkers={showTradeMarkers}
                hideSymbol={replay.phase !== 'off' && replay.pane === i && replay.hideSymbol}
                focusTrade={i === state.active ? focusTrade?.trade ?? null : null}
                focusTradeSeq={i === state.active ? focusTrade?.seq ?? 0 : 0}
              />
            );
          })}
        </div>
        {rightPanel === 'patterns' && (
          <Sidebar code={code} tickers={tickers} items={items} selectedKey={selectedKey} onOpen={open}
            onSelect={selectHit} onError={setWatchError} onHover={setRowHover} patternMode={patternMode} onPatternMode={setPatternMode}
            sort={patternSort} onSort={setPatternSort} quotesVersion={version} onWatchlistChange={handleWatchlistChange}
            activeTab={sidebarTab} onActiveTab={setSidebarTab} />
        )}
        {rightPanel === 'trade' && (
          <OrderPanel
            code={code}
            currentPrice={activeLastBar?.c ?? null}
            barTime={activeLastBar?.t ?? null}
            state={paper.state}
            markPrices={markPrices}
            books={paper.books}
            archivedCounts={paper.archivedCounts}
            isReplay={paper.isReplay}
            hideSymbol={replay.phase !== 'off' && replay.hideSymbol}
            adjusted={payload?.adjusted ?? adjusted}
            showChartWidget={showChartWidget}
            showTradeMarkers={showTradeMarkers}
            onShowTradeMarkersChange={setShowTradeMarkers}
            tradeMode={tradeMode}
            setupPlan={activePlan}
            draft={orderDraft}
            onShowChartWidgetChange={setShowChartWidget}
            onPlaceOrder={paper.placeOrder}
            onOpenTicker={open}
            onClosePosition={(c, px) => {
              const barT = (c === code ? activeLastBar?.t : undefined)
                ?? paper.state.positions.find(pos => pos.code === c)?.lastEvalBarTime
                ?? 20260101;
              void paper.closePosition({ code: c, price: px, barTime: barT });
            }}
            onUpdateBracket={(c, which, val) => {
              const pos = paper.state.positions.find(x => x.code === c);
              if (!pos) return;
              const barT = (c === code ? activeLastBar?.t : undefined)
                ?? pos.lastEvalBarTime;
              const ref = markPrices.get(c) ?? pos.avgEntry;
              const snapped = val === null ? null : snapBracketPrice(c, pos.side, which, val, ref, dayOf(barT));
              void paper.updateBrackets({
                code: c,
                sl: which === 'sl' ? snapped : pos.sl,
                tp: which === 'tp' ? snapped : pos.tp,
                currentPrice: markPrices.get(c),
              });
            }}
            onCancelOrder={id => { void paper.cancelOrder(id); }}
            onResetAccount={req => { void paper.resetAccount(req); }}
            onUpdateTradeJournal={paper.updateTradeJournal}
            onFocusTrade={focusTradeOnChart}
            onUpdateBookSettings={patch => paper.updateBookSettings(patch)}
            onClosePanel={() => setRightPanel(null)}
          />
        )}
        {rightPanel === 'brokers' && <BrokersPanel code={code} onFlow={onFlow} source={status?.extraSource} />}
        {rightPanel === 'orderbook' && (
          <OrderbookPanel
            code={code}
            tf={tf}
            tradeMode={tradeMode}
            onTradeModeChange={setTradeMode}
            setup={activeSetup}
            latestAlert={activeLiveAlert}
            canIntraday={!access.locked && !access.off}
            onOpenTicker={open}
            onSelectTf={selectTf}
            onPrefillOrder={prefillOrder}
            onQuickTrade={quickTradePlan}
            onOpenSettings={onUnlock}
            addonServes={status?.addonServes ?? false}
            cryptoLive={status?.cryptoLive ?? false}
          />
        )}
        {rightPanel === 'objects' && (
          <ObjectTreePanel
            code={code}
            chartType={chartType}
            onChartType={setChartType}
            adjusted={adjusted}
            onToggleAdjusted={() => dispatch({ type: 'toggleAdjusted' })}
            comparisons={compare.series}
            onRemoveCompare={compare.remove}
            onClearCompare={compare.clear}
            indicators={indicators}
            onAddIndicator={() => setPickerOpen(true)}
            onToggleIndicator={ind.toggle}
            onEditIndicator={setEditing}
            onRemoveIndicator={ind.remove}
            drawings={shownDrawings}
            drawingsHidden={drawingsHidden}
            onToggleAllDrawings={() => setDrawingsHidden(h => !h)}
            onClearDrawings={clearDrawings}
            onToggleDrawingHidden={toggleDrawingHidden}
            onToggleDrawingLocked={toggleDrawingLocked}
            onDeleteDrawing={deleteDrawing}
            patternMode={patternMode}
            onPatternMode={setPatternMode}
            filter={filter}
            onToggleKind={kind => dispatch({ type: 'toggleKind', kind })}
            layerOrder={layerOrder}
            onMoveLayer={handleMoveLayer}
          />
        )}
        {/* Slim right-edge icon rail (TradingView/Vela style): switch panels or collapse for a full-width chart. */}
        <nav className="right-rail" aria-label="Side panels">
          <button
            type="button"
            className="rail-btn"
            aria-pressed={rightPanel === 'patterns'}
            title="Watchlist & Patterns"
            aria-label="Watchlist and Patterns"
            onClick={() => toggleRightPanel('patterns')}
          >
            <ListIcon size={17} />
          </button>
          <button
            type="button"
            className="rail-btn"
            data-testid="rail-objects"
            aria-pressed={rightPanel === 'objects'}
            title="Object Tree (Alt+O)"
            aria-label="Object Tree"
            onClick={() => toggleRightPanel('objects')}
          >
            <LayersIcon size={17} />
            {shownDrawings.length > 0 && <span className="rail-badge">{shownDrawings.length}</span>}
          </button>
          <button
            type="button"
            className="rail-btn"
            data-testid="rail-trade"
            aria-pressed={rightPanel === 'trade'}
            title="Paper Trading Order Panel"
            aria-label="Paper Trading Order Panel"
            onClick={() => toggleRightPanel('trade')}
          >
            <TradeIcon size={17} />
            {paper.activeCount > 0 && <span className="rail-badge">{paper.activeCount}</span>}
          </button>
          <button
            type="button"
            className="rail-btn"
            data-testid="brokers-toggle"
            aria-pressed={rightPanel === 'brokers'}
            title="Broker summary"
            aria-label="Broker summary"
            onClick={() => toggleRightPanel('brokers')}
          >
            <BuildingIcon size={17} />
          </button>
          <button
            type="button"
            className="rail-btn"
            data-testid="rail-orderbook"
            aria-pressed={rightPanel === 'orderbook'}
            title="Live Scalp Panel (Order Book, Tape & Radar)"
            aria-label="Live Scalp Panel"
            onClick={() => toggleRightPanel('orderbook')}
          >
            <OrderbookIcon size={17} />
            {liveBookCodes.length > 0 && <span className="rail-badge">{liveBookCodes.length}</span>}
          </button>
          {addonContribs.panels.filter(p => p.placement === 'chart-sidebar').map(p => {
            const isOpen = activeAddonSidebar?.addonId === p.addonId && activeAddonSidebar?.id === p.id;
            return (
              <button
                key={`${p.addonId}:${p.id}`}
                type="button"
                className="rail-btn"
                data-testid={`rail-addon-${p.addonId}-${p.id}`}
                aria-pressed={isOpen}
                title={`${p.title} (${p.addonId})`}
                aria-label={p.title}
                onClick={() => setActiveAddonSidebar(prev => (prev?.addonId === p.addonId && prev?.id === p.id ? null : { addonId: p.addonId, id: p.id, title: p.title }))}
              >
                <span style={{ fontSize: 11, fontWeight: 700 }}>{p.title.slice(0, 2).toUpperCase()}</span>
              </button>
            );
          })}
        </nav>
        {activeAddonSidebar !== null && (
          <aside className="addon-sidebar-panel" style={{ width: 320, borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column', background: 'var(--panel)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', borderBottom: '1px solid var(--border)' }}>
              <strong style={{ fontSize: 12 }}>{activeAddonSidebar.title}</strong>
              <button type="button" className="icon-btn" aria-label="Close panel" onClick={() => setActiveAddonSidebar(null)}>×</button>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <AddonPanelHost
                addonId={activeAddonSidebar.addonId}
                panelId={activeAddonSidebar.id}
                activeTicker={code}
                onOpenTicker={(c, t) => open(c, t)}
              />
            </div>
          </aside>
        )}
      </div>
      {replay.phase !== 'off' && (
        <ReplayBar
          phase={replay.phase}
          cutIdx={replay.cutIdx}
          totalBars={replay.totalBars}
          currentBarTime={activeLastBar?.t ?? null}
          playing={replay.playing}
          speed={replay.speed}
          hidePatterns={replay.hidePatterns}
          hideSymbol={replay.hideSymbol}
          canRewind={replay.canRewind}
          sessionId={replay.sessionId}
          sessionName={replay.sessionName}
          savedSessions={replay.savedSessions}
          code={code}
          account={paper.state.accounts[paperCurrencyOf(code)]}
          onRepick={replay.enterPicking}
          onTogglePlay={replay.togglePlay}
          onStep={replay.stepForward}
          onRewind={replay.stepBack}
          onJumpDate={replay.jumpToDate}
          onSpeed={replay.setSpeed}
          onHidePatterns={replay.setHidePatterns}
          onHideSymbol={replay.setHideSymbol}
          onSetSessionName={replay.setSessionName}
          onRefreshSessions={() => { void replay.refreshSessions(); }}
          onResumeSession={id => { void replay.resumeSession(id); }}
          onDeleteSession={id => { void replay.deleteSession(id); }}
          onUpdateReplaySettings={paper.updateReplaySettings}
          onExit={replay.exitReplay}
        />
      )}
      {replay.summary && (
        <ReplaySummaryModal
          summary={replay.summary}
          onUpdateTradeJournal={replay.updateSummaryTradeJournal}
          onClose={replay.dismissSummary}
        />
      )}
      {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
      {pickerOpen && <IndicatorsDialog counts={indicatorCounts} onAdd={addIndicator} onClose={closePicker} />}
      {editingInst && editingDef && (
        <IndicatorSettings key={editingInst.uid} def={editingDef} params={editingInst.params} styles={editingInst.styles}
          defaultStyles={distinctStyles(editingDef, defaultParams(editingDef), indicators.filter(i => i.uid !== editingInst.uid))}
          onClose={closeSettings}
          onPreview={(params: ParamValues, styles: LineStyles) => ind.setPreview({ uid: editingInst.uid, params, styles })}
          onSave={(params: ParamValues, styles: LineStyles) => {
            // In the same handler as the preview's end, so the saved values replace the previewed ones with no flash back.
            ind.update(editingInst.uid, i => ({ ...i, params, styles }));
            ind.setPreview(null);
            setEditing(null);
          }} />
      )}
    </div>
  );
});
