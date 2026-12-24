// The main-process half of the typed IPC contract: one handler per `IdxInvoke` method, built on the controller and the data
// layer. It never imports Electron: the dialogs, the restart and the safeStorage arrive as dependencies.
// The token stays in this process. Handlers only ever answer with `maskToken(...)`, and no error here is built from the
// token the renderer sent.
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { aggregate, resolveConfig } from '../../engine';
import { ARTHARA_BATCH, BROKER_DESKS, BROKER_WINDOWS, type ArtharaAccount, type BrokerSummaryPayload } from '../../shared/arthara';
import { ADDON_IDS } from '../../shared/addon-sdk';
import { ENTITLEMENT_IDS } from '../../shared/entitlements';
import { isFundamentalsSource } from '../../shared/fundamentals';
import { fundamentalsView, readFundamentalsSource, writeFundamentalsSource } from '../arthara/fundamentals';
import { parseBacktestFilter, parseBacktestGroup } from '../../shared/backtest';
import {
  parseClosePositionRequest, parseEvaluateBarsRequest, parseModifyOrderRequest, parsePlaceOrderRequest,
  parseResetAccountRequest, parseTradeJournalPatch, parseUpdateBracketsRequest,
} from '../../shared/paper';
import { parseCreatePaperBookInput, parsePaperBookSettingsPatch } from '../../shared/trading/parse';
import { normalizeTradeMetadataPatch } from '../../shared/trading/journal-meta';
import { JOURNAL_TIMEFRAMES, type JournalTimeframe } from '../../shared/trading/journal-types';
import { parseStrategyRequest } from '../../shared/strategy';
import { dayOf, laterKey } from '../../shared/bar-time';
import { isCode } from '../../shared/codes';
import { INDEX_CODE } from '../../shared/data-types';
import { artharaReadyKey, clearArtharaKey, readArtharaSettings, saveArtharaKey, writeArtharaSettings } from '../arthara/settings';
import { brokerSummary } from '../arthara/summary';
import { newestSessions } from '../arthara/universe';
import { artharaView } from '../arthara/view';
import type { InvezgoAccount } from '../../shared/invezgo';
import { activeBrokersOn, activeReadyKey, extraFlowKey } from '../invezgo/active';
import { clearInvezgoKey, readExtraSource, saveInvezgoKey, writeExtraSource, writeInvezgoSettings } from '../invezgo/settings';
import { invezgoView } from '../invezgo/view';
import { chartBook } from '../book/chart';
import type { BookWatch } from '../book/book-watch';
import { chartOrderflow } from '../orderflow/chart';
import type { LiveOrderflowDay } from '../arthara-addon/orderflow-live';
import { writeOrderflowSettings, writeOrderflowSource } from '../orderflow/settings';
import { orderflowView } from '../orderflow/view';
import type { ChartOrderflow } from '../../shared/orderflow';
import { chartFlow } from '../flow/chart';
import { disableFlow, enableFlow, flowView, isFlowOn } from '../flow/settings';
import { idxSessionOpen } from '../../shared/idx-session';
import { isIntradaySource, isIntradayTf, isScanIntradayTf, type IntradayTf } from '../../shared/intraday';
import { isMarket, marketOf, type Market } from '../../shared/markets';
import { isChartTf, type ChartPayload, type ChartRequest, type IdxInvoke, type LiveFocus, type McpView, type ReplaySessionRecord, type RestoreResult, type ScannerList, type ScannerRow, type SettingsView, type TickerItem } from '../../shared/ipc';
import type { LicenseLink } from '../../shared/license';
import { CRYPTO_PROVIDER, isMainProvider, isProviderId } from '../../shared/providers';
import { screenerBrokers, withBrokerMetrics } from '../screener/broker-metrics';
import { screenerFlow } from '../screener/flow-metrics';
import { parseScreens, type Screen, type ScreenerPayload, type ScreenerRow, type SnapshotInfo } from '../../shared/screener';
import {
  DEFAULT_SECTOR_LEVEL, DEFAULT_SECTOR_MIN_VALUE, isSectorLevel, isSectorMinValue, type SectorLevel, type SectorMinValue, type SectorPayload,
  type SectorResult,
} from '../../shared/sectors';
import type { AddonInstaller } from '../addons/installer';
import { readPanelHtml } from '../addons/panel-page';
import type { AddonRegistry } from '../addons/registry';
import type { AccountService } from '../auth/service';
import type { Controller } from '../controller';
import { backupTo, journalSibling, orderflowSibling } from '../db/backup';
import type { Bar } from '../../shared/types';
import { brokerNameMap, CLASSIFICATION_STAMP, coverageStamp, getStamp, listBrokerMetrics } from '../db/arthara';
import {
  LIST_MOVES, isBrokerCode, type BrokerRotationComputation, type BrokerRotationOverview, type Move, type RotationBrokerPayload, type RotationStock,
  type RotationStockPayload, type RotationStockRow, type RotationUnavailable,
} from '../../shared/broker-rotation';
import { dayFactors, displayDate, getBars, latestDate, liquidityStats20, recentAdjustedBars } from '../db/bars';
import { AUTO_TRENDLINE_LOOKBACK, summarizeTrend, type ScannerTrend } from '../../shared/trend';
import { liveAsOfByCode, liveFor, liveInfo } from '../db/live';
import { SPARK_BARS, watchQuote, type WatchQuote } from '../../shared/watch-quote';
import { getSnapshotInfo, setSnapshotInfo } from '../db/companies';
import { checkDbFile, type Db } from '../db/open';
import { clearPatterns, getIntradayScan, listPatterns } from '../db/patterns';
import type { PriceAlerts } from '../alerts';
import { getJson, getSetting, setJson, setSetting } from '../db/settings';
import { lastRun } from '../db/sync-runs';
import { listTickers as storedTickers, tickerName, UNIVERSE_TYPE } from '../db/tickers';
import { cacheVersion } from '../engine-settings';
import { LICENSE_LINKS } from '../license/config';
import type { Log } from '../log';
import { adjustIntraday } from '../intraday/adjust';
import { readIntradaySource } from '../intraday/source';
import { ProRequiredError, requirePro } from '../license/gate';
import type { LicenseService } from '../license/service';
import type { AddonStatus } from '../arthara-addon/status';
import type { McpSnippets } from '../mcp/snippets';
import { sameFile } from '../paths';
import { acceptedNotices, cryptoSource, getCryptoProvider, setCryptoProvider } from '../provider-settings';
import type { CryptoLive } from '../crypto-live/live';
import { dayDelta, intradayDelta } from '../crypto-live/orderflow';
import { utcDay } from '../../shared/crypto-live';
import { loadToken, maskToken, type SafeStorageLike } from '../secrets';
import {
  activatePaperBook, archivePaperBook, cancelPaperOrder, closePaperPosition, createPaperBook, evaluatePaperTicker,
  getPaperSnapshot, modifyPaperOrder, placePaperOrder, resetPaperAccount, updatePaperBookSettings, updatePaperBrackets,
  updatePaperTradeJournal,
} from '../paper/service';
import { deleteReplaySession, listReplaySessions, loadReplaySession, saveReplaySession } from '../paper/replay-sessions';
import { journalDbFor } from '../trading/context';
import {
  archiveJournalPlaybook,
  getJournalBook,
  listJournalBooks,
  listJournalPlaybooks,
  saveJournalPlaybook,
  saveJournalTradeChecklist,
  updateJournalTradeMeta,
} from '../trading/journal-service';
import { KEYS } from '../settings-keys';
import type { PaperWatch } from '../paper/live-watch';
import type { LiveBridgeServer } from '../live-bridge/server';
import { readLiveBridgeConfig, writeLiveBridgeConfig } from '../live-bridge/settings';
import { CLOSE_HOUR_WIB } from '../sync/config';
import { wibDate } from '../sync/dates';
import { DEFAULT_AUTO_SYNC_TIME, parseHhMm } from '../sync-trigger';
import type { UpdateService } from '../update/service';
import type { DbWorkerClient } from '../db-worker-client';
import type { WorkerClient } from '../worker-client';

export type FileFilter = { name: string; extensions: string[] };
export type Dialogs = {
  saveFile(defaultName: string, filters: FileFilter[]): Promise<string | null>;
  openFile(filters: FileFilter[]): Promise<string | null>;
  openDirectory?(): Promise<string | null>;
  confirm(message: string, detail: string): Promise<boolean>;
  /** Opens `url` in the user's browser. */
  openExternal(url: string): Promise<void>;
};
export type HandlerDeps = {
  db: Db;
  /** Trading journal database; absent in minimal tests, which resolve the sibling journal lazily. */
  journalDb?: Db | null;
  /** The Arthara database; null when the app runs without Arthara, which leaves `SettingsView.arthara` null. */
  ax: Db | null;
  /** The order-flow database; null or absent when the app runs without it, which leaves `SettingsView.orderflow` null. */
  of?: Db | null;
  /** Today's order flow the add-on's stream has built for a ticker; null for one it has none of, and always while the stream is off. */
  liveOrderflow?: (code: string) => LiveOrderflowDay | null;
  ctrl: Controller;
  log: Log;
  worker: WorkerClient;
  /** Optional dedicated DB/Sync worker to offload manual backups & integrity checks off the main thread. */
  dbWorker?: DbWorkerClient;
  dialogs: Dialogs;
  safe: SafeStorageLike;
  appVersion: string;
  noticesFile: string;
  now: () => Date;
  license: Pick<LicenseService, 'view' | 'isPro' | 'activate' | 'claim' | 'activateDeveloper' | 'release' | 'refresh' | 'signOut'>;
  /** The Arthara live data add-on's state; `serves()` is also what the live-data handlers ask. */
  addon: AddonStatus;
  update: Pick<UpdateService, 'check' | 'install' | 'setAuto'>;
  /** Quits and relaunches the app with `restoreFrom` to replace the database at start-up. */
  restart: (restoreFrom: string) => void;
  /** The MCP pipe: `setEnabled` opens or closes it, `lastUsed` is the last tool call, `snippets` what Settings shows to paste. */
  mcp: { setEnabled(on: boolean): Promise<void>; lastUsed(): Date | null; snippets: McpSnippets };
  /** Optional local 127.0.0.1 HTTP live feed server (absent in tests that don't exercise it). */
  liveBridge?: LiveBridgeServer;
  /** Checks open paper positions and orders against live quotes; absent where nothing streams. */
  paperWatch?: Pick<PaperWatch, 'changed' | 'seenAt'>;
  /** The user's price alerts. */
  alerts?: Pick<PriceAlerts, 'list' | 'create' | 'remove'>;
  /** Follows the watchlist's order books; absent where nothing streams. */
  bookWatch?: Pick<BookWatch, 'changed' | 'readings'>;
  /** Crypto's live prices and order books from the exchanges; absent where nothing streams. */
  cryptoLive?: Pick<CryptoLive, 'changed' | 'snapshot'>;
  /** Takes the open chart's focus for the Arthara add-on's stream; absent where there is no stream. */
  setLiveFocus?: (f: LiveFocus) => void;
  /** Unified Add-on Registry; absent in minimal test harnesses that do not exercise add-ons. */
  addons?: AddonRegistry;
  /** Optional external Add-on Registry catalog/installer client. */
  addonInstaller?: AddonInstaller;
  /** Optional v2 Chartwizard Account service; absent in minimal test harnesses. */
  account?: AccountService;
};

