import type { CryptoVenue } from './crypto-live';
import type { ActiveAddonContributions, AddonCapabilityKind, AddonId, AddonIndicatorOutputData, AddonSummary, BuildFlavor, CapabilityBindings } from './addon-sdk';
import type { CatalogV2, CommunityCatalogV3 } from './addon-registry-v2';
import type { AccountView, PaymentOrderView } from './entitlements';
import type { ExtraSource, InvezgoAttempt, InvezgoSettings, InvezgoView } from './invezgo';
import type { PriceAlert, PriceAlertRequest } from './alerts';
import type { BookReading, ChartBook } from './book-pressure';
import type { ChartOrderflow, OrderflowAttempt, OrderflowPart, OrderflowSettings, OrderflowSource, OrderflowView } from './orderflow';
import type { ArtharaAttempt, ArtharaSettings, ArtharaView, BrokerSummaryPayload, BrokerSummaryRequest } from './arthara';
import type { BacktestFilter, BacktestGroup, BacktestOccurrences, BacktestStats, BacktestSummary } from './backtest';
import type { BrokerRotationOverview, RotationBrokerPayload, RotationStockPayload } from './broker-rotation';
import type { Bar, PatternHit, Timeframe } from './types';
import type { IntradaySource, IntradayTf, ScanIntradayTf, StoredTf, StoreSource } from './intraday';
import type { EngineConfig } from '../engine/index';
import type { ChartFlow, FlowView } from './foreign-flow';
import type { FundamentalsSource, FundamentalsView } from './fundamentals';
import type { AddonView } from './arthara-addon';
import type { LicenseLink, LicenseResult, LicenseStatus, LicenseView } from './license';
import type { LiveInfo } from './live';
import type { LiveBridgeSnapshot, LiveBridgeUpdate, LiveBridgeView } from './live-feed';
import type { WatchQuote } from './watch-quote';
import type { Market } from './markets';
import type { ProviderId } from './providers';
import type { Screen, ScreenerPayload } from './screener';
import type { SectorLevel, SectorMinValue, SectorPayload } from './sectors';
import type { StrategyRequest, StrategyResult, StrategyTrades } from './strategy';
import type {
  ClosePositionRequest, EvaluateBarsRequest, ModifyOrderRequest, PaperCurrency, PaperFillEvent, PaperState, PlaceOrderRequest,
  ResetAccountRequest, UpdateBracketsRequest,
} from './paper';
import type { ReplayEquityPoint } from './paper-stats';
import type { CreatePaperBookInput, PaperBookSettingsPatch, TradingBookInfo } from './trading/views';
import type {
  JournalBookDetail, JournalBookSummary, JournalTimeframe, TradeMetadata, TradeMetadataPatch,
} from './trading/journal-types';
import type {
  Playbook, PlaybookInput, TradeChecklist, TradeChecklistInput,
} from './trading/journal-v2-types';
import type { InstallResult, UpdateStatus } from './update';
import type { ScannerTrend } from './trend';

/** The timeframes the Scanner and the pattern cache run on. */
export type ScanTf = Extract<Timeframe, 'D' | 'W'>;
export type ChartTf = ScanTf | IntradayTf;
/** The timeframes the Scanner lists: the daily and weekly bars, and the intraday ones a user-started scan covers. */
export type ScannerTf = ScanTf | ScanIntradayTf;
/** How an intraday scan ended and how far it got. */
export type IntradayScanOutcome = { ended: 'done' | 'stopped' | 'aborted'; scanned: number; failed: number; total: number };
export const TF_LABEL: Record<ChartTf, string> = { D: '1D', W: '1W', '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h' };
export const isChartTf = (tf: unknown): tf is ChartTf => typeof tf === 'string' && Object.hasOwn(TF_LABEL, tf);
/** The open chart's ticker and timeframe, and the order book panel's own ticker when it is pinned to another one. */
/** The active pane's chart, and every visible pane's: the exchanges stream crypto for all of them. */
export type LiveFocus = { code: string | null; tf: ChartTf; bookCode: string | null; panes?: { code: string; tf: ChartTf }[] };
export type TickerItem = { code: string; name: string; lastDate: number | null; market: Market };
export type ChartRequest = { code: string; tf: ChartTf; adjusted: boolean; skipPatterns?: boolean };
/**
 * `live`: the date and quote time (Unix seconds) of the live bar ending `bars`, or null when the last bar is final.
 * `notice`: why a US or crypto chart may be missing data or behind (EODHD not set up, or the refresh failed); null otherwise and always for IDX.
 */
