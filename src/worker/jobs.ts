// The worker's two jobs: a full-history scan of one chart series, and the rescan of every stale ticker into the pattern cache.
import { aggregate, resolveConfig, scanSeries, type Bar, type EngineConfig, type PatternHit } from '../engine';
import { getBars } from '../main/db/bars';
import type { Db } from '../main/db/open';
import { liveFor } from '../main/db/live';
import { replaceTickerPatterns, staleTickers } from '../main/db/patterns';
import { getSyncState } from '../main/db/sync-state';
import type { RescanBatchItem } from './db-protocol';

export type ScanFn = typeof scanSeries;
export type JobLog = (level: 'info' | 'warn' | 'error', msg: string) => void;

const TIMEFRAMES = ['D', 'W'] as const;
/** Batch size when delegating commits to the dedicated DB writer (minimizes WAL write-lock frequency). */
const RESCAN_COMMIT_BATCH = 16;

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Scans the whole history of one chart series. A detector that throws is logged on every failure, named once in
 * `detectorErrors` (first-seen order) and skipped, so the other detectors' hits still come back.
 */
export function scanChart(
  bars: Bar[],
  cfg: Partial<EngineConfig>,
  o: { label: string; log: JobLog; scan?: ScanFn },
): { hits: PatternHit[]; detectorErrors: string[] } {
  const scan = o.scan ?? scanSeries;
  const detectorErrors = new Set<string>();
  const hits = scan(bars, {
    cfg,
    onError: (det, e) => {
      o.log('warn', `detector ${det} failed on ${o.label}: ${msg(e)}`);
      detectorErrors.add(det);
    },
  });
  return { hits, detectorErrors: [...detectorErrors] };
}

export type RescanOptions = {
  db: Db;
  cacheVersion: string;
  cfg: Partial<EngineConfig>;
  log: JobLog;
  onProgress?: (done: number, total: number) => void;
  scan?: ScanFn;
  /**
   * Optional delegated batch writer (used by the background compute worker to route all `market.sqlite` writes
   * through the dedicated DB/Sync worker, eliminating cross-process SQLite WAL write-lock stalls).
   */
  commitBatch?: (items: RescanBatchItem[]) => Promise<number>;
};

/**
 * Rescans every ticker whose D or W cache is stale for `cacheVersion`, keeping only live hits, one job per code and
 * timeframe (codes ascending, D before W). A job that throws, its store included, is logged and counted as failed and
 * leaves no marker, so the next pass retries it. When a sync changes the ticker's state while it is being scanned, the
 * job stores nothing (neither scanned nor failed): the ticker stays stale and the next pass sees the new bars. A live refresh
 * of the ticker in between counts as such a change.
 * Yields to the event loop after every job, so chart requests are served during a long rescan.
 */
export async function rescanStale(o: RescanOptions): Promise<{ scanned: number; failed: number }> {
  const { db, cacheVersion, cfg, log, commitBatch } = o;
  const scan = o.scan ?? scanSeries;
  const liveWithin = resolveConfig(cfg).liveBars;
  const stale = { D: new Set(staleTickers(db, 'D', cacheVersion)), W: new Set(staleTickers(db, 'W', cacheVersion)) };
  const jobs = [...new Set([...stale.D, ...stale.W])].sort().map(code => ({ code, tfs: TIMEFRAMES.filter(tf => stale[tf].has(code)) }));
  const total = jobs.reduce((n, j) => n + j.tfs.length, 0);
  let done = 0, scanned = 0, failed = 0;
  let pendingBatch: RescanBatchItem[] = [];

  const flushDelegatedBatch = async (): Promise<void> => {
    if (!commitBatch || pendingBatch.length === 0) return;
    const batch = pendingBatch;
    pendingBatch = [];
    try {
      scanned += await commitBatch(batch);
    } catch (e) {
      for (const item of batch) {
        log('error', `scan failed for ${item.code} ${item.tf}: ${msg(e)}`);
        failed++;
      }
    }
  };

  for (const { code, tfs } of jobs) {
    // State before bars: a sync that commits in between can only leave `through` older than the bars, never newer.
    const state = getSyncState(db, code);
    const live = liveFor(db, code);
    const daily = getBars(db, code, { adjusted: true });
    const through = Math.max(state?.lastDate ?? 0, live?.date ?? 0) || (daily.at(-1)?.t ?? 0);
    for (const tf of tfs) {
      try {
        const bars = tf === 'D' ? daily : aggregate(daily, 'W');
        const hits = scan(bars, {
          cfg,
          liveWithin,
          onError: (det, e) => log('warn', `detector ${det} failed on ${code} ${tf}: ${msg(e)}`),
        });
        const barDates = bars.map(b => b.t);
        // Validate indices up front so a bad detector hit fails immediately instead of poisoning a batch.
        for (const hit of hits) {
          if (barDates[hit.startIdx] === undefined) throw new RangeError(`pattern index ${hit.startIdx} is outside the ${barDates.length} bars of ${code}`);
          if (barDates[hit.endIdx] === undefined) throw new RangeError(`pattern index ${hit.endIdx} is outside the ${barDates.length} bars of ${code}`);
        }
        if (commitBatch) {
          pendingBatch.push({
            code, tf, engineVersion: cacheVersion, computedThrough: through, barDates, hits,
            expectedLastDate: state?.lastDate ?? null,
            expectedLastFullFetch: state?.lastFullFetch ?? null,
            expectedLiveAsOf: live?.asOf ?? null,
          });
          if (pendingBatch.length >= RESCAN_COMMIT_BATCH) await flushDelegatedBatch();
        } else {
          const stored = db.transaction(() => {
            const now = getSyncState(db, code);
            if (now?.lastDate !== state?.lastDate || now?.lastFullFetch !== state?.lastFullFetch) return false;
            if (liveFor(db, code)?.asOf !== live?.asOf) return false;
            replaceTickerPatterns(db, {
              code, tf, engineVersion: cacheVersion, computedThrough: through, barDates, hits, liveAsOf: live?.asOf ?? null,
            });
            return true;
          }).immediate();
          if (stored) scanned++;
        }
      } catch (e) {
        log('error', `scan failed for ${code} ${tf}: ${msg(e)}`);
        failed++;
      }
      done++;
      o.onProgress?.(done, total);
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  await flushDelegatedBatch();
  return { scanned, failed };
}
