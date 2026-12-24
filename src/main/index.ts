// The composition root. It claims the single-instance lock, gets the database file ready (a restore asked for in the
// previous run, the health check, a damaged-file prompt), opens it, takes the day's backup, then wires the pattern
// worker, the controller, IPC and the window, in that order, and opens the MCP pipe for AI agents when Settings has it on.
// Started with `--headless` (src/main/headless) it opens no window and asks nobody anything: either it serves AI agents
// until SIGTERM, or it runs one setup command and exits.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, dialog, ipcMain, Notification, safeStorage, shell, type BrowserWindow } from 'electron';
import { ACTIVE_BUILD_FLAVOR, createFlavorAddons } from '@flavor-addons';
import { ADDON_IDS } from '../shared/addon-sdk';
import { ENTITLEMENT_IDS } from '../shared/entitlements';
import { ADDONS_EVENT, BOOK_EVENT, LIVE_BRIDGE_EVENT, OUTSIDE_EVENT, PAPER_EVENT, STATUS_EVENT, type LiveFocus, type OutsideChange } from '../shared/ipc';
import { marketOf } from '../shared/markets';
import { createPriceAlerts } from './alerts';
import { createAddonHostClient } from '../addon-host/client';
import { spawnAddonHostPort } from './electron/addon-host-process';
import { getBars } from './db/bars';
import { listTickers as storedTickers } from './db/tickers';
import { createAddonInstaller } from './addons/installer';
import { scanExternalAddons } from './addons/loader';
import { createAddonRegistry } from './addons/registry';
import { createAddonUpdater } from './addons/updater';
import { createAccountClient } from './auth/client';
import { createAccountService } from './auth/service';
import { createAccountStore } from './auth/store';
import { createConfluenceLookup } from './live-bridge/confluence';
import { createLiveBridgeServer } from './live-bridge/server';
import { readLiveBridgeConfig } from './live-bridge/settings';
import { createBookWatch } from './book/book-watch';
import { createCryptoLive } from './crypto-live/live';
import { storeBookMinutes } from './db/orderflow';
import { createPaperWatch } from './paper/live-watch';
import { evaluatePaperTicker, getActivePaperBook, getPaperSnapshot } from './paper/service';
import { createArtharaClient } from './arthara/client';
import { openOrderflowSafely } from './orderflow/open';
import { openIntradayStoreSafely } from './intraday/open-store';
import { createController, logSecrets } from './controller';
import { openArtharaDb } from './db/arthara';
import { journalSibling, newestGoodBackup, orderflowSibling, restoreBackup } from './db/backup';
import { openJournalDb } from './db/journal';
import { prepareJournalFile } from './db/journal-recovery';
import { checkDbFile, openDb, type Db } from './db/open';
import { getSetting, setSetting } from './db/settings';
import { createChartRenderer } from './electron/chart-renderer';
import { electronDialogs } from './electron/dialogs';
import { createUpdater } from './electron/updater';
import { registerAddonPanelScheme, serveAddonPanels } from './electron/addon-panel-protocol';
import { createMainWindow } from './electron/window';
import { checkDbFilesOffThread, spawnDbWorkerPort } from './electron/db-worker-process';
import { spawnWorkerPort } from './electron/worker-process';
import { createDbWorkerClient } from './db-worker-client';
import { createHandlers, readWatchlist } from './ipc/handlers';
import { registerIpc } from './ipc/register';
import { createLicenseClient } from './license/client';
import { addonTrust, communityRegistryTrust, communityRegistryUrl, LICENSE_SERVER_URL, PRODUCTION_KEYS } from './license/config';
import { ProRequiredError } from './license/gate';
import { createLicenseService } from './license/service';
import { createLicenseStore } from './license/store';
import { createArtharaAddonClient } from './arthara-addon/arthara-client';
import { createRelayClient } from './arthara-addon/relay-client';
import { createArtharaFeed, type ArtharaFrame } from './arthara-addon/map';
import { wibDayKey } from '../shared/live-feed';
import { createLargeSize, createLiveOrderflow } from './arthara-addon/orderflow-live';
import { idxSessionOpen } from '../shared/idx-session';
import { createAddonStatus } from './arthara-addon/status';
import { addonStreamUrl, createAddonStream } from './arthara-addon/stream';
import { createAddonStreamController } from './arthara-addon/stream-controller';
import { createSnapshotScheduler, runClosingSnapshot, snapshotStatus, snapshotWanted } from './arthara-addon/snapshot';
import { snapshotCollection } from './orderflow/plan';
import { readOrderflowSettings, readOrderflowSource } from './orderflow/settings';
import { createAddonSwitcher, readAddonEnabled } from './arthara-addon/switch';
import { ADDON_RELAY_URL } from '../shared/arthara-addon';
import { createLogger, type Logger } from './log';
import { createMcpHost } from './mcp/host';
import { createMcpService } from './mcp/service';
import { mcpSnippets } from './mcp/snippets';
import { appPaths, noticesPath, resolveUserData, sameFile, USER_DATA_ENV } from './paths';
import { KEYS } from './settings-keys';
import { claimSingleInstance, corruptCopyName, fatalStartupMessage, relaunchArgs, restoreArg, retryWhileBusy, startupDbAction } from './startup';
import { AUTO_SYNC_CHECK_MS } from './sync-trigger';
import { createUpdateService, type UpdaterLike } from './update/service';
import { readAutoUpdate, writeAutoUpdate } from './update/setting';
import { createWorkerClient } from './worker-client';
import { priceProvider } from './providers/from-addons';
import { HEADLESS_USAGE, isHeadless, parseRunMode, type RunMode } from './headless/args';
import { readStdinLine, runCommand } from './headless/commands';
import { ensurePrivateFolder } from './headless/data-folder';
import { headlessDialogs } from './headless/dialogs';
import { installHeadlessQuit, lockRefusedMessage } from './headless/lifecycle';
import { headlessDbAction } from './startup';
import { pipeAddress } from '../mcp/wire';

/** Per provider request, as in src/cli/sync-cli.ts: a stalled socket becomes an abort, which the provider retries as a network error. */
const REQUEST_TIMEOUT_MS = 30_000;
/** The data relay answers small JSON requests; a slow one counts as unreachable. */
const ADDON_TIMEOUT_MS = 15_000;
/** The licence server is one small JSON request; a slow one counts as offline. */
const LICENSE_TIMEOUT_MS = 10_000;
/** While the app runs, the licence is checked this often (the check itself is due only every 30 days or near the paid date). */
const LICENSE_TICK_MS = 24 * 3600_000;
/** How often the licence state is looked at for changes time alone makes (the paid date passing, a clock fixed). */
const LICENSE_WATCH_MS = 3_600_000;

type AppPaths = ReturnType<typeof appPaths>;
type DbCheck = ReturnType<typeof checkDbFile>;

/** Module scope, because the second-instance handler is registered before main() creates the window. */
let win: BrowserWindow | null = null;
/** main()'s logger once it exists, so a start-up failure after that point is logged as well as shown. */
let fatalLog: Logger | undefined;
/** How this start was asked to run (`process.argv.slice(1)`: the exe's own path is not an argument). */
const mode: RunMode = parseRunMode(process.argv.slice(1));
const headless = isHeadless(mode);
registerAddonPanelScheme();