export type ChartPayload = {
  code: string; name: string; tf: ChartTf; adjusted: boolean; rsiPeriod: number; bars: Bar[]; hits: PatternHit[]; detectorErrors: string[];
  /** `vendor` is set when a real-time live bar came from the Arthara add-on's stream, which the legend credits. */
  live: { date: number; asOf: number; source?: 'provider' | 'realtime'; vendor?: 'arthara'; venue?: CryptoVenue } | null;
  /** Set when an intraday chart's bars came from the Arthara add-on, which the legend credits whatever the live bar. */
  historyVendor?: 'arthara';
  /** The exchange a crypto chart's intraday bars came from; only its own live price is laid over them. */
  venue?: CryptoVenue;
  notice: string | null;
  /** Foreign flow for the chart's stock: its series, or why there is none. */
  flow: ChartFlow;
  /** Order flow for the chart's stock: its bars, levels and large trades, or why there is none. */
  orderflow: ChartOrderflow;
  /** The stock's order book pressure; absent when it was not loaded. */
  book?: ChartBook;
};
/**
 * A live pattern hit with its stock's liquidity: `avgValue20` is the 20-day average traded value (0 without recent bars),
 * `volRatio20` the latest day's volume over the 20 days before it (null when the stock did not trade that day or lacks the history).
 */
export type ScannerRow = {
  code: string; name: string; tf: ScannerTf; startDate: number; endDate: number; avgValue20: number; volRatio20: number | null; hit: PatternHit;
  /** Recent linear-regression trend channel & swing-trendline summary on adjusted daily bars; null with too little history. */
  trend?: ScannerTrend | null;
  /** Latest adjusted daily close for live Risk:Reward and target-distance calculations; null without bars. */
  lastClose?: number | null;
};
/**
 * An intraday timeframe's last scan: how it ended, when (`at`, Unix seconds), the traded-value floor it used, and whether it ran
 * under the current engine settings (its rows are listed only then).
 */
export type IntradayScanInfo = IntradayScanOutcome & { at: number; minAvgValue: number; current: boolean };
/**
 * The Scanner's rows; `hidden` is always 0 (the daily and weekly lists are free and complete). `scan`: the last scan of an
 * intraday timeframe, null for `D` and `W` and for one never scanned.
 */
