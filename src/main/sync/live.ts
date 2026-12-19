// The live update (spec 2026-10-23 §3): during the session, a Sync now stores today's provisional bar of every stock that has
// traded today, from EODHD's delayed quotes, until the end-of-day sync stores the final bars.
import { INDEX_CODE } from '../../shared/data-types';
import { latestDate } from '../db/bars';
import { replaceLiveBars } from '../db/live';
import type { LiveBar } from '../db/live';
import { allSyncStates } from '../db/sync-state';
import { universeCodes } from '../db/tickers';
import { ProviderError } from '../providers/types';
import type { LiveQuote } from '../providers/types';
import { wibClock } from '../sync-trigger';
import { LIVE_BATCH, LIVE_OPEN_HOUR_WIB } from './config';
import { report } from './context';
import type { SyncCtx } from './context';
import { wibDate } from './dates';
import { runPool } from './pool';

const LIVE_CONCURRENCY = 4;

/**
 * Whether a live update may run now: `final` once today's final bars are stored (`latest`, the newest final index date, is
 * today), `closed` on a weekend or before the open (WIB), else `open`.
 */
export function liveGate(now: Date, latest: number | null): 'open' | 'closed' | 'final' {
  const wib = wibClock(now);
  if (latest !== null && latest >= wib.date) return 'final';
  if (wib.weekday < 1 || wib.weekday > 5 || wib.minutes < LIVE_OPEN_HOUR_WIB * 60) return 'closed';
  return 'open';
}

const isPrice = (x: number): boolean => Number.isFinite(x) && x > 0;

/**
 * Today's live bar from a quote, or null. A quote from another WIB day than `today` (before the open, or on a holiday, EODHD
 * still quotes the last session) is not today's; a stock that has not traded today has no bar (the index always reports volume
 * 0); and the prices must be positive and consistent. `ratio` is the code's latest final `adj_close / close`, so the adjusted
 * series stays continuous.
 */
export function quoteToBar(q: LiveQuote, ratio: number, today: number): LiveBar | null {
  if (wibDate(new Date(q.timestamp * 1000)) !== today) return null;
  const { open, high, low, close } = q;
  if (![open, high, low, close].every(isPrice) || low > Math.min(open, close) || Math.max(open, close) > high) return null;
  const isIndex = q.code === INDEX_CODE;
  if (!isIndex && !(q.volume > 0)) return null;
  const volume = Number.isFinite(q.volume) ? q.volume : 0;
  return { code: q.code, date: today, open, high, low, close, adjClose: close * ratio, volume, asOf: q.timestamp };
}

/**
 * The live update, the last step of a run that asked for it (`opts.live`). It quotes every code with a complete, error-free
 * history and a final bar before today, `LIVE_BATCH` codes a request, and replaces the whole live table with today's bars once
 * at least one batch came back, so a refresh never mixes two quote times. A batch that fails as an item is recorded and the
 * others go on; a 403 (the plan lacks the endpoint) ends the step; a run-ending error propagates and leaves the table as it was.
 */
export async function liveUpdate(ctx: SyncCtx): Promise<void> {
  const { db, provider } = ctx;
  if (!ctx.opts.live || provider.liveQuotes === undefined) return;
  const now = ctx.now();
  const gate = liveGate(now, latestDate(db));
  if (gate === 'final') return;
  ctx.live = { count: 0, asOf: null };
  if (gate === 'closed') return;

  const today = wibDate(now);
  const ratios = new Map<string, number>();
  const states = allSyncStates(db);
  const lastBeforeStmt = db.prepare('SELECT close, adj_close AS adjClose FROM bars_daily WHERE code = ? AND date < ? ORDER BY date DESC LIMIT 1');
  for (const code of universeCodes(db)) {
    const state = states.get(code);
    if (state === undefined || state.lastFullFetch === null || state.error !== null) continue;
    const last = lastBeforeStmt.get(code, today) as { close: number; adjClose: number } | undefined;
    if (last !== undefined) ratios.set(code, last.close > 0 ? last.adjClose / last.close : 1);
  }
  const codes = [...ratios.keys()];
  const batchSize = provider.liveBatchSize ?? LIVE_BATCH;
  const batches: string[][] = [];
  for (let i = 0; i < codes.length; i += batchSize) batches.push(codes.slice(i, i + batchSize));
  // By code: a code EODHD quotes twice keeps its newest quote, so the table's primary key never fails the run.
  const bars = new Map<string, LiveBar>();
  let answered = 0;
  let done = 0;
  let forbidden = false;
  const liveQuotes = provider.liveQuotes;
  // Probe first batch serially when multiple batches exist so a 403 (plan lacks endpoint) stops after 1 request, not 4.
  const runBatch = async (batch: string[]): Promise<void> => {
    if (forbidden) return;
    try {
      for (const quote of await liveQuotes(batch)) {
        const ratio = ratios.get(quote.code);
        const bar = ratio === undefined ? null : quoteToBar(quote, ratio, today);
        if (bar !== null && bar.asOf >= (bars.get(bar.code)?.asOf ?? -Infinity)) bars.set(bar.code, bar);
      }
      answered++;
    } catch (e) {
      if (!(e instanceof ProviderError) || (e.kind !== 'http' && e.kind !== 'format')) throw e;
      if (e.status === 403) {
        if (!forbidden) {
          forbidden = true;
          ctx.failures.push(`live: ${e.message}`);
          ctx.log.warn(`live: ${e.message}`);
        }
        return;
      }
      ctx.failures.push(`live ${batch[0]}: ${e.message}`);
      ctx.log.warn(`live ${batch[0]}: ${e.message}`);
    }
    report(ctx, 'live', ++done, batches.length);
  };
  if (batches.length > 0) {
    await runBatch(batches[0]);
    if (!forbidden && batches.length > 1) {
      await runPool(batches.slice(1), LIVE_CONCURRENCY, runBatch);
    }
  }
  if (answered === 0) {
    // Every batch failed: the failures say why, and the previous live bars stay.
    ctx.live = null;
    return;
  }
  const rows = [...bars.values()];
  if (ctx.dbWorker) await ctx.dbWorker.syncReplaceLiveBars(rows);
  else replaceLiveBars(db, rows);
  const asOf = rows.reduce<number | null>((max, b) => (max === null || b.asOf > max ? b.asOf : max), null);
  ctx.live = { count: rows.filter((b) => b.code !== INDEX_CODE).length, asOf };
}
