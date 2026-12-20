// The app's main-process state: syncs (manual and automatic), the daily backup after a sync, pattern rescans, the Arthara
// run after a sync and in the evening, the intraday store run, and the status pushed to the window. The IPC handlers and start-up
// drive it; it never imports Electron.
import { statSync } from 'node:fs';
import type { EngineConfig } from '../engine';
import { isSweepMode, type ArtharaAttempt, type ArtharaDataset, type ArtharaProgress } from '../shared/arthara';
import { EXTRA_SOURCE_NAMES, INVEZGO_DEFAULT_BROKERS, INVEZGO_FILLS_FLOW, type ExtraSource, type InvezgoAttempt, type InvezgoProgress } from '../shared/invezgo';
import type { OrderflowAttempt, OrderflowPart, OrderflowProgress } from '../shared/orderflow';
import { noticeText } from '../shared/data-notice';
import { INDEX_CODE } from '../shared/data-types';
import type { FundamentalsAttempt } from '../shared/fundamentals';
import type { FlowSource } from '../shared/foreign-flow';
import { INTRADAY_SCAN_DEFAULT_VALUE, SCAN_INTRADAY_TFS, SCAN_RUNNING, type IntradayTf, type ScanIntradayTf, type StoreSource } from '../shared/intraday';
import type { ArtharaAddonClient } from './arthara-addon/arthara-client';
import type { AppStatus, IntradayScanOutcome, SettingsView, SyncOutcome, SyncOutcomeStatus } from '../shared/ipc';
import type { Bar } from '../shared/types';
import { isProState, type LicenseStatus } from '../shared/license';
import type { UpdateStatus } from '../shared/update';
import { CRYPTO_PROVIDER, needsToken, providerInfo, type ProviderId } from '../shared/providers';
import type { IntradayScan, IntradayScanHost, ProResearchRuntime } from './addons/research-contract';
import type { ArtharaClient } from './arthara/client';
import { readFundamentalsSource, runFundamentals } from './arthara/fundamentals';
import { createArtharaOnDemand, type EnsureResult } from './arthara/ondemand';
import { lastArtharaAttempt, runArthara } from './arthara/run';
import { artharaReadyKey, loadArtharaKey, readArtharaSettings } from './arthara/settings';
import { seenAsOf } from './arthara/plan';
import { activeReadyKey } from './invezgo/active';
import { shouldAskEvening } from './arthara/trigger';
import type { InvezgoClient } from './invezgo/client';
import { invezgoMissing, lastInvezgoAttempt, runInvezgo, type InvezgoPart } from './invezgo/run';
import { invezgoBrokers } from './invezgo/store';
import { createOrderflowOnDemand } from './orderflow/ondemand';
import { dailyNeed, orderflowMissing } from './orderflow/plan';
import { lastOrderflowAttempt, runOrderflow } from './orderflow/run';
import { readOrderflowSettings, readOrderflowSource } from './orderflow/settings';
import { shouldStartOrderflow } from './orderflow/trigger';
import { invezgoReadyKey, loadInvezgoKey, readExtraSource, readInvezgoSettings } from './invezgo/settings';
import { shouldStartInvezgo } from './invezgo/trigger';
import { dailyBackup } from './db/backup';
import { avgTradedValue20, latestDate } from './db/bars';
import { getSnapshotInfo, setSnapshotInfo } from './db/companies';
import { liveInfo, pruneLiveBars } from './db/live';
import type { Db } from './db/open';
import { getStoreStamp, readStoredBars, seriesInfo, setStoreStamp, storeSummary } from './db/intraday-store';
import { getIntradayScan } from './db/patterns';
import { deleteSetting, getSetting, setSetting } from './db/settings';
import { universeCodes } from './db/tickers';
import { addRunCalls, callsUsedToday, lastRun } from './db/sync-runs';
import { backtestVersion, cacheVersion, getEngineOverrides, setEngineOverrides } from './engine-settings';
import { flowView } from './flow/settings';
import { fromStore, storedBaseOf } from './intraday/bars';
import { createIntraday, NEEDS_NOTICE, NEEDS_YAHOO, type IntradayLoad } from './intraday/load';
import { createIntradayScanHost } from './intraday/scan-host';
import { createStoreRun, STORE_RUNNING, type StoreRun } from './intraday/store-run';
import { ProRequiredError } from './license/gate';
import type { Log } from './log';
import { createOnDemand } from './ondemand/fresh';
import { evaluateOpenPaperTickers } from './paper/service';
import { acceptNotice, cryptoSource, getActiveProvider, isNoticeAccepted, setActiveProvider } from './provider-settings';
import type { DataProvider, IntradayBars } from './providers/types';
import { clearToken, loadToken, saveToken, type SafeStorageLike } from './secrets';
import { KEYS } from './settings-keys';
import { addonIntraday } from './arthara-addon/intraday';
import { createTakerDays, type TakerDays } from './crypto-live/taker-days';
import { NEEDS_CRYPTO_LIVE, NEEDS_CRYPTO_NOTICE, type CryptoVenue } from '../shared/crypto-live';
import { readIntradaySource } from './intraday/source';
import { RelayError, type RelayClient } from './arthara-addon/relay-client';
import { bannerFor, noTokenText } from './status';
import type { AddonState, AddonView } from '../shared/arthara-addon';
import { shouldAutoSync } from './sync-trigger';
import type { SyncProgress } from './sync/context';
import { isSyncRunning, runSync, type SyncResult } from './sync/run';
import { wibDate } from './sync/dates';
import { refreshSnapshot } from './sync/snapshot';
import type { DbWorkerClient } from './db-worker-client';
import type { WorkerClient } from './worker-client';

export type ControllerDeps = {
  db: Db;
  /** Optional dedicated DB/Sync worker that executes heavy SQLite writes and daily backups off the main thread. */
  dbWorker?: DbWorkerClient;
  /** Trading journal database; when present its daily backup runs beside the market and order-flow backups. */
  journal?: Db | null;
  log: Log & { setSecrets(secrets: readonly string[]): void };
  safe: SafeStorageLike;
  makeProvider: (id: ProviderId, token: string) => DataProvider;
  /** The foreign-flow source each sync passes to the sync step. */
  makeFlow: () => FlowSource;
  worker: WorkerClient;
  now: () => Date;
  backupDir: string;
  emit: (s: AppStatus) => void;
  /** The licence as the status shows it. */
  license: () => LicenseStatus;
  /** Whether the Pro Research add-on (Full/Intraday Scanner + Backtest & Strategy) is unlocked; defaults to legacy Pro licence state. */
  hasProResearch?: () => boolean;
  /** The add-on's main-process runtime (the intraday scan and the rules' version); null when the add-on is not installed. */
  proResearch: () => ProResearchRuntime | null;
  /** The update state as the status shows it. */
  update: () => UpdateStatus;
  /** The Arthara add-on's state for the banner; null when the add-on is off. Absent in tests that do not exercise it. */
  addon?: () => AddonState | null;
  /** The Arthara database and how a client is made for a key; absent, the controller has no Arthara at all. */
  arthara?: {
    ax: Db;
    makeClient: (key: string) => ArtharaClient;
    /** The add-on's client, used for the brokers and flow runs while the extra source is the add-on and it serves. It takes no key. */
    addonClient?: ArtharaClient;
  };
  /** Called after a sync checked the open paper positions and orders, which it may have filled. */
  paperSwept?: () => void;
  /** Whether the add-on serves data now (`AddonStatus.serves`, true through a relay blip). Absent, it never does. */
  addonServes?: () => boolean;
  /** The closing order-flow snapshot's status for Settings (`AddonView.snapshot`). Absent, the status carries none. */
  addonSnapshot?: () => AddonView['snapshot'];
  /** The data relay, for the add-on's intraday history on charts. Absent, chart loads never use the add-on. */
  addonRelay?: RelayClient;
  /** How an Invezgo client is made for a key. Invezgo writes the Arthara database, so it needs `arthara` too. */
  invezgo?: { makeClient: (key: string) => InvezgoClient };
  /** The order-flow database. Order flow is read with the Invezgo client, so it needs `invezgo` and `arthara` too. */
  orderflow?: { of: Db };
  /**
   * The intraday store database, its file and the add-on's intraday history call while it serves. Absent when the store could not
   * be opened at start-up, which leaves storage unavailable and Settings saying why.
   */
  intradayStore?: { store: Db; file: string; arthara: () => ArtharaAddonClient['intradayHistory'] | null };
};