export type ScannerList = { rows: ScannerRow[]; hidden: number; scan: IntradayScanInfo | null };
/** `hasToken` and `tokenMask` describe `provider`'s token. `acceptedNotices`: the providers whose data notice the user agreed to. */
export type SettingsView = {
  provider: ProviderId; hasToken: boolean; tokenMask: string | null; acceptedNotices: ProviderId[]; autoSyncTime: string; engineOverrides: Partial<EngineConfig>;
  /** Where crypto (CC) prices download from; '' means the active provider. */
  cryptoProvider: ProviderId | '';
  watchlist: string[]; appVersion: string; sectorMinValue: SectorMinValue; sectorLevel: SectorLevel;
  /** Foreign flow's switch and how much of it is stored. */
  flow: FlowView;
  /** Arthara's key, settings and stored data; null when the app runs without the Arthara dependency. */
  arthara: ArtharaView | null;
  /** Which source collects broker summary and exact foreign flow. */
  extraSource: ExtraSource;
  /** The developer switch of the Arthara add-on: its source stays out of the pickers while it is off. */
  artharaAddonEnabled: boolean;
  /** Where chart loads take intraday bars from; the add-on only reads while it is enabled and serves. */
  intradaySource: IntradaySource;
  /**
   * Intraday history storage: whether it is on, whether it can run (Pro Research unlocked and the store opened), why it cannot
   * fetch now, and what is stored. `bytes` counts `intraday.sqlite` plus its `-wal`; `lastRun` is the newest run's outcome.
   */
  intradayStore: {
    enabled: boolean; available: boolean; refusal: string | null; stocks: number; firstDay: number | null;
    firstDays: Record<StoredTf, number | null>; bytes: number;
    source: StoreSource | null;
    lastRun: { ended: 'done' | 'stopped' | 'aborted' | 'refused'; source: StoreSource | null; series: number; stored: number; failed: number; message: string | null; at: number } | null;
  };
  /** Invezgo's key, settings and stored sessions; null when the app runs without the extra-data database. */
  invezgo: InvezgoView | null;
  /** Order flow's settings, cost and what is stored; null when the app runs without the order-flow database. */
  orderflow: OrderflowView | null;
  /** Where the screener's fundamentals come from, what a refresh from Arthara costs and its last run; null without the Arthara dependency. */
  fundamentals: FundamentalsView | null;
};
export type Banner = { kind: 'offline' | 'auth' | 'no_token' | 'notice' | 'grace' | 'addon'; text: string };
export type AppStatus = {
  /** The provider syncs download from. */
  provider: ProviderId;
  /** Whether the user agreed to `provider`'s data notice; no sync downloads from it until they do. */
  noticeAccepted: boolean;
  latestDate: number | null; callsToday: number;
  /** Today's live bars while they show, else null. */
  live: LiveInfo | null;
  sync: { running: boolean; phase: string | null; done: number; total: number; apiCalls: number };
  scan: { running: boolean; done: number; total: number };
  /** The backtest build: the stocks finished of `total` while it runs, else idle (zeros). */
  backtest: { running: boolean; done: number; total: number };
  /** The user-started intraday scan: its timeframe and the stocks finished of `total` while it runs, else idle (`tf` null, zeros). */
  intradayScan: { running: boolean; tf: ScanIntradayTf | null; done: number; total: number };
  /** The intraday store run: the stocks finished of `total` while it runs, else idle (zeros); `startedAt` is when it started, null when idle. */
  intradayStore: { running: boolean; done: number; total: number; startedAt: number | null };
  lastRun: { status: string; message: string | null; finished: string | null } | null;
  banner: Banner | null;
  /** Whether chart intraday bars come from the add-on now: the pick is the add-on and it serves. Then Pro, Yahoo and its notice are not needed. */
  addonIntraday: boolean;
  /** Whether the Arthara add-on serves live data now (`AddonStatus.serves()`): its stream fills the scalp panel without the local feed. */
  addonServes: boolean;
  /** Whether crypto data comes from Binance + OKX now, which crypto's intraday charts, live prices and order books need. */
  cryptoLive?: boolean;
  /** `cacheVersion` of the stored engine thresholds: it changes when they are saved, and the chart reloads on it. */
  engineVersion: string;
  license: LicenseStatus;
  /** True when the Pro Research add-on (Full/Intraday Scanner + Backtest & Strategy) is unlocked via v2 account or legacy Pro. */
  proResearch?: boolean;
  /** How the Pro Research add-on's install is going, for the tabs that need it; absent reads as idle. */
  proResearchInstall?: { state: 'idle' | 'installing' | 'failed' | 'offline'; message?: string };
  /** The app's update state, which the status bar and Settings show. */
  update: UpdateStatus;
  /** Foreign flow's switch and how much of it is stored, live: it changes when the switch is flipped or a flow step finishes. */
  flow: FlowView;
  /**
   * The Arthara run: while it runs, the calls it made and the stocks finished of `total`, else idle (zeros). `lastAttempt`: the newest
   * finished run's outcome, null before the first. `flowVersion`: rises by one whenever exact foreign flow was stored, so an open
   * chart reloads; 0 at each app start.
   */
  arthara: { running: boolean; calls: number; done: number; total: number; lastAttempt: ArtharaAttempt | null; flowVersion: number };
  /** The source that collects broker summary and exact foreign flow: only its run starts. */
  extraSource: ExtraSource;
  /** The Invezgo run: while it runs, the calls it made and the sessions finished of `total`, else idle (zeros). `lastAttempt` as Arthara's. */
  invezgo: { running: boolean; calls: number; done: number; total: number; lastAttempt: InvezgoAttempt | null };
  /**
   * The order-flow run: while it runs, its part, the calls it made and the stock-sessions finished of `total`, else idle.
   * `version`: rises by one whenever order flow was stored, so an open chart reloads; 0 at each app start.
   */
  orderflow: {
    running: boolean; part: OrderflowPart | null; calls: number; done: number; total: number; lastAttempt: OrderflowAttempt | null; version: number;
  };
  /**
   * Rises whenever today's live order flow from the add-on changed, so the open chart reloads it. Kept apart from
   * `orderflow.version` because it moves every few seconds: only the chart reads it, no other tab. Absent reads as 0.
   */
  orderflowLive?: number;
  /**
   * The closing order-flow snapshot's status (`AddonView.snapshot`), so Settings' line follows each pass; null while order flow does
   * not come from the add-on or the switch is off. Absent, Settings keeps the add-on view's.
   */
  addonSnapshot?: AddonView['snapshot'];
};
export type SyncOutcomeStatus = 'ok' | 'partial' | 'failed' | 'auth_error' | 'network_error' | 'no_token' | 'no_notice';
export type SyncOutcome = { status: SyncOutcomeStatus; message: string };
export type RestoreResult = 'restarting' | 'canceled' | 'invalid';
/** What was changed outside the window, for the part showing it to read again. */
export type OutsideChange = 'watchlist' | 'screens' | 'alerts';

/**
 * Settings → AI agents (MCP): whether agents may read the app's data, whether they may also make changes, when one last called a tool (Unix ms, null since the app
 * started without one), and the Claude Desktop config and Claude Code command that connect them.
 */
export type McpView = { enabled: boolean; write: boolean; lastUsed: number | null; desktopConfig: string; codeCommand: string };

/** Live paper-trading portfolio snapshot plus latest stored closes for open positions. */
export type PaperSnapshot = {
  state: PaperState;
  markPrices: Record<string, number>;
  /** v2 trading engine views per wallet currency; absent only for old persisted payloads. */
  books?: Record<PaperCurrency, TradingBookInfo>;
  archivedCounts?: Record<PaperCurrency, number>;
};
export type PaperEvalResponse = PaperSnapshot & { events: PaperFillEvent[] };

/** A persisted Bar Replay session: the replay wallet, equity curve and playback cursor. */
export type ReplaySessionRecord = {
  id: string;
  name: string;
  code: string;
  tf: ChartTf;
  adjusted: boolean;
  startTime: number;
  cutTime: number;
  barsPlayed: number;
  hidePatterns: boolean;
  hideSymbol: boolean;
  idxLongOnly: boolean;
  respectLimits: boolean;
  state: PaperState;
  equityCurve: ReplayEquityPoint[];
  createdAt: number;
  updatedAt: number;
};

