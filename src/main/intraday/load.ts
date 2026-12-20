import { bareCode, marketOf } from '../../shared/markets';
import { NEEDS_YAHOO, type IntradayTf, type StoreSource } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import type { Log } from '../log';
import type { CryptoVenue } from '../../shared/crypto-live';
import type { DataProvider, IntradayBars, TakerBar } from '../providers/types';
import { storedBaseOf } from './bars';

/** How long a fetched result is served without a new request; the chart refreshes about once a minute. */
export const INTRADAY_TTL_MS = 55_000;
/** The longest wait after failures in a row; the wait starts at the TTL and doubles with each failure. */
export const INTRADAY_BACKOFF_MAX_MS = 900_000;
/** How many code and timeframe results are kept in memory. */
export const INTRADAY_KEEP = 16;
export const IDX_ONLY = 'Intraday charts cover IDX stocks and crypto only';
export const NEEDS_NOTICE = 'Accept the Yahoo Finance data notice in Settings first';
// The text lives in `src/shared/intraday.ts` so the Pro Research engine can use it; re-exported for the core's importers.
export { NEEDS_YAHOO };

export type IntradayDeps = {
  now: () => Date;
  log: Log;
  /** The active provider, or the text of why intraday cannot be fetched from it. */
  provider: () => DataProvider | string;
  /**
   * The add-on's fetch while chart loads are to use it (the pick is the add-on and it serves), else null. Then the provider gate
   * does not apply, and a failure is the add-on's own: it never falls back to the provider. Receives `tf` so timeframes Arthara
   * REST does not serve (e.g. `1m`) can still use the provider's history.
   */
  addon?: (tf: IntradayTf) => ((code: string, tf: IntradayTf) => Promise<IntradayBars>) | null;
  /** The provider crypto's intraday bars come from, or the text of why there is none. Absent, crypto has no intraday. */
  crypto?: () => DataProvider | string;
  /**
   * Stored unadjusted bars of `tf` from `source`, or [] when none is stored or the series has another source. Optional: absent,
   * a load shows only what the request returns.
   */
  stored?: (code: string, tf: IntradayTf, source: StoreSource) => Bar[];
};

/** `vendor`: 'arthara' when the bars came from the add-on, which the chart's legend credits. `venue`, `flow`: as `IntradayBars`. */
export type IntradayLoad = { bars: Bar[]; asOf: number | null; notice: string | null; vendor?: 'arthara'; venue?: CryptoVenue; flow?: TakerBar[] };

export type Intraday = {
  /**
   * The intraday bars of an IDX or crypto code, fetched from the provider and kept in memory only. Rejects when intraday is not available
   * (see the messages above) or when the first fetch fails; a failed refresh resolves with the kept bars and a notice. After a
   * failure the key waits before asking again, and a load inside the wait answers as the failure did without a request.
   */
  load(code: string, tf: IntradayTf): Promise<IntradayLoad>;
};

type Kept = { bars: Bar[]; asOf: number | null; fetchedAt: number; extra: Pick<IntradayBars, 'venue' | 'flow'> };
/** Failures in a row for a key, when the last failed request started, and what it failed with. */
type Failure = { count: number; at: number; error: unknown };

/** The wait after `count` failures in a row: 55 s, 110 s, 220 s, ... at most 15 minutes. */
function backoffMs(count: number): number {
  return Math.min(INTRADAY_TTL_MS * 2 ** (count - 1), INTRADAY_BACKOFF_MAX_MS);
}

