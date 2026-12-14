// The order-flow run (spec §4.5): three reads a stock-session. One part reads the newest session for every stock of the collection;
// the other reads history, session by session going back, until Invezgo no longer serves the date.
import {
  OF_ATTEMPT_STAMP, OF_CALLS, OF_FLOOR_STAMP, OF_GONE_TO_FLOOR, OF_MAX_CALLS_PER_RUN, OF_MAX_FAILS, OF_NOT_READY_STOCKS, type OrderflowAttempt,
  type OrderflowPart, type OrderflowProgress,
} from '../../shared/orderflow';
import type { InvezgoEnd } from '../../shared/invezgo';
import { largeTradeSize } from '../../shared/orderflow-math';
import { avgTradedValue20 } from '../db/bars';
import { getOfStamp, hasOkOnOrBefore, setOfStamp, storedCodes, storeStockSession, storeStockState } from '../db/orderflow';
import type { Db } from '../db/open';
import { INVEZGO_MAX_IN_FLIGHT, InvezgoError, type InvezgoClient } from '../invezgo/client';
import { readInvezgoSettings } from '../invezgo/settings';
import type { Log } from '../log';
import { fromYmd } from '../sync/dates';
import { collection, floorOf, orderflowMissing, readySessions } from './plan';
import { readStockSession } from './read';
import { readOrderflowSettings } from './settings';

export type OrderflowRunDeps = {
  client: InvezgoClient;
  /** `orderflow.sqlite`. */
  of: Db;
  /** The market database, read only here. */
  db: Db;
  now: () => Date; log: Log; onProgress?: (p: OrderflowProgress) => void;
  /** Asked before every stock-session: false (order flow was turned off, or the key changed) ends the run `stopped`. */
  wanted: () => boolean;
  /** Requests the daily sessions still cost before the quota resets on `resetsAt`: history leaves them unspent beside the reserve. */
  dailyNeed?: (resetsAt: string) => number;
};

/** Why a run that is no longer wanted ended. */
export const ORDERFLOW_UNWANTED_MESSAGE = 'stopped: order flow was turned off or the key changed';

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const plural = (n: number, what: string): string => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;

/** The newest run's attempt, null before the first. */
export function lastOrderflowAttempt(of: Db): OrderflowAttempt | null {
  return getOfStamp<OrderflowAttempt>(of, OF_ATTEMPT_STAMP);
}

/**
 * Whether Invezgo refuses this stock's read whenever it is asked: a `4xx` that is not about the key, the plan or the limits, nor
 * about a parameter of the request (`params`), which every stock would get and so says nothing about this one.
 */
export const isRefusal = (e: InvezgoError): boolean =>
  e.code !== 'params' && e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 429;

/** How a run that ended on a rejected parameter says so: it names the parameter, in Invezgo's words. */
export const paramsMessage = (e: InvezgoError): string => `order flow refused: Invezgo rejects the request's ${e.message}`;

type State = { stored: number; sessions: Set<number>; oldest: number | null; notReady: number | null; error: string };

/** One run of one part. Never throws. Stores and returns its attempt. */
export async function runOrderflow(d: OrderflowRunDeps, part: OrderflowPart): Promise<OrderflowAttempt> {
  const at = Math.floor(d.now().getTime() / 1000);
  const start = d.client.calls;
  const s: State = { stored: 0, sessions: new Set(), oldest: null, notReady: null, error: '' };
  let ended: InvezgoEnd;
  try {
    ended = await run(d, part, s, start);
  } catch (e) {
    ended = e instanceof InvezgoError && e.stop ? 'stopped' : 'failed';
    s.error = messageOf(e);
  }
  const calls = d.client.calls - start;
  let missing = { newest: 0, history: 0, session: null as number | null };
  try {
    missing = orderflowMissing(d.db, d.of, d.now());
  } catch (e) {
    d.log.warn('Could not count the order flow still to read', e);
  }
  const left = part === 'newest' ? `${plural(missing.newest, 'stock')} still missing` : `${plural(missing.history, 'stock-session')} of history still to read`;
  const did = part === 'newest'
    ? `${plural(s.stored, 'stock')}${missing.session === null ? '' : ` of ${fromYmd(missing.session)}`}`
    : `${plural(s.sessions.size, 'session')} of history${s.oldest === null ? '' : ` back to ${fromYmd(s.oldest)}`}`;
  const message =
    ended === 'done' ? (s.notReady !== null && s.stored === 0 ? `${fromYmd(s.notReady)} is not published yet` : `${did}, ${plural(calls, 'call')}`)
    : ended === 'idle' ? 'nothing to collect'
    : ended === 'reserve' ? `stopped at the reserve, ${left}`
    : ended === 'cap' ? `stopped at ${OF_MAX_CALLS_PER_RUN.toLocaleString('en-US')} calls, ${left}`
    : s.error;
  const attempt: OrderflowAttempt = { at, part, calls, stored: s.stored, missing: missing.newest, oldest: s.oldest, notReady: s.notReady, ended, message };
  try {
    // A `history` part with nothing to read must not write over how the `newest` part before it ended.
    if (!(part === 'history' && ended === 'idle')) setOfStamp(d.of, OF_ATTEMPT_STAMP, attempt);
  } catch (e) {
    d.log.warn('Could not store the order-flow run outcome', e);
  }
  if (ended === 'stopped' || ended === 'failed') d.log.warn(`Order-flow run (${part}): ${message}`);
  else d.log.info(`Order-flow run (${part}): ${message}`);
  return attempt;
}

