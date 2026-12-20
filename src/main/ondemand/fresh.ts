import { bareCode, marketOf } from '../../shared/markets';
import type { ForeignMarket } from '../../shared/markets';
import type { Db } from '../db/open';
import { getSyncState, setSyncError } from '../db/sync-state';
import type { Log } from '../log';
import { ProviderError } from '../providers/types';
import type { DataProvider } from '../providers/types';
import { fullFetch } from '../sync/backfill';
import { catchUpOne } from '../sync/catchup';
import { createCtx } from '../sync/context';
import { lastSessionDate, marketProvisionalDate } from './sessions';

/** How long a checked code is left alone, so a holiday (a session the calendar expects but EODHD lacks) costs one call an hour. */
export const CHECK_TTL_MS = 3_600_000;
/** How soon a code is tried again after a network or auth failure, which a reconnect or a fixed token can clear. */
export const RETRY_MS = 120_000;
/** The notice when US data cannot be fetched at all. */
export const NEEDS_EODHD = 'US charts need the EODHD provider';
/** The notice when crypto data cannot be fetched: no provider is set for it (no EODHD active, no crypto pick). */
export const NEEDS_CRYPTO = 'Crypto charts need Binance + OKX. Choose it in Settings → Data → Crypto.';

export type OnDemandDeps = {
  db: Db;
  now: () => Date;
  log: Log;
  /** The provider that serves `market` (the active one, or crypto's own pick); null when it is none, has no token, or its data
   * notice is not accepted. */
  provider: (market: ForeignMarket) => DataProvider | null;
};

export type OnDemand = {
  /**
   * Brings a US or crypto code's stored bars up to date before its chart is drawn: the full history on first open, the missing
   * days later. Returns the notice to show, or null. Never throws; an IDX code is left alone.
   */
  ensureFresh(code: string): Promise<string | null>;
};

export function createOnDemand(d: OnDemandDeps): OnDemand {
  /** When each code checked in this app session may be checked again (epoch ms): an hour on, or sooner after a retryable failure. */
  const dueAt = new Map<string, number>();
  /** The last completed session when each code was checked: once another completes, its bar is fetched without waiting out the hour. */
  const checkedFor = new Map<string, number>();
  /** The last attempt's failure notice per code, repeated until the code is due so the chart still says why it may be behind. */
  const notices = new Map<string, string>();
  const running = new Map<string, Promise<string | null>>();

  async function refresh(code: string, market: ForeignMarket, provider: DataProvider, startedAt: number): Promise<string | null> {
    const ctx = createCtx({ db: d.db, provider, now: d.now, log: d.log }, { provisional: (now) => marketProvisionalDate(market, now) });
    try {
      const state = getSyncState(d.db, code);
      if (state === null || state.lastFullFetch === null) await fullFetch(ctx, code);
      else if (state.lastDate === null || state.lastDate < lastSessionDate(market, d.now())) await catchUpOne(ctx, code);
      notices.delete(code);
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof ProviderError && (e.kind === 'network' || e.kind === 'auth')) dueAt.set(code, startedAt + RETRY_MS);
      try {
        setSyncError(d.db, code, message);
      } catch (writeError) {
        d.log.warn(`${code}: could not record the error: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
      }
      d.log.warn(`${code}: ${message} (${provider.callsUsed - ctx.callsAtStart} API calls)`);
      const notice = `Could not refresh ${bareCode(code)}: ${message}`;
      notices.set(code, notice);
      return notice;
    }
  }

  return {
    ensureFresh(code) {
      const market = marketOf(code);
      if (market === 'IDX') return Promise.resolve(null);
      // Before the due check: the running attempt has already recorded when the code is next due.
      const pending = running.get(code);
      if (pending !== undefined) return pending;
      const provider = d.provider(market);
      if (provider === null) return Promise.resolve(market === 'CC' ? NEEDS_CRYPTO : NEEDS_EODHD);
      const now = d.now().getTime();
      const due = dueAt.get(code);
      const session = lastSessionDate(market, d.now());
      if (due !== undefined && now < due && checkedFor.get(code) === session) return Promise.resolve(notices.get(code) ?? null);
      dueAt.set(code, now + CHECK_TTL_MS);
      checkedFor.set(code, session);
      const attempt = refresh(code, market, provider, now).finally(() => running.delete(code));
      running.set(code, attempt);
      return attempt;
    },
  };
}