/** Asks what to do about a damaged database: true for `fix`, false for Quit. */
async function askDamaged(detail: string, fix: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'error', message: 'The market database is damaged.', detail, buttons: [fix, 'Quit'], defaultId: 0, cancelId: 1,
  });
  return response === 0;
}

/** Restores the journal sibling of a market backup when that automatic-recovery backup carries one. */
function restoreJournalSibling(backupFile: string, paths: AppPaths, logger: Logger): void {
  const side = journalSibling(backupFile);
  if (!existsSync(side) || sameFile(side, paths.journalFile)) return;
  try {
    restoreBackup(side, paths.journalFile);
    logger.info(`restored the trading journal from ${side}`);
  } catch (e) {
    logger.warn('the trading journal of the backup could not be restored; the stored journal is kept', e);
  }
}

/**
 * Gets the database file ready to open, before anything has opened it. Returns the health check's result, or null when
 * the user chose to quit. A throw (a restore that fails, a locked file) reaches the fatal handler and changes nothing.
 */
async function prepareDbFile(paths: AppPaths, logger: Logger, prechecked?: DbCheck): Promise<DbCheck | null> {
  // Settings → Restore in the previous run. The restore runs here, never in that run, where Windows refuses to replace the
  // files its worker still had open. The file is then checked like any other.
  // The previous run exits just before this one starts, and may still hold the files for a moment (EBUSY/EPERM).
  // A restore of the database onto itself would delete its -wal and -shm and so roll it back to the last checkpoint.
  const restoreFrom = restoreArg(process.argv);
  // `restoreFrom` comes from Settings → Restore, so never in headless mode; the damaged-file prompts below are decided there.
  let restored = false;
  if (restoreFrom !== null) {
    if (sameFile(restoreFrom, paths.dbFile)) {
      logger.warn(`skipped the restore from ${restoreFrom}: it is the database file itself`);
    } else {
      restored = true;
      await retryWhileBusy(() => restoreBackup(restoreFrom, paths.dbFile), ms => delay(ms));
      logger.info(`restored the database from ${restoreFrom}`);
      // A manual backup carries the order flow in a file beside it. Without one the stored order flow stays as it is.
      const side = orderflowSibling(restoreFrom);
      if (existsSync(side)) {
        try {
          await retryWhileBusy(() => restoreBackup(side, paths.orderflowFile), ms => delay(ms));
          logger.info(`restored the order flow from ${side}`);
        } catch (e) {
          logger.warn('the order flow of the backup could not be restored; the stored order flow is kept', e);
        }
      }
      // The trading journal travels beside the market backup. Without one, the stored journal stays as it is.
      const journalSide = journalSibling(restoreFrom);
      if (existsSync(journalSide)) {
        if (sameFile(journalSide, paths.journalFile)) {
          logger.warn(`skipped the journal restore from ${journalSide}: it is the journal file itself`);
        } else {
          try {
            await retryWhileBusy(() => restoreBackup(journalSide, paths.journalFile), ms => delay(ms));
            logger.info(`restored the trading journal from ${journalSide}`);
          } catch (e) {
            logger.warn('the trading journal of the backup could not be restored; the stored journal is kept', e);
          }
        }
      }
    }
  }
  const check = !restored && prechecked !== undefined ? prechecked : checkDbFile(paths.dbFile);
  // The backups are quick_checked only when they are needed.
  const a = startupDbAction(check, check === 'corrupt' ? newestGoodBackup(paths.backupDir) : null);
  if (headless) {
    // Nobody is there to answer the prompts: the dialog's default when there is a good backup, else stop.
    const h = headlessDbAction(a);
    if (h.action === 'fail') {
      logger.error('database check: corrupt; no good backup');
      throw new Error(h.reason);
    }
    if (h.action === 'restore') {
      logger.error(`database check: corrupt; newest good backup ${basename(h.backup)}`);
      restoreBackup(h.backup, paths.dbFile);
      restoreJournalSibling(h.backup, paths, logger);
      logger.info(`restored the database from ${h.backup}`);
      return check;
    }
    logger.info(`database check: ${check}`);
    return check;
  }
  switch (a.action) {
    case 'open':
      logger.info(`database check: ${check}`);
      return check;
    case 'offer-restore':
      logger.error(`database check: corrupt; newest good backup ${basename(a.backup)}`);
      if (!(await askDamaged(`Restore the backup ${basename(a.backup)}?`, 'Restore backup'))) return null;
      restoreBackup(a.backup, paths.dbFile);
      restoreJournalSibling(a.backup, paths, logger);
      logger.info(`restored the database from ${a.backup}`);
      return check;
    case 'offer-reset': {
      logger.error('database check: corrupt; no good backup');
      const detail = 'There is no good backup to restore. The damaged file is kept beside the new one.';
      if (!(await askDamaged(detail, 'Start with an empty database'))) return null;
      const aside = corruptCopyName(paths.dbFile, new Date());
      renameSync(paths.dbFile, aside);
      // They belong to the damaged file and must never be replayed onto the new one.
      rmSync(`${paths.dbFile}-wal`, { force: true });
      rmSync(`${paths.dbFile}-shm`, { force: true });
      logger.warn(`moved the damaged database to ${aside}; starting with an empty one`);
      return check;
    }
  }
}

