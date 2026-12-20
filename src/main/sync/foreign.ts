import { BENCHMARK, type ForeignMarket } from '../../shared/markets';
import { getSyncState } from '../db/sync-state';
import { universeCodes } from '../db/tickers';
import { lastSessionDate, marketProvisionalDate } from '../ondemand/sessions';
import { fullFetch } from './backfill';
import { catchUpOne } from './catchup';
import { CONCURRENCY } from './config';
import { handleItemError, isOwnCryptoError, listsMarkets, report } from './context';
import type { SyncCtx } from './context';
import type { DataProvider } from '../providers/types';
import { runPool } from './pool';

const FOREIGN_MARKETS: readonly ForeignMarket[] = ['US', 'CC'];
const DAY_MS = 86_400_000;
/** How long a member whose complete history came back empty waits before it is asked again. */
const EMPTY_REFETCH_DAYS = 7;

/**
 * Whether `code` needs a request this run: it has no complete history yet, its complete history came back empty at least
 * `EMPTY_REFETCH_DAYS` ago, or its last bar is older than `target`. A code that already failed in this run never does.
 */
function needsRequest(ctx: SyncCtx, code: string, target: number): boolean {
  if (ctx.failed.has(code)) return false;
  const state = getSyncState(ctx.db, code);
  if (state === null || state.lastFullFetch === null) return true;
  if (state.lastDate === null) return !(ctx.now().getTime() - Date.parse(state.lastFullFetch) < EMPTY_REFETCH_DAYS * DAY_MS);
  return state.lastDate < target;
}

/**
 * Fetches `code` whole when it has no complete history, else catches it up (an empty one is fetched whole again). A refetch that
 * again stores nothing is logged. A per-code `http` or `format` failure is recorded; anything else ends the run.
 */
async function syncOne(ctx: SyncCtx, view: SyncCtx, code: string): Promise<void> {
  const before = getSyncState(ctx.db, code);
  const complete = before !== null && before.lastFullFetch !== null;
  try {
    await (complete ? catchUpOne(view, code) : fullFetch(view, code));
    if (complete && before.lastDate === null && (getSyncState(ctx.db, code)?.lastDate ?? null) === null) {
      ctx.log.info(`foreign: ${code} still has no bars; it is asked again in ${EMPTY_REFETCH_DAYS} days`);
    }
  } catch (e) {
    handleItemError(ctx, code, e);
  }
}

/** The provider that serves `market`: crypto's own when the run was given one, the run's provider for everything else. */
const providerOf = (ctx: SyncCtx, market: ForeignMarket): DataProvider => (market === 'CC' && ctx.ccProvider !== undefined ? ctx.ccProvider : ctx.provider);

/** Whether `market` can be asked for bars this run: the US needs a provider with the snapshot and market lists; crypto needs
 * a provider that lists markets, or one of its own (which lists its pairs). */
const canSync = (ctx: SyncCtx, market: ForeignMarket): boolean =>
  (market === 'CC' && ctx.ccProvider !== undefined ? ctx.ccProvider.listMarketSymbols !== undefined : listsMarkets(ctx.provider));

/**
 * Gives one market's universe its daily bars. The benchmark goes first, up to the market's last completed session; the members
 * are then asked only up to the benchmark's newest bar, so a holiday the session clock does not model (the benchmark has no bar
 * for it) costs one request, not one per member. A member without a complete history is fetched whole whatever the date.
 * `BTC-USD.CC` is crypto's benchmark and a member, and is asked once.
 */
async function syncMarket(ctx: SyncCtx, market: ForeignMarket): Promise<void> {
  // The market's own clock decides which day is still forming; the run's shared sets and failure list stay shared.
  const view: SyncCtx = { ...ctx, provider: providerOf(ctx, market), opts: { ...ctx.opts, provisional: (now) => marketProvisionalDate(market, now) } };
  const session = lastSessionDate(market, ctx.now());
  const benchmark = BENCHMARK[market];
  const codes = universeCodes(ctx.db, market);
  const hasBenchmark = codes[0] === benchmark;
  const lead = hasBenchmark && needsRequest(ctx, benchmark, session) ? [benchmark] : [];
  for (const code of lead) await syncOne(ctx, view, code);

  const benchmarkLast = hasBenchmark ? getSyncState(ctx.db, benchmark)?.lastDate ?? null : null;
  const target = benchmarkLast === null ? session : Math.min(session, benchmarkLast);
  const todo = codes.filter((code) => code !== benchmark && needsRequest(ctx, code, target));
  const total = lead.length + todo.length;
  let done = 0;
  if (lead.length > 0) report(ctx, 'foreign', ++done, total);
  await runPool(todo, view.provider.concurrency ?? CONCURRENCY, async (code) => {
    await syncOne(ctx, view, code);
    report(ctx, 'foreign', ++done, total);
  });
}

/**
 * Gives the US and crypto universes their daily bars, each market on its own session clock and led by its benchmark
 * (`GSPC.INDX`, `BTC-USD.CC`). A per-code `http` or `format` failure is recorded and the rest continue; an `auth`, `network` or
 * `quota` error ends the run, unless it is the crypto provider's own: that ends only the crypto step, as one failed item.
 */
export async function syncForeignUniverses(ctx: SyncCtx): Promise<void> {
  for (const market of FOREIGN_MARKETS) {
    if (!canSync(ctx, market)) continue;
    try {
      await syncMarket(ctx, market);
    } catch (e) {
      if (!isOwnCryptoError(ctx, market, e)) throw e;
      ctx.failures.push(`crypto: ${e.message}`);
      ctx.log.warn(`crypto: ${e.message}`);
    }
  }
}