export type Controller = {
  status(): AppStatus;
  /** Pushes the status to the window now, for a change the controller did not make itself (the licence). */
  pushStatus(): void;
  /** The Pro Research add-on's install state, which the add-on updater reports; stored and pushed to the window. */
  setProResearchInstall(state: ProResearchInstallState): void;
  /** The provider syncs download from; the token methods act on its token. */
  provider(): ProviderId;
  /** Switches the provider. It throws while a sync or an intraday scan runs, which download from the provider they started with. */
  setProvider(id: ProviderId): void;
  /** Whether the user agreed to `id`'s data notice (default: the active provider's); no sync downloads from a provider before that. */
  noticeAccepted(id?: ProviderId): boolean;
  acceptNotice(id: ProviderId): void;
  hasToken(): boolean;
  saveToken(token: string): void;
  clearToken(): void;
  /**
   * `live`: also store today's live bars during the session (a Sync now from the window). A call while a sync runs shares it. A
   * call while an intraday scan runs waits for the scan to end, then syncs once: every call during the scan shares that sync.
   */
  syncNow(opts?: { live?: boolean }): Promise<SyncOutcome>;
  maybeAutoSync(): Promise<SyncOutcome | null>;
  requestRescan(): Promise<void>;
  /** Starts a backtest build unless the add-on is not installed. One at a time: a request while one runs folds into one follow-up pass. Never throws. */
  requestBacktest(): Promise<void>;
  /**
   * Brings a US or crypto code's bars up to date before its chart is drawn; returns the notice to show, or null. Never throws and
   * never touches an IDX code. Needs EODHD as the active provider, with its token stored and its data notice agreed to; crypto may have
   * a provider of its own instead (`provider.CC`), once that one's notice is agreed to.
   */
  ensureFresh(code: string): Promise<string | null>;
  /**
   * The intraday bars of an IDX code, kept in memory only. Rejects unless the active provider has intraday bars (Yahoo) and its
   * data notice is accepted; see `createIntraday` for the rest.
   */
  loadIntraday(code: string, tf: IntradayTf): Promise<IntradayLoad>;
  /** A crypto code's daily volume by side (see `createTakerDays`). */
  takerDays(code: string): Promise<TakerDays>;
  /** Whether crypto data comes from Binance + OKX now. */
  cryptoLive(): boolean;
  /** The exchange a crypto code's live data comes from; rejects with why there is none. */
  cryptoVenue(code: string): Promise<CryptoVenue>;
  /** Tells the window the status again, after a setting it shows changed outside the controller. */
  refreshStatus(): void;
  /**
   * Scans the stocks traded at `minAvgValue` a day and up on `tf` (see `ProResearchRuntime.createIntradayScan`). Rejects while a
   * sync runs, while another scan runs, when the add-on is not installed, when the provider gate is closed and when no stock passes
   * the floor. Progress shows in `status().intradayScan`.
   */
  scanIntraday(tf: ScanIntradayTf, minAvgValue: number): Promise<IntradayScanOutcome>;
  /** Stops the running intraday scan once its requests in flight finish; outside a scan it does nothing. */
  stopIntradayScan(): void;
  /** Stores whether intraday history is kept: turning it on starts a store run now unless a sync or scan is in flight. */
  setIntradayStore(enabled: boolean): void;
  /** The intraday store's setting, availability, stored summary and newest run for Settings. */
  intradayStoreView(): SettingsView['intradayStore'];
  /** The backtest store's version from the add-on's rules and the current overrides; null when the add-on is not installed. */
  backtestVersion(): string | null;
  engineOverrides(): Partial<EngineConfig>;
  setEngineOverrides(o: unknown): Partial<EngineConfig>;
  /**
   * Starts the chain of extra-data runs after a sync, one at a time: the fundamentals run from Arthara (only on this path, never from
   * the 10-minute check), the active source's broker run for its newest sessions, the order-flow run
   * for its newest session, order-flow history, then broker history. A run that ends `stopped` or `reserve` ends the chain. A call
   * while a chain runs shares it. Never throws.
   */
  startExtra(): Promise<void>;
  /** Starts an order-flow run of one part unless an extra-data run is in flight, order flow is off or no Invezgo key is ready. Never throws. */
  startOrderflow(part: OrderflowPart): Promise<OrderflowAttempt | null>;
  /** The key or an order-flow setting changed: releases what held the 10-minute check back and pushes the status. */
  orderflowChanged(): void;
  /** Today's live order flow from the add-on changed: an open chart reloads its order flow. */
  orderflowLive(): void;
  /** Brings in the newest sessions of a stock outside the collection (spec §4.6). Never throws. */
  ensureOrderflow(code: string): Promise<void>;
  /** Whether on demand is bringing the stock's order flow in now. */
  orderflowFetching(code: string): boolean;
  /** The 10-minute check of the active source: Arthara's evening check, or Invezgo's `shouldStartInvezgo`. Never throws. */
  maybeExtra(): Promise<void>;
  /**
   * Starts an Invezgo run unless Invezgo is not the active source, an extra-data run is in flight or no key is ready. Resolves with
   * its attempt, or null when none started. Never throws.
   */
  startInvezgo(part?: InvezgoPart): Promise<InvezgoAttempt | null>;
  /** The client for the stored Invezgo key; null without a ready key. Made again when the key changes. */
  invezgoClient(): InvezgoClient | null;
  /**
   * The source, the Invezgo key or an Invezgo setting changed: forgets the cached Invezgo client, releases what held the 10-minute
   * check back, and pushes the status.
   */
  invezgoChanged(): void;
  /**
   * Starts an Arthara run unless Arthara is not the active source, an extra-data run is in flight or no key is ready. Resolves with
   * its attempt, or null when none started. Never throws.
   */
  startArthara(): Promise<ArtharaAttempt | null>;
  /**
   * Starts a fundamentals run from Arthara unless fundamentals come from the price provider, no Arthara key is ready, the Arthara
   * database is closed or an extra-data run is in flight. It holds the Arthara run's slot and shows its progress as the Arthara
   * run's, but is neither recorded as a collector attempt nor raises the flow version. Resolves with its attempt, or null when none
   * started. Never throws.
   */
  startFundamentals(): Promise<FundamentalsAttempt | null>;
  /** The evening check (spec §4.5): asks the free as-of when `shouldAskEvening`, and starts a run when it moved. Never throws. */
  maybeArthara(): Promise<void>;
  /** Brings one stock's broker rows up to date; `off` without the dependency. */
  ensureBrokers(code: string): Promise<EnsureResult>;
  /** Brings one stock's exact foreign flow up to date; `off` without the dependency. Never throws. */
  ensureFlow(code: string): Promise<EnsureResult>;
  /**
   * Rises by one whenever exact flow was stored (a run or an on-demand fetch) or the flow mode changed, so an open chart knows to
   * reload; 0 at each start.
   */
  flowVersion(): number;
  /** The flow mode changed, which changes what the chart's foreign flow reads: raises the flow version and pushes the status. */
  flowModeChanged(): void;
  /** The client for the stored key, shared by the run and on demand; null without a ready key. Made again when the key changes. */
  artharaClient(): ArtharaClient | null;
  /** Forgets the cached client and pushes the status: the key changed. A settings change only pushes the status. */
  artharaChanged(): void;
  /** Resolves once no sync, rescan, backtest build, intraday scan, store run, Arthara run or evening check is in flight. */
  whenIdle(): Promise<void>;
};

/** Rescan and intraday scan progress reach the window at most this often (plus each pass's first and last count). */
const SCAN_PUSH_MS = 250;
const SCAN_AFTER_SYNC = 'Wait for the sync to finish before scanning.';
const SWITCH_AFTER_SCAN = 'Wait for the scan to finish before switching the data provider.';

type SyncState = AppStatus['sync'];
type ScanState = AppStatus['scan'];
type BacktestState = AppStatus['backtest'];
type IntradayScanState = AppStatus['intradayScan'];
type IntradayStoreState = AppStatus['intradayStore'];
/** How the Pro Research add-on's install is going, as the updater reports it. */
type ProResearchInstallState = NonNullable<AppStatus['proResearchInstall']>;
const idleSync = (): SyncState => ({ running: false, phase: null, done: 0, total: 0, apiCalls: 0 });
const idleScan = (): ScanState => ({ running: false, done: 0, total: 0 });
const idleBacktest = (): BacktestState => ({ running: false, done: 0, total: 0 });
const idleIntradayScan = (): IntradayScanState => ({ running: false, tf: null, done: 0, total: 0 });
const idleIntradayStore = (): IntradayStoreState => ({ running: false, done: 0, total: 0, startedAt: null });
const INTRADAY_STORE_UNOPENED = 'The intraday store could not be opened; see the log.';
type ArtharaState = Omit<AppStatus['arthara'], 'lastAttempt' | 'flowVersion'>;
const idleArthara = (): ArtharaState => ({ running: false, calls: 0, done: 0, total: 0 });
type OrderflowState = Omit<AppStatus['orderflow'], 'lastAttempt' | 'version'>;
const idleOrderflow = (): OrderflowState => ({ running: false, part: null, calls: 0, done: 0, total: 0 });
type InvezgoState = Omit<AppStatus['invezgo'], 'lastAttempt'>;
const idleInvezgo = (): InvezgoState => ({ running: false, calls: 0, done: 0, total: 0 });

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Every secret the log scrubs: the active provider's token and the stored Arthara and Invezgo keys, whichever exist. `token`: the active
 * provider's token when the caller has it already (null: none), so it is not decrypted again.
 */
export function logSecrets(db: Db, safe: SafeStorageLike, token?: string | null): string[] {
  const id = getActiveProvider(db);
  const t = token !== undefined ? token : needsToken(id) ? loadToken(db, safe, id) : null;
  return [t, loadArtharaKey(db, safe), loadInvezgoKey(db, safe)].filter((s): s is string => !!s);
}

/** `log` with every write guarded: a failing log write (a full or locked disk) must never replace a sync or rescan outcome. */
function quiet(log: Log): Log {
  const guard = (level: keyof Log) => (msg: string, err?: unknown): void => {
    try {
      log[level](msg, err);
    } catch {
      // There is nowhere left to report it.
    }
  };
  return { info: guard('info'), warn: guard('warn'), error: guard('error') };
}