async function main(paths: AppPaths): Promise<void> {
  await app.whenReady();
  // The service echoes its log to stdout for journald; a command prints only its own lines.
  const logger = createLogger({ dir: paths.logDir, echo: mode.kind === 'service' });
  fatalLog = logger;
  if (headless && process.platform === 'linux') {
    // With no keyring Electron's store is `basic_text`, which reports itself unavailable until allowed: the token and
    // licence key are then obscured, not encrypted, and the folder's 0700 is what protects them (spec §5).
    safeStorage.setUsePlainTextEncryption(true);
    ensurePrivateFolder(app.getPath('userData'), process.getuid?.() ?? -1, { mkdirSync, statSync, chmodSync }, logger);
  }

  // Run startup PRAGMA quick_check(1) checks in parallel off Electron's main thread so large SQLite files
  // never block Chromium's Browser UI thread (which can stall initial window load on cold page cache).
  const prechecks = restoreArg(process.argv) === null
    ? await checkDbFilesOffThread([[paths.dbFile], [paths.intradayFile, paths.orderflowFile, paths.journalFile]], logger)
    : new Map();
  const precheckedOf = (file: string): DbCheck | undefined => {
    const r = prechecks.get(file);
    return r?.ok ? r.state : undefined;
  };
  app.on('child-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') {
      logger.warn(`child process gone: type=${details.type}, name=${details.name ?? ''}, reason=${details.reason}, exitCode=${details.exitCode}`);
    }
  });

  const check = await prepareDbFile(paths, logger, precheckedOf(paths.dbFile));
  if (check === null) {
    logger.info('quit at the damaged-database prompt');
    app.quit();
    return;
  }

  prepareJournalFile(paths, logger, new Date(), precheckedOf(paths.journalFile));
  // Opened, and so migrated, here, before anything can spawn the worker: the worker's own openDb relies on main having
  // migrated the schema already. safeStorage is used only now that the app is ready.
  const db = openDb(paths.dbFile);
  // The trading journal is financial history: a file that cannot open stops startup rather than silently running with an
  // in-memory or empty book. It is opened and migrated here, before handlers or the paper watch can use it.
  const journalDb = openJournalDb(paths.journalFile);
  const closeJournal = (): void => {
    try {
      journalDb.close();
    } catch (e) {
      logger.warn('closing the trading journal failed', e);
    }
  };
  // Broker summary and exact flow live in their own file; only main writes it (the worker reads it). A file that cannot open costs
  // Arthara, never the app.
  let ax: Db | null = null;
  try {
    ax = openArtharaDb(paths.artharaFile);
  } catch (e) {
    logger.warn('arthara.sqlite could not open; running without Arthara', e);
  }
  /** Closes the Arthara file; a throw is logged so the market database still closes after it. */
  const closeArthara = (): void => {
    try {
      ax?.close();
    } catch (e) {
      logger.warn('closing the Arthara database failed', e);
    }
  };
  // Order flow lives in a third file, written and read by main only. One that cannot open costs order flow, never the app.
  let of: Db | null = null;
  try {
    of = openOrderflowSafely(paths.orderflowFile, paths.backupDir, logger, new Date(), precheckedOf(paths.orderflowFile)).of;
  } catch (e) {
    logger.warn('orderflow.sqlite could not open; running without order flow', e);
  }
  const closeOrderflow = (): void => {
    try {
      of?.close();
    } catch (e) {
      logger.warn('closing the order-flow database failed', e);
    }
  };
  // Stored intraday history lives in its own file, written and read by main only. One that cannot open costs storage, never the app.
  let intradayDb: Db | null = null;
  try {
    intradayDb = openIntradayStoreSafely(paths.intradayFile, paths.backupDir, logger, new Date(), precheckedOf(paths.intradayFile)).store;
  } catch (e) {
    logger.error('intraday store could not be opened', e);
  }
  const closeIntraday = (): void => {
    try {
      intradayDb?.close();
    } catch (e) {
      logger.warn('closing the intraday store failed', e);
    }
  };
  logger.setSecrets(logSecrets(db, safeStorage));

  // Three dedicated utilityProcess workers (spawned lazily on first use, always after openDb migrated the schemas):
  // 1. dbWorker: single SQLite writer for heavy sync/intraday writes, batched pattern commits, and backups/quick_checks.
  // 2. interactive worker: latency-sensitive UI compute (chart scan, scanner, screener, sectors, rotation, strategy).
  // 3. background worker (BELOW_NORMAL priority): rescan, backtest build, and intraday batch scans.
  const dbWorker = createDbWorkerClient(
    () => spawnDbWorkerPort(paths.dbFile, intradayDb === null ? null : paths.intradayFile, logger), logger,
  );
  const worker = createWorkerClient(
    {
      interactive: () => spawnWorkerPort(paths.dbFile, paths.backtestFile, ax === null ? null : paths.artharaFile, logger, 'interactive'),
      background: () => spawnWorkerPort(paths.dbFile, paths.backtestFile, ax === null ? null : paths.artharaFile, logger, 'background'),
      commitRescanBatch: items => dbWorker.commitRescanBatch(items),
    },
    logger,
  );
  /** The auto-sync check, started once the window exists. */
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Deferred startup housekeeping timer (background daily backup, initial rescan, auto-sync). */
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  /** The licence check, started with `timer`. */
  let licenseTimer: ReturnType<typeof setInterval> | undefined;
  /** The hourly licence watch, started with `timer`. */
  let licenseWatchTimer: ReturnType<typeof setInterval> | undefined;
  // A development build may also trust the test key and talk to a local licence server (server/README.md, "Test the
  // licence flow locally"), so the licence can be tried without the production ones. A packaged build uses only the
  // production server and keys.
  const testKey = process.env.IDX_CHART_LICENSE_TEST_KEY;
  const devServer = process.env.IDX_CHART_LICENSE_SERVER;
  const trustedKeys = !app.isPackaged && testKey ? { ...PRODUCTION_KEYS, test: testKey } : PRODUCTION_KEYS;
  // Add-on packages and the catalog are signed by their own keys, never the licence key.
  const { addonKeys, registryKeys } = addonTrust(process.env, app.isPackaged);
  const platformBaseUrl = !app.isPackaged && devServer ? devServer : LICENSE_SERVER_URL;
  const licenseStore = createLicenseStore(db, safeStorage);
  const license = createLicenseService({
    store: licenseStore,
    client: createLicenseClient({ baseUrl: platformBaseUrl, fetch, timeoutMs: LICENSE_TIMEOUT_MS }),
    trustedKeys,
    now: () => new Date(),
    deviceName: hostname(),
    onChange: () => { ctrl.pushStatus(); void ctrl.requestBacktest(); if (mode.kind !== 'command') void addon.refresh(); },
    log: logger,
  });
  const accountStore = createAccountStore(db, safeStorage);
  const account = createAccountService({
    store: accountStore,
    client: createAccountClient({ baseUrl: platformBaseUrl, fetch, timeoutMs: LICENSE_TIMEOUT_MS }),
    trustedKeys,
    deviceName: hostname(),
    platform: headless ? `${process.platform}-headless` : process.platform,
    now: () => new Date(),
    fallbackBearer: () => licenseStore.token(),
    onChange: () => {
      if (ctrlReady) {
        void addonRegistry.reconcileEntitlements();
        ctrl.pushStatus();
      }
    },
    log: logger,
  });
  // The Arthara live data add-on: authenticates via v2 Account access token (falling back to legacy Pro licence token).
  const addonRelay = createRelayClient({ baseUrl: ADDON_RELAY_URL, token: () => account.getAccessToken(), fetch, timeoutMs: ADDON_TIMEOUT_MS });
  const addonEnabled = (): boolean => readAddonEnabled(db);
  // One add-on client for the process, so its in-flight limit and daily cap are shared by every run; the day's count is kept in
  // the settings so a restart does not give the day's cap back.
  // Debounce artharaAddonCalls counter writes (5s + flush on exit) so every single API call does not take a main-thread SQLite write lock.
  let pendingAddonCalls: { day: string; calls: number } | null = null;
  let addonCallsTimer: ReturnType<typeof setTimeout> | undefined;
  const flushAddonCalls = (): void => {
    clearTimeout(addonCallsTimer);
    addonCallsTimer = undefined;
    if (pendingAddonCalls === null || !db.open) return;
    const v = pendingAddonCalls;
    pendingAddonCalls = null;
    try {
      setSetting(db, KEYS.artharaAddonCalls, JSON.stringify(v));
    } catch {
      // Best-effort counter persistence.
    }
  };
  const addonClient = createArtharaAddonClient({
    relay: addonRelay,
    now: () => new Date(),
    counter: {
      load: () => {
        if (pendingAddonCalls !== null) return pendingAddonCalls;
        try {
          const v = JSON.parse(getSetting(db, KEYS.artharaAddonCalls) ?? 'null') as { day?: unknown; calls?: unknown } | null;
          return v !== null && typeof v.day === 'string' && typeof v.calls === 'number' ? { day: v.day, calls: v.calls } : null;
        } catch {
          return null;
        }
      },
      save: v => {
        pendingAddonCalls = v;
        addonCallsTimer ??= setTimeout(flushAddonCalls, 5000);
      },
    },
  });
  // The picks follow the add-on's decisive state (`addon.decisive()`): an `unreachable` answer or a failed link never moves them,
  // and the developer switch off (`none`) puts them back. A failure to switch is logged; the status push and stream sync still run.
  const switchPicks = createAddonSwitcher(db, safeStorage, 'none', undefined, m => logger.warn(m));
  const addon = createAddonStatus({
    relay: addonRelay,
    canLink: () => account.isSignedIn() || licenseStore.token() !== null,
    enabled: addonEnabled,
    now: Date.now,
    setTimer: setTimeout,
    openExternal: url => { shell.openExternal(url).catch((e: unknown) => logger.warn('could not open the Arthara link in the browser', e)); },
    // Shown only while order flow comes from the add-on.
    snapshot: () => {
      try {
        return of !== null && of.open && db.open && readOrderflowSource(db) === 'artharaAddon' ? snapshotStatus(of, db, new Date()) : null;
      } catch {
        return null;
      }
    },
    // Kept across restarts, so a start during a relay outage serves as before it.
    persist: {
      load: () => getSetting(db, KEYS.artharaAddonDecisive),
      save: s => setSetting(db, KEYS.artharaAddonDecisive, s),
    },
    onChange: () => {
      switchPicks(addon.decisive());
      void addonRegistry.reconcileEntitlements();
      ctrl.pushStatus();
      syncAddonStream();
    },
  });
  const addonHostClient = createAddonHostClient({
    spawn: () => spawnAddonHostPort(logger),
    log: logger,
  });
  const pushAddonsChanged = (): void => {
    if (win && !win.isDestroyed()) {
      win.webContents.send(ADDONS_EVENT, addonRegistry.activeContributions());
    }
  };
  const addonRegistry = createAddonRegistry({
    flavor: ACTIVE_BUILD_FLAVOR,
    db,
    safe: safeStorage,
    userDataDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    isHeadless: headless,
    log: logger,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    auth: {
      isEntitled: entitlementId =>
        account.isEntitled(entitlementId)
        || (entitlementId === ENTITLEMENT_IDS.artharaLive ? addon.serves() : license.isPro()),
      hasScope: (entitlementId, scope) => account.hasScope(entitlementId, scope),
      getAccessToken: () => account.getAccessToken(),
    },
    marketData: {
      getBars: async (code, tf, limit) => {
        const daily = getBars(db, code, { adjusted: false });
        const sliced = typeof limit === 'number' && limit > 0 ? daily.slice(-limit) : daily;
        return tf === 'W' ? sliced : sliced;
      },
      listTickers: async () => storedTickers(db).map(t => ({ code: t.code, name: t.name, market: t.market })),
    },
    addonHost: addonHostClient,
    openExternal: async url => { await shell.openExternal(url); },
    onChange: () => {
      syncProResearchWorker();
      pushAddonsChanged();
      if (ctrlReady) ctrl.pushStatus();
    },
  });
  /** The worker's messages for an engine it refuses to run: the bytes on disk are not what the package verified. */
  const ENGINE_REJECTIONS = new Set([
    'Pro Research engine is not a valid v2 engine',
    'Pro Research engine file changed since it was verified',
  ]);
  /** Versions already switched back after a rejection, so a retry of the same broken engine is not rolled back again. */
  const rolledBackEngines = new Set<string>();
  /** Switches the previous version back after the worker refused `version`, and says so on the add-on's Settings card. */
  const handleEngineRejection = async (version: string): Promise<void> => {
    let kept: string | null = null;
    try {
      const summary = await addonInstaller.rollback(ADDON_IDS.proResearch);
      kept = summary?.manifest.version ?? null;
    } catch (e) {
      logger.warn('rolling the Pro Research engine back after the worker refused it failed', e);
    }
    syncProResearchWorker();
    addonRegistry.setInstallNote(ADDON_IDS.proResearch, kept === null
      ? `Pro Research ${version} failed to start`
      : `Pro Research ${version} failed to start; kept ${kept}`);
    if (ctrlReady) ctrl.pushStatus();
  };
  const syncProResearchWorker = (): void => {
    const entry = addonRegistry.getExternalEntry(ADDON_IDS.proResearch);
    void worker.setProResearchModule?.(entry?.entryPath ?? null, entry?.cacheKey ?? '', entry?.entrySha256 ?? '').then(
      () => {},
      (e: unknown) => {
        logger.warn('failed syncing Pro Research external bundle to pattern worker', e);
        const message = e instanceof Error ? e.message : String(e);
        if (!ENGINE_REJECTIONS.has(message)) return;
        const version = addonRegistry.has(ADDON_IDS.proResearch)
          ? addonRegistry.getSummary(ADDON_IDS.proResearch).manifest.version
          : null;
        // One rollback per version: a rejection of the version already switched away from is not acted on again.
        if (version === null || rolledBackEngines.has(version)) return;
        rolledBackEngines.add(version);
        void handleEngineRejection(version);
      },
    );
  };
  let ctrlReady = false;
  for (const builtIn of createFlavorAddons({
    readStatus: () => {
      const v = addon.view();
      return { serves: addon.serves(), state: v.state, currentPeriodEnd: v.currentPeriodEnd };
    },
    triggerActivate: () => addon.activate(),
  })) {
    addonRegistry.register(builtIn);
  }
  const addonInstallRoot = join(app.getPath('userData'), 'addons', 'installed');
  const isDevMode = (): boolean => getSetting(db, KEYS.addonDevMode) === 'on';
  // Community add-ons are self-installed at the user's own responsibility in community & commercial builds;
  // official/paid add-ons and reserved `chartwizard.*` IDs ALWAYS require a valid Ed25519 signature.
  const allowCommunityVerified = ACTIVE_BUILD_FLAVOR !== 'arthara';
  const allowUnsignedCommunity = allowCommunityVerified;
  const communityKeys = communityRegistryTrust(process.env, app.isPackaged);
  const communityUrl = communityRegistryUrl(process.env);
  for (const ext of await scanExternalAddons(addonInstallRoot, {
    trustedKeys: addonKeys,
    allowUnsignedCommunity,
    allowCommunityVerified,
    log: logger,
  })) {
    if (!addonRegistry.has(ext.manifest.id)) {
      addonRegistry.register(ext, { external: true });
    }
  }
  const addonInstaller = createAddonInstaller({
    registry: addonRegistry,
    installRoot: addonInstallRoot,
    platformBaseUrl,
    addonKeys,
    registryKeys,
    communityCatalogUrl: communityUrl,
    communityRegistryKeys: communityKeys,
    allowCommunityVerified,
    isDevMode,
    appVersion: app.getVersion(),
    flavor: ACTIVE_BUILD_FLAVOR,
    platform: process.platform,
    now: () => Math.floor(Date.now() / 1000),
    allowUnsignedCommunity,
    getAccessToken: () => account.getAccessToken(),
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    log: logger,
  });
  await addonRegistry.activateAll();
  syncProResearchWorker();
  logger.info(`add-on registry ready (flavor=${ACTIVE_BUILD_FLAVOR}, count=${addonRegistry.listSummaries().length})`);
  // The catalog updater installs Pro Research for an entitled user, updates it and replaces a version the registry withdrew.
  // It starts with the other timers below (a headless command has already returned by then) and stops on every exit path.
  // Each install and rollback reloads the engine in the pattern worker; a failure there is handled above.
  const addonUpdater = createAddonUpdater({
    installer: {
      fetchCatalog: () => addonInstaller.fetchCatalog(),
      fetchCommunityCatalog: () => addonInstaller.fetchCommunityCatalog(),
      installFromRegistry: async (id, version) => {
        try {
          return await addonInstaller.installFromRegistry(id, version);
        } finally {
          syncProResearchWorker();
        }
      },
      installFromCommunityRegistry: (id, version) => addonInstaller.installFromCommunityRegistry(id, version),
      rollback: async id => {
        try {
          return await addonInstaller.rollback(id);
        } finally {
          syncProResearchWorker();
        }
      },
    },
    registry: addonRegistry,
    // A v2 account entitlement, or the legacy Pro licence that a licence key buys.
    isEntitled: entitlementId =>
      account.isEntitled(entitlementId)
      || (entitlementId === ENTITLEMENT_IDS.proResearch && license.isPro()),
    // A version the worker refused is not installed again: the rollback below already kept the previous engine.
    isBlocked: (id, version) => id === ADDON_IDS.proResearch && rolledBackEngines.has(version),
    autoUpdate: () => getSetting(db, KEYS.addonAutoUpdate) !== 'off',
    appVersion: app.getVersion(),
    now: Date.now,
    setTimer: (fn, ms) => {
      const t = setInterval(fn, ms);
      // No timer keeps a quitting app alive: the check is a background chore.
      t.unref?.();
      return t;
    },
    clearTimer: t => clearInterval(t as ReturnType<typeof setInterval>),
    onState: (id, state) => {
      if (id !== ADDON_IDS.proResearch || !ctrlReady) return;
      ctrl.setProResearchInstall(state);
    },
    log: logger,
  });
  // A development build has no updater (updater: null), so its service reports `unsupported` and never checks. The timers belong
  // to the service: `start` runs once the window exists and `stop` on every exit path, like the others above. If the updater cannot start, the
  // service gets none and reports `unsupported`; a broken updater must not stop the app from starting.
  let updater: UpdaterLike | null = null;
  // Headless has none either: the VPS is updated by deploying a build.
  if (app.isPackaged && !headless) {
    try {
      updater = createUpdater(logger);
    } catch (e) {
      logger.warn('auto-update is off: the updater could not start', e);
    }
  }
  const update = createUpdateService({
    updater,
    current: app.getVersion(),
    getAuto: () => readAutoUpdate(db),
    setAuto: on => writeAutoUpdate(db, on),
    // A restart to install must not cut a sync off half-way.
    canInstall: () => !ctrl.status().sync.running,
    now: Date.now,
    log: logger,
    onChange: () => ctrl.pushStatus(),
  });
  const invezgoAddonInstance = addonRegistry.getInstance(ADDON_IDS.invezgoByok);
  // Pro Research is the add-on, never the licence alone: its engine is what the Backtest tab and the intraday scanner run on.
  const proResearchInstalled = (): boolean => addonRegistry.getInstance(ADDON_IDS.proResearch) !== null;
  const ctrl = createController({
    db,
    dbWorker,
    journal: journalDb,
    log: logger,
    safe: safeStorage,
    makeProvider: id => priceProvider(id, {
      instance: addonId => addonRegistry.getInstance(addonId),
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      flavor: ACTIVE_BUILD_FLAVOR,
    }),
    makeFlow: () => {
      const inst = addonRegistry.getInstance(ADDON_IDS.idxFlow);
      if (!inst?.createFlowSource) {
        return {
          async day() {
            return { kind: 'failed', message: `idx.co.id foreign flow is not available in the ${ACTIVE_BUILD_FLAVOR} build.` };
          },
        };
      }
      return inst.createFlowSource();
    },
    worker,
    now: () => new Date(),
    backupDir: paths.backupDir,
    emit: s => {
      if (win && !win.isDestroyed()) win.webContents.send(STATUS_EVENT, s);
    },
    paperSwept: () => {
      paperWatch.changed();
      alerts.swept();
    },
    license: () => license.status(),
    hasProResearch: proResearchInstalled,
    proResearch: () => addonRegistry.getInstance(ADDON_IDS.proResearch)?.proResearch ?? null,
    addon: () => { const v = addon.view(); return v.enabled ? v.state : null; },
    addonServes: () => addon.serves(),
    addonSnapshot: () => addon.view().snapshot,
    addonRelay,
    update: () => update.status(),
    ...(intradayDb === null ? {} : {
      intradayStore: {
        store: intradayDb,
        file: paths.intradayFile,
        arthara: () => (addon.serves() ? addonClient.intradayHistory : null),
      },
    }),
    ...(ax === null ? {} : {
      arthara: {
        ax,
        addonClient,
        makeClient: (key: string) => createArtharaClient({
          key,
          userAgent: `Chartwizard/${app.getVersion()}`,
          fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
        }),
      },
      ...(invezgoAddonInstance?.createInvezgoClient ? {
        invezgo: {
          makeClient: (key: string) => invezgoAddonInstance.createInvezgoClient!({ key, userAgent: `Chartwizard/${app.getVersion()}` }),
        },
      } : {}),
      ...(of === null ? {} : { orderflow: { of } }),
    }),
  });
  ctrlReady = true;

  // The MCP side: chart images drawn in a hidden window, the tools answered from the same handlers the window uses, and
  // the pipe AI agents' bridges connect to. Nothing listens or opens a window until the toggle is on and an agent asks.
  // In development the render page comes from the dev server, so it shares the app's origin and so its saved theme.
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const chartRenderer = createChartRenderer({
    preload: join(import.meta.dirname, '../preload/render.cjs'),
    page: !app.isPackaged && devUrl ? `${devUrl}/render/index.html` : join(import.meta.dirname, '../renderer/render/index.html'),
    log: logger,
  });
  const dynamicMcpName = (addonId: string, toolName: string): string =>
    `${addonId.replace(/[^a-z0-9_]/gi, '_')}__${toolName}`;
  const mcpHost = createMcpHost({
    userData: app.getPath('userData'),
    log: logger,
    now: () => new Date(),
    call: (tool, args) => mcpService.call(tool, args),
    listDynamicTools: () => addonRegistry.activeContributions().mcpTools.map(t => ({
      name: dynamicMcpName(t.addonId, t.name),
      description: `[${t.addonId}] ${t.description}`,
      inputSchema: { ...t.inputSchema },
      readOnly: t.readOnly !== false,
    })),
    callDynamicTool: async (fullName, args) => {
      const found = addonRegistry.activeContributions().mcpTools.find(t => dynamicMcpName(t.addonId, t.name) === fullName);
      if (!found) throw new Error(`Unknown add-on MCP tool: ${fullName}`);
      return addonRegistry.callMcpTool(found.addonId, found.name, args);
    },
  });
  // The tickers whose prices stream for paper trading and for alerts, whether or not a chart shows them.
  let paperCodes: string[] = [];
  const watchPrices = (): void => addonStream.setWatch([...new Set([...paperCodes, ...alerts.codes().filter(c => marketOf(c) === 'IDX')])]);
  const outside = (what: OutsideChange): void => {
    if (win && !win.isDestroyed()) win.webContents.send(OUTSIDE_EVENT, what);
  };
  const alerts = createPriceAlerts({
    db,
    now: Date.now,
    fire: a => {
      const at = a.fired?.price ?? a.price;
      logger.info(`price alert: ${a.code} ${a.when} ${a.price}, at ${at}`);
      if (headless || !Notification.isSupported()) return;
      const n = new Notification({ title: `${a.code} ${a.when === 'above' ? 'rose to' : 'fell to'} ${at}`, body: a.note || `Your alert: ${a.when} ${a.price}` });
      n.on('click', () => { if (win && !win.isDestroyed()) win.show(); });
      n.show();
    },
    changed: () => {
      watchPrices();
      outside('alerts');
    },
  });
  // Open paper positions and orders, checked against every live quote of their tickers; the add-on's stream carries those
  // tickers for it (`setWatch`), and the local live feed sends what it has.
  const paperWatch = createPaperWatch({
    read: () => getActivePaperBook(db, 'IDR', Date.now(), journalDb),
    evaluate: req => evaluatePaperTicker(db, req, Date.now(), journalDb),
    want: codes => {
      paperCodes = codes;
      watchPrices();
    },
    push: r => {
      for (const e of r.events) {
        logger.info(e.kind === 'blocked'
          ? `paper trading: ${e.code} fill deferred (${e.lockReason ?? 'locked'})`
          : `paper trading: ${e.code} ${e.kind} filled at ${e.price} from a live quote`);
        if (e.kind !== 'blocked') {
          void addonRegistry.emitEvent({
            kind: 'trade:closed',
            timestamp: Date.now(),
            payload: { code: e.code, kind: e.kind, price: e.price },
          });
        }
      }
      if (win && !win.isDestroyed()) win.webContents.send(PAPER_EVENT, r);
    },
    now: Date.now,
    warn: m => logger.warn(m),
  });
  // The watchlist's order books: the add-on's stream carries them (`setBooks`), each minute's pressure is stored for the charts and
  // the window is told what changed. Without orderflow.sqlite nothing is stored and the rows still show the pressure.
  const bookWatch = createBookWatch({
    watchlist: () => readWatchlist(db),
    want: codes => addonStream.setBooks(codes),
    save: rows => { if (of !== null && of.open) storeBookMinutes(of, rows); },
    push: r => { if (win && !win.isDestroyed()) win.webContents.send(BOOK_EVENT, r); },
    connected: () => addonStream.connected(),
    now: Date.now,
    warn: m => logger.warn(m),
  });
  // Crypto's live prices, trades and order books, from the exchanges' own streams. Its books are followed as the watchlist's are.
  const cryptoLive = createCryptoLive({
    enabled: () => ctrl.cryptoLive(),
    watchlist: () => (db.open ? readWatchlist(db) : []),
    venueOf: code => ctrl.cryptoVenue(code),
    push: u => {
      if (u.removedBooks !== undefined) bookWatch.removed(u.removedBooks);
      if (u.orderbooks !== undefined) bookWatch.books(u.orderbooks);
      if (win && !win.isDestroyed()) win.webContents.send(LIVE_BRIDGE_EVENT, u);
    },
    log: m => logger.info(m),
  });
  const liveBridge = createLiveBridgeServer({
    appVersion: app.getVersion(),
    log: logger,
    lookupConfluence: createConfluenceLookup(db),
    onUpdate: u => {
      if (u.quotes !== undefined && db.open) {
        paperWatch.quotes(u.quotes);
        alerts.quotes(u.quotes);
      }
      if (u.removedBooks !== undefined) bookWatch.removed(u.removedBooks);
      if (u.orderbooks !== undefined) bookWatch.books(u.orderbooks);
      if (win && !win.isDestroyed()) win.webContents.send(LIVE_BRIDGE_EVENT, u);
    },
  });
  // The add-on's live stream: one WebSocket to the relay while the add-on serves data (`addon.serves()`, which is false with
  // the developer switch off), its frames mapped into the live store as the 'arthara' source. It follows the add-on's state
  // through onChange above and the open chart through setLiveFocus (src/main/arthara-addon/stream-controller.ts).
  let liveFocus: LiveFocus = { code: null, tf: 'D', bookCode: null };
  // Today's order flow of the open chart's ticker, from the stream's `done` and `trades` frames. The chart reloads at most every
  // ORDERFLOW_LIVE_PUSH_MS while it changes (a counter of its own in the status, which no other tab reads); it is stored as a partial session at the IDX close, when the stream
  // stops and at quit.
  const ORDERFLOW_LIVE_PUSH_MS = 10_000;
  let orderflowLivePush: ReturnType<typeof setTimeout> | undefined;
  const liveOf = of;
  const liveOrderflow = liveOf === null ? null : createLiveOrderflow({
    of: liveOf,
    minimum: createLargeSize(db),
    now: () => new Date(),
    warn: m => logger.warn(m),
    // Order flow switched off collects nothing (R17).
    collect: () => db.open && readOrderflowSettings(db).mode !== 'off',
    // Nothing is pushed while no chart is focused: its order flow is not on screen.
    onChange: () => {
      if (liveFocus.code === null) return;
      orderflowLivePush ??= setTimeout(() => { orderflowLivePush = undefined; ctrl.orderflowLive(); }, ORDERFLOW_LIVE_PUSH_MS);
    },
  });
  // The IDX session closing (idxSessionOpen going false) stores what the accumulator holds.
  let sessionWasOpen = idxSessionOpen(new Date());
  const closeWatchTimer = setInterval(() => {
    const open = idxSessionOpen(new Date());
    if (sessionWasOpen && !open) liveOrderflow?.flush();
    sessionWasOpen = open;
  }, 60_000);
  // The first `done` and `trades` frame of each ticker each day is logged, so the log shows whether live order flow arrives.
  const orderflowSeen = new Set<string>();
  const logFirstOrderflow = (f: ArtharaFrame): void => {
    const key = `${wibDayKey(Date.now())}|${String(f.type)}|${String(f.ticker)}`;
    if (orderflowSeen.has(key)) return;
    orderflowSeen.add(key);
    const n = Array.isArray(f.rows) ? f.rows.length : 0;
    logger.info(`add-on order flow: first ${String(f.type)} frame of ${String(f.ticker)} today (${n} rows${f.full === true ? ', full' : ''})`);
  };
  const addonFeed = createArtharaFeed({
    ingest: i => { liveBridge.store.ingest('arthara', i); },
    now: Date.now,
    onDone: f => { logFirstOrderflow(f); liveOrderflow?.onDone(f); },
    onTrades: f => { logFirstOrderflow(f); liveOrderflow?.onTrades(f); },
  });
  const addonStream = createAddonStreamController({
    serves: () => addon.serves(),
    open: h => createAddonStream({
      url: addonStreamUrl(ADDON_RELAY_URL),
      token: () => account.getAccessToken(),
      setTimer: setTimeout,
      now: Date.now,
      onFrame: h.onFrame,
      onEnd: h.onEnd,
      onOpen: h.onOpen,
      log: line => logger.info(line),
    }),
    feed: addonFeed,
    clearStore: codes => liveBridge.store.clear('arthara', codes),
    beforeStop: () => liveOrderflow?.flush(),
    // Settings then shows Renew or the licence state.
    onEnded: () => { void addon.refresh(); },
    // A resubscribe repeats the latest trades: never counted twice, even if upstream leaves `replace: true` out.
    replay: codes => liveOrderflow?.expectReplay(codes),
    log: line => logger.warn(line),
  });
  paperWatch.changed();
  watchPrices();
  bookWatch.changed();
  cryptoLive.changed();
  // The closing order-flow snapshot (src/main/arthara-addon/snapshot.ts): 15:45 and 16:20 WIB, while order flow comes from the
  // add-on and its stream runs. Its `done` subscriptions merge after the open chart's.
  const snapshots = liveOf === null ? null : createSnapshotScheduler({
    of: liveOf,
    now: () => new Date(),
    setTimer: setTimeout,
    clearTimer: clearTimeout,
    wanted: () => snapshotWanted(db, addonEnabled()),
    // A stream still reconnecting (a relay outage) is not ready: the pass waits instead of missing the day.
    ready: () => addon.serves() && addonStream.connected(),
    run: (pass, date, aborted) => runClosingSnapshot({
      want: extra => addonStream.setExtra(extra),
      onFrames: l => addonStream.onFrames(l),
      of: liveOf,
      codes: snapshotCollection(db).codes,
      date,
      pass,
      setTimer: setTimeout,
      flush: code => liveOrderflow?.flush(code),
      // The open chart's own ticker already has its done subscribed: its table is the live one, never subscribed again.
      held: code => (addonStream.focusDone(code) ? liveOrderflow?.heldDone(code) ?? null : null),
      aborted,
      log: line => logger.warn(line),
    }),
    // Settings' snapshot line and an open chart's order flow read again.
    onSettled: () => ctrl.orderflowLive(),
    log: line => logger.info(line),
  });
  const syncAddonStream = (): void => {
    addonStream.sync();
    snapshots?.plan();
  };
  // The bridge is run by the client as plain Node through this exe. The user-data folder is passed on only when
  // IDX_CHART_USER_DATA moved it, already made absolute: the bridge would resolve a relative one against its own folder.
  const snippets = mcpSnippets({
    execPath: process.execPath,
    bridgeScript: join(import.meta.dirname, 'mcp-bridge.js'),
    userDataOverride: process.env[USER_DATA_ENV] ? app.getPath('userData') : null,
  });

  // Built once: the window's IPC and the MCP tools answer from the same handlers.
  const handlers = createHandlers({
    db,
    journalDb,
    ax,
    of,
    ctrl,
    liveOrderflow: code => (addonStream.running() ? liveOrderflow?.today(code) ?? null : null),
    log: logger,
    worker,
    dbWorker,
    safe: safeStorage,
    now: () => new Date(),
    dialogs: headless ? headlessDialogs(logger) : electronDialogs(() => win),
    appVersion: app.getVersion(),
    license,
    addon,
    update,
    noticesFile: noticesPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    // The restore runs in the next process (prepareDbFile), never this one: utilityProcess.kill() returns before the worker
    // has closed market.sqlite and its -wal and -shm, and Windows fails copying over or deleting open files (EBUSY/EPERM).
    // This process lets go of what it can first. app.exit emits no will-quit, so nothing below runs twice. The lock is
    // released before the relaunch: a new process that lost the lock race would exit as a second instance and drop the restore.
    restart: f => {
      clearTimeout(startupTimer);
      clearInterval(timer);
      clearInterval(licenseTimer);
      clearInterval(licenseWatchTimer);
      clearInterval(closeWatchTimer);
      clearTimeout(orderflowLivePush);
      addon.stop();
      snapshots?.stop();
      cryptoLive.stop();
      bookWatch.stop();
      addonStream.stop();
      addonUpdater.stop();
      update.stop();
      flushAddonCalls();
      worker.dispose();
      dbWorker.dispose();
      void mcpHost.close().catch((e: unknown) => logger.warn('closing the MCP pipe before the restart failed', e));
      void liveBridge.close().catch((e: unknown) => logger.warn('closing the live bridge before the restart failed', e));
      chartRenderer.dispose();
      closeArthara();
      closeIntraday();
      closeOrderflow();
      closeJournal();
      try {
        db.close();
      } catch (e) {
        logger.warn('closing the database before the restart failed', e);
      }
      app.releaseSingleInstanceLock();
      app.relaunch({ args: relaunchArgs(process.argv.slice(1), f) });
      app.exit(0);
    },
    mcp: {
      // A command only stores the setting; the service opens the socket at its next start.
      setEnabled: mode.kind === 'command' ? async () => {} : on => (on ? mcpHost.open() : mcpHost.close()),
      lastUsed: () => mcpHost.lastUsed(),
      snippets,
    },
    liveBridge,
    addons: addonRegistry,
    addonInstaller,
    account,
    paperWatch,
    alerts,
    bookWatch,
    cryptoLive,
    setLiveFocus: f => {
      liveFocus = f;
      addonStream.setFocus(f);
      cryptoLive.setPanes(f.panes ?? []);
    },
  });
  // Open-Core MCP tools work for free; `get_backtest` & `run_strategy` check Pro Research (`isPro`).
  const mcpService = createMcpService({
    handlers,
    isPro: proResearchInstalled,
    canWrite: () => getSetting(db, KEYS.mcpWrite) === 'on',
    now: Date.now,
    paperChanged: s => {
      if (win && !win.isDestroyed()) win.webContents.send(PAPER_EVENT, { ...s, events: [] });
    },
    changed: outside,
    warn: m => logger.warn(m),
    canReadSource: id => addonRegistry.canMcpReadSource(id),
    render: job => chartRenderer.render(job),
    runStrategy: request => {
      const version = ctrl.backtestVersion();
      if (version === null) throw new ProRequiredError();
      return worker.backtestStrategy(version, request, 'mcp');
    },
  });

  // Before any window exists, so no channel is ever invoked without a handler.
  registerIpc(ipcMain, handlers, logger);

  if (mode.kind === 'command') {
    // One command, then out: no window, timers, rescan or socket. Nothing has spawned the worker or the render window.
    const code = await runCommand(mode.command, {
      invoke: handlers,
      ctrl,
      readSecret: () => readStdinLine(process.stdin),
      out: line => process.stdout.write(`${line}\n`),
      err: line => process.stderr.write(`${line}\n`),
      socketPath: pipeAddress(app.getPath('userData')),
      addonLink: async () => (addonEnabled() ? (await addonRelay.link()).url : null),
      account,
      listAddons: () => handlers.listAddons(),
      addonOps: {
        fetchCommunityCatalog: () => handlers.fetchCommunityCatalog(),
        installCommunityAddon: id => handlers.installCommunityAddon(id),
        installGitHubAddon: spec => handlers.installGitHubAddon(spec),
        installLocalAddon: dir => handlers.installLocalAddon(dir),
        uninstallAddon: id => handlers.uninstallAddon(id),
        reloadAddon: id => handlers.reloadAddon(id),
      },
    });
    flushAddonCalls();
    worker.dispose();
    dbWorker.dispose();
    chartRenderer.dispose();
    closeArthara();
    closeIntraday();
    closeOrderflow();
    db.close();
    app.exit(code);
    return;
  }

  if (headless) {
    installHeadlessQuit(app, process, logger);
    logger.info(`headless: serving AI agents on ${pipeAddress(app.getPath('userData'))} while access is on`);
  } else {
    serveAddonPanels(() => addonRegistry.activeContributions().panels);
    win = createMainWindow(join(import.meta.dirname, '../preload/index.cjs'), logger);
    // Closing the main window quits the app. window-all-closed alone is not enough: the hidden chart image window counts as
    // a window and lives on for 2 minutes after each image, so the app would keep running headless, still answering agents,
    // and a relaunch would hit the single-instance lock and find no window to show.
    win.on('closed', () => {
      chartRenderer.dispose();
      app.quit();
    });
  }
  if (getSetting(db, KEYS.mcpEnabled) === 'on') {
    mcpHost.open().catch((e: unknown) => logger.warn('the MCP pipe could not open', e));
  }
  if (!headless) {
    liveBridge.applyConfig(readLiveBridgeConfig(db)).catch((e: unknown) => logger.warn('the live bridge could not initialize', e));
  }

  const autoSync = (): void => {
    ctrl.maybeAutoSync().catch((e: unknown) => logger.error('auto-sync failed', e));
    // Never throws: the active extra-data source's check, which starts a run when a session is out.
    void ctrl.maybeExtra();
  };
  const runStartupBackups = (): void => {
    // Runs asynchronously off the main thread in dbWorker (including PRAGMA quick_check); dailyBackup deduplicates by target file.
    void (async () => {
      if (check === 'ok' && db.open) {
        try {
          await dbWorker.dailyBackup(paths.dbFile, paths.backupDir, new Date(), 'market');
        } catch (e) {
          logger.warn('daily backup failed', e);
        }
      }
      if (of !== null && of.open) {
        try {
          await dbWorker.dailyBackup(paths.orderflowFile, paths.backupDir, new Date(), 'orderflow');
        } catch (e) {
          logger.warn('daily backup of the order flow failed', e);
        }
      }
      if (intradayDb !== null && intradayDb.open) {
        try {
          await dbWorker.dailyBackup(paths.intradayFile, paths.backupDir, new Date(), 'intraday');
        } catch (e) {
          logger.warn('daily backup of the intraday store failed', e);
        }
      }
      if (journalDb.open) {
        try {
          await dbWorker.dailyBackup(paths.journalFile, paths.backupDir, new Date(), 'journal');
        } catch (e) {
          logger.warn('daily backup of the trading journal failed', e);
        }
      }
    })();
  };
  const startBackgroundWork = (): void => {
    void ctrl.requestRescan();
    autoSync();
    runStartupBackups();
  };
  if (headless) {
    startBackgroundWork();
  } else {
    // Let the window paint and answer the renderer's initial IPC burst before kicking off background rescan/sync/backup.
    let started = false;
    const kick = (): void => {
      if (started) return;
      started = true;
      clearTimeout(startupTimer);
      startupTimer = setTimeout(startBackgroundWork, 300);
    };
    win?.webContents.once('did-finish-load', kick);
    startupTimer = setTimeout(kick, 1500);
  }
  timer = setInterval(autoSync, AUTO_SYNC_CHECK_MS);
  // `tick` never throws. Its first run may refresh the token, which pushes the status to the window that now exists.
  void license.tick();
  if (account.isSignedIn()) void account.refresh().catch(e => logger.warn('account refresh failed', e));
  licenseTimer = setInterval(() => {
    void license.tick();
    if (account.isSignedIn()) void account.refresh().catch(e => logger.warn('account refresh failed', e));
  }, LICENSE_TICK_MS);
  // `watch` never throws either. It pushes the status when time alone moved the state, and checks at once while in `clock`.
  licenseWatchTimer = setInterval(() => void license.watch(), LICENSE_WATCH_MS);
  update.start();
  addon.start();
  addonUpdater.start();
  // A start after 16:20 WIB runs the evening retry once the stream is up.
  snapshots?.plan();

  // Headless keeps its own window-all-closed listener (installHeadlessQuit): the chart window closing must not end the service.
  if (!headless) app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    clearTimeout(startupTimer);
    clearInterval(timer);
    clearInterval(licenseTimer);
    clearInterval(licenseWatchTimer);
    clearInterval(closeWatchTimer);
    clearTimeout(orderflowLivePush);
    addon.stop();
    void addonRegistry.deactivateAll();
    addonHostClient.dispose();
    snapshots?.stop();
    cryptoLive.stop();
    bookWatch.stop();
    addonStream.stop();
    addonUpdater.stop();
    update.stop();
    flushAddonCalls();
    worker.dispose();
    dbWorker.dispose();
    void mcpHost.close().catch((e: unknown) => logger.warn('closing the MCP pipe failed', e));
    void liveBridge.close().catch((e: unknown) => logger.warn('closing the live bridge failed', e));
    chartRenderer.dispose();
    // The Arthara file first: once it is closed the controller starts no run or evening check.
    closeArthara();
    closeIntraday();
    closeOrderflow();
    closeJournal();
    db.close();
  });
}

