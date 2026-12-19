// The intraday store run: backfills and tops up the 5m and 1h series of the liquid stocks, up to STORE_CONCURRENCY
// series at once, from the Arthara add-on when it serves, else from Yahoo. Failures are counted and logged, never raised.
import { ARTHARA_INTRADAY_BATCH } from '../../shared/arthara';
import { dayOf } from '../../shared/bar-time';
import { STORED_TFS, type StoredTf, type StoreSource } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import type { ArtharaAddonClient } from '../arthara-addon/arthara-client';
import { ArtharaError } from '../arthara/client';
import type { DbWorkerClient } from '../db-worker-client';
import { markSeries, replaceSeries, seriesInfo, upsertBars } from '../db/intraday-store';
import type { Db } from '../db/open';
import type { Log } from '../log';
import type { DataProvider } from '../providers/types';
import { wibDate } from '../sync/dates';
import { completedBars } from './bars';

/** The refusal of a store run asked for while another runs. */
export const STORE_RUNNING = 'Intraday storage is already running.';
/** Backfill pages one series may read in a run; an unfinished series stays incomplete and the next run resumes from its oldest stored day. */
export const STORE_MAX_PAGES = 200;
/** Failures in a row after which a run aborts. */
export const STORE_FAILS_IN_ROW = 5;
/** Series worked at once, keeping one of the add-on's calls in flight free for charts and order flow. */
export const STORE_CONCURRENCY = 3;

export type StoreRunDeps = {
  store: Db;
  /** Optional dedicated DB/Sync worker so intraday SQLite writes never block Electron's main thread. */
  dbWorker?: DbWorkerClient;
  /** The liquid universe, already filtered by the traded-value floor. */
  codes: () => string[];
  /** The add-on's intraday history call while the add-on serves, else null. */
  arthara: () => ArtharaAddonClient['intradayHistory'] | null;
  /** The provider with intraday bars, or the refusal text when none serves. */
  yahoo: () => Required<Pick<DataProvider, 'intraday'>> | string;
  now: () => Date;
  log: Log;
  onProgress?: (done: number, total: number) => void;
};

export type StoreOutcome = {
  ended: 'done' | 'stopped' | 'aborted' | 'refused';
  source: StoreSource | null;
  series: number;
  stored: number;
  failed: number;
  message: string | null;
};

export type StoreRun = { run(): Promise<StoreOutcome>; stop(): void; running(): boolean };

type History = ArtharaAddonClient['intradayHistory'];
type YahooProvider = Required<Pick<DataProvider, 'intraday'>>;

/** One series' work; a backfill's `to` is its newest day (yyyymmdd), the oldest stored day for an unfinished Arthara series. */
type SeriesWork =
  | { kind: 'backfill'; code: string; tf: StoredTf; to: number; replace: boolean }
  | { kind: 'yahoo'; code: string; tf: StoredTf };

type TopupSeries = { code: string; tf: StoredTf; lastDay: number };
type TopupChunk = { tf: StoredTf; codes: string[]; from: number };
type StoreItem = { kind: 'topup'; chunk: TopupChunk } | SeriesWork;

class RunStopped extends Error {}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const isUnknownTickerError = (e: unknown): e is ArtharaError =>
  e instanceof ArtharaError && e.code === 'invalid_params' && /unknown ticker/i.test(e.message);

/** The upper-cased ticker an Arthara `unknown ticker` error names, or null for another error or one naming none. */
export function unknownTicker(e: unknown): string | null {
  if (!isUnknownTickerError(e)) return null;
  const m = /unknown ticker\s*:?\s*([A-Za-z0-9]+)/i.exec(e.message);
  return m === null ? null : m[1].toUpperCase();
}

/**
 * Creates the store run. `run()` rejects with STORE_RUNNING while another run is active; `stop()` asks the current run to
 * end stopped before its next call, after calls in flight finish.
 */
export function createStoreRun(d: StoreRunDeps): StoreRun {
  let active = false;
  let stopRequested = false;
  return {
    async run(): Promise<StoreOutcome> {
      if (active) throw new Error(STORE_RUNNING);
      active = true;
      stopRequested = false;
      try {
        return await execute(d, () => stopRequested);
      } finally {
        active = false;
      }
    },
    stop(): void {
      stopRequested = true;
    },
    running(): boolean {
      return active;
    },
  };
}