export function createController(d: ControllerDeps): Controller {
  const { db } = d;
  const log = quiet(d.log);
  let sync = idleSync();
  let scan = idleScan();
  let syncing: Promise<SyncOutcome> | null = null;
  let scanning: Promise<void> | null = null;
  /** A rescan was requested while one ran: run another pass when it ends. */
  let again = false;
  /** The backtest build's progress as the status shows it, and the promise of the build in flight (null while none runs). */
  let backtest = idleBacktest();
  let building: Promise<void> | null = null;
  /** A backtest build was requested while one ran: run another pass when it ends. */
  let againBacktest = false;
  let backtestPushedAt = -Infinity;
  /** When the last counted auto-sync started. In memory only, so every app start checks again; a network error does not count. */
  let lastAutoAt: Date | null = null;
  /** Whether `runSync` is in flight, i.e. its calls are not in `sync_runs` yet. */
  let runInFlight = false;
  /** Cached `tokenFor(...) !== null` (one decrypt, not one per status); `null` = read it again. */
  let tokenKnown: boolean | null = null;
  let scanPushedAt = -Infinity;
  // The intraday scan (started by the user, or by a finished sync), kept apart from the sync: neither starts while the other runs.
  /** Its progress as the status shows it. */
  let intradayScan = idleIntradayScan();
  /** When its progress was last pushed. */
  let intradayPushedAt = -Infinity;
  /** Resolves once a running scan has ended and its state is idle again; null while none runs. */
  let intradayEnded: Promise<void> | null = null;
  /** The one sync a Sync now pressed during the scan starts when the scan ends; every press meanwhile shares it. */
  let syncAfterScan: Promise<SyncOutcome> | null = null;
  /** The 1h and 4h scans a finished sync started, from its wait for the rescan to the last scan's end; null while there are none. */
  let scansAfterSync: Promise<void> | null = null;
  // The intraday store run, after the post-sync scans: its progress and the promise of the run in flight.
  let intradayStore = idleIntradayStore();
  let intradayStorePushedAt = -Infinity;
  /** Resolves once a running store run has ended and its state is idle again; null while none runs. */
  let storeEnded: Promise<void> | null = null;
  let pushFailing = false;
  /** The Pro Research add-on's install state as the updater last reported it; idle until it acts. */
  let proResearchInstall: ProResearchInstallState = { state: 'idle' };
  let lastInvalidOverrides: string | null = null;
  // The Arthara run, kept apart from the sync: neither waits for nor refuses the other.
  /** Its progress as the status shows it. */
  let arthara = idleArthara();
  /** The run in flight, null while none runs. */
  let artharaRun: Promise<ArtharaAttempt | null> | null = null;
  let artharaPushedAt = -Infinity;
  /** The client for the stored key, null without a ready one; undefined = make it again. */
  let cachedClient: ArtharaClient | null | undefined;
  /** The evening check in flight, null while none runs. */
  let eveningCheck: Promise<void> | null = null;
  /** The WIB date for which the evening check stops asking. In memory only, so every app start asks again. */
  let eveningDoneFor: number | null = null;
  /** The last attempt the status read, shown while `arthara.sqlite` cannot be read; and whether the last read failed. */
  let lastKnownAttempt: ArtharaAttempt | null = null;
  let artharaReadFailing = false;
  /** Rises by one whenever exact flow was stored or the flow mode changed. In memory only. */
  let flowVersion = 0;
  // The Invezgo run: the other extra-data run. Only one of the two is ever in flight.
  let invezgo = idleInvezgo();
  let invezgoRun: Promise<InvezgoAttempt | null> | null = null;
  let invezgoPushedAt = -Infinity;
  /** The client for the stored Invezgo key, null without a ready one; undefined = make it again. */
  let cachedInvezgo: InvezgoClient | null | undefined;
  /** The 10-minute check of Invezgo in flight, null while none runs. */
  let invezgoCheck: Promise<void> | null = null;
  /** Unix seconds of the last change of the source, the Invezgo key or an Invezgo setting: a run from before it holds no check back. */
  let invezgoClearedAt: number | null = null;
  let lastKnownInvezgo: InvezgoAttempt | null = null;
  let invezgoReadFailing = false;

  // The order-flow run, and the chain that orders it with the broker runs.
  let orderflow = idleOrderflow();
  let orderflowRun: Promise<OrderflowAttempt | null> | null = null;
  let orderflowPushedAt = -Infinity;
  /** Rises by one whenever order flow was stored. In memory only. */
  let orderflowVersion = 0;
  let orderflowLiveTick = 0;
  let orderflowClearedAt: number | null = null;
  let lastKnownOrderflow: OrderflowAttempt | null = null;
  let orderflowReadFailing = false;
  /** The chain of extra-data runs in flight, null while none runs. */
  let chain: Promise<void> | null = null;

  const extraSource = (): ExtraSource => readExtraSource(db);

  const activeProvider = (): ProviderId => getActiveProvider(db);

  /** The provider crypto (CC) data comes from. */
  const cryptoProviderId = (): ProviderId => cryptoSource(db);

  /** Whether crypto comes from the exchanges now: the source of its intraday bars, live prices and order books. */
  const cryptoLive = (): boolean => cryptoProviderId() === CRYPTO_PROVIDER && isNoticeAccepted(db, CRYPTO_PROVIDER);

  /** The exchanges' provider, or why crypto has no intraday and live data. */
  function cryptoExchange(): DataProvider | string {
    if (cryptoLive()) return d.makeProvider(CRYPTO_PROVIDER, '');
    return cryptoProviderId() === CRYPTO_PROVIDER ? NEEDS_CRYPTO_NOTICE : NEEDS_CRYPTO_LIVE;
  }

  /** `id`'s stored token, '' for a provider that needs none, or null when it needs one and none is stored. */
  function tokenFor(id: ProviderId): string | null {
    return needsToken(id) ? loadToken(db, d.safe, id) : '';
  }

  /** Whether a sync can start: always for a provider that needs no token. */
  function hasToken(): boolean {
    tokenKnown ??= tokenFor(activeProvider()) !== null;
    return tokenKnown;
  }

  /** One instance, so its hourly throttle and in-flight map outlast a single chart open. */
  const onDemand = createOnDemand({
    db, now: d.now, log,
    provider(market) {
      if (market === 'CC') {
        const ccId = cryptoProviderId();
        if (ccId !== activeProvider()) {
          const token = tokenFor(ccId);
          return token !== null && isNoticeAccepted(db, ccId) ? d.makeProvider(ccId, token) : null;
        }
      }
      if (activeProvider() !== 'eodhd' || !isNoticeAccepted(db, 'eodhd')) return null;
      const token = tokenFor('eodhd');
      return token === null ? null : d.makeProvider('eodhd', token);
    },
  });

  /** Why the active provider serves no intraday bars (it has none, or its notice is not accepted), or null when it does. */
  function intradayRefusal(): string | null {
    const id = activeProvider();
    if (!providerInfo(id).has.intraday) return NEEDS_YAHOO;
    return isNoticeAccepted(db, id) ? null : NEEDS_NOTICE;
  }

  /** The provider intraday bars come from, or why there is none: the active one, when it has them and its notice is accepted. */
  function intradayProvider(): DataProvider | string {
    const id = activeProvider();
    return intradayRefusal() ?? d.makeProvider(id, tokenFor(id) ?? '');
  }

  /**
   * The add-on's intraday history for chart loads: only while the pick is the add-on and it serves. The scanner does not use it
   * (it asks `intradayProvider`, Yahoo). Arthara's REST `/v1/prices/intraday` starts at `5m`, so `1m` loads history from Yahoo
   * when available (with Arthara's live `1m` stream overlaying the right edge) or opens empty for live-only `1m` stream bars.
   * For `5m`–`4h`, a refusal or failed call rejects with a sentence naming the add-on and never falls back to Yahoo.
   */
  function chartAddonIntraday(tf: IntradayTf): ((code: string, tf: IntradayTf) => Promise<IntradayBars>) | null {
    if (d.addonRelay === undefined || !addonServes() || readIntradaySource(db) !== 'artharaAddon') return null;
    if (tf === '1m') {
      if (typeof intradayProvider() !== 'string') return null;
      return async (code) => {
        if (code === INDEX_CODE) throw new Error(`${EXTRA_SOURCE_NAMES.artharaAddon} intraday bars cover IDX stocks only`);
        return { bars: [], asOf: null };
      };
    }
    const relay = d.addonRelay;
    return async (code, reqTf) => {
      try {
        return await addonIntraday(relay, code, reqTf, d.now);
      } catch (e) {
        if (e instanceof RelayError) throw new Error(`${EXTRA_SOURCE_NAMES.artharaAddon} could not load intraday bars (${e.code})`);
        throw e;
      }
    };
  }

  /**
   * Stored history for a chart load: the setting is on, the store is open, and the stored series has the load's source. Errors
   * are logged and answer [] so a chart never fails because of the store.
   */
  function storedBars(code: string, tf: IntradayTf, source: StoreSource): Bar[] {
    if (getSetting(db, KEYS.intradayStore) !== 'on' || d.intradayStore === undefined) return [];
    try {
      const base = storedBaseOf(tf);
      if (base === null) return [];
      const store = d.intradayStore.store;
      const info = seriesInfo(store, code, base);
      if (info === null || info.source !== source) return [];
      return fromStore(readStoredBars(store, code, base), tf);
    } catch (e) {
      log.warn('reading stored intraday bars failed', e);
      return [];
    }
  }

  /** One instance, so its kept bars outlast a single chart open. */
  const intraday = createIntraday({ now: d.now, log, provider: intradayProvider, addon: chartAddonIntraday, crypto: cryptoExchange, stored: storedBars });

  /** Crypto's daily volume by side for the Delta of D and W charts, kept an hour. */
  const takerDays = createTakerDays({ provider: cryptoExchange, now: () => d.now().getTime(), warn: m => log.warn(m) });

  /** The traded-value floor of the store run: the higher of the intraday scans' floors, or the default. */
  function storeFloor(): number {
    return Math.max(
      getIntradayScan(db, '1h')?.minAvgValue ?? 0,
      getIntradayScan(db, '4h')?.minAvgValue ?? 0,
    ) || INTRADAY_SCAN_DEFAULT_VALUE;
  }

  /** The liquid IDX stocks of the store run: no benchmark, at or above the floor, most traded first then by code. */
  function storeCodes(): string[] {
    const floor = storeFloor();
    const traded = avgTradedValue20(db, undefined, 'IDX');
    const rows: { code: string; value: number }[] = [];
    for (const code of universeCodes(db, 'IDX')) {
      if (code === INDEX_CODE) continue;
      const value = traded.get(code);
      if (value !== undefined && value >= floor) rows.push({ code, value });
    }
    rows.sort((a, b) => b.value - a.value || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return rows.map(r => r.code);
  }

  /** The provider the store run reads Yahoo bars from, its refusal text, or NEEDS_YAHOO when it has no intraday bars. */
  function storeYahoo(): Required<Pick<DataProvider, 'intraday'>> | string {
    const provider = intradayProvider();
    if (typeof provider === 'string') return provider;
    return provider.intraday === undefined ? NEEDS_YAHOO : { intraday: provider.intraday.bind(provider) };
  }

  /** The store run's progress callback: pushes the start, the final count, and otherwise at most every `SCAN_PUSH_MS`. */
  const onStoreProgress = (done: number, total: number): void => {
    try {
      intradayStore = { running: true, done, total, startedAt: intradayStore.startedAt ?? d.now().getTime() };
      const t = performance.now();
      if (done > 0 && done < total && t - intradayStorePushedAt < SCAN_PUSH_MS) return;
      intradayStorePushedAt = t;
      push();
    } catch {
      // `push` already never throws; nothing else here may end the store run either.
    }
  };

  /** One instance, so the run is one at a time and `stop()` reaches the current run. */
  const storeRunner: StoreRun | null = d.intradayStore === undefined ? null : createStoreRun({
    store: d.intradayStore.store,
    dbWorker: d.dbWorker,
    codes: storeCodes,
    arthara: () => d.intradayStore?.arthara() ?? null,
    yahoo: storeYahoo,
    now: d.now,
    log,
    onProgress: onStoreProgress,
  });

  /**
   * The host a scan runs on: the market database with the scan's db helpers bound to it, the settings and provider gate it reads,
   * and the worker's detectors. Runs on the background compute lane (`intradayChart`) when available so batch intraday scans
   * never delay interactive chart opens.
   */
  const scanHost = (): IntradayScanHost => createIntradayScanHost({
    db, now: d.now, log, provider: intradayProvider,
    chart: (bars, cfg, label) => (d.worker.intradayChart ?? d.worker.chart)(bars, cfg, label),
    overrides: () => engineOverrides(),
    traded: () => avgTradedValue20(db, undefined, 'IDX'),
  });

  /** Lazily bound intraday scanner: the add-on's, made once per runtime object (a downloaded add-on is a new object). */
  let activeRuntime: ProResearchRuntime | null = null;
  let activeIntradayScanner: IntradayScan | null = null;

  function resolveIntradayScanner(): IntradayScan {
    const runtime = d.proResearch();
    if (runtime === null) throw new ProRequiredError();
    if (runtime !== activeRuntime || activeIntradayScanner === null) {
      activeRuntime = runtime;
      activeIntradayScanner = runtime.createIntradayScan(scanHost());
    }
    return activeIntradayScanner;
  }

  function artharaClient(): ArtharaClient | null {
    if (!d.arthara) return null;
    if (cachedClient === undefined) {
      const key = artharaReadyKey(db, d.safe);
      cachedClient = key === null ? null : d.arthara.makeClient(key);
    }
    return cachedClient;
  }

  const addonServes = (): boolean => d.addonServes?.() ?? false;

  /**
   * The client of the broker and flow runs for `source`: the own-key client for Arthara, the add-on's for the add-on while it serves,
   * else null. The add-on's key stand-in never reaches the own-key client, and no key reaches the add-on's.
   */
  function sourceClient(source: ExtraSource): ArtharaClient | null {
    if (source === 'arthara') return artharaClient();
    if (source === 'artharaAddon') return addonServes() ? d.arthara?.addonClient ?? null : null;
    return null;
  }

  /** Exact flow was stored, or the flow mode changed: an open chart reloads on the pushed version. */
  function flowStored(): void {
    flowVersion++;
    push();
  }

  function invezgoClient(): InvezgoClient | null {
    if (!d.arthara || !d.invezgo) return null;
    if (cachedInvezgo === undefined) {
      const key = invezgoReadyKey(db, d.safe);
      cachedInvezgo = key === null ? null : d.invezgo.makeClient(key);
    }
    return cachedInvezgo;
  }

  /** One instance, so its timers and in-flight map outlast one panel or chart. With Invezgo active it has no client: what is stored is shown. */
  const artharaOnDemand = d.arthara
    ? createArtharaOnDemand({
      db, ax: d.arthara.ax, client: () => sourceClient(extraSource()), now: d.now, log,
      onUpdated: dataset => { if (dataset === 'flow') flowStored(); },
    })
    : null;

  function status(): AppStatus {
    const latest = latestDate(db);
    const run = lastRun(db);
    const id = activeProvider();
    const license = d.license();
    const noticeAccepted = isNoticeAccepted(db, id);
    return {
      provider: id,
      noticeAccepted,
      latestDate: latest,
      live: liveInfo(db),
      callsToday: callsUsedToday(db, d.now()) + (runInFlight ? sync.apiCalls : 0),
      sync: { ...sync },
      scan: { ...scan },
      backtest: { ...backtest },
      intradayScan: { ...intradayScan },
      intradayStore: { ...intradayStore },
      lastRun: run ? { status: run.status, message: run.message, finished: run.finished } : null,
      banner: bannerFor({ providerName: providerInfo(id).name, needsToken: needsToken(id), hasToken: hasToken(), noticeAccepted, lastRun: run, latestDate: latest, license, addon: d.addon?.() ?? null }),
      engineVersion: cacheVersion(engineOverrides()),
      addonIntraday: addonServes() && readIntradaySource(db) === 'artharaAddon',
      addonServes: addonServes(),
      cryptoLive: cryptoLive(),
      license,
      proResearch: d.hasProResearch ? d.hasProResearch() : isProState(license.state),
      proResearchInstall: { ...proResearchInstall },
      update: d.update(),
      flow: flowView(db),
      arthara: artharaStatus(),
      extraSource: extraSource(),
      invezgo: invezgoStatus(),
      orderflow: orderflowStatus(),
      orderflowLive: orderflowLiveTick,
      ...(d.addonSnapshot ? { addonSnapshot: d.addonSnapshot() } : {}),
    };
  }

  /** The order-flow part of the status, read as `artharaStatus` reads its own. */
  function orderflowStatus(): AppStatus['orderflow'] {
    const of = d.orderflow?.of;
    if (!of) return { ...orderflow, lastAttempt: null, version: orderflowVersion };
    if (!of.open) return { ...idleOrderflow(), lastAttempt: lastKnownOrderflow, version: orderflowVersion };
    try {
      lastKnownOrderflow = lastOrderflowAttempt(of);
      orderflowReadFailing = false;
      return { ...orderflow, lastAttempt: lastKnownOrderflow, version: orderflowVersion };
    } catch (e) {
      if (!orderflowReadFailing) log.warn('could not read the order-flow run outcome', e);
      orderflowReadFailing = true;
      return { ...idleOrderflow(), lastAttempt: lastKnownOrderflow, version: orderflowVersion };
    }
  }

  /** Requests the daily sessions still cost before the quota resets: what a run of history leaves unspent beside the reserve. */
  function dailyNeedOf(resetsAt: string): number {
    const brokers = d.arthara && d.arthara.ax.open ? invezgoBrokers(d.arthara.ax, null).length : 0;
    return dailyNeed(db, brokers || INVEZGO_DEFAULT_BROKERS, d.now(), resetsAt);
  }

  /** One instance, so its in-flight map and retry times outlast one chart. */
  const orderflowOnDemand = d.orderflow
    ? createOrderflowOnDemand({
      db, of: d.orderflow.of, client: () => invezgoClient(), now: d.now, log,
      onStored: () => { orderflowVersion++; push(); },
      onSettled: () => { orderflowVersion++; push(); },
    })
    : null;

  /** The Invezgo part of the status, read as `artharaStatus` reads its own. */
  function invezgoStatus(): AppStatus['invezgo'] {
    if (!d.arthara) return { ...invezgo, lastAttempt: null };
    if (!d.arthara.ax.open) return { ...idleInvezgo(), lastAttempt: lastKnownInvezgo };
    try {
      lastKnownInvezgo = lastInvezgoAttempt(d.arthara.ax);
      invezgoReadFailing = false;
      return { ...invezgo, lastAttempt: lastKnownInvezgo };
    } catch (e) {
      if (!invezgoReadFailing) log.warn('could not read the Invezgo run outcome', e);
      invezgoReadFailing = true;
      return { ...idleInvezgo(), lastAttempt: lastKnownInvezgo };
    }
  }

  /**
   * The Arthara part of the status. A closed or unreadable `arthara.sqlite` must not fail every push: it reads as idle with the
   * last attempt read before, and the first of a run of read failures is logged.
   */
  function artharaStatus(): AppStatus['arthara'] {
    if (!d.arthara) return { ...arthara, lastAttempt: null, flowVersion };
    if (!d.arthara.ax.open) return { ...idleArthara(), lastAttempt: lastKnownAttempt, flowVersion };
    try {
      lastKnownAttempt = lastArtharaAttempt(d.arthara.ax);
      artharaReadFailing = false;
      return { ...arthara, lastAttempt: lastKnownAttempt, flowVersion };
    } catch (e) {
      if (!artharaReadFailing) log.warn('could not read the Arthara run outcome', e);
      artharaReadFailing = true;
      return { ...idleArthara(), lastAttempt: lastKnownAttempt, flowVersion };
    }
  }

  /** Pushes the status. It never throws (a closed window must not fail a sync or a rescan) and logs only the first of a run of failures. */
  function push(): void {
    try {
      d.emit(status());
      pushFailing = false;
    } catch (e) {
      if (!pushFailing) log.warn('status update failed', e);
      pushFailing = true;
    }
  }

  function engineOverrides(): Partial<EngineConfig> {
    return getEngineOverrides(db, reason => {
      if (reason === lastInvalidOverrides) return;
      lastInvalidOverrides = reason;
      log.warn(`stored engine settings ignored: ${reason}`);
    });
  }

  /** The version of the store the add-on's rules build and read; null without the add-on (there are no rules to build with). */
  function currentBacktestVersion(): string | null {
    const runtime = d.proResearch();
    return runtime === null ? null : backtestVersion(runtime.backtestVersion, engineOverrides());
  }

  let syncPushedAt = -Infinity;
  let syncLastPhase: string | null = null;
  function onSyncProgress(p: SyncProgress): void {
    sync = { running: true, phase: p.phase, done: p.done, total: p.total, apiCalls: p.apiCalls };
    const t = performance.now();
    const boundary = p.done === 0 || p.done >= p.total || p.phase !== syncLastPhase;
    if (!boundary && t - syncPushedAt < SCAN_PUSH_MS) return;
    syncPushedAt = t;
    syncLastPhase = p.phase;
    push();
  }

  function onScanProgress(done: number, total: number): void {
    scan = { running: true, done, total };
    const t = performance.now();
    if (done < total && t - scanPushedAt < SCAN_PUSH_MS) return;
    scanPushedAt = t;
    push();
  }

  function onBacktestProgress(done: number, total: number): void {
    backtest = { running: true, done, total };
    const t = performance.now();
    if (done < total && t - backtestPushedAt < SCAN_PUSH_MS) return;
    backtestPushedAt = t;
    push();
  }

  /**
   * The intraday scan's progress callback. It never throws: an exception here would reject the whole scan and discard every
   * stock scanned. It pushes the start, the final count, and otherwise at most every `SCAN_PUSH_MS`.
   */
  const onIntradayProgress = (tf: ScanIntradayTf) => (done: number, total: number): void => {
    try {
      intradayScan = { running: true, tf, done, total };
      const t = performance.now();
      if (done > 0 && done < total && t - intradayPushedAt < SCAN_PUSH_MS) return;
      intradayPushedAt = t;
      push();
    } catch {
      // `push` already never throws; nothing else here may end the scan either.
    }
  };

  /**
   * The Arthara run's progress callback. It never throws: an exception here would end the run as failed. It pushes the first and
   * the final count, and otherwise at most every `SCAN_PUSH_MS`.
   */
  function onArtharaProgress(p: ArtharaProgress): void {
    try {
      arthara = { running: true, calls: p.calls, done: p.done, total: p.total };
      const t = performance.now();
      if (p.done > 0 && p.done < p.total && t - artharaPushedAt < SCAN_PUSH_MS) return;
      artharaPushedAt = t;
      push();
    } catch {
      // `push` already never throws; nothing else here may end the run either.
    }
  }

  function startArthara(): Promise<ArtharaAttempt | null> {
    // A closed database means the app is quitting: nothing new starts.
    if (!d.arthara || !d.arthara.ax.open || artharaRun !== null || invezgoRun !== null || orderflowRun !== null) return Promise.resolve(null);
    // Only the active source's run starts: Arthara's with its key, or the add-on's while it serves.
    const source = extraSource();
    if (source !== 'arthara' && source !== 'artharaAddon') return Promise.resolve(null);
    let client: ArtharaClient | null;
    try {
      client = sourceClient(source);
    } catch (e) {
      log.warn('could not make the Arthara client', e);
      return Promise.resolve(null);
    }
    if (client === null) return Promise.resolve(null);
    // For the add-on this is the stand-in 'addon', which is compared and never sent anywhere.
    const key = activeReadyKey(db, d.safe, addonServes());
    /** A dataset's part goes on only while the key the run started with is still the ready one and that dataset's mode is a sweep mode. */
    const wanted = (dataset: ArtharaDataset): boolean => {
      if (extraSource() !== source || activeReadyKey(db, d.safe, addonServes()) !== key) return false;
      const settings = readArtharaSettings(db);
      return isSweepMode(dataset === 'flow' ? settings.flowMode : settings.brokersMode);
    };
    arthara = { ...idleArthara(), running: true };
    artharaPushedAt = -Infinity;
    push();
    const run = runArthara({ client, ax: d.arthara.ax, db, now: d.now, log, onProgress: onArtharaProgress, wanted })
      .catch((e: unknown) => {
        // `runArthara` never throws; this only keeps the promise from rejecting if it ever did.
        log.error('Arthara run failed', e);
        return null;
      })
      .then(attempt => {
        // Raised before the push below, which carries it.
        if (attempt !== null && attempt.flow > 0) flowVersion++;
        return attempt;
      })
      .finally(() => {
        artharaRun = null;
        arthara = idleArthara();
        push();
      });
    artharaRun = run;
    return run;
  }

  /** Whether fundamentals come from Arthara with a ready key: then the sync takes no IDX snapshot from the price provider. Never throws. */
  function fundamentalsFromArthara(): boolean {
    if (!d.arthara) return false;
    try {
      return readFundamentalsSource(db) === 'arthara' && artharaReadyKey(db, d.safe) !== null;
    } catch (e) {
      log.warn('could not read where fundamentals come from', e);
      return false;
    }
  }

  /**
   * A run that wrote the snapshot info after fundamentals went back to the price provider stamped it with today: it is expired again,
   * so the next sync takes the provider's snapshot. Never throws.
   */
  function expireSnapshotUnlessArthara(): void {
    try {
      if (readFundamentalsSource(db) === 'arthara') return;
      const snap = getSnapshotInfo(db);
      if (snap !== null && snap.date !== 0) setSnapshotInfo(db, { ...snap, date: 0 });
    } catch (e) {
      log.warn('could not expire the company snapshot', e);
    }
  }

  function startFundamentals(): Promise<FundamentalsAttempt | null> {
    // A closed database means the app is quitting: nothing new starts. It takes the Arthara run's slot, so it waits for every run.
    if (!d.arthara || !d.arthara.ax.open || artharaRun !== null || invezgoRun !== null || orderflowRun !== null) return Promise.resolve(null);
    let client: ArtharaClient | null;
    let key: string | null;
    try {
      // Fundamentals come from Arthara whichever source collects broker summary.
      if (readFundamentalsSource(db) !== 'arthara') return Promise.resolve(null);
      key = artharaReadyKey(db, d.safe);
      client = key === null ? null : artharaClient();
    } catch (e) {
      log.warn('could not make the Arthara client', e);
      return Promise.resolve(null);
    }
    if (client === null) return Promise.resolve(null);
    const ax = d.arthara.ax;
    /** The run goes on only while fundamentals come from Arthara and the ready key is the one it started with. */
    const wanted = (): boolean => readFundamentalsSource(db) === 'arthara' && artharaReadyKey(db, d.safe) === key;
    arthara = { ...idleArthara(), running: true };
    artharaPushedAt = -Infinity;
    push();
    const run = runFundamentals({ client, db, ax, now: d.now, log, wanted, onProgress: onArtharaProgress })
      .catch((e: unknown) => {
        // `runFundamentals` never throws; this only keeps the promise from rejecting if it ever did.
        log.error('fundamentals run failed', e);
        return null;
      })
      .then(attempt => {
        // An idle run wrote no snapshot info.
        if (attempt !== null && attempt.ended !== 'idle') expireSnapshotUnlessArthara();
        return attempt;
      })
      .finally(() => {
        artharaRun = null;
        arthara = idleArthara();
        push();
      });
    // The slot's readers only ask whether a run is in flight and wait for it; a fundamentals run is no collector attempt.
    artharaRun = run.then(() => null);
    return run;
  }

  /** The Invezgo run's progress callback: as `onArtharaProgress`, counting sessions. It never throws. */
  function onInvezgoProgress(p: InvezgoProgress): void {
    try {
      const finished = p.done !== invezgo.done || !invezgo.running;
      invezgo = { running: true, calls: p.calls, done: p.done, total: p.total };
      const t = performance.now();
      // A finished session is always pushed; the calls in between at most every `SCAN_PUSH_MS`.
      if (!finished && p.done < p.total && t - invezgoPushedAt < SCAN_PUSH_MS) return;
      invezgoPushedAt = t;
      push();
    } catch {
      // `push` already never throws; nothing else here may end the run either.
    }
  }

  function startInvezgo(part: InvezgoPart = 'all'): Promise<InvezgoAttempt | null> {
    // A closed database means the app is quitting: nothing new starts.
    if (!d.arthara || !d.arthara.ax.open || invezgoRun !== null || artharaRun !== null || orderflowRun !== null) return Promise.resolve(null);
    if (extraSource() !== 'invezgo') return Promise.resolve(null);
    let client: InvezgoClient | null;
    try {
      client = invezgoClient();
    } catch (e) {
      log.warn('could not make the Invezgo client', e);
      return Promise.resolve(null);
    }
    if (client === null) return Promise.resolve(null);
    const key = invezgoReadyKey(db, d.safe);
    const mode = readInvezgoSettings(db).mode;
    /** The run goes on only while Invezgo is the source, and the key and the mode are the ones it started with. */
    const wanted = (): boolean =>
      extraSource() === 'invezgo' && invezgoReadyKey(db, d.safe) === key && readInvezgoSettings(db).mode === mode;
    invezgo = { ...idleInvezgo(), running: true };
    invezgoPushedAt = -Infinity;
    push();
    const run = runInvezgo({ client, ax: d.arthara.ax, db, now: d.now, log, onProgress: onInvezgoProgress, wanted, dailyNeed: dailyNeedOf }, part)
      .catch((e: unknown) => {
        // `runInvezgo` never throws; this only keeps the promise from rejecting if it ever did.
        log.error('Invezgo run failed', e);
        return null;
      })
      .then(attempt => {
        // A finished session stored exact flow: raised before the push below, which carries it.
        if (INVEZGO_FILLS_FLOW && attempt !== null && attempt.sessions > 0) flowVersion++;
        return attempt;
      })
      .finally(() => {
        invezgoRun = null;
        invezgo = idleInvezgo();
        push();
      });
    invezgoRun = run;
    return run;
  }

  /** The order-flow run's progress callback: as `onArtharaProgress`, counting stock-sessions. It never throws. */
  function onOrderflowProgress(part: OrderflowPart): (p: OrderflowProgress) => void {
    return p => {
      try {
        orderflow = { running: true, part, calls: p.calls, done: p.done, total: p.total };
        const t = performance.now();
        if (p.done > 0 && p.done < p.total && t - orderflowPushedAt < SCAN_PUSH_MS) return;
        orderflowPushedAt = t;
        push();
      } catch {
        // `push` already never throws; nothing else here may end the run either.
      }
    };
  }

  function startOrderflow(part: OrderflowPart): Promise<OrderflowAttempt | null> {
    const of = d.orderflow?.of;
    // A closed database means the app is quitting: nothing new starts.
    if (!of || !of.open || orderflowRun !== null || invezgoRun !== null || artharaRun !== null) return Promise.resolve(null);
    if (readOrderflowSettings(db).mode === 'off') return Promise.resolve(null);
    // The add-on collects order flow itself: no paid Invezgo run starts while it is the source, whatever key is saved.
    if (readOrderflowSource(db) !== 'invezgo') return Promise.resolve(null);
    let client: InvezgoClient | null;
    try {
      client = invezgoClient();
    } catch (e) {
      log.warn('could not make the Invezgo client', e);
      return Promise.resolve(null);
    }
    if (client === null) return Promise.resolve(null);
    const key = invezgoReadyKey(db, d.safe);
    /** The run goes on only while order flow is on and the key is the one it started with. It does not depend on the extra-data source. */
    const wanted = (): boolean => readOrderflowSettings(db).mode !== 'off' && readOrderflowSource(db) === 'invezgo' && invezgoReadyKey(db, d.safe) === key;
    orderflow = { ...idleOrderflow(), running: true, part };
    orderflowPushedAt = -Infinity;
    push();
    const run = runOrderflow({ client, of, db, now: d.now, log, onProgress: onOrderflowProgress(part), wanted, dailyNeed: dailyNeedOf }, part)
      .catch((e: unknown) => {
        // `runOrderflow` never throws; this only keeps the promise from rejecting if it ever did.
        log.error('order-flow run failed', e);
        return null;
      })
      .then(attempt => {
        // Raised before the push below, which carries it.
        if (attempt !== null && attempt.stored > 0) orderflowVersion++;
        return attempt;
      })
      .finally(() => {
        orderflowRun = null;
        orderflow = idleOrderflow();
        push();
      });
    orderflowRun = run;
    return run;
  }

  /**
   * The chain's runs, in order. `broker`: the active source's runs are part of it; `flow`: order flow's are. The newest sessions
   * of both come before the history of either, and order-flow history before broker history, because it expires. A run that ended
   * `stopped` or `reserve` ends the chain: the key and the quota are shared, so the next would end the same way.
   */
  async function runChain(o: { broker: boolean; flow: boolean; fundamentals: boolean }): Promise<void> {
    const over = (a: { ended: string } | null): boolean => a?.ended === 'stopped' || a?.ended === 'reserve';
    // Fundamentals first, after a sync only, on Arthara's Financials quota: however it ends, the rest runs as before. A periodic
    // check never starts them, so a run that failed is not tried again (and charged again) every 10 minutes.
    if (o.fundamentals) await startFundamentals();
    const invezgoActive = extraSource() === 'invezgo';
    if (o.broker) {
      if (!invezgoActive) await startArthara();
      else if (over(await startInvezgo('newest'))) return;
    }
    if (o.flow) {
      if (over(await startOrderflow('newest'))) return;
      if (over(await startOrderflow('history'))) return;
    }
    if (o.broker && invezgoActive && extraSource() === 'invezgo') await startInvezgo('history');
  }

  function startChain(o: { broker: boolean; flow: boolean; fundamentals: boolean }): Promise<void> {
    chain ??= runChain(o)
      .catch((e: unknown) => { log.warn('the extra-data runs failed', e); })
      .finally(() => { chain = null; });
    return chain;
  }

  function startExtra(): Promise<void> {
    return startChain({ broker: true, flow: true, fundamentals: true });
  }

  /** Whether the order-flow runs have something to read and nothing holds them back (`shouldStartOrderflow`). */
  function orderflowDue(now: Date): boolean {
    const of = d.orderflow?.of;
    if (!of || !of.open || invezgoClient() === null) return false;
    return shouldStartOrderflow({
      now, ready: true, mode: readOrderflowSettings(db).mode, source: readOrderflowSource(db), running: orderflowRun !== null || invezgoRun !== null || artharaRun !== null,
      missing: orderflowMissing(db, of, now), last: lastOrderflowAttempt(of), clearedAt: orderflowClearedAt,
    });
  }

  /** The 10-minute check of the extra data, one pass (see `maybeExtra`). */
  async function extraPass(ax: Db): Promise<void> {
    try {
      const invezgoActive = extraSource() === 'invezgo';
      // Arthara's evening check first: it may start Arthara's run, which the order-flow runs wait for.
      if (!invezgoActive) await maybeArthara();
      // As in the evening check: a sync in flight is about to store today's session and start its own chain.
      if (syncing !== null || isSyncRunning() || syncAfterScan !== null) return;
      const now = d.now();
      const broker = invezgoActive && invezgoClient() !== null && shouldStartInvezgo({
        now, ready: true, mode: readInvezgoSettings(db).mode, running: invezgoRun !== null || artharaRun !== null || orderflowRun !== null,
        missing: invezgoMissing(db, ax, now), last: lastInvezgoAttempt(ax), clearedAt: invezgoClearedAt,
      });
      const flow = orderflowDue(now);
      if (broker || flow) await startChain({ broker, flow, fundamentals: false });
    } catch (e) {
      log.warn('the extra-data check failed', e);
    }
  }

  function maybeExtra(): Promise<void> {
    if (!d.arthara || !d.arthara.ax.open) return Promise.resolve();
    if (chain !== null) return chain;
    invezgoCheck ??= extraPass(d.arthara.ax).finally(() => { invezgoCheck = null; });
    return invezgoCheck;
  }

  /** The evening check's one pass (see `maybeArthara`). */
  async function eveningPass(ax: Db): Promise<void> {
    try {
      // A sync in flight (or one an intraday scan holds back) is about to store today's session and start its own run;
      // a run started before that would plan without the session. A later tick asks.
      if (syncing !== null || isSyncRunning() || syncAfterScan !== null) return;
      const source = extraSource();
      if (source !== 'arthara' && source !== 'artharaAddon') return;
      const now = d.now();
      const lastAsOf = lastArtharaAttempt(ax)?.asOf ?? null;
      const settings = readArtharaSettings(db);
      const modes = { brokers: settings.brokersMode, flow: settings.flowMode };
      const ask = shouldAskEvening({
        now, sweeping: isSweepMode(modes.brokers) || isSweepMode(modes.flow), running: artharaRun !== null, lastAsOf,
        doneFor: eveningDoneFor,
      });
      if (!ask) return;
      const client = sourceClient(source);
      if (client === null) return;
      let eod;
      try {
        eod = await client.eodStatus();
      } catch (e) {
        log.warn(`Arthara EOD status failed: ${messageOf(e)}`);
        return;
      }
      const today = wibDate(now);
      if (!eod.tradingDay) {
        eveningDoneFor = today;
        return;
      }
      // A run sees the oldest as-of among the swept datasets; none starts while one of them has none yet. When brokers is published
      // before flow, the run sees the older flow as-of, the session is not reached, and a later tick runs again once flow caught up.
      const seen = seenAsOf(eod.asOf, modes);
      if (seen === null || (lastAsOf !== null && seen <= lastAsOf)) return;
      const attempt = await startArthara();
      if (attempt?.asOf != null && eod.session !== null && attempt.asOf >= eod.session) eveningDoneFor = today;
      // A run that stopped or failed would only fail again every 10 minutes: the check is over for today (a sync still starts its own).
      if (attempt?.ended === 'stopped' || attempt?.ended === 'failed') eveningDoneFor = today;
    } catch (e) {
      log.warn('the Arthara evening check failed', e);
    }
  }

  /** One evening check at a time: a call while one runs shares it. */
  function maybeArthara(): Promise<void> {
    if (!d.arthara || !d.arthara.ax.open) return Promise.resolve();
    eveningCheck ??= eveningPass(d.arthara.ax).finally(() => { eveningCheck = null; });
    return eveningCheck;
  }

  async function scanIntraday(tf: ScanIntradayTf, minAvgValue: number): Promise<IntradayScanOutcome> {
    if (syncing !== null || isSyncRunning()) throw new Error(SCAN_AFTER_SYNC);
    // The runner refuses a second scan too, but this one must not touch the running scan's state on the way.
    if (intradayEnded !== null) throw new Error(SCAN_RUNNING);
    let finish!: () => void;
    intradayEnded = new Promise<void>(resolve => { finish = resolve; });
    intradayPushedAt = -Infinity;
    try {
      // The runner reports (0, total) synchronously as it starts, which sets the status running; a refused run never does.
      return await resolveIntradayScanner().run(tf, minAvgValue, onIntradayProgress(tf));
    } finally {
      // Idle before `finish`, so a Sync now waiting for the scan finds none running.
      intradayEnded = null;
      intradayScan = idleIntradayScan();
      push();
      finish();
    }
  }

  /**
   * The 1h scan, then the 4h one, once the pattern rescan is done. Without the add-on, or with a provider that serves no intraday
   * bars, there is nothing to scan. Each keeps the floor of the timeframe's last scan, so a user's own choice holds. A sync or a
   * scan the user started meanwhile goes first and ends the pass (that sync starts its own), as does a scan that did not finish:
   * one the user stopped, or one Yahoo cut off. It never throws.
   */
  async function scanAfterSync(): Promise<void> {
    while (scanning !== null) await scanning;
    for (const tf of SCAN_INTRADAY_TFS) {
      if (d.proResearch() === null || intradayRefusal() !== null) return;
      if (syncing !== null || isSyncRunning() || syncAfterScan !== null || intradayEnded !== null) return;
      try {
        const r = await scanIntraday(tf, getIntradayScan(db, tf)?.minAvgValue ?? INTRADAY_SCAN_DEFAULT_VALUE);
        log.info(`intraday scan after the sync: ${tf} ${r.ended}, ${r.scanned} of ${r.total} scanned, ${r.failed} failed`);
        if (r.ended !== 'done') return;
      } catch (e) {
        log.warn(`intraday scan after the sync: ${tf} failed`, e);
        return;
      }
    }
  }

  /**
   * Starts the intraday store run, or returns the one in flight. It saves the run's outcome as the last run, logs it, resets the
   * status and pushes once it ends, whatever that end is. A run rejecting with `STORE_RUNNING` is ignored.
   */
  function startStore(): Promise<void> {
    if (storeRunner === null || d.intradayStore === undefined || storeEnded !== null) return storeEnded ?? Promise.resolve();
    const store = d.intradayStore.store;
    let finish!: () => void;
    const ended = new Promise<void>(resolve => { finish = resolve; });
    storeEnded = ended;
    intradayStorePushedAt = -Infinity;
    void (async () => {
      try {
        const outcome = await storeRunner.run();
        try {
          setStoreStamp(store, 'lastRun', JSON.stringify({ ...outcome, at: d.now().getTime() }));
        } catch (e) {
          log.warn('could not record the intraday store run', e);
        }
        log.info(`intraday store: ${outcome.ended}, ${outcome.series} series, ${outcome.stored} bars, ${outcome.failed} failed`);
      } catch (e) {
        if (messageOf(e) !== STORE_RUNNING) log.warn('the intraday store run failed', e);
      } finally {
        storeEnded = null;
        intradayStore = idleIntradayStore();
        push();
        finish();
      }
    })();
    return ended;
  }

  /** The store run after the post-sync scans, when it is on and Pro Research is unlocked. Never throws. */
  async function storeAfterSync(): Promise<void> {
    try {
      if (getSetting(db, KEYS.intradayStore) !== 'on') return;
      if (d.proResearch() === null) return;
      if (d.intradayStore === undefined) return;
      if (syncing !== null || isSyncRunning() || scanning !== null || syncAfterScan !== null || intradayEnded !== null) return;
      await startStore();
    } catch (e) {
      log.warn('the intraday store after the sync failed', e);
    }
  }

  /** Turns the intraday store on or off, starting a run now when no sync or scan is in flight and stopping one when turned off. */
  function setIntradayStore(enabled: boolean): void {
    if (enabled) setSetting(db, KEYS.intradayStore, 'on');
    else deleteSetting(db, KEYS.intradayStore);
    if (enabled) {
      if (syncing === null && !isSyncRunning() && scanning === null && intradayEnded === null && scansAfterSync === null) {
        void startStore();
      }
    } else if (storeEnded !== null) {
      storeRunner?.stop();
    }
    push();
  }

  /** The intraday store's view for Settings: its switch, why it cannot fetch now, and what is stored. */
  function intradayStoreView(): SettingsView['intradayStore'] {
    const enabled = getSetting(db, KEYS.intradayStore) === 'on';
    const dep = d.intradayStore;
    if (dep === undefined) {
      return {
        enabled, available: false, refusal: INTRADAY_STORE_UNOPENED, stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null },
        bytes: 0, source: null, lastRun: null,
      };
    }
    const summary = storeSummary(dep.store);
    const { arthara, yahoo } = summary.sources;
    const source: SettingsView['intradayStore']['source'] = arthara === 0 && yahoo === 0 ? null : arthara >= yahoo ? 'arthara' : 'yahoo';
    let lastRun: SettingsView['intradayStore']['lastRun'] = null;
    const stamp = getStoreStamp(dep.store, 'lastRun');
    if (stamp !== null) {
      try {
        const parsed = JSON.parse(stamp) as unknown;
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) lastRun = parsed as SettingsView['intradayStore']['lastRun'];
      } catch {
        lastRun = null;
      }
    }
    const sizeOf = (file: string): number => {
      try {
        return statSync(file).size;
      } catch {
        return 0;
      }
    };
    const refusal = dep.arthara() === null ? intradayRefusal() : null;
    return {
      enabled,
      available: d.proResearch() !== null,
      refusal,
      stocks: summary.stocks,
      firstDay: summary.firstDay,
      firstDays: summary.firstDays,
      bytes: sizeOf(dep.file) + sizeOf(`${dep.file}-wal`),
      source,
      lastRun,
    };
  }

  /** One pass at a time: a sync that ends while a pass still waits for the rescan is covered by that pass. */
  function startScansAfterSync(): void {
    scansAfterSync ??= scanAfterSync().then(() => storeAfterSync()).finally(() => { scansAfterSync = null; });
  }

  async function syncOnce(id: ProviderId, token: string, live: boolean): Promise<SyncOutcome> {
    sync = { running: true, phase: null, done: 0, total: 0, apiCalls: 0 };
    push();
    const provider = d.makeProvider(id, token);
    // Crypto may download from a provider of its own: only once its data notice is agreed to; until then the active provider serves CC.
    const ccId = cryptoProviderId();
    const ccProvider = ccId !== id && isNoticeAccepted(db, ccId) ? d.makeProvider(ccId, tokenFor(ccId) ?? '') : undefined;
    let r: SyncResult;
    // Only now: a provider this build lacks throws above, which must not leave the run marked as going.
    runInFlight = true;
    try {
      r = await runSync({ db, dbWorker: d.dbWorker, provider, ...(ccProvider === undefined ? {} : { ccProvider }), now: d.now, log: d.log, onProgress: onSyncProgress, flow: d.makeFlow() }, { live });
    } finally {
      runInFlight = false;
    }
    // Before the rescan starts the worker writing: a second writer would restart the online backup over and over.
    // Start-up takes the day's backup too; when it exists already this is a no-op.
    if (r.status === 'ok' || r.status === 'partial') {
      // Evaluate any open live paper positions / pending orders against newly synced bars before the daily backup.
      try {
        const fills = evaluateOpenPaperTickers(db, d.now().getTime(), d.journal);
        d.paperSwept?.();
        if (fills.length > 0) log.info(`paper trading: ${fills.length} triggered fill(s) after sync`);
      } catch (e) {
        log.warn('paper trading evaluation failed', e);
      }
      // Run daily backups off the main thread in the DB/Sync worker when available (keeps PRAGMA quick_check off main).
      const runDailyBackup = (target: Db, kind: 'market' | 'orderflow' | 'journal' | 'intraday'): Promise<string | null> =>
        d.dbWorker && target.name && target.name !== ':memory:'
          ? d.dbWorker.dailyBackup(target.name, d.backupDir, d.now(), kind)
          : dailyBackup(target, d.backupDir, d.now(), kind);
      await Promise.all([
        runDailyBackup(db, 'market').catch((e: unknown) => {
          log.warn('daily backup failed', e);
        }),
        d.orderflow?.of.open
          ? runDailyBackup(d.orderflow.of, 'orderflow').catch((e: unknown) => {
            log.warn('daily backup of the order flow failed', e);
          })
          : Promise.resolve(),
        d.journal?.open
          ? runDailyBackup(d.journal, 'journal').catch((e: unknown) => {
            log.warn('daily backup of the trading journal failed', e);
          })
          : Promise.resolve(),
        d.intradayStore?.store.open
          ? runDailyBackup(d.intradayStore.store, 'intraday').catch((e: unknown) => {
            log.warn('daily backup of the intraday store failed', e);
          })
          : Promise.resolve(),
      ]);
      // The screener's market cap, EPS and dividend yield; at most once a day and never a sync failure.
      sync = { ...sync, phase: 'company data', done: 0, total: 0 };
      push();
      // Pass runId: 0 to concurrent refreshes and record the combined delta once so concurrent calls on `provider` are never double-counted.
      const snapCallsBefore = provider.callsUsed;
      const snapshotDeps = { db, provider, now: d.now, log, runId: 0 };
      // With fundamentals from Arthara and a ready key, the IDX figures come from the fundamentals run after the sync instead.
      // The US snapshot is EODHD's screener alone; Yahoo has none. Run both markets concurrently when both apply.
      const snaps: Promise<unknown>[] = [];
      if (!fundamentalsFromArthara()) snaps.push(refreshSnapshot(snapshotDeps, 'IDX'));
      if (id === 'eodhd') snaps.push(refreshSnapshot(snapshotDeps, 'US'));
      await Promise.all(snaps);
      const snapCalls = provider.callsUsed - snapCallsBefore;
      if (r.runId > 0 && snapCalls > 0) {
        try {
          addRunCalls(db, r.runId, snapCalls);
        } catch (e) {
          log.warn('could not record the snapshot calls', e);
        }
      }
    }
    // After every outcome: a run that failed part-way may have stored bars.
    void requestRescan();
    // Not awaited: the sync's outcome never waits for the extra data.
    void startExtra();
    const status: SyncOutcomeStatus = r.status === 'running' || r.status === 'interrupted' ? 'failed' : r.status;
    return { status, message: r.message };
  }

  function syncNow(opts?: { live?: boolean }): Promise<SyncOutcome> {
    if (syncing) return syncing;
    // The store stops before a sync: its calls finish, then the sync starts, once however often it was asked for.
    if (storeEnded !== null) {
      storeRunner?.stop();
      const ended = storeEnded;
      syncAfterScan ??= ended.then(() => {
        syncAfterScan = null;
        return syncNow(opts);
      });
      return syncAfterScan;
    }
    // The scan and the sync stay apart: the sync starts when the scan ends, once however often it was asked for.
    if (intradayEnded !== null) {
      const ended = intradayEnded;
      syncAfterScan ??= ended.then(() => {
        syncAfterScan = null;
        return syncNow(opts);
      });
      return syncAfterScan;
    }
    const id = activeProvider();
    if (!isNoticeAccepted(db, id)) return Promise.resolve({ status: 'no_notice', message: noticeText(providerInfo(id).name) });
    const token = tokenFor(id);
    tokenKnown = token !== null;
    if (token === null) return Promise.resolve({ status: 'no_token', message: noTokenText(providerInfo(id).name) });
    const run = syncOnce(id, token, opts?.live === true).finally(() => {
      syncing = null;
      sync = idleSync();
      push();
    });
    syncing = run;
    // Not awaited: the sync's outcome never waits for the scans. Only once `syncing` is clear, as a scan refuses to start before.
    void run.then(r => { if (r.status === 'ok' || r.status === 'partial') startScansAfterSync(); }, () => {});
    return run;
  }

  async function maybeAutoSync(): Promise<SyncOutcome | null> {
    // Live bars of an earlier day (the app was closed before the final sync) must not pass for today's; the patterns scanned
    // on them go stale. A failed prune must not cost this check its auto-sync.
    try {
      if (pruneLiveBars(db, latestDate(db), wibDate(d.now())) > 0) {
        push();
        void requestRescan();
      }
    } catch (e) {
      log.warn('could not prune live bars', e);
    }
    const due = shouldAutoSync({
      now: d.now(),
      autoTime: getSetting(db, KEYS.autoTime),
      latestDate: latestDate(db),
      lastAutoAt,
      lastRunStatus: lastRun(db)?.status ?? null,
      // A provider whose notice is not agreed to cannot sync, just as one without a token cannot.
      hasToken: hasToken() && isNoticeAccepted(db, activeProvider()),
      // A running intraday scan counts as a sync in progress: the check comes again after it.
      syncing: syncing !== null || isSyncRunning() || intradayEnded !== null,
    });
    if (!due) return null;
    const at = d.now();
    const outcome = await syncNow();
    if (outcome.status !== 'network_error') lastAutoAt = at;
    return outcome;
  }

  /**
   * Rescan passes until no request is pending. It never throws, and it clears `scanning` in the same step as its last look
   * at `again`, so a request can never land after that look and be dropped.
   */
  async function rescanPasses(finish: () => void): Promise<void> {
    do {
      again = false;
      scan = { running: true, done: 0, total: 0 };
      scanPushedAt = -Infinity;
      push();
      try {
        const o = engineOverrides();
        const r = await d.worker.rescan(cacheVersion(o), o, onScanProgress);
        log.info(`pattern rescan: ${r.scanned} scanned, ${r.failed} failed`);
      } catch (e) {
        log.error('pattern rescan failed', e);
      }
    } while (again);
    scanning = null;
    scan = idleScan();
    push();
    finish();
    void requestBacktest();
  }

  /**
   * Backtest passes until no request is pending. Without the add-on there is nothing to build, so no pass runs.
   * It never throws, and it clears `building` in the same step as its last look at `againBacktest`, as `rescanPasses` does.
   */
  async function backtestPasses(finish: () => void): Promise<void> {
    do {
      againBacktest = false;
      const version = currentBacktestVersion();
      // The add-on went away between passes: nothing is left to build with.
      if (version === null) break;
      backtest = { running: true, done: 0, total: 0 };
      backtestPushedAt = -Infinity;
      push();
      try {
        const o = engineOverrides();
        const r = await d.worker.backtest(version, o, onBacktestProgress);
        log.info(`backtest build: ${r.built} built, ${r.failed} failed`);
      } catch (e) {
        log.error('backtest build failed', e);
      }
    } while (againBacktest);
    building = null;
    backtest = idleBacktest();
    push();
    finish();
  }

  /** One backtest build at a time: a request while one runs is folded into a single follow-up pass. The first pass starts synchronously. */
  function requestBacktest(): Promise<void> {
    // Without the add-on no pass starts: the store's reads answer what is there.
    if (currentBacktestVersion() === null) return Promise.resolve();
    if (building) {
      againBacktest = true;
      return building;
    }
    let finish!: () => void;
    building = new Promise<void>(resolve => { finish = resolve; });
    const current = building;
    void backtestPasses(finish);
    return current;
  }

  /** One rescan at a time: a request while one runs is folded into a single follow-up pass. The first pass starts synchronously. */
  function requestRescan(): Promise<void> {
    if (scanning) {
      again = true;
      return scanning;
    }
    let finish!: () => void;
    scanning = new Promise<void>(resolve => { finish = resolve; });
    const current = scanning;
    void rescanPasses(finish);
    return current;
  }

  return {
    status,
    pushStatus: push,
    setProResearchInstall(state) {
      proResearchInstall = state;
      push();
    },
    provider: activeProvider,
    setProvider(id) {
      if (syncing !== null || isSyncRunning()) throw new Error('Wait for the sync to finish before switching the data provider.');
      if (intradayEnded !== null) throw new Error(SWITCH_AFTER_SCAN);
      if (id === activeProvider()) return;
      setActiveProvider(db, id);
      // The stored company data is the old provider's: the next sync fetches the new one's even if today's was fetched already.
      const snap = getSnapshotInfo(db);
      if (snap !== null) setSnapshotInfo(db, { ...snap, date: 0 });
      tokenKnown = null;
      d.log.setSecrets(logSecrets(db, d.safe));
      push();
    },
    noticeAccepted: (id = activeProvider()) => isNoticeAccepted(db, id),
    acceptNotice(id) {
      acceptNotice(db, id);
      push();
    },
    hasToken,
    saveToken(token) {
      const id = activeProvider();
      if (!needsToken(id)) throw new Error(`${providerInfo(id).name} needs no API token.`);
      tokenKnown = null;
      const t = saveToken(db, d.safe, id, token);
      d.log.setSecrets(logSecrets(db, d.safe, t));
      push();
    },
    clearToken() {
      const id = activeProvider();
      clearToken(db, id);
      tokenKnown = !needsToken(id);
      d.log.setSecrets(logSecrets(db, d.safe, null));
      push();
    },
    syncNow,
    maybeAutoSync,
    requestRescan,
    requestBacktest,
    ensureFresh: code => onDemand.ensureFresh(code),
    loadIntraday: (code, tf) => intraday.load(code, tf),
    takerDays,
    cryptoLive,
    async cryptoVenue(code) {
      const provider = cryptoExchange();
      if (typeof provider === 'string') throw new Error(provider);
      if (provider.venueOf === undefined) throw new Error(NEEDS_CRYPTO_LIVE);
      return provider.venueOf(code);
    },
    refreshStatus: () => push(),
    scanIntraday,
    stopIntradayScan: () => activeIntradayScanner?.stop(),
    setIntradayStore,
    intradayStoreView,
    backtestVersion: currentBacktestVersion,
    engineOverrides,
    setEngineOverrides(o) {
      const v = setEngineOverrides(db, o);
      void requestRescan();
      return v;
    },
    startExtra,
    maybeExtra,
    startOrderflow,
    orderflowChanged() {
      orderflowClearedAt = Math.floor(d.now().getTime() / 1000);
      push();
    },
    orderflowLive() {
      orderflowLiveTick++;
      push();
    },
    ensureOrderflow: code => (orderflowOnDemand ? orderflowOnDemand.ensure(code) : Promise.resolve()),
    orderflowFetching: code => orderflowOnDemand?.fetching(code) ?? false,
    startInvezgo,
    invezgoClient,
    invezgoChanged() {
      cachedInvezgo = undefined;
      invezgoClearedAt = Math.floor(d.now().getTime() / 1000);
      // The key is order flow's too.
      orderflowClearedAt = invezgoClearedAt;
      d.log.setSecrets(logSecrets(db, d.safe));
      push();
    },
    startArthara,
    startFundamentals,
    maybeArthara,
    ensureBrokers: code => (artharaOnDemand ? artharaOnDemand.ensureBrokers(code) : Promise.resolve({ state: 'off' })),
    ensureFlow: code => (artharaOnDemand ? artharaOnDemand.ensureFlow(code) : Promise.resolve({ state: 'off' })),
    flowVersion: () => flowVersion,
    flowModeChanged: flowStored,
    artharaClient,
    artharaChanged() {
      cachedClient = undefined;
      d.log.setSecrets(logSecrets(db, d.safe));
      push();
    },
    async whenIdle() {
      const onDemand = (): Promise<unknown> | null => orderflowOnDemand?.idle() ?? null;
      while (syncing || scanning || building || intradayEnded || storeEnded || syncAfterScan || scansAfterSync || artharaRun || eveningCheck || invezgoRun || invezgoCheck || orderflowRun || chain || onDemand()) {
        await (syncing ?? scanning ?? building ?? intradayEnded ?? storeEnded ?? syncAfterScan ?? scansAfterSync ?? artharaRun ?? eveningCheck ?? invezgoRun ?? invezgoCheck ?? orderflowRun ?? chain ?? onDemand());
      }
    },
  };
}