// Chromium reads `--headless` too, as its own headless mode, so on a Linux VPS it starts with no X or Wayland display and the
// offscreen chart window still paints. The VPS has no GPU either: without this, every start logs a page of GPU errors
// while Chromium falls back to software, which it does anyway.
if (headless && process.platform === 'linux') app.commandLine.appendSwitch('disable-gpu');
if (mode.kind === 'usage') {
  process.stderr.write(`${mode.message}\n\n${HEADLESS_USAGE}\n`);
  app.exit(2);
} else if (!claimSingleInstance(app, resolveUserData(process.env, app.getPath('appData')))) {
  // The desktop app's second start just focuses the first one's window (`second-instance`); a headless one says why it stopped.
  const refused = lockRefusedMessage(mode);
  if (refused !== null) {
    process.stderr.write(`${refused}\n`);
    app.exit(1);
  }
} else {
  const paths = appPaths(app.getPath('userData'));
  // A locked file or an openDb failure is reported (never answered with a restore) instead of leaving a windowless process
  // holding the single-instance lock.
  main(paths).catch((e: unknown) => {
    try {
      fatalLog?.error('startup failed', e);
    } catch {
      // The error box still reports it.
    }
    const m = fatalStartupMessage(e, paths.dbFile);
    if (headless) process.stderr.write(`${m.title}: ${m.text}\n`);
    else dialog.showErrorBox(m.title, m.text);
    app.exit(1);
  });
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}