async function execute(d: StoreRunDeps, stopped: () => boolean): Promise<StoreOutcome> {
  const now = d.now();
  const today = wibDate(now);
  const toppedUpAt = Math.floor(now.getTime() / 1000);
  const codes = d.codes();
  const arthara = d.arthara();
  let yahoo: YahooProvider | null = null;
  let refusal: string | null = null;
  if (arthara === null) {
    const y = d.yahoo();
    if (typeof y === 'string') refusal = y;
    else yahoo = y;
  }
  const source: StoreSource | null = arthara !== null ? 'arthara' : yahoo !== null ? 'yahoo' : null;
  if (source === null) {
    return { ended: 'refused', source: null, series: 0, stored: 0, failed: 0, message: refusal ?? '' };
  }

  const topups: TopupSeries[] = [];
  const work: SeriesWork[] = [];
  for (const code of codes) {
    for (const tf of STORED_TFS) {
      const info = seriesInfo(d.store, code, tf);
      if (info !== null && info.source === 'arthara') {
        if (arthara === null) continue;
        if (info.complete) {
          if (info.lastT === null) continue;
          topups.push({ code, tf, lastDay: dayOf(info.lastT) });
        } else {
          work.push({
            kind: 'backfill', code, tf,
            to: info.firstT === null ? today : dayOf(info.firstT),
            replace: false,
          });
        }
      } else if (arthara !== null) {
        work.push({
          kind: 'backfill', code, tf,
          to: today,
          replace: info !== null && info.source === 'yahoo',
        });
      } else {
        work.push({ kind: 'yahoo', code, tf });
      }
    }
  }

  const chunks: TopupChunk[] = [];
  for (const tf of STORED_TFS) {
    const sorted = topups
      .filter(s => s.tf === tf)
      .sort((a, b) => a.lastDay - b.lastDay || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    for (let i = 0; i < sorted.length; i += ARTHARA_INTRADAY_BATCH) {
      const part = sorted.slice(i, i + ARTHARA_INTRADAY_BATCH);
      chunks.push({ tf, codes: part.map(s => s.code), from: part[0].lastDay });
    }
  }

  const queue: StoreItem[] = [
    ...chunks.map((chunk): StoreItem => ({ kind: 'topup', chunk })),
    ...work,
  ];

  let series = 0;
  let stored = 0;
  let failed = 0;
  let failsInRow = 0;
  let done = 0;
  let abortMessage: string | null = null;
  const total = chunks.reduce((n, c) => n + c.codes.length, 0) + work.length;
  const outcome = (ended: StoreOutcome['ended'], message: string | null = null): StoreOutcome => ({
    ended, source, series, stored, failed, message,
  });
  const checkStop = (): void => {
    if (stopped()) throw new RunStopped();
  };
  const succeed = (weight: number): void => {
    failsInRow = 0;
    done += weight;
    d.onProgress?.(done, total);
  };
  const fail = (label: string, tf: StoredTf, error: unknown, weight: number): void => {
    failed += 1;
    failsInRow += 1;
    const message = messageOf(error);
    d.log.warn(`intraday store ${label} ${tf}: ${message}`);
    done += weight;
    d.onProgress?.(done, total);
    if (abortMessage !== null) return;
    if (error instanceof ArtharaError && error.stop) abortMessage = message;
    else if (failsInRow >= STORE_FAILS_IN_ROW) abortMessage = message;
  };

  const putBars = (code: string, tf: StoredTf, src: StoreSource, bars: readonly Bar[]): Promise<void> | void =>
    (d.dbWorker ? d.dbWorker.intradayUpsertBars(code, tf, src, bars) : upsertBars(d.store, code, tf, src, bars));
  const dropSeries = (code: string, tf: StoredTf, src: StoreSource): Promise<void> | void =>
    (d.dbWorker ? d.dbWorker.intradayReplaceSeries(code, tf, src) : replaceSeries(d.store, code, tf, src));
  const mark = (code: string, tf: StoredTf, patch: { complete?: boolean; toppedUpAt?: number }): Promise<void> | void =>
    (d.dbWorker ? d.dbWorker.intradayMarkSeries(code, tf, patch) : markSeries(d.store, code, tf, patch));

  const runChunk = async (chunk: TopupChunk): Promise<void> => {
    let codes = [...chunk.codes];
    try {
      checkStop();
      for (;;) {
        const rows: { code: string; bar: Bar }[] = [];
        let cursor: string | undefined;
        let pages = 0;
        let truncated = false;
        try {
          for (;;) {
            checkStop();
            const query: Parameters<History>[0] = {
              codes, interval: chunk.tf, from: chunk.from, to: today,
              ...(cursor !== undefined ? { cursor } : {}),
            };
            const res = await arthara!(query);
            rows.push(...res.rows);
            pages += 1;
            const next = res.meta.nextCursor;
            if (next === null || next === undefined) break;
            if (pages >= STORE_MAX_PAGES) {
              truncated = true;
              break;
            }
            cursor = next;
          }
        } catch (e) {
          if (e instanceof RunStopped) return;
          const ticker = unknownTicker(e);
          const at = ticker === null ? -1 : codes.findIndex((c) => c.toUpperCase() === ticker);
          if (at === -1) throw e;
          const dropped = codes[at];
          codes.splice(at, 1);
          await mark(dropped, chunk.tf, { toppedUpAt });
          series += 1;
          done += 1;
          d.onProgress?.(done, total);
          if (codes.length === 0) {
            failsInRow = 0;
            return;
          }
          continue;
        }
        if (truncated) {
          throw new Error(`Top-up of ${codes.length} series needs more than ${STORE_MAX_PAGES} pages`);
        }
        const byCode = new Map<string, Bar[]>();
        for (const row of rows) {
          const bars = byCode.get(row.code);
          if (bars === undefined) byCode.set(row.code, [row.bar]);
          else bars.push(row.bar);
        }
        let chunkStored = 0;
        for (const [code, bars] of byCode) {
          const complete = completedBars(bars, chunk.tf, now);
          await putBars(code, chunk.tf, 'arthara', complete);
          chunkStored += complete.length;
        }
        for (const code of codes) await mark(code, chunk.tf, { toppedUpAt });
        stored += chunkStored;
        series += codes.length;
        succeed(codes.length);
        return;
      }
    } catch (e) {
      if (e instanceof RunStopped) return;
      fail(codes.join(','), chunk.tf, e, codes.length);
    }
  };

  const runBackfill = async (item: Extract<SeriesWork, { kind: 'backfill' }>): Promise<void> => {
    try {
      checkStop();
      if (item.replace) await dropSeries(item.code, item.tf, 'arthara');
      let cursor: string | undefined;
      let pages = 0;
      let complete = false;
      for (;;) {
        checkStop();
        const query: Parameters<History>[0] = {
          codes: [item.code], interval: item.tf, to: item.to,
          ...(cursor !== undefined ? { cursor } : {}),
        };
        const res = await arthara!(query);
        const bars = res.rows.filter(r => r.code === item.code).map(r => r.bar);
        const kept = completedBars(bars, item.tf, now);
        await putBars(item.code, item.tf, 'arthara', kept);
        stored += kept.length;
        pages += 1;
        const next = res.meta.nextCursor;
        if (res.rows.length === 0 || next === null || next === undefined) {
          complete = true;
          break;
        }
        if (pages >= STORE_MAX_PAGES) break;
        cursor = next;
      }
      if (complete) await mark(item.code, item.tf, { complete: true });
      series += 1;
      succeed(1);
    } catch (e) {
      if (e instanceof RunStopped) return;
      const ticker = unknownTicker(e);
      if (isUnknownTickerError(e) && (ticker === null || ticker === item.code.toUpperCase())) {
        await putBars(item.code, item.tf, 'arthara', []);
        await mark(item.code, item.tf, { complete: true });
        d.log.info(`intraday store ${item.code} ${item.tf}: Arthara does not list it; stored as empty`);
        series += 1;
        succeed(1);
        return;
      }
      fail(item.code, item.tf, e, 1);
    }
  };

  const runYahoo = async (item: Extract<SeriesWork, { kind: 'yahoo' }>): Promise<void> => {
    try {
      checkStop();
      const res = await yahoo!.intraday(item.code, item.tf);
      const kept = completedBars(res.bars, item.tf, now);
      await putBars(item.code, item.tf, 'yahoo', kept);
      stored += kept.length;
      await mark(item.code, item.tf, { complete: true, toppedUpAt });
      series += 1;
      succeed(1);
    } catch (e) {
      if (e instanceof RunStopped) return;
      fail(item.code, item.tf, e, 1);
    }
  };

  let next = 0;
  const take = (): StoreItem | null => {
    if (abortMessage !== null || stopped() || next >= queue.length) return null;
    const item = queue[next];
    next += 1;
    return item;
  };
  const worker = async (): Promise<void> => {
    for (;;) {
      const item = take();
      if (item === null) return;
      if (item.kind === 'topup') await runChunk(item.chunk);
      else if (item.kind === 'backfill') await runBackfill(item);
      else await runYahoo(item);
    }
  };

  d.onProgress?.(0, total);
  // Start one worker now and the rest on the next microtask: a stop() asked for as the run starts still leaves only the
  // first item's call in flight to settle, while any wait of a turn or more fills the pool.
  const workers: Promise<void>[] = [worker()];
  for (let i = 1; i < STORE_CONCURRENCY; i++) workers.push(Promise.resolve().then(() => worker()));
  await Promise.all(workers);

  if (abortMessage !== null) return outcome('aborted', abortMessage);
  if (stopped()) return outcome('stopped');
  return outcome('done');
}
