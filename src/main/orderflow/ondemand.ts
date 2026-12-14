// On demand (spec §4.6): opening the chart of an IDX stock outside the collection brings its newest sessions of order flow in,
// once per stock and app session. Its requests go through the same client as the runs, which sends one at a time in the order
// asked, so it takes its turn between a run's requests and is never starved by a fill of history.
import { INDEX_CODE } from '../../shared/data-types';
import { marketOf } from '../../shared/markets';
import { OF_CALLS, OF_GONE_TO_FLOOR, OF_MAX_FAILS, OF_ON_DEMAND_SESSIONS, OF_RETRY_MINUTES } from '../../shared/orderflow';
import { largeTradeSize } from '../../shared/orderflow-math';
import { avgTradedValue20 } from '../db/bars';
import { hasOkOnOrBefore, needsInvezgo, storeStockSession, storeStockState } from '../db/orderflow';
import type { Db } from '../db/open';
import { InvezgoError, type InvezgoClient } from '../invezgo/client';
import { readInvezgoSettings } from '../invezgo/settings';
import type { Log } from '../log';
import { fromYmd } from '../sync/dates';
import { floorOf, readySessions } from './plan';
import { readStockSession } from './read';
import { isRefusal } from './run';
import { readOrderflowSettings } from './settings';

export type OrderflowOnDemand = {
  /** Brings the stock's newest sessions in when it needs them. Resolves whatever the outcome; never throws. */
  ensure(code: string): Promise<void>;
  /** Whether the stock's sessions are being brought in now. */
  fetching(code: string): boolean;
  /** Resolves once nothing is in flight; null while nothing is. */
  idle(): Promise<unknown> | null;
};

export function createOrderflowOnDemand(d: {
  db: Db; of: Db; client: () => InvezgoClient | null; now: () => Date; log: Log;
  /** Called after each stock-session that was stored, so an open chart reloads. */
  onStored: () => void;
  /** Called when an in-flight fetch finishes without storing anything, so a chart clears its "Fetching…" note. */
  onSettled?: () => void;
}): OrderflowOnDemand {
  /** The stocks whose sessions were brought in this app session. */
  const finished = new Set<string>();
  /** When a stock that failed or found nothing available may be tried again, in milliseconds. */
  const retryAt = new Map<string, number>();
  const running = new Map<string, Promise<void>>();

  async function bring(code: string, client: InvezgoClient): Promise<number> {
    const { db, of } = d;
    const floor = floorOf(of) ?? 0;
    const dates = readySessions(db, d.now()).slice(-OF_ON_DEMAND_SESSIONS).filter((date) => date > floor && needsInvezgo(of, code, date)).reverse();
    if (dates.length === 0) {
      finished.add(code);
      return 0;
    }
    const account = await client.usage();
    if (account.blocked) {
      retryAt.set(code, d.now().getTime() + OF_RETRY_MINUTES * 60_000);
      d.log.warn(`Order flow of ${code} skipped: Invezgo account is blocked`);
      return 0;
    }
    const reserve = readInvezgoSettings(db).reserve;
    const start = client.calls;
    const average = avgTradedValue20(db).get(code) ?? 0;
    const bar = db.prepare('SELECT close, volume FROM bars_daily WHERE code = ? AND date = ?');
    let stored = 0, fails = 0, goneStreak = 0;
    let hadUnavailable = false;
    for (const date of dates) {
      if (readOrderflowSettings(db).mode === 'off') return stored;
      const b = bar.get(code, date) as { close: number; volume: number } | undefined;
      const minimum = b && b.volume > 0 ? largeTradeSize(average, b.close) : null;
      if (minimum === null) {
        storeStockState(of, code, date, 'none');
        continue;
      }
      // Other requests share the quota meanwhile; this counts every call the client made since the account was read.
      if (account.remaining - (client.calls - start) - OF_CALLS - 1 < reserve) {
        retryAt.set(code, d.now().getTime() + OF_RETRY_MINUTES * 60_000);
        d.log.info(`Order flow of ${code} paused at quota reserve (${stored} stored)`);
        return stored;
      }
      try {
        const read = await readStockSession(client, { code, date, minimum, volume: (b as { volume: number }).volume });
        // Empty for a stock that traded: not published yet, or not at Invezgo. Left for a later open.
        if (read === null) {
          hadUnavailable = true;
          continue;
        }
        if (storeStockSession(of, read)) {
          stored++;
          d.onStored();
        }
        fails = 0;
        goneStreak = 0;
      } catch (e) {
        if (!(e instanceof InvezgoError)) throw e;
        if (e.stop) throw e;
        if (e.code === 'gone') {
          // 503 "data is not available" can happen per-stock on recent dates: keep trying older sessions, stopping only
          // when several consecutive dates with no stored ok data on or before them all answer gone.
          hadUnavailable = true;
          d.log.warn(`Order flow of ${code} ${fromYmd(date)} unavailable`, e);
          if (!hasOkOnOrBefore(of, date)) {
            if (++goneStreak >= OF_GONE_TO_FLOOR) break;
          } else {
            goneStreak = 0;
          }
          continue;
        }
        if (isRefusal(e)) {
          storeStockState(of, code, date, 'refused');
          continue;
        }
        if (++fails >= OF_MAX_FAILS) throw e;
        d.log.warn(`Order flow of ${code} ${fromYmd(date)} failed`, e);
      }
    }
    if (stored === 0 && hadUnavailable) {
      retryAt.set(code, d.now().getTime() + OF_RETRY_MINUTES * 60_000);
    } else {
      finished.add(code);
    }
    return stored;
  }

  return {
    ensure(code) {
      if (marketOf(code) !== 'IDX' || code === INDEX_CODE || finished.has(code)) return Promise.resolve();
      const again = retryAt.get(code);
      if (again !== undefined && d.now().getTime() < again) return Promise.resolve();
      const inFlight = running.get(code);
      if (inFlight) return inFlight;
      let client: InvezgoClient | null = null;
      try {
        if (readOrderflowSettings(d.db).mode !== 'off' && d.of.open) client = d.client();
      } catch (e) {
        d.log.warn('could not make the Invezgo client', e);
      }
      if (client === null) return Promise.resolve();
      let stored = 0;
      const run = bring(code, client)
        .then((n) => { stored = n; })
        .catch((e: unknown) => {
          retryAt.set(code, d.now().getTime() + OF_RETRY_MINUTES * 60_000);
          d.log.warn(`Order flow of ${code} could not be brought in`, e);
        })
        .finally(() => {
          running.delete(code);
          if (stored === 0) d.onSettled?.();
        });
      running.set(code, run);
      return run;
    },
    fetching: (code) => running.has(code),
    idle: () => (running.size === 0 ? null : Promise.allSettled([...running.values()])),
  };
}