/** Lightweight list row for the Sessions popover. */
export type ReplaySessionSummaryRow = Pick<
  ReplaySessionRecord,
  'id' | 'name' | 'code' | 'tf' | 'startTime' | 'cutTime' | 'barsPlayed' | 'updatedAt'
> & {
  tradeCount: number;
  netReturnPct: number;
  currency: PaperCurrency;
};

export interface IdxApi {
  listTickers(): Promise<TickerItem[]>;
  loadChart(req: ChartRequest): Promise<ChartPayload>;
  /** Lightweight incremental order-flow refresh for an open chart so live orderflow ticks never reload bars or rescan patterns. */
  getChartOrderflow(req: { code: string; tf: ChartTf; adjusted: boolean; times: number[] }): Promise<ChartOrderflow>;
  /** `1h` and `4h` serve the IDX market only. */
  listScanner(tf: ScannerTf, market?: Market): Promise<ScannerList>;
  /** The watchlist rows' prices from the stored bars, in the order asked; a code without bars is left out. */
  getWatchQuotes(codes: string[]): Promise<WatchQuote[]>;
  /** Pro only. Scans the stocks traded at `minAvgValue` a day and up on `tf`; rejects while a sync or another scan runs. */
  scanIntraday(tf: ScanIntradayTf, minAvgValue: number): Promise<IntradayScanOutcome>;
  /** Stops the running intraday scan, on any plan; the requests in flight finish first. */
  stopIntradayScan(): Promise<void>;
  exportCsv(csv: string, defaultName: string): Promise<string | null>;
  listScreener(market?: Market): Promise<ScreenerPayload>;
  getSavedScreens(): Promise<Screen[]>;
  setSavedScreens(screens: Screen[]): Promise<Screen[]>;
  /** `level` left out: the stored level. */
  listSectors(minValue: number, level?: SectorLevel): Promise<SectorPayload>;
  setSectorMinValue(minValue: number): Promise<SettingsView>;
  setSectorLevel(level: SectorLevel): Promise<SettingsView>;
  /** Pro only. Every pattern's stats under `filter`. */
  getBacktestStats(filter: BacktestFilter): Promise<BacktestStats>;
  /** Pro only. The signals of one pattern, status and bias under `filter`, newest first, at most 500. */
  listBacktestSignals(filter: BacktestFilter, group: BacktestGroup): Promise<BacktestOccurrences>;
  /** Pro only. The inline record of every pattern, status and bias. */
  getBacktestSummary(): Promise<BacktestSummary>;
  /** Pro only. A strategy run: the stored signals as trades under the request's exit rules. Null when a newer run replaced it. */
  runStrategy(request: StrategyRequest): Promise<StrategyResult | null>;
  /** Pro only. The newest 500 trades of one group under the request; null when a newer list replaced it. */
  listStrategyTrades(request: StrategyRequest, group: BacktestGroup): Promise<StrategyTrades | null>;
  getSettings(): Promise<SettingsView>;
  setProvider(id: ProviderId): Promise<SettingsView>;
  /** The crypto (CC) provider pick: a provider id, or '' for the active provider. */
  setCryptoProvider(id: ProviderId | ''): Promise<SettingsView>;
  /** Records the user's agreement to `id`'s data notice; for the active provider it also starts a sync when one can run. */
  acceptDataNotice(id: ProviderId): Promise<SettingsView>;
  saveToken(token: string): Promise<SettingsView>;
  clearToken(): Promise<SettingsView>;
  setAutoSyncTime(hhmm: string): Promise<SettingsView>;
  setEngineOverrides(overrides: Partial<EngineConfig>): Promise<SettingsView>;
  setWatchlist(codes: string[]): Promise<SettingsView>;
  rebuildPatternCache(): Promise<void>;
  syncNow(): Promise<SyncOutcome>;
  backupDb(): Promise<string | null>;
  restoreDb(): Promise<RestoreResult>;
  getNotices(): Promise<string>;
  getStatus(): Promise<AppStatus>;
  getLicense(): Promise<LicenseView>;
  activateLicense(key: string): Promise<LicenseResult>;
  /** Activates with the email and order ID on the Lynk receipt, for a buyer with no licence key. */
  claimLicense(email: string, orderId: string): Promise<LicenseResult>;
  activateDeveloperLicense(email: string): Promise<LicenseResult>;
  releaseDevice(key: string, releaseDeviceId: string): Promise<LicenseResult>;
  refreshLicense(): Promise<LicenseResult>;
  signOutLicense(): Promise<LicenseView>;
  openLicenseLink(link: LicenseLink): Promise<void>;
  /** The Arthara live data add-on as Settings shows it, read from the relay first. */
  getArtharaAddon(): Promise<AddonView>;
  /** Asks the relay for a checkout link and opens it in the browser; the state follows as the status is polled. */
  activateArtharaAddon(): Promise<AddonView>;
  /** Looks for a newer version now; a found one downloads in the background. */
  checkForUpdates(): Promise<UpdateStatus>;
  /** Restarts into the downloaded update, unless a sync is running or none is ready. */
  installUpdate(): Promise<InstallResult>;
  setAutoUpdate(on: boolean): Promise<UpdateStatus>;
  getMcp(): Promise<McpView>;
  /** Turning it on needs Pro; turning it off works on any plan. */
  setMcpEnabled(on: boolean): Promise<McpView>;
  /** Lets AI agents make changes (paper orders, journal, watchlist, screens, alerts, sync), or only read again. */
  setMcpWrite(on: boolean): Promise<McpView>;
  listPriceAlerts(): Promise<PriceAlert[]>;
  /** Adds an alert that fires once; refuses a price already reached. */
  createPriceAlert(req: PriceAlertRequest): Promise<PriceAlert[]>;
  deletePriceAlert(id: string): Promise<PriceAlert[]>;
  /** The user agreed to the foreign-flow notice: records it and turns foreign flow on. */
  enableForeignFlow(): Promise<SettingsView>;
  /** Turns foreign flow off; the stored days stay. */
  disableForeignFlow(): Promise<SettingsView>;
  /** The user agreed to the Arthara notice: stores the key and the agreement, then reads the account. */
  saveArtharaKey(key: string): Promise<SettingsView>;
  clearArtharaKey(): Promise<SettingsView>;
  setArtharaSettings(patch: Partial<ArtharaSettings>): Promise<SettingsView>;
  /** Reads `/v1/usage` again (free) for the plan line. A failure leaves `account` as it was and rejects with its message. */
  refreshArtharaAccount(): Promise<SettingsView>;
  /** Chooses which source collects broker summary and exact foreign flow. Nothing stored is deleted. */
  setExtraSource(source: ExtraSource): Promise<SettingsView>;
  /** Chooses where chart loads take intraday bars from: Yahoo, or the add-on (refused while its developer switch is off). */
  setIntradaySource(source: IntradaySource): Promise<SettingsView>;
  /** Turns keeping 5m and 1h intraday history on or off; turning it on needs Pro Research and starts a run. */
  setIntradayStore(enabled: boolean): Promise<SettingsView>;
  /** Chooses where the screener's fundamentals come from. Back to the price provider, the next sync takes its snapshot again. */
  setFundamentalsSource(source: FundamentalsSource): Promise<SettingsView>;
  /** The user agreed to the Invezgo notice: stores the key and the agreement, then reads the account. */
  saveInvezgoKey(key: string): Promise<SettingsView>;
  clearInvezgoKey(): Promise<SettingsView>;
  setInvezgoSettings(patch: Partial<InvezgoSettings>): Promise<SettingsView>;
  /** Reads `/usage/api` again (free) for the plan line. A failure leaves `account` as it was and rejects with its message. */
  refreshInvezgoAccount(): Promise<SettingsView>;
  setOrderflowSettings(patch: Partial<OrderflowSettings>): Promise<SettingsView>;
  /** Who collects order flow; the add-on only while its developer switch is on. Order flow that is off is turned on. */
  setOrderflowSource(source: OrderflowSource): Promise<SettingsView>;
  /** Brings in the newest sessions of a stock's order flow when it is not collected; resolves whatever the outcome. */
  ensureOrderflow(code: string): Promise<void>;
  /** Brings a stock's exact foreign flow up to date from Arthara when it needs it; resolves whatever the outcome. */
  ensureForeignFlow(code: string): Promise<void>;
  /** Brings the stock up to date, then reads its summary. */
  getBrokerSummary(req: BrokerSummaryRequest): Promise<BrokerSummaryPayload>;
  /** Pro only. The broker rotation's market list and broker list, over the stored broker rows; it asks Arthara for nothing. */
  getBrokerRotation(): Promise<BrokerRotationOverview>;
  /** Pro only. One stock of the rotation: its sellers and buyers, and where each of them moved. */
  getRotationStock(code: string): Promise<RotationStockPayload>;
  /** Pro only. One broker's rotation report. */
  getRotationBroker(broker: string): Promise<RotationBrokerPayload>;
  /** Free for all users. Live paper-trading portfolio stored in market.sqlite. */
  paperGetState(): Promise<PaperSnapshot>;
  paperPlaceOrder(req: PlaceOrderRequest): Promise<PaperSnapshot>;
  paperUpdateBrackets(req: UpdateBracketsRequest & { currentPrice?: number }): Promise<PaperSnapshot>;
  paperClosePosition(req: ClosePositionRequest): Promise<PaperSnapshot>;
  paperModifyOrder(req: ModifyOrderRequest & { currentPrice?: number }): Promise<PaperSnapshot>;
  paperCancelOrder(id: string): Promise<PaperSnapshot>;
  paperResetAccount(req: ResetAccountRequest): Promise<PaperSnapshot>;
  paperEvaluateTicker(req: EvaluateBarsRequest): Promise<PaperEvalResponse>;
  paperUpdateTradeJournal(tradeId: string, patch: { tags?: string[]; note?: string }): Promise<PaperSnapshot>;
  paperListReplaySessions(code?: string): Promise<ReplaySessionSummaryRow[]>;
  paperLoadReplaySession(id: string): Promise<ReplaySessionRecord | null>;
  paperSaveReplaySession(session: ReplaySessionRecord): Promise<void>;
  paperDeleteReplaySession(id: string): Promise<void>;
  /** Zero-lookahead pattern scan over the replay bars supplied by the renderer; no database reads. */
  scanReplayBars(bars: Bar[]): Promise<PatternHit[]>;
  /** v2 book settings: fee preset/custom bps and day-trade toggle on the active book. */
  paperUpdateBookSettings(req: PaperBookSettingsPatch): Promise<PaperSnapshot>;
  paperCreateBook(req: CreatePaperBookInput): Promise<PaperSnapshot>;
  paperActivateBook(id: string): Promise<PaperSnapshot>;
  paperArchiveBook(id: string): Promise<PaperSnapshot>;
  /** Journal workspace. Free; reads active and archived paper books from journal.sqlite. */
  journalGetBooks(): Promise<JournalBookSummary[]>;
  journalGetBook(req: { bookId: string; timeframe?: JournalTimeframe }): Promise<JournalBookDetail>;
  journalUpdateTradeMeta(req: { bookId: string; tradeId: string; patch: TradeMetadataPatch }): Promise<TradeMetadata>;
  /** Versioned playbook library and per-trade checklist snapshots (Journal v2). */
  journalListPlaybooks(req?: { includeArchived?: boolean }): Promise<Playbook[]>;
  journalSavePlaybook(req: PlaybookInput): Promise<Playbook>;
  journalArchivePlaybook(id: string): Promise<Playbook>;
  journalSaveTradeChecklist(req: TradeChecklistInput): Promise<TradeChecklist>;
  /** Local 127.0.0.1 HTTP live feed (order books, real-time tape prints, and alerts). */
  getLiveBridge(): Promise<LiveBridgeSnapshot>;
  setLiveBridge(patch: { enabled?: boolean; port?: number; regenerateToken?: boolean }): Promise<LiveBridgeView>;
  /** What the open chart shows, so the Arthara add-on's stream subscribes to it; `code: null` when no chart is open. */
  setLiveFocus(f: LiveFocus): Promise<void>;
  /** The order book pressure of every stock whose book streams now. */
  getBookReadings(): Promise<BookReading[]>;
  /** Unified Add-on Ecosystem API (dynamic registration, consent, schema settings & capability bindings). */
  getBuildFlavor(): Promise<BuildFlavor>;
  listAddons(): Promise<AddonSummary[]>;
  setAddonEnabled(id: AddonId, enabled: boolean): Promise<AddonSummary>;
  acceptAddonNotice(id: AddonId): Promise<AddonSummary>;
  setAddonSetting(id: AddonId, key: string, value: string | number | boolean): Promise<AddonSummary>;
  setAddonSecret(id: AddonId, key: string, secret: string): Promise<AddonSummary>;
  clearAddonSecret(id: AddonId, key: string): Promise<AddonSummary>;
  invokeAddonAction(id: AddonId, action: string, args?: unknown): Promise<unknown>;
  getCapabilityBindings(): Promise<CapabilityBindings>;
  setCapabilityBinding(capability: AddonCapabilityKind, addonId: AddonId | null): Promise<CapabilityBindings>;
  fetchAddonCatalog(): Promise<CatalogV2>;
  installAddon(id: AddonId): Promise<AddonSummary>;
  uninstallAddon(id: AddonId): Promise<void>;
  /** Whether the app installs add-on updates by itself; on unless the user turned it off. */
  getAddonAutoUpdate(): Promise<boolean>;
  setAddonAutoUpdate(on: boolean): Promise<boolean>;
  /** SDK v3 Community Store, Developer Mode, live contributions, sandboxed indicators & panels. */
  getAddonContributions(): Promise<ActiveAddonContributions>;
  computeAddonIndicator(addonId: AddonId, indicatorId: string, bars: Bar[], params: Record<string, number | string>): Promise<AddonIndicatorOutputData | null>;
  readAddonPanelHtml(addonId: AddonId, panelId: string): Promise<{ html: string; title: string }>;
  fetchCommunityCatalog(): Promise<CommunityCatalogV3>;
  installCommunityAddon(id: AddonId, version?: string): Promise<AddonSummary>;
  installGitHubAddon(repoSpec: string): Promise<AddonSummary>;
  installLocalAddon(dirPath?: string): Promise<AddonSummary | null>;
  reloadAddon(id: AddonId): Promise<AddonSummary>;
  getAddonDevMode(): Promise<boolean>;
  setAddonDevMode(on: boolean): Promise<boolean>;
  /** v2 Chartwizard Account (Email OTP sign-in, multi-addon entitlements & UU PDP data-subject rights). */
  getAccount(): Promise<AccountView>;
  startAccountOtp(email: string): Promise<{ ok: true; challengeId: string; expiresAt: number } | { ok: false; error: string }>;
  verifyAccountOtp(challengeId: string, code: string): Promise<{ ok: true; account: AccountView } | { ok: false; error: string }>;
  refreshAccount(): Promise<{ ok: boolean; account: AccountView; error?: string }>;
  signOutAccount(): Promise<AccountView>;
  exportAccountData(): Promise<string | null>;
  deleteAccount(): Promise<AccountView>;
  /** Sumopod Managed Payment (QRIS) for Pro Research subscription. */
  createProPayment(plan: 'monthly' | 'yearly'): Promise<PaymentOrderView>;
  getProPaymentStatus(orderId: string): Promise<PaymentOrderView>;
  openProPaymentLink(orderId: string): Promise<void>;
  /** Whether the licence server takes QRIS now; false when it cannot be asked. */
  getPaymentMethods(): Promise<{ qris: boolean }>;
  onStatus(cb: (s: AppStatus) => void): () => void;
  onLiveBridge(cb: (u: LiveBridgeUpdate) => void): () => void;
  /** Paper fills the main process made from live quotes, with the portfolio after them. */
  onPaper(cb: (r: PaperEvalResponse) => void): () => void;
  /** The order book pressure of the stocks whose reading changed, at most once a second. */
  onBook(cb: (r: BookReading[]) => void): () => void;
  /** Fired whenever add-on state or active contributions change (install, toggle, reload, uninstall). */
  onAddonsChanged(cb: (c: ActiveAddonContributions) => void): () => void;
  /** Fired when something the window shows was changed outside it: by an AI agent, or an alert that fired. */
  onOutsideChange(cb: (what: OutsideChange) => void): () => void;
}

