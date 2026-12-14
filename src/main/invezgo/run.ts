// The Invezgo run (spec §4.6): broker-led. A session is every member's foreign and domestic rows; the run reads the sessions of
// the window that are not done, growing the done run at its two ends, within the quota the owner keeps in reserve and a cap.
import { INDEX_CODE } from '../../shared/data-types';
import {
  INVEZGO_ATTEMPT_STAMP, INVEZGO_BROKERS_DAYS, INVEZGO_BROKERS_STAMP, INVEZGO_MAX_CALLS_PER_RUN, INVEZGO_MAX_FAILS, INVEZGO_NOT_READY_PARTS,
  INVEZGO_PUBLISH_MINUTES, type InvezgoAttempt, type InvezgoEnd, type InvezgoProgress,
} from '../../shared/invezgo';
import type { BrokerRow } from '../arthara/client';
import { readArtharaSettings } from '../arthara/settings';
import { artharaUniverse, newestSessions } from '../arthara/universe';
import { getStamp, setStamp } from '../db/arthara';
import type { Db } from '../db/open';
import { universeCodes } from '../db/tickers';
import type { Log } from '../log';
import { addDaysYmd, fromYmd, wibDate } from '../sync/dates';
import { wibClock } from '../sync-trigger';
import { INVEZGO_MAX_IN_FLIGHT, InvezgoError, type InvezgoClient, type InvezgoSide } from './client';
import { doneRun, sessionOrder } from './plan';
import { readInvezgoSettings } from './settings';
import { dropSession, finishSession, invezgoBrokers, invezgoDone, partKey, replaceInvezgoBrokers, stagedParts, stagePart } from './store';

/** Sessions the run reads from the market database: the longest history and what the done run may hold beyond it. */
const SESSIONS_READ = 760;
const SIDES: readonly InvezgoSide[] = ['f', 'd'];

export type InvezgoRunDeps = {
  client: InvezgoClient; ax: Db;
  /** The market database, read only here. */
  db: Db;
  now: () => Date; log: Log; onProgress?: (p: InvezgoProgress) => void;
  /** Asked before every call: false (the source, the key or the mode changed) ends the run `stopped`. */
  wanted: () => boolean;
  /** Requests the daily sessions still cost before the quota resets on `resetsAt`: the `history` part leaves them unspent beside the reserve. */
  dailyNeed?: (resetsAt: string) => number;
};

/**
 * Which sessions a run reads. `all`: every session of the window that is not done. `newest`: only the sessions newer than the
 * done run (with no done run yet: the one session that starts it). `history`: only the sessions older than the done run.
 */
export type InvezgoPart = 'all' | 'newest' | 'history';

/** Why a run that is no longer wanted ended. */
export const INVEZGO_UNWANTED_MESSAGE = 'stopped: the source, the key or the collection mode changed';

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const plural = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** The market's sessions, oldest first, and the IDX stocks coverage is kept for. */
function marketOf(db: Db): { sessions: number[]; universe: string[] } {
  return { sessions: newestSessions(db, SESSIONS_READ), universe: artharaUniverse(db, readArtharaSettings(db).liquidMin).codes };
}

/** The newest `history` sessions, without today's before Invezgo publishes it (18:30 WIB). */
function windowOf(sessions: readonly number[], history: number, now: Date): number[] {
  const wib = wibClock(now);
  return sessions.slice(-history).filter((s) => s < wib.date || (s === wib.date && wib.minutes >= INVEZGO_PUBLISH_MINUTES));
}

/** The window's sessions that are not done, oldest first: what a run would read now. Today's is left out before 18:30 WIB. */
export function invezgoMissing(db: Db, ax: Db, now: Date): number[] {
  const { sessions, universe } = marketOf(db);
  const done = invezgoDone(ax, sessions, universe);
  return windowOf(sessions, readInvezgoSettings(db).history, now).filter((s) => !done.has(s));
}

/** The newest run's attempt, null before the first. */
export function lastInvezgoAttempt(ax: Db): InvezgoAttempt | null {
  return getStamp<InvezgoAttempt>(ax, INVEZGO_ATTEMPT_STAMP);
}

type State = { finished: number; notReady: number | null; error: string };