const CSV_FILTER: FileFilter[] = [{ name: 'CSV', extensions: ['csv'] }];
const SQLITE_FILTER: FileFilter[] = [{ name: 'SQLite database', extensions: ['sqlite'] }];
const isLicenseLink = (v: unknown): v is LicenseLink => typeof v === 'string' && Object.hasOwn(LICENSE_LINKS, v);

function checkSectorMinValue(v: unknown): asserts v is SectorMinValue {
  if (!isSectorMinValue(v)) throw new Error('Liquidity threshold must be Rp500M, Rp1B or Rp5B');
}

function checkSectorLevel(v: unknown): asserts v is SectorLevel {
  if (!isSectorLevel(v)) throw new Error('Level must be sector, subsector or industry');
}

/**
 * The watchlist as stored. A row that is not JSON, or not a list of codes (hand-edited), reads as empty rather than failing the
 * settings; any other error (a real database failure) is not hidden.
 */
export function readWatchlist(db: Db): string[] {
  let stored: unknown;
  try {
    stored = getJson<unknown>(db, KEYS.watchlist);
  } catch (e) {
    if (e instanceof SyntaxError) return [];
    throw e;
  }
  return Array.isArray(stored) && stored.every(isCode) ? stored : [];
}

/** Whether `file` is the database file the app has open, under any name (a hard link, another spelling). */
function isOpenDbFile(db: Db, file: string): boolean {
  return sameFile(file, db.name);
}

/**
 * Whether `file` is a healthy Chartwizard database: it passes `checkDbFile`, has the app's migrations applied and holds the bars
 * table. A file that cannot be opened or read is not one, so the user hears 'invalid' instead of a rejected call.
 */
function isIdxBackup(file: string): boolean {
  let probe: Database.Database | undefined;
  try {
    if (checkDbFile(file) !== 'ok') return false;
    probe = new Database(file, { readonly: true, fileMustExist: true });
    const version = probe.pragma('user_version', { simple: true }) as number;
    const bars = probe.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bars_daily'`).pluck().get();
    return version >= 1 && bars !== undefined;
  } catch {
    return false;
  } finally {
    probe?.close();
  }
}

/** More codes than any watchlist holds: a longer list is refused rather than read. */
const MAX_WATCH_QUOTES = 500;
/** Upper bound for a replay bar scan payload (far above any stored daily/intraday history). */
const MAX_REPLAY_BARS = 200_000;