/** The run's steps in order; returns why it ended. An error it does not handle is the outcome `runOrderflow` records. */
async function run(d: OrderflowRunDeps, part: OrderflowPart, s: State, start: number): Promise<InvezgoEnd> {
  const { client, of, db } = d;
  if (readOrderflowSettings(db).mode === 'off') return 'idle';
  const { codes } = collection(db);
  const sessions = readySessions(db, d.now());
  const newest = sessions.at(-1);
  if (newest === undefined || codes.length === 0) return 'idle';
  const floor = floorOf(of) ?? 0;
  // History goes back from the session before the newest; the newest is the other part's.
  const dates = part === 'newest' ? [newest] : sessions.filter((x) => x < newest && x > floor).reverse();
  /** The stocks of the collection that do not have the session stored, in the collection's order. */
  const lacking = (date: number): string[] => {
    const have = storedCodes(of, date, { upgradable: true });
    return codes.filter((code) => !have.has(code));
  };
  const total = dates.reduce((n, date) => n + lacking(date).length, 0);
  if (total === 0) return 'idle';

  const account = await client.usage();
  if (account.blocked) {
    s.error = 'Invezgo has blocked this account';
    return 'stopped';
  }
  // History never takes what the daily sessions still need before the quota resets.
  const reserve = readInvezgoSettings(db).reserve + (part === 'history' ? (d.dailyNeed?.(account.resetsAt) ?? 0) : 0);
  const used = (): number => client.calls - start;
  /** Worst-case calls reserved by concurrent in-flight stock-sessions so cap and reserve are never exceeded. */
  let reservedCalls = 0;
  /** Before every stock-session: why the run ends now, or null to go on. */
  const refused = (): InvezgoEnd | null => {
    if (!d.wanted()) {
      s.error = ORDERFLOW_UNWANTED_MESSAGE;
      return 'stopped';
    }
    // One more than the three reads: a stock-session with negotiated trades takes a fourth.
    const committed = used() + reservedCalls;
    if (committed + OF_CALLS + 1 > OF_MAX_CALLS_PER_RUN) return 'cap';
    return account.remaining - committed - OF_CALLS - 1 >= reserve ? null : 'reserve';
  };

  const average = avgTradedValue20(db);
  /** The stock's bar of the session: its unadjusted close and volume; undefined when it has none. */
  const bar = db.prepare('SELECT close, volume FROM bars_daily WHERE code = ? AND date = ?');
  let done = 0;
  const report = (): void => d.onProgress?.({ calls: used(), done, total });
  let fails = 0;
  /**
   * A failed call: how the run ends, or null to go on with the next stock. A rejected parameter counts as one: the stock-session
   * is not stored, so it is read once the request is right, and five in a row end the run before it spends the quota on the
   * reads that come before the rejected one.
   */
  const failed = (e: InvezgoError, what: string): InvezgoEnd | null => {
    fails++;
    d.log.warn(`Order flow of ${what} failed (${fails} in a row)`, e);
    if (fails < OF_MAX_FAILS) return null;
    s.error = e.code === 'params' ? paramsMessage(e) : e.message;
    return 'failed';
  };

  report();
  /** Consecutive history dates where no stock answered and 503s forced skipping the date despite `knownServed`. */
  let skippedDates = 0;
  for (const date of dates) {
    // A date with ok rows already stored on or before it is known to be above Invezgo's retention floor.
    const knownServed = part === 'history' && hasOkOnOrBefore(of, date);
    // Stocks of this session that answered "gone" before any of it was read: three of them (when !knownServed), and the date is below the floor.
    let gone = 0, answered = 0, dateGoneFails = 0;
    let skipDate = false;
    /** Stocks of the newest session that traded and answered empty. */
    const empty: string[] = [];
    const trading: { code: string; minimum: number; volume: number }[] = [];
    const quiet: string[] = [];
    for (const code of lacking(date)) {
      const b = bar.get(code, date) as { close: number; volume: number } | undefined;
      const minimum = b && b.volume > 0 ? largeTradeSize(average.get(code) ?? 0, b.close) : null;
      if (minimum === null) quiet.push(code);
      else trading.push({ code, minimum, volume: (b as { volume: number }).volume });
    }
    if (quiet.length > 0) {
      // Batch non-trading stocks into one transaction instead of one commit per stock.
      of.transaction(() => {
        for (const code of quiet) storeStockState(of, code, date, 'none');
      }).immediate();
      done += quiet.length;
    }

    const fetchStock = async (item: { code: string; minimum: number; volume: number }): Promise<InvezgoEnd | 'skip-date' | null> => {
      const { code, minimum, volume } = item;
      const end = refused();
      if (end !== null) return end;
      reservedCalls += OF_CALLS + 1;
      try {
        const read = await readStockSession(client, { code, date, minimum, volume });
        // The stock traded, so an empty answer is not a quiet day: Invezgo has not published the session, or lacks the stock.
        if (read === null) {
          if (part === 'history') {
            storeStockState(of, code, date, 'refused');
            done++;
            return null;
          }
          empty.push(code);
          if (answered === 0 && empty.length >= OF_NOT_READY_STOCKS) {
            s.notReady = date;
            d.log.info(`Invezgo has not published the order flow of ${fromYmd(date)} yet`);
            return 'done';
          }
          return null;
        }
        storeStockSession(of, read);
        fails = 0;
        dateGoneFails = 0;
        skippedDates = 0;
        answered++;
        s.stored++;
        s.sessions.add(date);
        s.oldest = s.oldest === null ? date : Math.min(s.oldest, date);
      } catch (e) {
        // An error that is not Invezgo's is not a failed call: the run ends `failed` at once.
        if (!(e instanceof InvezgoError)) throw e;
        if (e.stop) {
          s.error = e.message;
          return 'stopped';
        }
        if (e.code === 'gone' && part === 'history') {
          if (!knownServed && answered === 0) {
            gone++;
            if (gone >= OF_GONE_TO_FLOOR) {
              setOfStamp(of, OF_FLOOR_STAMP, date);
              d.log.info(`Invezgo no longer serves order flow of ${fromYmd(date)}: history ends there`);
              return 'done';
            }
          } else {
            // 503 "data is not available" on a date known to be served is transient/per-stock: never poison floor or store 'refused'.
            dateGoneFails++;
            d.log.warn(`Order flow of ${code} ${fromYmd(date)} unavailable (${dateGoneFails} in a row)`, e);
            if (dateGoneFails >= OF_MAX_FAILS) return 'skip-date';
          }
        } else if (e.code !== 'gone' && isRefusal(e)) {
          d.log.warn(`Invezgo refused the order flow of ${code} ${fromYmd(date)}; stored as refused`, e);
          storeStockState(of, code, date, 'refused');
        } else {
          const over = failed(e, `${code} ${fromYmd(date)}`);
          if (over !== null) return over;
        }
      } finally {
        reservedCalls -= OF_CALLS + 1;
      }
      done++;
      report();
      return null;
    };

    // Probe serially until the first stock answers (preserving exact not-ready and floor early-exits).
    let idx = 0;
    while (idx < trading.length && answered === 0 && !skipDate) {
      const end = await fetchStock(trading[idx++]);
      if (end === 'skip-date') skipDate = true;
      else if (end !== null) return end;
    }

    // Session confirmed published & above floor: run remaining stocks concurrently within INVEZGO_MAX_IN_FLIGHT.
    // When approaching cap/reserve with in-flight workers, let extra workers exit cleanly and finish the last tail serially
    // so we use the exact budget without ever overshooting.
    let stopEnd: InvezgoEnd | null = null;
    let draining = false;
    let unexpected: unknown = null;
    const worker = async (): Promise<void> => {
      while (stopEnd === null && !draining && !skipDate && unexpected === null && idx < trading.length) {
        const end = refused();
        if (end !== null) {
          if ((end === 'cap' || end === 'reserve') && reservedCalls > 0) {
            draining = true;
            return;
          }
          stopEnd = end;
          return;
        }
        const item = trading[idx++];
        try {
          const r = await fetchStock(item);
          if (r === 'skip-date') skipDate = true;
          else if (r !== null && stopEnd === null) stopEnd = r;
        } catch (e) {
          if (unexpected === null) unexpected = e;
        }
      }
    };
    const rem = trading.length - idx;
    if (!skipDate && rem > 0) {
      await Promise.all(Array.from({ length: Math.min(INVEZGO_MAX_IN_FLIGHT, rem) }, worker));
    }
    if (unexpected !== null) throw unexpected;
    if (stopEnd !== null) return stopEnd;
    if (!skipDate && draining) {
      while (idx < trading.length && !skipDate) {
        const end = await fetchStock(trading[idx++]);
        if (end === 'skip-date') skipDate = true;
        else if (end !== null) return end;
      }
    }

    if (skipDate) {
      if (answered === 0 && ++skippedDates >= OF_GONE_TO_FLOOR) {
        s.error = 'Running trade data is not available';
        return 'failed';
      }
      continue;
    }

    // The session is published (other stocks answered), so a stock that answered empty is one Invezgo lacks: not asked again.
    if (answered > 0 && empty.length > 0) {
      of.transaction(() => {
        for (const code of empty) storeStockState(of, code, date, 'refused');
      }).immediate();
    } else if (answered === 0 && empty.length > 0) {
      s.notReady = date;
    }
    // Fewer than three stocks were asked and every one of them was gone: the date is below the floor all the same.
    if (part === 'history' && !knownServed && answered === 0 && gone > 0) {
      setOfStamp(of, OF_FLOOR_STAMP, date);
      d.log.info(`Invezgo no longer serves order flow of ${fromYmd(date)}: history ends there`);
      return 'done';
    }
  }
  return 'done';
}
