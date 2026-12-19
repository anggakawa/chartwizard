// The scan worker's message handler. `src/worker/index.ts` wires it to `process.parentPort`; tests wire it to an in-process port.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isWorkerEngine, type ProResearchWorkerEngine, type ResearchHost } from '../main/addons/research-contract';
import type { Db } from '../main/db/open';
import type { Market } from '../shared/markets';
import type { ScreenerRow } from '../shared/screener';
import { brokerRotationAsync } from '../main/broker-rotation/rows';
import { CLASSIFICATION_STAMP, getStamp } from '../main/db/arthara';
import { createScannerCache, scannerRowsAsync } from '../main/scanner/rows';
import { screenerRowsMaybeAsync } from '../main/screener/rows';
import { sectorRowsMaybeAsync } from '../main/sectors/rows';
import { loadClassification, type Classification } from '../main/sectors/classification';
import type { RescanBatchItem } from './db-protocol';
import { rescanStale, scanChart, type JobLog, type ScanFn } from './jobs';
import type { FromWorker, ToWorker } from './protocol';
import { createBarsCache, createResearchHost } from './research-host';

/**
 * `openStore` opens `backtest.sqlite`; the handler calls it on the first backtest message, keeps the result and tries again after a throw.
 * `ax` opens `arthara.sqlite` read-only (null when it cannot), absent when the app runs without it; the handler calls it on the first
 * screener, sectors, backtest, strategy or rotation message, keeps a connection, and tries again on a later such message while it has none.
 * `delegateRescanWrites`: when true (background worker in 3-worker mode), pattern rescan commits are batched and posted as `rescan:commit`
 * to be written by the single DB/Sync worker rather than acquiring write locks on `market.sqlite` from this process.
 */