/** Validates and normalises a persisted replay session at the IPC boundary. */
function parseReplaySessionRecord(raw: unknown): ReplaySessionRecord {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid replay session');
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id.trim() === '') throw new Error('Replay session ID is required');
  if (typeof r.name !== 'string' || r.name.trim() === '') throw new Error('Replay session name is required');
  if (!isCode(r.code)) throw new Error('Invalid replay session code');
  if (!isChartTf(r.tf)) throw new Error('Invalid replay session timeframe');
  const bool = (key: string): boolean => {
    const v = r[key];
    if (typeof v !== 'boolean') throw new Error(`Invalid replay session ${key}`);
    return v;
  };
  const num = (key: string): number => {
    const v = r[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid replay session ${key}`);
    return v;
  };
  const state = r.state as Record<string, unknown> | null;
  if (state === null || typeof state !== 'object'
    || state.accounts === null || typeof state.accounts !== 'object' || Array.isArray(state.accounts)
    || !Array.isArray(state.positions) || !Array.isArray(state.orders) || !Array.isArray(state.trades)) {
    throw new Error('Invalid replay session state');
  }
  if (!Array.isArray(r.equityCurve)) throw new Error('Invalid replay session equity curve');
  const equityCurve = r.equityCurve.map(item => {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid replay session equity point');
    const p = item as Record<string, unknown>;
    for (const key of ['t', 'equity', 'retPct', 'ddPct', 'bhPct'] as const) {
      if (typeof p[key] !== 'number' || !Number.isFinite(p[key])) throw new Error('Invalid replay session equity point');
    }
    return { t: p.t as number, equity: p.equity as number, retPct: p.retPct as number, ddPct: p.ddPct as number, bhPct: p.bhPct as number };
  });
  const barsPlayed = num('barsPlayed');
  if (barsPlayed < 0) throw new Error('Invalid replay session barsPlayed');
  return {
    id: r.id.trim(),
    name: r.name.trim(),
    code: r.code.toUpperCase(),
    tf: r.tf,
    adjusted: bool('adjusted'),
    startTime: num('startTime'),
    cutTime: num('cutTime'),
    barsPlayed,
    hidePatterns: bool('hidePatterns'),
    hideSymbol: bool('hideSymbol'),
    idxLongOnly: bool('idxLongOnly'),
    respectLimits: bool('respectLimits'),
    state: state as unknown as ReplaySessionRecord['state'],
    equityCurve,
    createdAt: num('createdAt'),
    updatedAt: num('updatedAt'),
  };
}

/** Validates a replay scan's bars at the IPC boundary, filling a zero volume when absent. */
function parseReplayBars(raw: unknown): Bar[] {
  if (!Array.isArray(raw)) throw new Error('Replay bars must be an array');
  if (raw.length > MAX_REPLAY_BARS) throw new Error('Too many replay bars');
  const bars: Bar[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid replay bar');
    const b = item as Record<string, unknown>;
    const t = b.t;
    const validOhlc = [b.o, b.h, b.l, b.c].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0);
    if (typeof t !== 'number' || !Number.isInteger(t) || t <= 19_000_101 || !validOhlc) throw new Error('Invalid replay bar');
    if (b.v !== undefined && (typeof b.v !== 'number' || !Number.isFinite(b.v) || b.v < 0)) throw new Error('Invalid replay bar volume');
    bars.push({ t, o: b.o as number, h: b.h as number, l: b.l as number, c: b.c as number, v: (b.v as number | undefined) ?? 0 });
  }
  return bars;
}

export function createHandlers(d: HandlerDeps): IdxInvoke {
  const { db, ctrl } = d;
  /** The plan line of Settings: read from `/v1/usage` when a key is saved or refreshed, forgotten with the key; never stored. */
  let account: ArtharaAccount | null = null;
  /** Invezgo's plan line, kept the same way. */
  let invezgoAccount: InvezgoAccount | null = null;

  /**
   * `avgTradedValue20` and `volumeRatio20` each read one primary-key range per code (about 46 ms on the real database, on the
   * main thread), and only a sync changes what they read: so they are computed once per (market's latest trading date, last sync run,
   * whether that run has finished, the live bars showing) and shared by every scanner call of that market until then. The finish
   * matters because a call made while a sync runs caches what the sync has stored so far.
   */
  type TrendEntry = { trend: ScannerTrend | null; lastClose: number | null };
  const liquidity = new Map<Market, { key: string; traded: Map<string, number>; ratios: Map<string, number>; trends: Map<string, TrendEntry> }>();
  function liquidityMaps(market: Market): { traded: Map<string, number>; ratios: Map<string, number>; trends: Map<string, TrendEntry> } {
    const run = lastRun(db);
    const live = liveInfo(db);
    const key = `${latestDate(db, market) ?? 'none'}:${run?.id ?? 0}:${run?.finished ?? 'running'}:${live?.asOf ?? 0}:${live?.count ?? 0}`;
    let maps = liquidity.get(market);
    if (maps?.key !== key) {
      const { avgValue, volumeRatio } = liquidityStats20(db, undefined, market);
      maps = { key, traded: avgValue, ratios: volumeRatio, trends: new Map() };
      liquidity.set(market, maps);
    }
    return maps;
  }

  /** Computes and caches recent daily trend summaries and latest closes for `codes` under `market`'s current liquidity cache key. */
  const TREND_HISTORY_BARS = AUTO_TRENDLINE_LOOKBACK + 20;
  function trendMaps(market: Market, codes: readonly string[]): Map<string, TrendEntry> {
    const { trends } = liquidityMaps(market);
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const code of codes) {
      if (trends.has(code) || seen.has(code)) continue;
      seen.add(code);
      missing.push(code);
    }
    if (missing.length > 0) {
      const barsByCode = recentAdjustedBars(db, missing, TREND_HISTORY_BARS);
      for (const code of missing) {
        const bars = barsByCode.get(code);
        const lastClose = bars && bars.length > 0 ? bars[bars.length - 1].c : null;
        trends.set(code, { trend: bars ? summarizeTrend(bars) : null, lastClose });
      }
    }
    return trends;
  }

  /**
   * The screener rows only change when a sync stores bars or a snapshot, or foreign flow changes, so the worker computes them once per
   * (latest date, last sync run and whether it finished, snapshot attempt, live bars showing, flow switch, Arthara flow mode, flow
   * version) and every call until then shares the result, or the computation in flight.
   */
  const screener = new Map<Market, { key: string; rows: Promise<ScreenerRow[]> }>();
  /** The market's last snapshot attempt; crypto has no snapshot. */
  const snapshotOf = (market: Market): SnapshotInfo | null => (market === 'CC' ? null : getSnapshotInfo(db, market));
  /** What a sync or a snapshot refresh changes, and so what the market's screener and (for IDX) sector results are computed for. */
  function dataKey(market: Market = 'IDX'): string {
    const run = lastRun(db);
    const snap = snapshotOf(market);
    const live = liveInfo(db);
    return `${latestDate(db, market) ?? 'none'}:${run?.id ?? 0}:${run?.finished ?? 'running'}:${snap?.date ?? 0}:${snap?.count ?? 0}:${live?.asOf ?? 0}:${live?.count ?? 0}:${isFlowOn(db) ? 1 : 0}`;
  }
  /** When the IDX-IC classification was last stored; an Arthara run refreshes it without a sync. Null without Arthara. */
  function classificationStamp(): number | null {
    return withArthara(ax => (ax === null ? null : getStamp<number>(ax, CLASSIFICATION_STAMP)));
  }
  /**
   * The screener's key also follows the extra-data source with its flow mode and the stored exact flow, which change the flow metrics without a sync,
   * and the classification stamp, which changes the sectors.
   */
  function screenerRows(market: Market): Promise<ScreenerRow[]> {
    const key = `${dataKey(market)}:${extraFlowKey(db)}:${ctrl.flowVersion()}:${classificationStamp() ?? 0}`;
    let cached = screener.get(market);
    if (cached?.key !== key) {
      const rows = d.worker.screener(market);
      const entry = { key, rows };
      cached = entry;
      screener.set(market, entry);
      // A failed computation is not kept: the next call tries again.
      rows.catch(() => { if (screener.get(market) === entry) screener.delete(market); });
    }
    return cached.rows;
  }

  /**
   * The sector results of the current data and classification, one per threshold and level (at most nine), shared like the screener
   * rows. Each level has its own entry, so a level asked for while another is computing gets its own answer.
   */
  let sectors: { key: string; byRequest: Map<string, Promise<SectorResult>> } | null = null;
  function sectorComputation(minValue: SectorMinValue, level: SectorLevel): Promise<SectorResult> {
    const key = `${dataKey()}:${classificationStamp() ?? 0}`;
    if (sectors?.key !== key) sectors = { key, byRequest: new Map() };
    const cache = sectors.byRequest;
    const request = `${minValue}:${level}`;
    let result = cache.get(request);
    if (!result) {
      const computing = d.worker.sectors(minValue, level);
      cache.set(request, computing);
      // A failed computation is not kept: the next call tries again.
      computing.catch(() => { if (cache.get(request) === computing) cache.delete(request); });
      result = computing;
    }
    return result;
  }

  /**
   * The broker rotation of the current data, shared like the sector results. Its key also follows the stored broker coverage,
   * which an Arthara run widens without a sync.
   */
  let rotation: { key: string; result: Promise<BrokerRotationComputation> } | null = null;
  function rotationComputation(ax: Db): Promise<BrokerRotationComputation> {
    const key = `${dataKey()}:${coverageStamp(ax, 'brokers')}`;
    if (rotation?.key !== key) {
      const result = d.worker.rotation();
      const entry = { key, result };
      rotation = entry;
      // A failed computation is not kept: the next call tries again.
      result.catch(() => { if (rotation === entry) rotation = null; });
    }
    return rotation.result;
  }
  /**
   * What every rotation call starts with: Pro, then the computation, or why there is none. The states follow the Brokers panel's:
   * `noKey` without the extra-data database or a ready key of the active source, `off` while that source collects no broker
   * summary, `empty` while no stock has broker rows.
   */
  /**
   * True when the Pro Research add-on (Scanner + Backtest) is installed:
   * - With Add-on Registry wired: requires the downloaded, verified `chartwizard.pro-research` bundle to be active.
   * - In minimal unit tests without a registry: checks the v2 `pro_research` entitlement.
   * A licence alone never unlocks it: the engine it runs is the add-on's.
   */
  const hasProResearch = (): boolean =>
    d.addons ? d.addons.getInstance(ADDON_IDS.proResearch) !== null : (d.account?.isEntitled(ENTITLEMENT_IDS.proResearch) ?? false);

  /** The backtest store's version from the add-on. Without the add-on there is no store to read: the gate answers Pro required. */
  const backtestVersion = (): string => {
    const version = ctrl.backtestVersion();
    if (version === null) throw new ProRequiredError();
    return version;
  };

  async function rotationData(): Promise<RotationUnavailable | { state: 'ok'; asOf: number; computed: BrokerRotationComputation; names: Map<string, string> }> {
    const ax = d.ax;
    if (ax === null || activeReadyKey(db, d.safe, d.addon.serves()) === null) return { state: 'noKey' };
    if (!activeBrokersOn(db)) return { state: 'off' };
    const computed = await rotationComputation(ax);
    if (computed.asOf === null || computed.stocks.length === 0) return { state: 'empty' };
    return { state: 'ok', asOf: computed.asOf, computed, names: brokerNameMap(ax) };
  }
  const stockRow = ({ buy: _buy, sell: _sell, ...row }: RotationStock): RotationStockRow => row;

  /** The stored Sectors threshold; a missing, hand-edited or unknown value reads as the default. */
  function sectorMinValue(): SectorMinValue {
    const stored = Number(getSetting(db, KEYS.sectorMinValue));
    return isSectorMinValue(stored) ? stored : DEFAULT_SECTOR_MIN_VALUE;
  }

  /** The stored Sectors level; a missing, hand-edited or unknown value (a newer build's level) reads as the default. */
  function sectorLevel(): SectorLevel {
    const stored = getSetting(db, KEYS.sectorLevel);
    return isSectorLevel(stored) ? stored : DEFAULT_SECTOR_LEVEL;
  }

  /** The saved screens as stored; a row that is not valid JSON or not a list of screens (hand-edited) reads as none. */
  function savedScreens(): Screen[] {
    try {
      return parseScreens(getJson<unknown>(db, KEYS.savedScreens) ?? []) ?? [];
    } catch (e) {
      if (e instanceof SyntaxError) return [];
      throw e;
    }
  }

  function settings(): SettingsView {
    const provider = ctrl.provider();
    return {
      provider,
      hasToken: ctrl.hasToken(),
      tokenMask: maskToken(loadToken(db, d.safe, provider)),
      acceptedNotices: acceptedNotices(db),
      cryptoProvider: getCryptoProvider(db),
      autoSyncTime: getSetting(db, KEYS.autoTime) ?? DEFAULT_AUTO_SYNC_TIME,
      engineOverrides: ctrl.engineOverrides(),
      watchlist: readWatchlist(db),
      appVersion: d.appVersion,
      sectorMinValue: sectorMinValue(),
      sectorLevel: sectorLevel(),
      flow: flowView(db),
      arthara: artharaSettings(),
      extraSource: readExtraSource(db),
      artharaAddonEnabled: d.addon.view().enabled,
      intradaySource: readIntradaySource(db),
      intradayStore: ctrl.intradayStoreView(),
      invezgo: invezgoSettings(),
      orderflow: orderflowSettings(),
      fundamentals: fundamentalsSettings(),
    };
  }

  /** Whether the last read of the fundamentals view failed, so a run of failures is logged once. */
  let fundamentalsViewFailing = false;
  /** The fundamentals view; null without the Arthara dependency, and null when it cannot be read, so Settings still loads. */
  function fundamentalsSettings(): SettingsView['fundamentals'] {
    if (!d.ax) return null;
    try {
      // A request carries as many stocks as the app sends, within the account's limit once it was read.
      // What comes due until the reset is priced against the account's reset date, once the account was read.
      const view = fundamentalsView({
        db, ax: d.ax, batch: Math.min(ARTHARA_BATCH, account?.batchMax ?? ARTHARA_BATCH), now: d.now(), resetsAt: account?.resetsAt ?? null,
      });
      fundamentalsViewFailing = false;
      return view;
    } catch (e) {
      if (!fundamentalsViewFailing) d.log.warn('could not read the fundamentals settings', e);
      fundamentalsViewFailing = true;
      return null;
    }
  }

  const of = d.of ?? null;
  let orderflowFailing = false;
  /** `read` with the order-flow database; `fallback` without it, and when a read of it fails, so the chart and Settings still load. */
  function withOrderflow<T>(read: (of: Db) => T, fallback: T): T {
    if (of === null || !of.open) return fallback;
    try {
      const value = read(of);
      orderflowFailing = false;
      return value;
    } catch (e) {
      if (!orderflowFailing) d.log.warn('reading orderflow.sqlite failed; the chart shows no order flow', e);
      orderflowFailing = true;
      return fallback;
    }
  }
  function orderflowSettings(): SettingsView['orderflow'] {
    return withOrderflow<SettingsView['orderflow']>(o => orderflowView({ db, of: o, now: d.now() }), null);
  }
  /** Order flow for a chart, and, not awaited, on demand for a stock outside the collection: the chart reloads when it stored something. */
  function orderflowFor(code: string, tf: ChartPayload['tf'], bars: readonly Pick<Bar, 't'>[], adjusted: boolean): ChartOrderflow {
    void ctrl.ensureOrderflow(code);
    const day = d.liveOrderflow?.(code) ?? null;
    const live = day === null ? null : { date: wibDate(d.now()), ...day };
    return withOrderflow<ChartOrderflow>(
      o => chartOrderflow(db, o, code, tf, bars, adjusted, ctrl.orderflowFetching(code), live), { state: 'off', fetching: false },
    );
  }

  let invezgoViewFailing = false;
  /** The Invezgo view; null without the extra-data database, and null when it cannot be read, so Settings still loads. */
  function invezgoSettings(): SettingsView['invezgo'] {
    if (!d.ax) return null;
    try {
      const view = invezgoView({ db, ax: d.ax, safe: d.safe, account: invezgoAccount, now: new Date() });
      invezgoViewFailing = false;
      return view;
    } catch (e) {
      if (!invezgoViewFailing) d.log.warn('could not read the Invezgo settings', e);
      invezgoViewFailing = true;
      return null;
    }
  }

  /** Whether the last read of the Arthara view failed, so a run of failures is logged once. */
  let artharaViewFailing = false;
  /** The Arthara view; null without the dependency, and null when `arthara.sqlite` cannot be read, so Settings still loads. */
  function artharaSettings(): SettingsView['arthara'] {
    if (!d.ax) return null;
    try {
      const view = artharaView({ db, ax: d.ax, safe: d.safe, account });
      artharaViewFailing = false;
      return view;
    } catch (e) {
      if (!artharaViewFailing) d.log.warn('could not read the Arthara settings', e);
      artharaViewFailing = true;
      return null;
    }
  }

  /** Whether the last guarded read of `arthara.sqlite` on the chart or Screener path failed, so a run of failures is logged once. */
  let artharaReadFailing = false;
  /**
   * `read` with the Arthara database, or with null when there is none. A read that fails costs only Arthara (spec §4.4): the answer
   * is read again with null, and an error that happens without Arthara too (the market database's) is not swallowed.
   */
  function withArthara<T>(read: (ax: Db | null) => T): T {
    if (d.ax === null) return read(null);
    try {
      const value = read(d.ax);
      artharaReadFailing = false;
      return value;
    } catch (e) {
      const plain = read(null);
      if (!artharaReadFailing) d.log.warn('reading arthara.sqlite failed; foreign flow and broker metrics use idx.co.id data alone', e);
      artharaReadFailing = true;
      return plain;
    }
  }

  function requireArthara(): void {
    if (!d.ax) throw new Error('Arthara is not available in this app.');
  }

  /** Passes on a stored paper change, telling the live watch to read the portfolio again. */
  function paperChanged<T>(r: T): T {
    d.paperWatch?.changed();
    return r;
  }

  /** Trading environment for the Journal handlers: the market DB plus its explicit or lazily attached journal. */
  function journalEnv() {
    return { marketDb: db, journalDb: journalDbFor(db, d.journalDb) };
  }

  /** A paper request dated by the live quote when one streams: a chart not showing the ticker knows only an older price. */
  function liveSeen<T extends { seenAt?: number }>(code: string | undefined, req: T): T {
    const at = code === undefined ? undefined : d.paperWatch?.seenAt(code);
    return at === undefined ? req : { ...req, seenAt: req.seenAt === undefined ? at : laterKey(req.seenAt, at) };
  }

  /** Crypto's source or its data notice changed: the window's charts and the streams follow. */
  function cryptoChanged(): void {
    d.cryptoLive?.changed();
    ctrl.refreshStatus();
  }

  function alerts(): Pick<PriceAlerts, 'list' | 'create' | 'remove'> {
    if (!d.alerts) throw new Error('Price alerts are not available in this app.');
    return d.alerts;
  }

  function mcpView(): McpView {
    return { enabled: getSetting(db, KEYS.mcpEnabled) === 'on', write: getSetting(db, KEYS.mcpWrite) === 'on', lastUsed: d.mcp.lastUsed()?.getTime() ?? null, ...d.mcp.snippets };
  }

  /**
   * An intraday chart: Pro, or the add-on serving as the intraday pick; the bars from memory (never the database), the forming bar marked during the session when the
   * last bar is today's; on a holiday, or before the first delayed bar, the last bar is an earlier day's final one.
   */
  async function intradayChart(code: string, tf: IntradayTf, adjusted: boolean, skipPatterns = false): Promise<ChartPayload> {
    const loaded = await ctrl.loadIntraday(code, tf);
    const bars = adjusted && loaded.bars.length > 0 ? adjustIntraday(loaded.bars, dayFactors(db, code, dayOf(loaded.bars[0].t))) : loaded.bars;
    const overrides = ctrl.engineOverrides();
    const last = bars.at(-1);
    const now = d.now();
    const crypto = marketOf(code) === 'CC';
    // Crypto's last bar is always forming; the stream marks it live once it speaks.
    const live = !crypto && last !== undefined && loaded.asOf !== null && idxSessionOpen(now) && dayOf(last.t) === wibDate(now) ? { date: dayOf(last.t), asOf: loaded.asOf } : null;
    const payload = {
      code, name: tickerName(db, code) ?? code, tf, adjusted, rsiPeriod: resolveConfig(overrides).rsiPeriod, live, notice: loaded.notice,
      ...(loaded.vendor === 'arthara' ? { historyVendor: 'arthara' as const } : {}), ...(loaded.venue === undefined ? {} : { venue: loaded.venue }),
    };
    if (skipPatterns) {
      return { ...payload, bars, hits: [], detectorErrors: [], flow: { state: 'off' }, orderflow: { state: 'off', fetching: false } };
    }
    const flow = withArthara(ax => chartFlow(db, ax, code, tf, bars));
    const orderflow = crypto ? intradayDelta(loaded.flow) : orderflowFor(code, tf, bars, adjusted);
    const book = withOrderflow(o => chartBook(o, code, tf, bars), chartBook(null, code, tf, bars));
    if (bars.length === 0) return { ...payload, bars, hits: [], detectorErrors: [], flow, orderflow, book };
    const { hits, detectorErrors } = await d.worker.chart(bars, overrides, `${code} ${tf}`);
    return { ...payload, bars, hits, detectorErrors, flow, orderflow, book };
  }

  return {
    async listTickers(): Promise<TickerItem[]> {
      const active = storedTickers(db).filter(t => t.active);
      // The query orders by code, so the stocks are already in order once the index is moved to the front.
      const idx = active.filter(t => t.market === 'IDX' && (t.type === UNIVERSE_TYPE || t.code === INDEX_CODE));
      // US and crypto charts are fetched when opened, so a market is offered only while a provider serves it: EODHD both, and
      // the exchanges (once their notice is agreed to) crypto.
      const eodhd = ctrl.provider() === 'eodhd';
      const crypto = ctrl.noticeAccepted(cryptoSource(db)) && cryptoSource(db) !== 'yahoo';
      const foreign = [...(eodhd ? active.filter(t => t.market === 'US') : []), ...(crypto ? active.filter(t => t.market === 'CC') : [])];
      return [...idx.filter(t => t.code === INDEX_CODE), ...idx.filter(t => t.code !== INDEX_CODE), ...foreign]
        .map(t => ({ code: t.code, name: t.name, lastDate: t.lastDate, market: t.market }));
    },

    async getWatchQuotes(codes: string[]): Promise<WatchQuote[]> {
      if (!Array.isArray(codes) || codes.length > MAX_WATCH_QUOTES || !codes.every(isCode)) throw new Error('Invalid watchlist');
      const bars = recentAdjustedBars(db, codes, SPARK_BARS);
      const live = liveAsOfByCode(db);
      return codes.flatMap(code => watchQuote(code, bars.get(code) ?? [], live.has(code)) ?? []);
    },

    async loadChart(req: ChartRequest): Promise<ChartPayload> {
      const { code, tf, adjusted, skipPatterns } = (req ?? {}) as Partial<ChartRequest>;
      if (!isCode(code) || (tf !== 'D' && tf !== 'W' && !isIntradayTf(tf))) throw new Error('Invalid chart request');
      if (isIntradayTf(tf)) return intradayChart(code, tf, !!adjusted, !!skipPatterns);
      // Before the bars are read: a first open fetches the history, a later one the missing days.
      const foreign = marketOf(code) !== 'IDX';
      const notice = foreign ? await ctrl.ensureFresh(code) : null;
      const daily = getBars(db, code, { adjusted: !!adjusted });
      const bars = tf === 'W' ? aggregate(daily, 'W') : daily;
      const name = tickerName(db, code) ?? code;
      const overrides = ctrl.engineOverrides();
      // The RSI pane uses the same period as the divergence lines.
      const rsiPeriod = resolveConfig(overrides).rsiPeriod;
      const payload = { code, name, tf, adjusted: !!adjusted, rsiPeriod, live: foreign ? null : liveFor(db, code), notice };
      if (skipPatterns) {
        return { ...payload, bars, hits: [], detectorErrors: [], flow: { state: 'off' }, orderflow: { state: 'off', fetching: false } };
      }
      const flow = withArthara(ax => chartFlow(db, ax, code, tf, bars));
      const orderflow = marketOf(code) === 'CC'
        ? dayDelta(ctrl.cryptoLive() && bars.length > 0 ? await ctrl.takerDays(code) : { state: 'none' }, tf, bars, utcDay(d.now().getTime()))
        : orderflowFor(code, tf, bars, !!adjusted);
      const book = chartBook(null, code, tf, bars);
      if (bars.length === 0) return { ...payload, bars, hits: [], detectorErrors: [], flow, orderflow, book };
      const { hits, detectorErrors } = await d.worker.chart(bars, overrides, `${code} ${tf}`);
      const customHits = typeof d.addons?.runCustomDetectors === 'function' ? await d.addons.runCustomDetectors(bars) : [];
      const allHits = customHits.length > 0 ? [...hits, ...customHits] : hits;
      void d.addons?.emitEvent?.({ kind: 'ticker:focus', timestamp: d.now().getTime(), payload: { code, tf, bars: bars.length, hits: allHits.length } });
      return { ...payload, bars, hits: allHits, detectorErrors, flow, orderflow, book };
    },

    async getChartOrderflow(req) {
      const { code, tf, adjusted, times } = (req ?? {}) as { code?: unknown; tf?: unknown; adjusted?: unknown; times?: unknown };
      if (!isCode(code) || !isChartTf(tf) || !Array.isArray(times) || times.length > MAX_REPLAY_BARS) {
        throw new Error('Invalid orderflow request');
      }
      const bars = times.map(t => ({ t: Number(t) })).filter(b => Number.isFinite(b.t));
      return orderflowFor(code, tf, bars, !!adjusted);
    },

    async listScanner(tf, market = 'IDX'): Promise<ScannerList> {
      if (!isMarket(market)) throw new Error('Unknown market');
      const intradayTf = isScanIntradayTf(tf);
      if (tf !== 'D' && tf !== 'W' && !intradayTf) throw new Error('Invalid scanner request');
      // Intraday scans cover IDX stocks only.
      if (intradayTf && market !== 'IDX') throw new Error('Invalid scanner request');
      // An intraday timeframe requires Pro Research.
      if (intradayTf) requirePro(hasProResearch());
      const version = cacheVersion(ctrl.engineOverrides());
      let rows: ScannerRow[];
      const hasAny = db.prepare('SELECT 1 FROM patterns WHERE tf = ? AND engine_version = ? LIMIT 1').get(tf, version) !== undefined;
      if (!hasAny) {
        rows = [];
      } else if (d.worker.scanner) {
        // Run liquidity, pattern JSON.parse, recent bars, and trend summarization off Main in the Interactive Worker.
        rows = await d.worker.scanner(tf, market, version);
      } else {
        const names = new Map(
          (db.prepare('SELECT code, name FROM tickers WHERE market = ?').all(market) as { code: string; name: string }[]).map(t => [t.code, t.name]),
        );
        const { traded, ratios } = liquidityMaps(market);
        const hits = listPatterns(db, tf, version).filter(p => marketOf(p.code) === market);
        const trends = trendMaps(market, hits.map(p => p.code));
        // The liquidity and trend columns are the daily figures on every timeframe.
        rows = hits.map(p => {
          const t = trends.get(p.code);
          return {
            code: p.code, name: names.get(p.code) ?? p.code, tf, startDate: p.startDate, endDate: p.endDate,
            avgValue20: traded.get(p.code) ?? 0, volRatio20: ratios.get(p.code) ?? null, hit: p.hit,
            trend: t?.trend ?? null, lastClose: t?.lastClose ?? null,
          };
        });
      }
      if (intradayTf) {
        const record = getIntradayScan(db, tf);
        if (record === null) return { rows, hidden: 0, scan: null };
        const { engineVersion, ...info } = record;
        return { rows, hidden: 0, scan: { ...info, current: engineVersion === version } };
      }
      // The daily and weekly lists are free and complete: every row, on every plan.
      return { rows, hidden: 0, scan: null };
    },

    async scanIntraday(tf, minAvgValue) {
      if (!isScanIntradayTf(tf) || typeof minAvgValue !== 'number' || !Number.isFinite(minAvgValue) || minAvgValue < 0) {
        throw new Error('Invalid scan request');
      }
      requirePro(hasProResearch());
      return ctrl.scanIntraday(tf, minAvgValue);
    },

    async stopIntradayScan() {
      // No entitlement check: a lapsed subscription must never leave a scan it cannot stop.
      ctrl.stopIntradayScan();
    },

    async listScreener(market = 'IDX'): Promise<ScreenerPayload> {
      if (!isMarket(market)) throw new Error('Unknown market');
      // Foreign flow and broker metrics are IDX data: US and crypto have none.
      const cached = await screenerRows(market);
      // The worker's rows are cached; the broker metrics are merged into new rows on every call, as the Arthara data changes without a sync.
      let rows = cached;
      let brokers: ScreenerPayload['brokers'] = null;
      if (market === 'IDX' && d.ax !== null) {
        const sessions = newestSessions(db, 30);
        // Unreadable broker metrics leave the worker's rows as they are, and the brokers reported as not enabled.
        const stored = withArthara(ax => (ax === null ? null : listBrokerMetrics(ax)));
        if (stored === null) {
          brokers = screenerBrokers(false, cached, new Map(), sessions);
        } else {
          const enabled = activeReadyKey(db, d.safe, d.addon.serves()) !== null && activeBrokersOn(db);
          rows = withBrokerMetrics(cached, stored, sessions);
          brokers = screenerBrokers(enabled, cached, stored, sessions);
        }
      }
      const customMetrics = typeof d.addons?.activeContributions === 'function'
        ? d.addons.activeContributions().screenerMetrics
        : [];
      if (customMetrics.length > 0 && rows.length > 0 && typeof d.addons?.computeScreenerMetric === 'function') {
        const barsByCode = recentAdjustedBars(db, rows.map(r => r.code), 260);
        const enriched: ScreenerRow[] = [];
        for (const r of rows) {
          const bars = barsByCode.get(r.code) ?? [];
          const nextMetrics: ScreenerRow['metrics'] = { ...r.metrics };
          for (const m of customMetrics) {
            const fullKey = `${m.addonId}:${m.key}` as `${string}:${string}`;
            try {
              const val = await d.addons.computeScreenerMetric(m.addonId, m.key, { code: r.code, bars });
              nextMetrics[fullKey] = typeof val === 'number' && Number.isFinite(val) ? val : null;
            } catch {
              nextMetrics[fullKey] = null;
            }
          }
          enriched.push({ ...r, metrics: nextMetrics });
        }
        rows = enriched;
      }
      return {
        latestDate: displayDate(db, market), snapshot: snapshotOf(market), rows,
        flow: market === 'IDX' ? withArthara(ax => screenerFlow(db, ax)) : null, brokers,
      };
    },

    async listSectors(minValue, level): Promise<SectorPayload> {
      checkSectorMinValue(minValue);
      const chosen = level === undefined ? sectorLevel() : level;
      checkSectorLevel(chosen);
      return { latestDate: displayDate(db), snapshot: getSnapshotInfo(db), minValue, level: chosen, ...(await sectorComputation(minValue, chosen)) };
    },

    async getBacktestStats(filter) {
      requirePro(hasProResearch());
      const f = parseBacktestFilter(filter);
      if (f === null) throw new Error('Invalid backtest filter');
      return { ...(await d.worker.backtestStats(backtestVersion(), f)), hidden: 0 };
    },

    async listBacktestSignals(filter, group) {
      requirePro(hasProResearch());
      const f = parseBacktestFilter(filter);
      const g = parseBacktestGroup(group);
      if (f === null || g === null) throw new Error('Invalid backtest filter');
      return d.worker.backtestSignals(backtestVersion(), f, g);
    },

    async getBacktestSummary() {
      requirePro(hasProResearch());
      return d.worker.backtestSummary(backtestVersion());
    },

    async runStrategy(request) {
      requirePro(hasProResearch());
      const r = parseStrategyRequest(request);
      if (r === null) throw new Error('Invalid strategy request');
      return d.worker.backtestStrategy(backtestVersion(), r, 'tab');
    },

    async listStrategyTrades(request, group) {
      requirePro(hasProResearch());
      const r = parseStrategyRequest(request);
      const g = parseBacktestGroup(group);
      if (r === null || g === null) throw new Error('Invalid strategy request');
      return d.worker.backtestStrategyTrades(backtestVersion(), r, g);
    },

    async setSectorMinValue(minValue) {
      checkSectorMinValue(minValue);
      setSetting(db, KEYS.sectorMinValue, String(minValue));
      return settings();
    },

    async setSectorLevel(level) {
      checkSectorLevel(level);
      setSetting(db, KEYS.sectorLevel, level);
      return settings();
    },

    async getSavedScreens() {
      return savedScreens();
    },

    async setSavedScreens(screens) {
      const parsed = parseScreens(screens);
      if (parsed === null) throw new Error('Saved screens are malformed');
      setJson(db, KEYS.savedScreens, parsed);
      return parsed;
    },

    async exportCsv(csv, defaultName) {
      const file = await d.dialogs.saveFile(defaultName, CSV_FILTER);
      if (file === null) return null;
      writeFileSync(file, '\uFEFF' + csv, 'utf8');
      return file;
    },

    async getSettings() {
      return settings();
    },

    async setProvider(id) {
      if (!isProviderId(id) || !isMainProvider(id)) throw new Error('Unknown data provider');
      const switched = id !== ctrl.provider();
      ctrl.setProvider(id);
      // As with a new token: a provider that is ready to download starts now rather than at the next auto-sync.
      if (switched && ctrl.hasToken()) void ctrl.syncNow();
      return settings();
    },

    async setCryptoProvider(id) {
      if (id !== '' && !isProviderId(id)) throw new Error('Unknown data provider');
      setCryptoProvider(db, id);
      cryptoChanged();
      return settings();
    },

    async acceptDataNotice(id) {
      if (!isProviderId(id)) throw new Error('Unknown data provider');
      const first = !ctrl.noticeAccepted(id);
      ctrl.acceptNotice(id);
      if (id === CRYPTO_PROVIDER) cryptoChanged();
      // The notice was what held the active provider's sync back: start it now rather than at the next auto-sync.
      if (first && id === ctrl.provider() && ctrl.hasToken()) void ctrl.syncNow();
      return settings();
    },

    async saveToken(token) {
      ctrl.saveToken(token);
      void ctrl.syncNow();   // a new token is for downloading data: start now rather than at the next auto-sync
      return settings();
    },

    async clearToken() {
      ctrl.clearToken();
      return settings();
    },

    async setAutoSyncTime(hhmm) {
      const minutes = typeof hhmm === 'string' ? parseHhMm(hhmm) : null;
      if (minutes === null) throw new Error('Auto-sync time must be HH:MM (24-hour, WIB)');
      if (minutes < CLOSE_HOUR_WIB * 60) throw new Error(`Auto-sync time must be ${CLOSE_HOUR_WIB}:00 or later (WIB)`);
      setSetting(db, KEYS.autoTime, hhmm);
      return settings();
    },

    async setEngineOverrides(overrides) {
      ctrl.setEngineOverrides(overrides);
      return settings();
    },

    async setWatchlist(codes) {
      const normalised = Array.isArray(codes) ? codes.map(c => (typeof c === 'string' ? c.trim().toUpperCase() : c)) : null;
      if (normalised === null || !normalised.every(isCode)) throw new Error('Watchlist must be a list of ticker codes');
      setJson(db, KEYS.watchlist, [...new Set(normalised)]);
      d.bookWatch?.changed();
      d.cryptoLive?.changed();
      return settings();
    },

    async rebuildPatternCache() {
      clearPatterns(db);
      void ctrl.requestRescan();
    },

    async syncNow() {
      return ctrl.syncNow({ live: true });
    },

    async backupDb() {
      const file = await d.dialogs.saveFile(`chartwizard-backup-${wibDate(d.now())}.sqlite`, SQLITE_FILTER);
      if (file === null) return null;
      // A backup must never be written over the live market or journal database, including the journal sibling path.
      if (
        isOpenDbFile(db, file)
        || (d.journalDb !== undefined && d.journalDb !== null
          && (isOpenDbFile(d.journalDb, file) || isOpenDbFile(d.journalDb, journalSibling(file))))
      ) throw new Error('Choose a different file than the open database');
      const copyOut = (target: Db, dest: string): Promise<void> =>
        d.dbWorker && target.name && target.name !== ':memory:' ? d.dbWorker.backupTo(target.name, dest) : backupTo(target, dest);
      await copyOut(db, file);
      // The order flow goes with it, in a file beside it: it is the one dataset that cannot be downloaded again.
      if (of !== null && of.open) await copyOut(of, orderflowSibling(file));
      // The trading journal goes beside the market backup too; the next start restores it when present.
      if (d.journalDb !== undefined && d.journalDb !== null && d.journalDb.open) {
        await copyOut(d.journalDb, journalSibling(file));
      }
      return file;
    },

    async restoreDb(): Promise<RestoreResult> {
      const file = await d.dialogs.openFile(SQLITE_FILTER);
      if (file === null) return 'canceled';
      // The open database passes every check below, but restoring it would copy the file onto itself and drop its WAL.
      if (isOpenDbFile(db, file) || !isIdxBackup(file)) return 'invalid';
      const confirmed = await d.dialogs.confirm('Restore this backup?',
        `Chartwizard will restart and replace the current database with ${basename(file)}.`);
      if (!confirmed) return 'canceled';
      d.restart(file);
      return 'restarting';
    },

    async getNotices() {
      return readFileSync(d.noticesFile, 'utf8');
    },

    async getStatus() {
      return ctrl.status();
    },

    async getLicense() {
      return d.license.view();
    },

    async activateLicense(key) {
      return d.license.activate(key);
    },

    async claimLicense(email, orderId) {
      return d.license.claim(email, orderId);
    },

    async activateDeveloperLicense(email) {
      return d.license.activateDeveloper(email);
    },

    async releaseDevice(key, releaseDeviceId) {
      return d.license.release(key, releaseDeviceId);
    },

    async refreshLicense() {
      return d.license.refresh();
    },

    async signOutLicense() {
      return d.license.signOut();
    },

    async getArtharaAddon() {
      // Settings looking is one of the times the state is read again.
      return d.addon.refresh();
    },

    async activateArtharaAddon() {
      // The service says licence_required itself when the user is not signed in, before any relay call.
      return d.addon.activate();
    },

    async openLicenseLink(link) {
      // Only the app's own pages: the renderer never supplies a URL.
      if (!isLicenseLink(link)) throw new Error('Unknown link');
      await d.dialogs.openExternal(LICENSE_LINKS[link]);
    },

    async checkForUpdates() {
      return d.update.check();
    },

    async installUpdate() {
      return d.update.install();
    },

    async setAutoUpdate(on) {
      if (typeof on !== 'boolean') throw new Error('Auto-update must be on or off');
      return d.update.setAuto(on);
    },

    async enableForeignFlow() {
      enableFlow(db);
      ctrl.pushStatus();   // an open chart reloads on the status's flow, and Settings shows it
      return settings();
    },

    async disableForeignFlow() {
      disableFlow(db);
      ctrl.pushStatus();
      return settings();
    },

    async saveArtharaKey(key) {
      requireArthara();
      if (typeof key !== 'string') throw new Error('The API key must be text.');
      saveArtharaKey(db, d.safe, key);
      account = null;
      ctrl.artharaChanged();
      try {
        account = (await ctrl.artharaClient()?.usage()) ?? null;
      } catch {
        // The key stays stored: the failure reaches the user through refreshArtharaAccount.
      }
      return settings();
    },

    async clearArtharaKey() {
      requireArthara();
      clearArtharaKey(db);
      account = null;
      ctrl.artharaChanged();
      return settings();
    },

    async setArtharaSettings(patch) {
      requireArthara();
      if (typeof patch !== 'object' || patch === null) throw new Error('Invalid Arthara settings');
      const flowModeBefore = readArtharaSettings(db).flowMode;
      writeArtharaSettings(db, patch);
      // The client stays: the run and on demand read the mode from the database each time, and a second client would pace apart.
      // A new flow mode changes the chart's foreign flow, so the flow version rises (and is pushed) for an open chart to reload.
      if (readArtharaSettings(db).flowMode !== flowModeBefore) ctrl.flowModeChanged();
      else ctrl.pushStatus();
      return settings();
    },

    async refreshArtharaAccount() {
      requireArthara();
      const client = ctrl.artharaClient();
      if (client === null) throw new Error('Save an Arthara API key first.');
      account = await client.usage();
      return settings();
    },

    async setExtraSource(source) {
      requireArthara();
      // The add-on's pick stays hidden, and unavailable, while the developer switch is off.
      if (source === 'artharaAddon' && !d.addon.view().enabled) throw new Error('The Arthara add-on is not available.');
      writeExtraSource(db, source);
      // A run of the source that was left ends at its next call; the new source's check is released and flow reads again.
      ctrl.invezgoChanged();
      ctrl.flowModeChanged();
      return settings();
    },

    async setIntradaySource(source) {
      if (!isIntradaySource(source)) throw new Error('Intraday prices come from Yahoo or the Arthara add-on.');
      // The add-on's pick stays hidden, and unavailable, while the developer switch is off.
      if (source === 'artharaAddon' && !d.addon.view().enabled) throw new Error('The Arthara add-on is not available.');
      setSetting(db, KEYS.intradaySource, source);
      ctrl.pushStatus();   // an open chart's intraday buttons follow the pick
      return settings();
    },

    async setIntradayStore(enabled) {
      if (enabled && !ctrl.intradayStoreView().available) throw new Error('Needs Pro Research');
      ctrl.setIntradayStore(enabled);
      return settings();
    },

    async setFundamentalsSource(source) {
      requireArthara();
      if (!isFundamentalsSource(source)) throw new Error('Fundamentals come from the price provider or Arthara.');
      const before = readFundamentalsSource(db);
      writeFundamentalsSource(db, source);
      // Back to the price provider: its snapshot is taken again at the next sync, even if today's was taken. Arthara starts nothing
      // here: the run after the next sync reads them.
      if (source === 'prices' && before !== 'prices') {
        const snap = getSnapshotInfo(db);
        if (snap !== null) setSnapshotInfo(db, { ...snap, date: 0 });
      }
      ctrl.pushStatus();
      return settings();
    },

    async saveInvezgoKey(key) {
      requireArthara();
      if (typeof key !== 'string') throw new Error('The API key must be text.');
      saveInvezgoKey(db, d.safe, key);
      invezgoAccount = null;
      ctrl.invezgoChanged();
      try {
        invezgoAccount = (await ctrl.invezgoClient()?.usage()) ?? null;
      } catch {
        // The key stays stored: the failure reaches the user through refreshInvezgoAccount.
      }
      return settings();
    },

    async clearInvezgoKey() {
      requireArthara();
      clearInvezgoKey(db);
      invezgoAccount = null;
      ctrl.invezgoChanged();
      return settings();
    },

    async setInvezgoSettings(patch) {
      requireArthara();
      if (typeof patch !== 'object' || patch === null) throw new Error('Invalid Invezgo settings');
      const before = extraFlowKey(db);
      writeInvezgoSettings(db, patch);
      ctrl.invezgoChanged();
      // Turning collection on or off changes whether stored exact flow counts, so an open chart reloads.
      if (extraFlowKey(db) !== before) ctrl.flowModeChanged();
      return settings();
    },

    async setOrderflowSettings(patch) {
      if (of === null) throw new Error('Order flow is not available in this app.');
      if (typeof patch !== 'object' || patch === null) throw new Error('Invalid order flow settings');
      writeOrderflowSettings(db, patch);
      ctrl.orderflowChanged();
      return settings();
    },

    async setOrderflowSource(source) {
      if (of === null) throw new Error('Order flow is not available in this app.');
      // The add-on's pick stays hidden, and unavailable, while the developer switch is off.
      if (source === 'artharaAddon' && !d.addon.view().enabled) throw new Error('The Arthara add-on is not available.');
      writeOrderflowSource(db, source);
      ctrl.orderflowChanged();
      return settings();
    },

    async ensureOrderflow(code) {
      if (!isCode(code)) throw new Error('Invalid code');
      await ctrl.ensureOrderflow(code);
    },

    async refreshInvezgoAccount() {
      requireArthara();
      const client = ctrl.invezgoClient();
      if (client === null) throw new Error('Save an Invezgo API key first.');
      invezgoAccount = await client.usage();
      return settings();
    },

    async ensureForeignFlow(code) {
      if (!isCode(code)) throw new Error('Invalid code');
      // The controller never throws and says any problem through its result and the log: a chart never waits on it for a rejection.
      await ctrl.ensureFlow(code);
    },

    async getBrokerSummary(req) {
      if (typeof req !== 'object' || req === null || !isCode(req.code) || !BROKER_WINDOWS.includes(req.window) || !BROKER_DESKS.includes(req.desk)) {
        throw new Error('Invalid broker summary request');
      }
      const { code, window, desk } = req;
      const ax = d.ax;
      if (ax === null || activeReadyKey(db, d.safe, d.addon.serves()) === null) return { state: 'noKey', notice: null };
      if (!activeBrokersOn(db)) return { state: 'off', notice: null };
      if (marketOf(code) !== 'IDX' || code === INDEX_CODE) return { state: 'notIdx', notice: null };
      const ensured = await ctrl.ensureBrokers(code);
      const notice = ensured.state === 'notice' ? ensured.text : null;
      const summary = brokerSummary(ax, code, newestSessions(db, 120), window, desk);
      const payload: BrokerSummaryPayload = summary === null ? { state: 'empty', notice } : { state: 'ok', summary, notice };
      return payload;
    },

    async getBrokerRotation(): Promise<BrokerRotationOverview> {
      const data = await rotationData();
      if (data.state !== 'ok') return data;
      const { computed, names } = data;
      return {
        state: 'ok', asOf: data.asOf, windows: computed.windows, skipped: computed.skipped,
        stocks: computed.stocks.map(stockRow),
        brokers: computed.reports.map(r => ({
          broker: r.broker, name: names.get(r.broker) ?? r.broker, gross5: r.gross5, net5: r.net5,
          exits: r.exits.length, entries: r.entries.length, held: r.held.length,
          topBuys: r.topBuys.slice(0, LIST_MOVES), topSells: r.topSells.slice(0, LIST_MOVES),
        })),
      };
    },

    async getRotationStock(code): Promise<RotationStockPayload> {
      if (!isCode(code)) throw new Error('Invalid code');
      const data = await rotationData();
      if (data.state !== 'ok') return data;
      const { computed } = data;
      const stock = computed.stocks.find(s => s.code === code);
      if (!stock) return { state: 'unknown' };
      const reports = new Map(computed.reports.map(r => [r.broker, r]));
      const moves: Record<string, { buys: Move[]; sells: Move[] }> = {};
      const names: Record<string, string> = {};
      for (const { broker } of [...stock.sell, ...stock.buy]) {
        const r = reports.get(broker);
        // Where the broker's money went and came from besides this stock.
        const elsewhere = (ms: readonly Move[]): Move[] => ms.filter(m => m.code !== code).slice(0, LIST_MOVES);
        moves[broker] = { buys: elsewhere(r?.topBuys ?? []), sells: elsewhere(r?.topSells ?? []) };
        names[broker] = data.names.get(broker) ?? broker;
      }
      return { state: 'ok', asOf: data.asOf, windows: computed.windows, stock, moves, names };
    },

    async getRotationBroker(broker): Promise<RotationBrokerPayload> {
      if (!isBrokerCode(broker)) throw new Error('Invalid broker');
      const data = await rotationData();
      if (data.state !== 'ok') return data;
      const { computed } = data;
      const report = computed.reports.find(r => r.broker === broker);
      if (!report) return { state: 'unknown' };
      const byCode = new Map(computed.stocks.map(s => [s.code, s]));
      const stocks: Record<string, RotationStockRow> = {};
      const names: Record<string, string> = {};
      const name = (b: string): void => { names[b] = data.names.get(b) ?? b; };
      for (const code of [...report.exits, ...report.entries, ...report.topBuys, ...report.topSells].map(r => r.code)) {
        const s = byCode.get(code);
        if (!s || stocks[code]) continue;
        stocks[code] = stockRow(s);
        for (const x of [...s.buyers, ...s.sellers]) name(x.broker);
      }
      for (const o of report.overhang) name(o.broker);
      return { state: 'ok', asOf: data.asOf, windows: computed.windows, name: data.names.get(broker) ?? broker, report, stocks, names };
    },

    async getMcp() {
      return mcpView();
    },

    async setMcpEnabled(on) {
      if (typeof on !== 'boolean') throw new Error('AI agent access must be on or off');
      if (on) {
        // Stored once the pipe is open: a pipe that fails to open is not retried at every start-up.
        await d.mcp.setEnabled(true);
        setSetting(db, KEYS.mcpEnabled, 'on');
      } else {
        setSetting(db, KEYS.mcpEnabled, 'off');
        await d.mcp.setEnabled(false);
      }
      return mcpView();
    },

    async setMcpWrite(on) {
      if (typeof on !== 'boolean') throw new Error('Changes by AI agents must be on or off');
      setSetting(db, KEYS.mcpWrite, on ? 'on' : 'off');
      return mcpView();
    },

    async listPriceAlerts() {
      return alerts().list();
    },

    async createPriceAlert(req) {
      return alerts().create(req);
    },

    async deletePriceAlert(id) {
      return alerts().remove(id);
    },

    async paperGetState() {
      return getPaperSnapshot(db, d.now().getTime(), d.journalDb);
    },

    async paperPlaceOrder(raw) {
      const req = parsePlaceOrderRequest(raw);
      return paperChanged(placePaperOrder(db, liveSeen(req.code, req), d.now().getTime(), d.journalDb));
    },

    async paperUpdateBrackets(raw) {
      const req = parseUpdateBracketsRequest(raw);
      const cp = typeof raw === 'object' && raw !== null && 'currentPrice' in raw ? (raw as { currentPrice?: unknown }).currentPrice : undefined;
      const currentPrice = typeof cp === 'number' && Number.isFinite(cp) && cp > 0 ? cp : undefined;
      return paperChanged(updatePaperBrackets(db, liveSeen(req.code, req), currentPrice, d.now().getTime(), d.journalDb));
    },

    async paperClosePosition(raw) {
      return paperChanged(closePaperPosition(db, parseClosePositionRequest(raw), d.now().getTime(), d.journalDb));
    },

    async paperModifyOrder(raw) {
      const req = parseModifyOrderRequest(raw);
      const cp = typeof raw === 'object' && raw !== null && 'currentPrice' in raw ? (raw as { currentPrice?: unknown }).currentPrice : undefined;
      const currentPrice = typeof cp === 'number' && Number.isFinite(cp) && cp > 0 ? cp : undefined;
      const code = getPaperSnapshot(db, d.now().getTime(), d.journalDb).state.orders.find(o => o.id === req.id)?.code;
      return paperChanged(modifyPaperOrder(db, liveSeen(code, req), currentPrice, d.now().getTime(), d.journalDb));
    },

    async paperCancelOrder(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Order ID is required');
      return paperChanged(cancelPaperOrder(db, id, d.now().getTime(), d.journalDb));
    },

    async paperResetAccount(raw) {
      return paperChanged(resetPaperAccount(db, parseResetAccountRequest(raw), d.now().getTime(), d.journalDb));
    },

    async paperEvaluateTicker(raw) {
      return paperChanged(evaluatePaperTicker(db, parseEvaluateBarsRequest(raw), d.now().getTime(), d.journalDb));
    },

    async paperUpdateBookSettings(raw) {
      const patch = parsePaperBookSettingsPatch(raw);
      return paperChanged(updatePaperBookSettings(db, patch, d.now().getTime(), d.journalDb));
    },

    async paperCreateBook(raw) {
      const input = parseCreatePaperBookInput(raw);
      return paperChanged(createPaperBook(db, input, d.now().getTime(), d.journalDb));
    },

    async paperActivateBook(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Book ID is required');
      return paperChanged(activatePaperBook(db, id.trim(), d.now().getTime(), d.journalDb));
    },

    async paperArchiveBook(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Book ID is required');
      return paperChanged(archivePaperBook(db, id.trim(), d.now().getTime(), d.journalDb));
    },

    async journalGetBooks() {
      return listJournalBooks(journalEnv(), d.now().getTime());
    },

    async journalGetBook(raw) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid journal request');
      const r = raw as unknown as Record<string, unknown>;
      if (typeof r.bookId !== 'string' || r.bookId.trim() === '') throw new Error('Book ID is required');
      let timeframe: JournalTimeframe | undefined;
      if (r.timeframe !== undefined) {
        if (typeof r.timeframe !== 'string' || !(JOURNAL_TIMEFRAMES as readonly string[]).includes(r.timeframe)) {
          throw new Error('Invalid journal timeframe');
        }
        timeframe = r.timeframe as JournalTimeframe;
      }
      return getJournalBook(journalEnv(), { bookId: r.bookId.trim(), timeframe }, d.now().getTime());
    },

    async journalUpdateTradeMeta(raw) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid journal request');
      const r = raw as unknown as Record<string, unknown>;
      if (typeof r.bookId !== 'string' || r.bookId.trim() === '') throw new Error('Book ID is required');
      if (typeof r.tradeId !== 'string' || r.tradeId.trim() === '') throw new Error('Trade ID is required');
      const patch = normalizeTradeMetadataPatch(r.patch);
      return updateJournalTradeMeta(
        journalEnv(),
        { bookId: r.bookId.trim(), tradeId: r.tradeId.trim(), patch },
        d.now().getTime(),
      );
    },

    async journalListPlaybooks(raw) {
      let includeArchived = false;
      if (raw !== undefined) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid playbook request');
        const r = raw as unknown as Record<string, unknown>;
        if (r.includeArchived !== undefined) {
          if (typeof r.includeArchived !== 'boolean') throw new Error('includeArchived must be true or false');
          includeArchived = r.includeArchived;
        }
      }
      return listJournalPlaybooks(journalEnv(), includeArchived);
    },

    async journalSavePlaybook(raw) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid playbook request');
      return saveJournalPlaybook(journalEnv(), raw, d.now().getTime());
    },

    async journalArchivePlaybook(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Playbook ID is required');
      return archiveJournalPlaybook(journalEnv(), id.trim(), d.now().getTime());
    },

    async journalSaveTradeChecklist(raw) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid checklist request');
      return saveJournalTradeChecklist(journalEnv(), raw, d.now().getTime());
    },

    async paperUpdateTradeJournal(tradeId, rawPatch) {
      if (typeof tradeId !== 'string' || tradeId.trim() === '') throw new Error('Trade ID is required');
      const patch = parseTradeJournalPatch(rawPatch);
      return paperChanged(updatePaperTradeJournal(db, tradeId, patch, d.now().getTime(), d.journalDb));
    },

    async paperListReplaySessions(rawCode) {
      if (rawCode !== undefined && (typeof rawCode !== 'string' || !isCode(rawCode))) throw new Error('Invalid ticker code');
      return listReplaySessions(db, rawCode);
    },

    async paperLoadReplaySession(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Replay session ID is required');
      return loadReplaySession(db, id.trim());
    },

    async paperSaveReplaySession(raw) {
      saveReplaySession(db, parseReplaySessionRecord(raw));
    },

    async paperDeleteReplaySession(id) {
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Replay session ID is required');
      deleteReplaySession(db, id.trim());
    },

    async scanReplayBars(rawBars) {
      const bars = parseReplayBars(rawBars);
      const { hits } = await d.worker.chart(bars, ctrl.engineOverrides(), 'replay');
      return hits;
    },

    async getLiveBridge() {
      const cfg = readLiveBridgeConfig(db);
      if (d.liveBridge) {
        const held = d.liveBridge.snapshot(), coins = d.cryptoLive?.snapshot();
        return coins === undefined ? held : {
          ...held, orderbooks: [...held.orderbooks, ...coins.orderbooks], quotes: [...held.quotes, ...coins.quotes],
          recentTicks: { ...held.recentTicks, ...coins.recentTicks }, crypto: coins.crypto,
        };
      }
      return {
        view: {
          enabled: cfg.enabled,
          port: cfg.port,
          token: cfg.token,
          listening: false,
          error: null,
          lastSeenAt: null,
          activeOrderbooks: [],
          ticksReceived: 0,
          booksReceived: 0,
          alertsReceived: 0,
        },
        orderbooks: [],
        quotes: [],
        alerts: [],
        recentTicks: {},
      };
    },

    async getBookReadings() {
      return d.bookWatch?.readings() ?? [];
    },

    async setLiveFocus(raw) {
      // The stream's own code check drops anything it cannot carry, so a bad field only means no subscription.
      const f = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
      const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
      const panes = !Array.isArray(f.panes) ? undefined : (f.panes.slice(0, 4) as unknown[]).flatMap(p => {
        const { code, tf } = (p ?? {}) as Record<string, unknown>;
        return isCode(code) && isChartTf(tf) ? [{ code, tf }] : [];
      });
      d.setLiveFocus?.({ code: str(f.code), tf: isChartTf(f.tf) ? f.tf : 'D', bookCode: str(f.bookCode), ...(panes === undefined ? {} : { panes }) });
    },

    async setLiveBridge(raw) {
      const patch = typeof raw === 'object' && raw !== null ? raw as { enabled?: boolean; port?: number; regenerateToken?: boolean } : {};
      const cfg = writeLiveBridgeConfig(db, patch);
      if (d.liveBridge) return d.liveBridge.applyConfig(cfg);
      return {
        enabled: cfg.enabled,
        port: cfg.port,
        token: cfg.token,
        listening: false,
        error: null,
        lastSeenAt: null,
        activeOrderbooks: [],
        ticksReceived: 0,
        booksReceived: 0,
        alertsReceived: 0,
      };
    },

    async getBuildFlavor() {
      return d.addons?.flavor ?? 'community';
    },

    async listAddons() {
      return d.addons?.listSummaries() ?? [];
    },

    async setAddonEnabled(id, enabled) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string' || typeof enabled !== 'boolean') throw new Error('Invalid add-on toggle request.');
      return d.addons.setEnabled(id, enabled);
    },

    async acceptAddonNotice(id) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string') throw new Error('Invalid add-on ID.');
      return d.addons.acceptNotice(id);
    },

    async setAddonSetting(id, key, value) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string' || typeof key !== 'string') throw new Error('Invalid add-on setting request.');
      return d.addons.setSetting(id, key, value);
    },

    async setAddonSecret(id, key, secret) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string' || typeof key !== 'string' || typeof secret !== 'string') throw new Error('Invalid add-on secret request.');
      return d.addons.setSecret(id, key, secret);
    },

    async clearAddonSecret(id, key) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string' || typeof key !== 'string') throw new Error('Invalid add-on secret request.');
      return d.addons.clearSecret(id, key);
    },

    async invokeAddonAction(id, action, args) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof id !== 'string' || typeof action !== 'string') throw new Error('Invalid add-on action request.');
      return d.addons.invokeAction(id, action, args);
    },

    async getCapabilityBindings() {
      return d.addons?.getCapabilityBindings() ?? {};
    },

    async setCapabilityBinding(capability, addonId) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (addonId !== null && typeof addonId !== 'string') throw new Error('Invalid add-on ID.');
      return d.addons.setCapabilityBinding(capability, addonId);
    },

    async fetchAddonCatalog() {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      return d.addonInstaller.fetchCatalog();
    },

    async installAddon(id) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Invalid add-on ID.');
      return d.addonInstaller.installFromRegistry(id);
    },

    async uninstallAddon(id) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Invalid add-on ID.');
      await d.addonInstaller.uninstall(id);
    },

    async getAddonAutoUpdate() {
      return getSetting(db, KEYS.addonAutoUpdate) !== 'off';
    },

    async setAddonAutoUpdate(on) {
      if (typeof on !== 'boolean') throw new Error('Auto-update must be on or off');
      setSetting(db, KEYS.addonAutoUpdate, on ? 'on' : 'off');
      return on;
    },

    async getAddonContributions() {
      return d.addons?.activeContributions() ?? {
        themes: [], indicators: [], detectors: [], screenerMetrics: [], screenerPresets: [], panels: [], commands: [], mcpTools: [],
      };
    },

    async computeAddonIndicator(addonId, indicatorId, bars, params) {
      if (!d.addons) return null;
      if (typeof addonId !== 'string' || typeof indicatorId !== 'string' || !Array.isArray(bars)) {
        throw new Error('Invalid custom indicator request.');
      }
      return d.addons.computeIndicator(addonId, indicatorId, bars, params ?? {});
    },

    async readAddonPanelHtml(addonId, panelId) {
      if (!d.addons) throw new Error('Add-on registry is not initialized.');
      if (typeof addonId !== 'string' || typeof panelId !== 'string') throw new Error('Invalid panel request.');
      return readPanelHtml(d.addons.activeContributions().panels, addonId, panelId);
    },

    async fetchCommunityCatalog() {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      return d.addonInstaller.fetchCommunityCatalog();
    },

    async installCommunityAddon(id, version) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Invalid add-on ID.');
      return d.addonInstaller.installFromCommunityRegistry(id, version);
    },

    async installGitHubAddon(repoSpec) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      if (typeof repoSpec !== 'string' || repoSpec.trim() === '') throw new Error('Invalid GitHub repository.');
      return d.addonInstaller.installFromGitHub(repoSpec);
    },

    async installLocalAddon(dirPath) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      const chosen = typeof dirPath === 'string' && dirPath.trim() !== ''
        ? dirPath.trim()
        : await d.dialogs.openDirectory?.() ?? null;
      if (!chosen) return null;
      return d.addonInstaller.installFromLocalDir(chosen);
    },

    async reloadAddon(id) {
      if (!d.addonInstaller) throw new Error('Add-on installer is not initialized.');
      if (typeof id !== 'string' || id.trim() === '') throw new Error('Invalid add-on ID.');
      return d.addonInstaller.reloadAddon(id);
    },

    async getAddonDevMode() {
      return getSetting(db, KEYS.addonDevMode) === 'on';
    },

    async setAddonDevMode(on) {
      if (typeof on !== 'boolean') throw new Error('Developer Mode must be on or off');
      setSetting(db, KEYS.addonDevMode, on ? 'on' : 'off');
      return on;
    },

    async getAccount() {
      if (!d.account) return { signedIn: false, userId: null, email: null, deviceId: '', entitlements: {} };
      return d.account.view();
    },

    async startAccountOtp(email) {
      if (!d.account) return { ok: false, error: 'unavailable' };
      if (typeof email !== 'string' || !email.includes('@')) return { ok: false, error: 'bad_request' };
      return d.account.startOtp(email);
    },

    async verifyAccountOtp(challengeId, code) {
      if (!d.account) return { ok: false, error: 'unavailable' };
      if (typeof challengeId !== 'string' || typeof code !== 'string') return { ok: false, error: 'bad_request' };
      const res = await d.account.verifyOtp(challengeId, code);
      if (res.ok && d.addons) await d.addons.reconcileEntitlements();
      return res;
    },

    async refreshAccount() {
      if (!d.account) return { ok: false, account: { signedIn: false, userId: null, email: null, deviceId: '', entitlements: {} }, error: 'unavailable' };
      const res = await d.account.refresh();
      if (d.addons) await d.addons.reconcileEntitlements();
      return res;
    },

    async signOutAccount() {
      if (!d.account) return { signedIn: false, userId: null, email: null, deviceId: '', entitlements: {} };
      const view = d.account.signOut();
      if (d.addons) await d.addons.reconcileEntitlements();
      return view;
    },

    async exportAccountData() {
      if (!d.account) throw new Error('Account service is not initialized.');
      const data = await d.account.exportData();
      const file = await d.dialogs.saveFile(`chartwizard-account-export-${wibDate(d.now())}.json`, [{ name: 'JSON', extensions: ['json'] }]);
      if (file === null) return null;
      writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
      return file;
    },

    async deleteAccount() {
      if (!d.account) throw new Error('Account service is not initialized.');
      const ok = await d.dialogs.confirm(
        'Delete your Chartwizard account?',
        'This permanently scrubs your email and personal identifiers under UU PDP, revokes all device sessions, and unlinks partner add-ons. Local SQLite databases on this PC are not deleted.',
      );
      if (!ok) return d.account.view();
      const view = await d.account.deleteAccount();
      if (d.addons) await d.addons.reconcileEntitlements();
      return view;
    },

    async getPaymentMethods() {
      if (!d.account) return { qris: false };
      return d.account.paymentMethods();
    },

    async createProPayment(plan) {
      if (!d.account) throw new Error('Account service is not initialized.');
      if (plan !== 'monthly' && plan !== 'yearly') throw new Error('Plan must be monthly or yearly.');
      const order = await d.account.createPayment({
        entitlementId: ENTITLEMENT_IDS.proResearch,
        plan,
        paymentMethod: 'QRIS',
      });
      if (order.paymentLinkUrl && isSafePaymentUrl(order.paymentLinkUrl)) {
        await d.dialogs.openExternal(order.paymentLinkUrl);
      }
      return order;
    },

    async getProPaymentStatus(orderId) {
      if (!d.account) throw new Error('Account service is not initialized.');
      if (typeof orderId !== 'string' || orderId.trim() === '') throw new Error('Invalid order ID.');
      const order = await d.account.getPaymentStatus(orderId.trim());
      if (order.status === 'completed') {
        await d.account.refresh();
        if (d.addons) await d.addons.reconcileEntitlements();
      }
      return order;
    },

    async openProPaymentLink(orderId) {
      if (!d.account) throw new Error('Account service is not initialized.');
      if (typeof orderId !== 'string' || orderId.trim() === '') throw new Error('Invalid order ID.');
      const order = await d.account.getPaymentStatus(orderId.trim());
      if (!order.paymentLinkUrl || !isSafePaymentUrl(order.paymentLinkUrl)) {
        throw new Error('Payment link is no longer available for this order.');
      }
      await d.dialogs.openExternal(order.paymentLinkUrl);
    },
  };
}

function isSafePaymentUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}
