// The intraday store run: backfills and tops up the 5m and 1h series of the liquid stocks, one call at a time, from the
// Arthara add-on when it serves, else from Yahoo. Failures are counted and logged, never raised into the caller.
import { ARTHARA_INTRADAY_BATCH } from '../../shared/arthara';
import { dayOf } from '../../shared/bar-time';
import { STORED_TFS, type StoredTf, type StoreSource } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import type { ArtharaAddonClient } from '../arthara-addon/arthara-client';
import { ArtharaError } from '../arthara/client';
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

export type StoreRunDeps = {
  store: Db;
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

class RunStopped extends Error {}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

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
          topups.push({ code, tf, lastDay: info.lastT === null ? today : dayOf(info.lastT) });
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

  let series = 0;
  let stored = 0;
  let failed = 0;
  let failsInRow = 0;
  let done = 0;
  const total = chunks.reduce((n, c) => n + c.codes.length, 0) + work.length;
  const outcome = (ended: StoreOutcome['ended'], message: string | null = null): StoreOutcome => ({
    ended, source, series, stored, failed, message,
  });
  const checkStop = (): void => {
    if (stopped()) throw new RunStopped();
  };
  const fail = (label: string, tf: StoredTf, error: unknown, weight: number): StoreOutcome | null => {
    failed += 1;
    failsInRow += 1;
    const message = messageOf(error);
    d.log.warn(`intraday store ${label} ${tf}: ${message}`);
    done += weight;
    d.onProgress?.(done, total);
    if (error instanceof ArtharaError && error.stop) return outcome('aborted', message);
    if (failsInRow >= STORE_FAILS_IN_ROW) return outcome('aborted', message);
    return null;
  };

  d.onProgress?.(0, total);

  for (const chunk of chunks) {
    try {
      checkStop();
      const rows: { code: string; bar: Bar }[] = [];
      let cursor: string | undefined;
      let pages = 0;
      let truncated = false;
      for (;;) {
        checkStop();
        const query: Parameters<History>[0] = {
          codes: chunk.codes, interval: chunk.tf, from: chunk.from, to: today,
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
      if (truncated) {
        throw new Error(`Top-up of ${chunk.codes.length} series needs more than ${STORE_MAX_PAGES} pages`);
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
        upsertBars(d.store, code, chunk.tf, 'arthara', complete);
        chunkStored += complete.length;
      }
      for (const code of chunk.codes) markSeries(d.store, code, chunk.tf, { toppedUpAt });
      stored += chunkStored;
      series += chunk.codes.length;
      failsInRow = 0;
      done += chunk.codes.length;
      d.onProgress?.(done, total);
    } catch (e) {
      if (e instanceof RunStopped) return outcome('stopped');
      const abort = fail(chunk.codes.join(','), chunk.tf, e, chunk.codes.length);
      if (abort !== null) return abort;
    }
  }

  for (const item of work) {
    if (item.kind === 'backfill') {
      try {
        checkStop();
        if (item.replace) replaceSeries(d.store, item.code, item.tf, 'arthara');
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
          upsertBars(d.store, item.code, item.tf, 'arthara', kept);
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
        if (complete) markSeries(d.store, item.code, item.tf, { complete: true });
        series += 1;
        failsInRow = 0;
        done += 1;
        d.onProgress?.(done, total);
      } catch (e) {
        if (e instanceof RunStopped) return outcome('stopped');
        const abort = fail(item.code, item.tf, e, 1);
        if (abort !== null) return abort;
      }
    } else {
      try {
        checkStop();
        const res = await yahoo!.intraday(item.code, item.tf);
        const kept = completedBars(res.bars, item.tf, now);
        upsertBars(d.store, item.code, item.tf, 'yahoo', kept);
        stored += kept.length;
        markSeries(d.store, item.code, item.tf, { complete: true, toppedUpAt });
        series += 1;
        failsInRow = 0;
        done += 1;
        d.onProgress?.(done, total);
      } catch (e) {
        if (e instanceof RunStopped) return outcome('stopped');
        const abort = fail(item.code, item.tf, e, 1);
        if (abort !== null) return abort;
      }
    }
  }

  return outcome('done');
}