export type WorkerHandlerDeps = {
  db: Db;
  scan?: ScanFn;
  openStore: () => Db;
  ax?: () => Db | null;
  delegateRescanWrites?: boolean;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What a Pro message answers when the add-on is not on disk: nothing in the core computes it. */
const NOT_INSTALLED = 'Pro Research is not installed';
const NOT_A_V2_ENGINE = 'Pro Research engine is not a valid v2 engine';
const ENGINE_FILE_CHANGED = 'Pro Research engine file changed since it was verified';

/**
 * A chart request is scanned right away. A rescan runs in the background without being awaited: it yields to the event
 * loop after every job, so the next chart request is handled between two jobs instead of waiting for the whole rescan.
 */
export function createWorkerHandler(d: WorkerHandlerDeps, post: (m: FromWorker) => void): (m: ToWorker) => void {
  const log: JobLog = (level, msg) => post({ type: 'log', level, msg });
  let store: Db | null = null;
  const openedStore = (): Db => (store ??= d.openStore());
  let ax: Db | null = null;
  /** Whether the Arthara file could not be opened, and whether a read of it failed, each logged once. */
  let axUnopened = false;
  let axFailing = false;
  /** The Arthara database, opened on first need and tried again while it is null; a failure to open is logged once. */
  const openAx = (): Db | null => {
    if (ax === null && d.ax) {
      ax = d.ax();
      if (ax === null && !axUnopened) {
        log('warn', "arthara.sqlite could not be opened read-only; Chartwizard uses the provider's sectors and idx.co.id foreign flow");
      }
      axUnopened = ax === null;
    }
    return ax;
  };
  const isPromise = <T>(v: T | Promise<T>): v is Promise<T> =>
    typeof v === 'object' && v !== null && typeof (v as Promise<T>).then === 'function';
  /**
   * A computation with the Arthara database when it opens. A read of it that fails costs only Arthara: the computation runs again
   * without it (idx.co.id flow, the provider's sectors), and an error that happens without Arthara too is the computation's own.
   */
  const withAxMaybeAsync = <T>(compute: (axDb: Db | null) => T | Promise<T>): T | Promise<T> => {
    const opened = openAx();
    if (opened === null) return compute(null);
    const onErr = (e: unknown): T | Promise<T> => {
      const plain = compute(null);
      if (!axFailing) log('warn', `reading arthara.sqlite failed; Chartwizard computes without it: ${messageOf(e)}`);
      axFailing = true;
      return plain;
    };
    try {
      const result = compute(opened);
      if (isPromise(result)) {
        return result.then(v => { axFailing = false; return v; }, onErr);
      }
      axFailing = false;
      return result;
    } catch (e) {
      return onErr(e);
    }
  };
  const screener = (market: Market): ScreenerRow[] | Promise<ScreenerRow[]> => withAxMaybeAsync(axDb => screenerRowsMaybeAsync(d.db, market, axDb));
  const scannerCache = createScannerCache();
  let nextCommitBatchId = 1;
  const pendingCommits = new Map<number, { resolve: (stored: number) => void; reject: (e: Error) => void }>();
  const delegateCommit = d.delegateRescanWrites
    ? (items: RescanBatchItem[]): Promise<number> => new Promise((resolve, reject) => {
      const id = nextCommitBatchId++;
      pendingCommits.set(id, { resolve, reject });
      post({ type: 'rescan:commit', id, items });
    })
    : undefined;
  /** The stored IDX-IC classification for the backtest and strategy reads; cached by stamp so filter clicks avoid re-reading. */
  let cachedClass: { stamp: number | null; value: Classification | null } | null = null;
  const classification = (): Classification | null => {
    const opened = openAx();
    if (opened === null) return null;
    const stamp = getStamp<number>(opened, CLASSIFICATION_STAMP);
    if (cachedClass !== null && cachedClass.stamp === stamp) return cachedClass.value;
    const value = loadClassification(opened);
    cachedClass = { stamp, value };
    return value;
  };
  /** Runs a backtest read and answers its result, or `failed` with the error's message (a store that cannot be opened included). */
  const answer = (id: number, read: () => FromWorker): void => {
    try {
      post(read());
    } catch (e) {
      post({ type: 'failed', id, message: messageOf(e) });
    }
  };
  /** The v2 engine loaded from the verified add-on file; null until one loads, and again after an unload or a failed load. */
  let proEngine: ProResearchWorkerEngine | null = null;
  let proLoadSeq = 0;
  let proLoading: Promise<void> | null = null;
  const notInstalled = (id: number): void => { post({ type: 'failed', id, message: NOT_INSTALLED }); };
  /** Answers a Pro read with the loaded engine; one that arrives while a load is in flight waits for it. */
  const answerWhenReady = (id: number, read: (engine: ProResearchWorkerEngine) => FromWorker): void => {
    const engine = proEngine;
    if (engine !== null && proLoading === null) {
      answer(id, () => read(engine));
    } else if (proLoading === null) {
      notInstalled(id);
    } else {
      void proLoading.then(() => answerWhenReady(id, read));
    }
  };
  /** Runs a Pro computation with the engine once any load in flight has finished; without one it rejects as not installed. */
  const startWhenReady = <T>(run: (engine: ProResearchWorkerEngine) => Promise<T>): Promise<T> => {
    const start = (): Promise<T> => {
      if (proLoading !== null) return proLoading.then(start);
      const engine = proEngine;
      return engine === null ? Promise.reject(new Error(NOT_INSTALLED)) : Promise.resolve().then(() => run(engine));
    };
    return start();
  };
  /**
   * The newest request of the two lanes the interface asks on: the tab's runs and its trade list. Such a read asks between two
   * stocks whether it is still its lane's newest, and ends with a null result when it is not: the tab shows only its last request.
   * An agent's runs (the `mcp` lane) are never ended: an agent comparing rules asks several at once and wants every answer.
   */
  const newest = { tab: 0, trades: 0 };
  /** The bars the strategy reads have read, kept for the worker's lifetime: a changed exit rule does not read them again. */
  const bars = createBarsCache(d.db);
  /**
   * The Pro Research host of one request: the market database, the store, the loaded sector classification and the bars cache the
   * engine reads through. The handler builds a new one per request, so the host's sector map never outlives what it was read from.
   */
  const researchHost = (target: Db): ResearchHost => createResearchHost({
    db: d.db, store: target, classification: classification(), readBars: bars.get, log,
  });
  /** Starts a strategy read and answers its result when it settles, or `failed` (a store that cannot be opened included). */
  const answerLater = <T>(id: number, read: (engine: ProResearchWorkerEngine) => Promise<T>, done: (result: T) => FromWorker): void => {
    startWhenReady(read).then(
      result => post(done(result)),
      (e: unknown) => post({ type: 'failed', id, message: messageOf(e) }),
    );
  };
  return m => {
    switch (m.type) {
      case 'chart':
        try {
          const { hits, detectorErrors } = scanChart(m.bars, m.cfg, { label: m.label, log, scan: d.scan });
          post({ type: 'chart:done', id: m.id, hits, detectorErrors });
        } catch (e) {
          post({ type: 'failed', id: m.id, message: messageOf(e) });
        }
        return;
      case 'scanner':
        scannerRowsAsync(d.db, m.tf, m.market, m.engineVersion, scannerCache).then(
          rows => post({ type: 'scanner:done', id: m.id, rows }),
          (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
        );
        return;
      case 'screener':
        try {
          const r = screener(m.market);
          if (isPromise(r)) {
            r.then(
              rows => post({ type: 'screener:done', id: m.id, rows }),
              (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
            );
          } else {
            post({ type: 'screener:done', id: m.id, rows: r });
          }
        } catch (e) {
          post({ type: 'failed', id: m.id, message: messageOf(e) });
        }
        return;
      case 'sectors': {
        const started = Date.now();
        try {
          const r = withAxMaybeAsync(axDb => sectorRowsMaybeAsync(d.db, m.minValue, m.level, axDb));
          if (isPromise(r)) {
            r.then(
              result => {
                log('info', `sectors: ${result.sectors.length} sectors at Rp${m.minValue} in ${Date.now() - started} ms`);
                post({ type: 'sectors:done', id: m.id, result });
              },
              (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
            );
          } else {
            log('info', `sectors: ${r.sectors.length} sectors at Rp${m.minValue} in ${Date.now() - started} ms`);
            post({ type: 'sectors:done', id: m.id, result: r });
          }
        } catch (e) {
          post({ type: 'failed', id: m.id, message: messageOf(e) });
        }
        return;
      }
      case 'rotation': {
        // The rotation is made of Arthara's broker rows: without the database there is nothing to fall back to.
        const opened = openAx();
        if (opened === null) {
          post({ type: 'failed', id: m.id, message: 'arthara.sqlite could not be opened read-only' });
          return;
        }
        const started = Date.now();
        brokerRotationAsync(d.db, opened).then(
          result => {
            log('info', `broker rotation: ${result.stocks.length} stocks, ${result.reports.length} brokers through ${result.asOf ?? 'no session'} in ${Date.now() - started} ms`);
            post({ type: 'rotation:done', id: m.id, result });
          },
          (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
        );
        return;
      }
      case 'rescan':
        rescanStale({
          db: d.db, cacheVersion: m.cacheVersion, cfg: m.cfg, log, scan: d.scan, commitBatch: delegateCommit,
          onProgress: (done, total) => post({ type: 'rescan:progress', id: m.id, done, total }),
        }).then(
          r => post({ type: 'rescan:done', id: m.id, scanned: r.scanned, failed: r.failed }),
          (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
        );
        return;
      case 'rescan:committed': {
        const p = pendingCommits.get(m.id);
        if (!p) return;
        pendingCommits.delete(m.id);
        if (m.error !== undefined) p.reject(new Error(m.error));
        else p.resolve(m.stored);
        return;
      }
      case 'backtest':
        startWhenReady(engine => engine.buildBacktest(researchHost(openedStore()), {
          version: m.version, cfg: m.cfg,
          onProgress: (done, total) => post({ type: 'backtest:progress', id: m.id, done, total }),
        })).then(
          r => post({ type: 'backtest:done', id: m.id, built: r.built, failed: r.failed }),
          (e: unknown) => post({ type: 'failed', id: m.id, message: messageOf(e) }),
        );
        return;
      case 'backtest:stats':
        answerWhenReady(m.id, engine => ({
          type: 'backtest:stats:done', id: m.id, stats: engine.readStats(researchHost(openedStore()), m.version, m.filter),
        }));
        return;
      case 'backtest:signals':
        answerWhenReady(m.id, engine => ({
          type: 'backtest:signals:done', id: m.id, result: engine.readOccurrences(researchHost(openedStore()), m.version, m.filter, m.group),
        }));
        return;
      case 'backtest:summary':
        answerWhenReady(m.id, engine => ({
          type: 'backtest:summary:done', id: m.id, summary: engine.readSummary(researchHost(openedStore()), m.version),
        }));
        return;
      case 'backtest:strategy': {
        const superseded = m.lane === 'tab' ? () => newest.tab !== m.id : undefined;
        if (m.lane === 'tab') newest.tab = m.id;
        answerLater(
          m.id,
          engine => engine.runStrategy(researchHost(openedStore()), { version: m.version, request: m.request, superseded }),
          result => ({ type: 'backtest:strategy:done', id: m.id, result }),
        );
        return;
      }
      case 'backtest:strategy:trades':
        newest.trades = m.id;
        answerLater(
          m.id,
          engine => engine.readStrategyTrades(researchHost(openedStore()), {
            version: m.version, request: m.request, group: m.group, superseded: () => newest.trades !== m.id,
          }),
          result => ({ type: 'backtest:strategy:trades:done', id: m.id, result }),
        );
        return;
      case 'pro-research:load': {
        const seq = ++proLoadSeq;
        if (m.modulePath === null) {
          proEngine = null;
          proLoading = null;
          if (m.id !== 0) post({ type: 'pro-research:loaded', id: m.id, active: false });
          return;
        }
        const file = m.modulePath;
        const expected = m.sha256.toLowerCase();
        const loading = Promise.resolve()
          .then(async () => {
            // Main verified these bytes; the import runs only while they are still the same file.
            if (createHash('sha256').update(readFileSync(file)).digest('hex') !== expected) throw new Error(ENGINE_FILE_CHANGED);
            const url = `${pathToFileURL(file).href}?h=${encodeURIComponent(m.cacheKey)}`;
            const mod = (await import(url)) as { workerEngine?: unknown };
            if (!isWorkerEngine(mod.workerEngine)) throw new Error(NOT_A_V2_ENGINE);
            return mod.workerEngine;
          })
          .then(engine => {
            if (seq !== proLoadSeq) return;
            proEngine = engine;
            log('info', 'pro-research worker engine loaded from the verified add-on file');
            if (m.id !== 0) post({ type: 'pro-research:loaded', id: m.id, active: true });
          }, (e: unknown) => {
            if (seq === proLoadSeq) proEngine = null;
            log('warn', `failed to load the pro-research worker engine: ${messageOf(e)}`);
            if (m.id !== 0) post({ type: 'failed', id: m.id, message: messageOf(e) });
          })
          .finally(() => {
            if (proLoading === loading) proLoading = null;
          });
        proLoading = loading;
        return;
      }
    }
  };
}