export function createIntraday(d: IntradayDeps): Intraday {
  /** Insertion order is fetch order: a store deletes the key first, so the oldest fetch is the first key. */
  const kept = new Map<string, Kept>();
  /** Insertion order is failure order, as for `kept`. */
  const failed = new Map<string, Failure>();
  const running = new Map<string, Promise<IntradayLoad>>();

  const noticeOf = (code: string, error: unknown): string => `Could not refresh ${bareCode(code)}: ${error instanceof Error ? error.message : String(error)}`;

  async function fetchOne(key: string, code: string, tf: IntradayTf, fetchBars: (code: string, tf: IntradayTf) => Promise<IntradayBars>, source: StoreSource | null): Promise<IntradayLoad> {
    const startedAt = d.now().getTime();
    try {
      const r = await fetchBars(code, tf);
      let bars = r.bars;
      if (source !== null && bars.length > 0 && storedBaseOf(tf) !== null) {
        const firstT = bars[0].t;
        const older = (d.stored?.(code, tf, source) ?? []).filter((b) => b.t < firstT);
        bars = [...older, ...bars];
      }
      failed.delete(key);
      kept.delete(key);
      const extra = { ...(r.venue === undefined ? {} : { venue: r.venue }), ...(r.flow === undefined ? {} : { flow: r.flow }) };
      kept.set(key, { bars, asOf: r.asOf, fetchedAt: startedAt, extra });
      while (kept.size > INTRADAY_KEEP) {
        const oldest = kept.keys().next().value as string;
        kept.delete(oldest);
        failed.delete(oldest); // its wait goes with it, so the next load of that key asks
      }
      return { bars, asOf: r.asOf, notice: null, ...extra };
    } catch (e) {
      const count = (failed.get(key)?.count ?? 0) + 1;
      failed.delete(key);
      failed.set(key, { count, at: startedAt, error: e });
      const old = kept.get(key);
      if (old === undefined) {
        // Failures with nothing kept are capped as the kept results are; the oldest is forgotten first.
        let unkept = 0;
        for (const k of failed.keys()) if (!kept.has(k)) unkept++;
        for (const k of failed.keys()) {
          if (unkept <= INTRADAY_KEEP) break;
          if (!kept.has(k)) { failed.delete(k); unkept--; }
        }
        d.log.warn(`${code} ${tf}: ${e instanceof Error ? e.message : String(e)}`);
        throw e;
      }
      // The kept fetch time stays as it was, so the first load after the wait asks again.
      return { bars: old.bars, asOf: old.asOf, notice: noticeOf(code, e), ...old.extra };
    }
  }

  return {
    load(code, tf) {
      // The gate comes before the cache and the wait, so a kept result is never served once it closes.
      const crypto = marketOf(code) === 'CC' && d.crypto !== undefined;
      if (!crypto && marketOf(code) !== 'IDX') return Promise.reject(new Error(IDX_ONLY));
      const viaAddon = crypto ? null : d.addon?.(tf) ?? null;
      // Every answer from the add-on, fetched or kept, says so.
      const credit = (p: Promise<IntradayLoad>): Promise<IntradayLoad> => (viaAddon === null ? p : p.then(r => ({ ...r, vendor: 'arthara' as const })));
      let fetchBars: (code: string, tf: IntradayTf) => Promise<IntradayBars>;
      if (viaAddon !== null) fetchBars = viaAddon;
      else {
        const provider = crypto ? (d.crypto as () => DataProvider | string)() : d.provider();
        if (typeof provider === 'string') return Promise.reject(new Error(provider));
        if (provider.intraday === undefined) return Promise.reject(new Error(NEEDS_YAHOO));
        fetchBars = (c, t) => (provider as Required<Pick<DataProvider, 'intraday'>>).intraday(c, t);
      }
      // The source is part of the key, so a result from one source is never served for the other.
      const key = `${viaAddon === null ? 'provider' : 'addon'}:${code}:${tf}`;
      const pending = running.get(key);
      if (pending !== undefined) return credit(pending);
      const now = d.now().getTime();
      const hit = kept.get(key);
      const failure = failed.get(key);
      if (failure !== undefined && now - failure.at < backoffMs(failure.count)) {
        // Inside the wait: answer as the failure did, without a request and without logging again.
        if (hit !== undefined) return credit(Promise.resolve({ bars: hit.bars, asOf: hit.asOf, notice: noticeOf(code, failure.error), ...hit.extra }));
        return Promise.reject(failure.error);
      }
      if (hit !== undefined && now - hit.fetchedAt < INTRADAY_TTL_MS) return credit(Promise.resolve({ bars: hit.bars, asOf: hit.asOf, notice: null, ...hit.extra }));
      const attempt = fetchOne(key, code, tf, fetchBars, crypto ? null : viaAddon === null ? 'yahoo' : 'arthara').finally(() => running.delete(key));
      running.set(key, attempt);
      return credit(attempt);
    },
  };
}
