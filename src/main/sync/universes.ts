import { BENCHMARK, CRYPTO_UNIVERSE, US_UNIVERSE_MIN, US_UNIVERSE_SIZE } from '../../shared/markets';
import { getSnapshotInfo, listSnapshot } from '../db/companies';
import { invalidateScans } from '../db/patterns';
import { getSetting, setSetting } from '../db/settings';
import { activeCodes, ensureTicker, setUniverse, UNIVERSE_TYPE } from '../db/tickers';
import { MARKET_SYMBOLS_DAYS } from './config';
import { listsMarkets } from './context';
import type { SyncCtx } from './context';
import { refreshSnapshot } from './snapshot';

const DAY_MS = 86_400_000;

/** The `settings` key holding the ISO time the US membership was last applied. */
const US_UNIVERSE_KEY = 'universe.US.at';

/** Drops the cached scans of the codes that left a universe, so their hits leave the Scanner. */
function dropScans(ctx: SyncCtx, left: readonly string[]): void {
  for (const code of left) invalidateScans(ctx.db, code);
}

/**
 * Applies the US membership at most once a week: the `US_UNIVERSE_SIZE` largest US common stocks of the snapshot (fetched when
 * there is none yet). A snapshot yielding fewer than `US_UNIVERSE_MIN` members changes nothing; it is one failed item, naming
 * the snapshot's error, only when this call fetched the snapshot (a short one from an earlier attempt is a warning, so it does not
 * fail every run). The week's timestamp is stored only once a membership was applied. `GSPC.INDX` is ensured by the caller.
 * Never throws a provider error: `refreshSnapshot` records its own.
 */
async function refreshUsUniverse(ctx: SyncCtx): Promise<void> {
  const { db } = ctx;
  const stored = getSetting(db, US_UNIVERSE_KEY);
  const at = stored === null ? NaN : Date.parse(stored);
  if (Number.isFinite(at) && ctx.now().getTime() - at < MARKET_SYMBOLS_DAYS * DAY_MS) return;

  let snapshot = listSnapshot(db, 'US');
  let fetched = false;
  if (snapshot.length === 0) {
    fetched = (await refreshSnapshot({ db, provider: ctx.provider, now: ctx.now, log: ctx.log, runId: 0 }, 'US')) !== 'skipped';
    snapshot = listSnapshot(db, 'US');
  }
  const stocks = new Set(activeCodes(db, 'US', UNIVERSE_TYPE));
  const members = snapshot
    .filter((r) => stocks.has(r.code))
    .sort((a, b) => (b.marketCap ?? -Infinity) - (a.marketCap ?? -Infinity) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .slice(0, US_UNIVERSE_SIZE)
    .map((r) => r.code);
  if (members.length < US_UNIVERSE_MIN) {
    const message = `universe US: only ${members.length} US stocks in the snapshot`;
    ctx.log.warn(message);
    if (fetched) {
      const error = getSnapshotInfo(db, 'US')?.error ?? null;
      ctx.failures.push(error === null ? message : `${message} (snapshot error: ${error})`);
    }
    return;
  }

  const atIso = ctx.now().toISOString();
  const { joined, left } = db.transaction(() => {
    const changes = setUniverse(db, 'US', members, atIso);
    dropScans(ctx, changes.left);
    setSetting(db, US_UNIVERSE_KEY, atIso);
    return changes;
  }).immediate();
  ctx.log.info(`universe US: ${members.length} members, ${joined.length} joined, ${left.length} left`);
}

/**
 * Makes the fixed crypto list the crypto universe, adding a pair the symbol list lacks (or has deactivated). When a crypto symbol
 * list is stored, a pair it lacks is named in a warning: EODHD may list the coin under another code, and the pair then gets no bars.
 */
function refreshCryptoUniverse(ctx: SyncCtx): void {
  const { db } = ctx;
  const atIso = ctx.now().toISOString();
  const active = new Set(activeCodes(db, 'CC'));
  const missing = CRYPTO_UNIVERSE.filter((code) => !active.has(code));
  if (active.size > 0 && missing.length > 0) ctx.log.warn(`universe CC: not in the crypto symbol list: ${missing.join(', ')}`);
  const { joined, left } = db.transaction(() => {
    for (const code of missing) ensureTicker(db, { code, name: code.slice(0, -'.CC'.length), type: 'Currency', market: 'CC' }, atIso);
    const changes = setUniverse(db, 'CC', CRYPTO_UNIVERSE, atIso);
    dropScans(ctx, changes.left);
    return changes;
  }).immediate();
  if (joined.length > 0 || left.length > 0) ctx.log.info(`universe CC: ${joined.length} joined, ${left.length} left`);
}

/**
 * Decides who is in the US and crypto universes. The S&P 500 index is ensured on every run: the weekly US symbol-list refresh
 * deactivates it (it is not in the list). A US snapshot that cannot be fetched is recorded by the US step, and the crypto list
 * still applies.
 */
export async function refreshUniverses(ctx: SyncCtx): Promise<void> {
  ensureTicker(ctx.db, { code: BENCHMARK.US, name: 'S&P 500', type: 'INDEX', market: 'US' }, ctx.now().toISOString());
  // The US membership is picked from the provider's snapshot and market list; a provider without them (Yahoo) leaves it as it
  // is, and crypto only applies when it has a provider to download from (the run's, or its own).
  if (listsMarkets(ctx.provider)) await refreshUsUniverse(ctx);
  if (listsMarkets(ctx.provider) || ctx.ccProvider !== undefined) refreshCryptoUniverse(ctx);
}
