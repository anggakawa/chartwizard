import type { ForeignMarket } from '../../shared/markets';
import { invalidateScans } from '../db/patterns';
import { getSetting, setSetting } from '../db/settings';
import { requireFullFetch } from '../db/sync-state';
import { ensureIndexTicker, universeCodes, upsertSymbols } from '../db/tickers';
import { ProviderError } from '../providers/types';
import type { DataProvider } from '../providers/types';
import { MARKET_SYMBOLS_DAYS } from './config';
import { isOwnCryptoError } from './context';
import type { SyncCtx } from './context';

const DAY_MS = 86_400_000;
const FOREIGN_MARKETS: readonly ForeignMarket[] = ['US', 'CC'];

/** The `settings` key holding the ISO time a market's symbol list was last refreshed. */
const marketSymbolsKey = (market: ForeignMarket): string => `marketSymbols.${market}.at`;

/**
 * Stores the provider's symbol list and returns the codes it added. A reactivated universe stock is queued for a complete
 * refetch (its bars stopped while it was inactive), and a deactivated ticker's cached scans are dropped so its hits leave the
 * Scanner.
 */
export async function refreshSymbols(ctx: SyncCtx): Promise<string[]> {
  const { db } = ctx;
  const symbols = await ctx.provider.listSymbols();
  const atIso = ctx.now().toISOString();
  const result = db.transaction(() => {
    const r = upsertSymbols(db, symbols, atIso);
    ensureIndexTicker(db, atIso);
    // `reactivated` includes warrants and the like, which are never synced and must not get a sync_state row.
    const universe = new Set(universeCodes(db));
    for (const code of r.reactivated) if (universe.has(code)) requireFullFetch(db, code);
    for (const code of r.deactivated) invalidateScans(db, code);
    return r;
  }).immediate();
  if (result.deactivationSkipped) ctx.log.warn(`symbol list looks truncated (${symbols.length} listed), so no ticker was deactivated`);
  return result.added;
}

/**
 * Refreshes the US and crypto symbol lists (so chart search finds them; their bars are fetched on demand) when the stored one
 * is a week old or missing. A provider without market lists is skipped. An `http` or `format` failure of one list is recorded
 * and the other still refreshes, as is any failure of crypto's own provider; anything else ends the run. An empty list is a refresh: `upsertSymbols` keeps the rows of a
 * list that looks truncated. A deactivated row's cached scans are dropped, as `refreshSymbols` does for IDX.
 */
export async function refreshMarketSymbols(ctx: SyncCtx): Promise<void> {
  const { db, provider } = ctx;
  /** The provider that lists `market`: crypto has one of its own when the run was given it. */
  const lister = (market: ForeignMarket): DataProvider | null => {
    const p = market === 'CC' && ctx.ccProvider !== undefined ? ctx.ccProvider : provider;
    return p.listMarketSymbols === undefined ? null : p;
  };
  const due = FOREIGN_MARKETS.filter((market) => {
    if (lister(market) === null) return false;
    const stored = getSetting(db, marketSymbolsKey(market));
    const at = stored === null ? NaN : Date.parse(stored);
    return !(Number.isFinite(at) && ctx.now().getTime() - at < MARKET_SYMBOLS_DAYS * DAY_MS);
  });
  await Promise.all(due.map(async (market) => {
    const key = marketSymbolsKey(market);
    try {
      const symbols = await lister(market)!.listMarketSymbols!(market);
      const atIso = ctx.now().toISOString();
      db.transaction(() => {
        const r = upsertSymbols(db, symbols, atIso, market);
        for (const code of r.deactivated) invalidateScans(db, code);
        setSetting(db, key, atIso);
      }).immediate();
    } catch (e) {
      const itemError = isOwnCryptoError(ctx, market, e) || (e instanceof ProviderError && (e.kind === 'http' || e.kind === 'format'));
      if (!itemError) throw e;
      ctx.failures.push(`symbols ${market}: ${e.message}`);
      ctx.log.warn(`symbols ${market}: ${e.message}`);
    }
  }));
}