/** The request/response half of `IdxApi`; push subscriptions have no invoke channel. */
export type IdxInvoke = Omit<IdxApi, 'onStatus' | 'onLiveBridge' | 'onPaper' | 'onBook' | 'onAddonsChanged' | 'onOutsideChange'>;

/** One `ipcMain.handle` channel per `IdxInvoke` method; the `satisfies` clause fails typecheck when a method has none. */
export const INVOKE_CHANNELS = {
  listTickers: 'tickers:list', loadChart: 'chart:load', getChartOrderflow: 'chart:orderflow', listScanner: 'scanner:list', getWatchQuotes: 'watchlist:quotes', exportCsv: 'scanner:export-csv',
  scanIntraday: 'scanner:scan-intraday', stopIntradayScan: 'scanner:stop-intraday',
  listScreener: 'screener:list', getSavedScreens: 'screener:get-saved', setSavedScreens: 'screener:set-saved',
  listSectors: 'sectors:list', setSectorMinValue: 'settings:set-sector-min-value', setSectorLevel: 'settings:set-sector-level',
  getBacktestStats: 'backtest:stats', listBacktestSignals: 'backtest:signals', getBacktestSummary: 'backtest:summary',
  runStrategy: 'backtest:strategy', listStrategyTrades: 'backtest:strategy-trades',
  getSettings: 'settings:get', setProvider: 'settings:set-provider', setCryptoProvider: 'settings:set-crypto-provider', acceptDataNotice: 'settings:accept-data-notice', saveToken: 'settings:save-token', clearToken: 'settings:clear-token',
  setAutoSyncTime: 'settings:set-auto-sync-time', setEngineOverrides: 'settings:set-engine-overrides',
  setWatchlist: 'settings:set-watchlist', rebuildPatternCache: 'patterns:rebuild', syncNow: 'sync:now',
  backupDb: 'db:backup', restoreDb: 'db:restore', getNotices: 'about:notices', getStatus: 'status:get',
  getLicense: 'license:get', activateLicense: 'license:activate', claimLicense: 'license:claim', activateDeveloperLicense: 'license:developer', releaseDevice: 'license:release', refreshLicense: 'license:refresh',
  signOutLicense: 'license:sign-out', openLicenseLink: 'license:open-link',
  getArtharaAddon: 'addon:get', activateArtharaAddon: 'addon:activate',
  checkForUpdates: 'update:check', installUpdate: 'update:install', setAutoUpdate: 'update:set-auto',
  getMcp: 'mcp:get', setMcpEnabled: 'mcp:set-enabled', setMcpWrite: 'mcp:set-write',
  listPriceAlerts: 'alerts:list', createPriceAlert: 'alerts:create', deletePriceAlert: 'alerts:delete',
  enableForeignFlow: 'flow:enable', disableForeignFlow: 'flow:disable',
  saveArtharaKey: 'arthara:save-key', clearArtharaKey: 'arthara:clear-key', setArtharaSettings: 'arthara:set-settings',
  refreshArtharaAccount: 'arthara:refresh-account', getBrokerSummary: 'arthara:broker-summary',
  getBrokerRotation: 'rotation:overview', getRotationStock: 'rotation:stock', getRotationBroker: 'rotation:broker',
  ensureForeignFlow: 'flow:ensure-exact',
  setExtraSource: 'extra:set-source', setIntradaySource: 'intraday:set-source', setIntradayStore: 'intraday:set-store', setFundamentalsSource: 'fundamentals:set-source', saveInvezgoKey: 'invezgo:save-key', clearInvezgoKey: 'invezgo:clear-key',
  setInvezgoSettings: 'invezgo:set-settings', refreshInvezgoAccount: 'invezgo:refresh-account',
  setOrderflowSettings: 'orderflow:set-settings', setOrderflowSource: 'orderflow:set-source', ensureOrderflow: 'orderflow:ensure',
  paperGetState: 'paper:get-state', paperPlaceOrder: 'paper:place-order', paperUpdateBrackets: 'paper:update-brackets',
  paperClosePosition: 'paper:close-position', paperModifyOrder: 'paper:modify-order', paperCancelOrder: 'paper:cancel-order',
  paperResetAccount: 'paper:reset-account', paperEvaluateTicker: 'paper:evaluate-ticker',
  paperUpdateTradeJournal: 'paper:update-trade-journal',
  paperListReplaySessions: 'paper:replay-list', paperLoadReplaySession: 'paper:replay-load',
  paperSaveReplaySession: 'paper:replay-save', paperDeleteReplaySession: 'paper:replay-delete',
  scanReplayBars: 'chart:scan-replay-bars',
  paperUpdateBookSettings: 'paper:update-book-settings', paperCreateBook: 'paper:create-book',
  paperActivateBook: 'paper:activate-book', paperArchiveBook: 'paper:archive-book',
  journalGetBooks: 'journal:get-books', journalGetBook: 'journal:get-book',
  journalUpdateTradeMeta: 'journal:update-trade-meta',
  journalListPlaybooks: 'journal:list-playbooks', journalSavePlaybook: 'journal:save-playbook',
  journalArchivePlaybook: 'journal:archive-playbook', journalSaveTradeChecklist: 'journal:save-trade-checklist',
  getLiveBridge: 'bridge:get', setLiveBridge: 'bridge:set', setLiveFocus: 'live:set-focus', getBookReadings: 'book:readings',
  getBuildFlavor: 'addons:flavor', listAddons: 'addons:list', setAddonEnabled: 'addons:set-enabled',
  acceptAddonNotice: 'addons:accept-notice', setAddonSetting: 'addons:set-setting',
  setAddonSecret: 'addons:set-secret', clearAddonSecret: 'addons:clear-secret',
  invokeAddonAction: 'addons:invoke-action', getCapabilityBindings: 'addons:bindings-get',
  setCapabilityBinding: 'addons:bindings-set',
  fetchAddonCatalog: 'addons:catalog', installAddon: 'addons:install', uninstallAddon: 'addons:uninstall',
  getAddonAutoUpdate: 'addons:auto-update-get', setAddonAutoUpdate: 'addons:auto-update-set',
  getAddonContributions: 'addons:contributions', computeAddonIndicator: 'addons:compute-indicator',
  readAddonPanelHtml: 'addons:panel-html', fetchCommunityCatalog: 'addons:community-catalog',
  installCommunityAddon: 'addons:community-install', installGitHubAddon: 'addons:github-install',
  installLocalAddon: 'addons:local-install', reloadAddon: 'addons:reload',
  getAddonDevMode: 'addons:dev-mode-get', setAddonDevMode: 'addons:dev-mode-set',
  getAccount: 'account:get', startAccountOtp: 'account:otp-start', verifyAccountOtp: 'account:otp-verify',
  refreshAccount: 'account:refresh', signOutAccount: 'account:sign-out',
  exportAccountData: 'account:export', deleteAccount: 'account:delete',
  createProPayment: 'payment:pro-create', getProPaymentStatus: 'payment:pro-status', openProPaymentLink: 'payment:pro-open',
  getPaymentMethods: 'payment:methods',
} as const satisfies Record<keyof IdxInvoke, string>;

/** Main-to-renderer push channel carrying an `AppStatus`. */
export const STATUS_EVENT = 'status:changed';
/** Main-to-renderer push channel carrying a throttled `LiveBridgeUpdate`. */
export const LIVE_BRIDGE_EVENT = 'bridge:update';
/** Main-to-renderer push channel carrying a `PaperEvalResponse` with fills. */
export const PAPER_EVENT = 'paper:fills';
/** Main-to-renderer push channel carrying an `OutsideChange`. */
export const OUTSIDE_EVENT = 'outside:changed';
/** Main-to-renderer push channel carrying `BookReading[]`. */
export const BOOK_EVENT = 'book:pressure';
/** Main-to-renderer push channel carrying updated `ActiveAddonContributions`. */
export const ADDONS_EVENT = 'addons:changed';