/** One run. Never throws. Stores and returns its attempt. */
export async function runInvezgo(d: InvezgoRunDeps, part: InvezgoPart = 'all'): Promise<InvezgoAttempt> {
  const at = Math.floor(d.now().getTime() / 1000);
  const start = d.client.calls;
  const s: State = { finished: 0, notReady: null, error: '' };
  let ended: InvezgoEnd;
  try {
    ended = await run(d, s, start, part);
  } catch (e) {
    ended = e instanceof InvezgoError && e.stop ? 'stopped' : 'failed';
    s.error = messageOf(e);
  }
  const calls = d.client.calls - start;
  let missing = 0;
  try {
    missing = invezgoMissing(d.db, d.ax, d.now()).length;
  } catch (e) {
    d.log.warn('Could not count the sessions Invezgo still misses', e);
  }
  const notPublished = s.notReady === null ? '' : `${fromYmd(s.notReady)} is not published yet`;
  const left = `${plural(missing, 'session')} still missing`;
  const message =
    ended === 'done' ? (s.finished === 0 && notPublished !== '' ? notPublished
      : [`${plural(s.finished, 'session')}, ${plural(calls, 'call')}`, notPublished].filter((x) => x !== '').join('; '))
    : ended === 'idle' ? 'nothing to collect'
    : ended === 'reserve' ? `stopped at the reserve, ${left}`
    : ended === 'cap' ? `stopped at ${INVEZGO_MAX_CALLS_PER_RUN} calls, ${left}`
    : s.error;
  const attempt: InvezgoAttempt = { at, calls, sessions: s.finished, missing, notReady: s.notReady, ended, message };
  try {
    // A `history` part with nothing to read follows the `newest` part in the same chain: it must not write over how that ended,
    // which is what holds the 10-minute check back.
    if (!(part === 'history' && ended === 'idle')) setStamp(d.ax, INVEZGO_ATTEMPT_STAMP, attempt);
  } catch (e) {
    d.log.warn('Could not store the Invezgo run outcome', e);
  }
  if (ended === 'stopped' || ended === 'failed') d.log.warn(`Invezgo run: ${message}`);
  else d.log.info(`Invezgo run: ${message}`);
  return attempt;
}

/** The run's steps in order; returns why it ended. An error it does not handle is the outcome `runInvezgo` records. */
async function run(d: InvezgoRunDeps, s: State, start: number, part: InvezgoPart): Promise<InvezgoEnd> {
  const { client, ax, db } = d;
  const account = await client.usage();
  if (account.blocked) {
    s.error = 'Invezgo has blocked this account';
    return 'stopped';
  }
  const settings = readInvezgoSettings(db);
  const { sessions, universe } = marketOf(db);
  if (settings.mode === 'off' || sessions.length === 0) return 'idle';
  const done = invezgoDone(ax, sessions, universe);
  const window = windowOf(sessions, settings.history, d.now());
  const whole = sessionOrder(window, doneRun(sessions, done), done);
  /** Nothing is done yet: the newest session, or the one before it when that is not published, starts the done run. */
  const seeding = doneRun(sessions, done) === null;
  const order = {
    up: part === 'history' ? [] : whole.up,
    down: part === 'newest' ? (seeding ? whole.down : []) : part === 'history' && seeding ? [] : whole.down,
  };
  const total = part === 'newest' && seeding ? Math.min(1, order.down.length) : order.up.length + order.down.length;
  if (total === 0) return 'idle';
  // History never takes what the daily sessions still need before the quota resets.
  const reserve = settings.reserve + (part === 'history' ? (d.dailyNeed?.(account.resetsAt) ?? 0) : 0);

  const used = (): number => client.calls - start;
  /** Calls currently dispatched concurrently, reserved against cap and reserve so concurrent parts never overshoot quota. */
  let pendingCalls = 0;
  /** Before every call: why the run ends now, or null to go on. */
  const refused = (): InvezgoEnd | null => {
    if (!d.wanted()) {
      s.error = INVEZGO_UNWANTED_MESSAGE;
      return 'stopped';
    }
    const committed = used() + pendingCalls;
    if (committed >= INVEZGO_MAX_CALLS_PER_RUN) return 'cap';
    return account.remaining - committed > reserve ? null : 'reserve';
  };

  // The member list, read again once it is 30 days old. A failed read keeps the stored list.
  const today = wibDate(d.now());
  const listedAt = getStamp<number>(ax, INVEZGO_BROKERS_STAMP);
  if (listedAt === null || addDaysYmd(listedAt, INVEZGO_BROKERS_DAYS) < today) {
    const end = refused();
    if (end !== null) return end;
    try {
      const list = await client.brokers();
      if (list.length === 0) d.log.warn('Invezgo listed no brokers; the stored list is kept');
      else {
        replaceInvezgoBrokers(ax, list);
        setStamp(ax, INVEZGO_BROKERS_STAMP, today);
      }
    } catch (e) {
      if (!(e instanceof InvezgoError)) throw e;
      if (e.stop) throw e;
      d.log.warn('Could not read the broker list from Invezgo', e);
    }
  }
  // The brokers that traded most come first, so a session that is not published is found out in its first few reads.
  const brokers = invezgoBrokers(ax, [...done].reduce((newest, x) => Math.max(newest, x), 0) || null);
  if (brokers.length === 0) {
    s.error = 'Invezgo listed no brokers';
    return 'failed';
  }
  const listed = new Set(universeCodes(db, 'IDX').filter((code) => code !== INDEX_CODE));

  let finished = 0;
  const report = (): void => d.onProgress?.({ calls: used(), done: finished, total });
  let fails = 0;

  /**
   * One session: its missing parts in broker order, foreign then domestic, then the finish. `finished`; `notReady` (nothing is
   * published: what was staged is dropped); `incomplete` (a part failed: what was staged is kept for a later run); or how the run ends.
   */
  const readSession = async (date: number): Promise<'finished' | 'notReady' | 'incomplete' | InvezgoEnd> => {
    const have = stagedParts(ax, date);
    const fresh = have.size === 0;
    const missingParts: { broker: string; side: InvezgoSide; desk: 0 | 1 }[] = [];
    for (const broker of brokers) {
      for (const side of SIDES) {
        const desk: 0 | 1 = side === 'f' ? 1 : 0;
        if (!have.has(partKey(broker, desk))) missingParts.push({ broker, side, desk });
      }
    }
    let read = 0, empty = 0, incomplete = false;
    let stopEnd: InvezgoEnd | null = null;
    let unexpected: unknown = null;

    const fetchPart = async (p: { broker: string; side: InvezgoSide; desk: 0 | 1 }): Promise<'ok' | 'notReady' | 'incomplete' | InvezgoEnd> => {
      const end = refused();
      if (end !== null) return end;
      pendingCalls++;
      let rows: BrokerRow[];
      try {
        rows = await client.brokerDay({ broker: p.broker, date, side: p.side });
        fails = 0;
      } catch (e) {
        // An error that is not Invezgo's is not a failed call: the run ends `failed` at once.
        if (!(e instanceof InvezgoError)) throw e;
        if (e.stop) {
          s.error = e.message;
          return 'stopped';
        }
        if (e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 429) {
          // Invezgo refuses this read whenever it is asked (it does not know the broker, say): stored as empty, so one
          // broker cannot keep every session from finishing.
          d.log.warn(`Invezgo refused ${p.broker} ${p.side} of ${fromYmd(date)}; stored as no rows`, e);
          rows = [];
        } else {
          fails++;
          d.log.warn(`Invezgo call failed (${fails} in a row)`, e);
          if (fails >= INVEZGO_MAX_FAILS) {
            s.error = messageOf(e);
            return 'failed';
          }
          incomplete = true;
          return 'incomplete';
        }
      } finally {
        pendingCalls--;
      }
      stagePart(ax, { date, broker: p.broker, desk: p.desk }, rows);
      // A session is some 190 reads: the calls move while the session count stands still.
      report();
      read++;
      if (rows.length === 0) empty++;
      if (fresh && read === INVEZGO_NOT_READY_PARTS && empty === read) {
        dropSession(ax, date);
        return 'notReady';
      }
      return 'ok';
    };

    // Probe the first INVEZGO_NOT_READY_PARTS serially on a fresh session so unpublished dates abort after 5 calls.
    const probeCount = fresh ? Math.min(INVEZGO_NOT_READY_PARTS, missingParts.length) : 0;
    for (let i = 0; i < probeCount; i++) {
      const r = await fetchPart(missingParts[i]);
      if (r === 'notReady') return 'notReady';
      if (r !== 'ok' && r !== 'incomplete') return r;
    }

    // Session confirmed (or resumed): run remaining parts concurrently within INVEZGO_MAX_IN_FLIGHT.
    let next = probeCount;
    const worker = async (): Promise<void> => {
      while (stopEnd === null && unexpected === null && next < missingParts.length) {
        const part = missingParts[next++];
        try {
          const r = await fetchPart(part);
          if (r !== 'ok' && r !== 'incomplete' && r !== 'notReady' && stopEnd === null) stopEnd = r;
        } catch (e) {
          if (unexpected === null) unexpected = e;
        }
      }
    };
    const remainingCount = missingParts.length - probeCount;
    if (remainingCount > 0) {
      await Promise.all(Array.from({ length: Math.min(INVEZGO_MAX_IN_FLIGHT, remainingCount) }, worker));
    }
    if (unexpected !== null) throw unexpected;
    if (stopEnd !== null) return stopEnd;
    if (incomplete) return 'incomplete';
    // A session with no row at all is not a session that traded: it is not published.
    if ((ax.prepare('SELECT 1 FROM invezgo_stage WHERE date = ? LIMIT 1').get(date)) === undefined) {
      dropSession(ax, date);
      return 'notReady';
    }
    finishSession(ax, { date, listed, universe, sessions, finishedAt: d.now().toISOString() });
    return 'finished';
  };

  /**
   * One direction, a session after the other, never passing one over: the first that cannot be finished ends it. `seeking`: no
   * session is done yet, so the newest session, when it is not ready, gives way to the one before it, which then starts the done
   * run. Only the newest does: were every session to answer empty, each would cost its first reads.
   */
  const direction = async (dates: readonly number[], seeking: boolean): Promise<InvezgoEnd | null> => {
    for (const date of dates) {
      const r = await readSession(date);
      if (r === 'finished') {
        finished++;
        s.finished = finished;
        report();
        // The `newest` part only starts the done run: the sessions below it are history.
        if (seeking && part === 'newest') return null;
        continue;
      }
      if (r === 'notReady') {
        s.notReady ??= date;
        d.log.info(`Invezgo has not published ${fromYmd(date)} yet`);
        if (!seeking || date !== dates[0]) return null;
        continue;
      }
      if (r === 'incomplete') return null;
      return r;
    }
    return null;
  };

  report();
  const up = await direction(order.up, false);
  if (up !== null) return up;
  return (await direction(order.down, seeding)) ?? 'done';
}
