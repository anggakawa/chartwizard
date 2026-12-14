// The fundamentals run: the snapshot figures of the due stocks from Arthara's Financials budget, most traded first, a batch a request,
// within the reserve and the cap of a run, resumable from the read stamp (docs/superpowers/plans/2026-11-22-arthara-fundamentals.md).
import { getStamp, setStamp } from '../db/arthara';
import { newestCloses } from '../db/bars';
import { listSnapshot, mergeSnapshot, setSnapshotInfo } from '../db/companies';
import type { Db } from '../db/open';
import { getSetting, setSetting } from '../db/settings';
import { tickerNames } from '../db/tickers';
import type { Log } from '../log';
import { KEYS } from '../settings-keys';
import { addDaysYmd, wibDate } from '../sync/dates';
import { ARTHARA_BATCH } from '../../shared/arthara';
import {
  FUNDAMENTALS_ATTEMPT_STAMP, FUNDAMENTALS_DAYS, FUNDAMENTALS_FIELDS, FUNDAMENTALS_MAX_CALLS, FUNDAMENTALS_MAX_FAILS, FUNDAMENTALS_READ_STAMP,
  FUNDAMENTALS_RESERVE, FUNDAMENTALS_SKIP_DAYS, fundamentalsCalls, fundamentalsMonthly, isFundamentalsSource,
  type FundamentalsAttempt, type FundamentalsEnd, type FundamentalsSource, type FundamentalsView,
} from '../../shared/fundamentals';
import { ArtharaError, type ArtharaClient, type ArtharaPage, type FundamentalRow } from './client';
import { CLASSIFICATION_MAX_CALLS, ensureClassification } from './collect';
import { dueCodes, readsToReset, toSnapshots, type ReadStamp } from './fundamentals-rows';
import { readArtharaSettings } from './settings';
import { artharaUniverse } from './universe';

export type FundamentalsRunDeps = {
  client: ArtharaClient;
  /** The market database: the universe, names and closes are read from it, the snapshot rows written to it. */
  db: Db;
  ax: Db;
  now: () => Date;
  log: Log;
  /** Asked before every request: false ends the run `stopped` before it. */
  wanted: () => boolean;
  onProgress?: (p: { calls: number; done: number; total: number }) => void;
};

/** Why a run that is no longer wanted ended. */
export const FUNDAMENTALS_UNWANTED_MESSAGE = 'stopped: fundamentals from Arthara are no longer wanted';
/** Why a run Arthara answered `data_not_ready` ended. */
export const FUNDAMENTALS_NOT_READY_MESSAGE = 'the fundamentals are not published yet: Arthara is still preparing them';
/** Why a run ended when an answer held no row for any stock asked. */
export const FUNDAMENTALS_EMPTY_MESSAGE = 'Arthara answered without figures for the stocks asked: nothing was stored';
/** Why a run ended when Arthara refused the request itself, every stock of it alone too, before anything of the run answered. */
export const FUNDAMENTALS_REFUSED_MESSAGE = 'Arthara refused the fundamentals request itself, for every stock asked: no stock was skipped';

export function readFundamentalsSource(db: Db): FundamentalsSource {
  const v = getSetting(db, KEYS.fundamentalsSource);
  return isFundamentalsSource(v) ? v : 'prices';
}

export function writeFundamentalsSource(db: Db, s: FundamentalsSource): void {
  setSetting(db, KEYS.fundamentalsSource, s);
}

/**
 * What the run has done so far, so an unexpected error still records it. `due`: stocks due at the start; `skipped`: stamped skipped;
 * `calls`: what this run's own answers were charged; `quiet`: the run ended before asking anything, so nothing changed.
 */
type State = { due: number; stocks: number; skipped: number; calls: number; quiet: boolean; error: string };

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The read stamp. A stamp that is not an object is an error: reading it as empty would make every stock due and spend the budget. */
function readStamp(ax: Db): ReadStamp {
  const raw = getStamp<unknown>(ax, FUNDAMENTALS_READ_STAMP);
  if (raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The fundamentals read stamp is malformed');
  return numericEntries(raw);
}

/** The codes of a stamp object that hold a finite number. */
function numericEntries(raw: object): ReadStamp {
  const read: ReadStamp = {};
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) read[code] = v;
  return read;
}

/** One run. Never throws. Returns its attempt; unless it was idle, also stores it and the IDX snapshot info. */
export async function runFundamentals(d: FundamentalsRunDeps): Promise<FundamentalsAttempt> {
  const at = Math.floor(d.now().getTime() / 1000);
  const today = wibDate(d.now());
  const s: State = { due: 0, stocks: 0, skipped: 0, calls: 0, quiet: false, error: '' };
  let ended: FundamentalsEnd;
  try {
    ended = await run(d, s, today);
  } catch (e) {
    ended = e instanceof ArtharaError && e.stop ? 'stopped' : 'failed';
    s.error = messageOf(e);
  }
  const calls = s.calls;
  const left = Math.max(0, s.due - s.stocks - s.skipped);
  const still = `${left} stocks still to read`;
  const message =
    ended === 'done' ? `${calls} calls, ${s.stocks} stocks${left > 0 ? `, ${still}` : ''}`
    : ended === 'idle' ? 'nothing to read'
    : ended === 'reserve' ? `stopped at the reserve, ${still}`
    : ended === 'cap' ? `stopped at ${FUNDAMENTALS_MAX_CALLS} calls, ${still}`
    : s.error;
  const attempt: FundamentalsAttempt = { at, stocks: s.stocks, left, calls, ended, message };
  // A run idle or not wanted from the start sent nothing and changed nothing: the snapshot info stays as it was.
  if (ended !== 'idle' && !s.quiet) {
    try {
      setSnapshotInfo(d.db, { date: today, count: listSnapshot(d.db, 'IDX').length, error: ended === 'failed' || ended === 'stopped' ? message : null });
    } catch (e) {
      d.log.warn('Could not store the fundamentals snapshot info', e);
    }
  }
  // An idle run is not stamped either: Settings keeps showing the last run that did something.
  if (ended !== 'idle') {
    try {
      setStamp(d.ax, FUNDAMENTALS_ATTEMPT_STAMP, attempt);
    } catch (e) {
      d.log.warn('Could not store the fundamentals run outcome', e);
    }
  }
  if (ended === 'stopped' || ended === 'failed') d.log.warn(`Fundamentals run: ${message}`);
  else d.log.info(`Fundamentals run: ${message}`);
  return attempt;
}

/** The newest run's attempt, null before the first. */
export function lastFundamentalsAttempt(ax: Db): FundamentalsAttempt | null {
  return getStamp<FundamentalsAttempt>(ax, FUNDAMENTALS_ATTEMPT_STAMP);
}

/**
 * What Settings shows of fundamentals. Makes no request. `stored` counts the stocks of the current universe that hold a read date;
 * `dueCalls` prices the stocks due on `now`, as the next run picks them; `toReset` every read due from `now` until the WIB date of
 * `resetsAt` (the account's Financials reset), null when that is not known.
 */
export function fundamentalsView(d: { db: Db; ax: Db; batch: number; now: Date; resetsAt: string | null }): FundamentalsView {
  const universe = artharaUniverse(d.db, readArtharaSettings(d.db).liquidMin).codes;
  // A malformed stamp reads as empty here (every stock due, nothing stored): the view only shows, and the run refuses to start on it.
  const raw = getStamp<unknown>(d.ax, FUNDAMENTALS_READ_STAMP);
  const read = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? numericEntries(raw) : {};
  const today = wibDate(d.now);
  const due = dueCodes({ codes: universe, read, today, days: FUNDAMENTALS_DAYS });
  const resetMs = d.resetsAt === null ? Number.NaN : Date.parse(d.resetsAt);
  const toReset = Number.isFinite(resetMs)
    ? fundamentalsCalls(readsToReset({ codes: universe, read, today, reset: wibDate(new Date(resetMs)), days: FUNDAMENTALS_DAYS }), d.batch)
    : null;
  return {
    source: readFundamentalsSource(d.db),
    perRefresh: fundamentalsCalls(universe.length, d.batch),
    dueCalls: fundamentalsCalls(due.length, d.batch),
    monthly: fundamentalsMonthly(universe.length, d.batch),
    toReset,
    stored: universe.filter((code) => (read[code] ?? 0) > 0).length,
    lastAttempt: lastFundamentalsAttempt(d.ax),
  };
}

/**
 * `ensureClassification` on the run's client. It never throws and logs its own failures. Returned: the requests it sent, and the
 * error of one of them that stops every later call (a bad key, a used-up quota, a cooldown, the network down), so the run ends
 * rather than sending more. A 403 is not one: a plan may refuse the classification alone, and the fundamentals then still run.
 */
async function readClassification(d: FundamentalsRunDeps): Promise<{ sent: number; stop: ArtharaError | null }> {
  const seen: { sent: number; stop: ArtharaError | null } = { sent: 0, stop: null };
  const watch = async <T>(ask: () => Promise<T>): Promise<T> => {
    seen.sent++;
    try {
      return await ask();
    } catch (e) {
      if (e instanceof ArtharaError && e.stop && e.status !== 403) seen.stop ??= e;
      throw e;
    }
  };
  // The run's client, its classification requests watched; every other member (the quota figures among them) is the client's own.
  const client: ArtharaClient = Object.assign(Object.create(d.client) as ArtharaClient, {
    tickers: (q: { cursor?: string }) => watch(() => d.client.tickers(q)),
    sectorNames: () => watch(() => d.client.sectorNames()),
  });
  try {
    await ensureClassification({ client, ax: d.ax }, d.now(), d.log);
  } catch (e) {
    d.log.warn('Could not read the IDX-IC classification with the fundamentals', e);
  }
  return seen;
}

type Asked = { page: ArtharaPage<FundamentalRow> } | { error: ArtharaError };

/** The run's steps in order; returns why it ended. An error it does not handle is the outcome `runFundamentals` records. */
async function run(d: FundamentalsRunDeps, s: State, today: number): Promise<FundamentalsEnd> {
  const { client, db, ax } = d;
  // 1. The due stocks, most traded first. None: no request at all.
  const read = readStamp(ax);
  const universe = artharaUniverse(db, readArtharaSettings(db).liquidMin).codes;
  const due = dueCodes({ codes: universe, read, today, days: FUNDAMENTALS_DAYS });
  s.due = due.length;
  if (due.length === 0) return 'idle';
  if (!d.wanted()) {
    s.quiet = true;
    s.error = FUNDAMENTALS_UNWANTED_MESSAGE;
    return 'stopped';
  }

  // 2. The account (free) and the batch. A batch limit that is not a positive number is not trusted: the app's own batch then.
  const account = await client.usage();
  const batch = Number.isFinite(account.batchMax) && account.batchMax >= 1 ? Math.min(ARTHARA_BATCH, Math.floor(account.batchMax)) : ARTHARA_BATCH;

  // The IDX-IC classification the screener's sectors come from, when it is missing or old, as the Arthara collector reads it and
  // within the same Market reserve: an install whose broker summary comes from elsewhere never runs that collector. It spends
  // Market requests: it is not this run's calls, cap or answer. Its failure is logged and the run goes on, unless the error stops
  // every later call. On an account with one total for every family (usage then gives Market and Financials as the same figure),
  // its requests come out of the Financials budget too, so they are taken from it.
  let classified = 0;
  if (d.wanted() && account.market.remaining > readArtharaSettings(db).reserve + CLASSIFICATION_MAX_CALLS) {
    const { sent, stop } = await readClassification(d);
    classified = sent;
    if (stop !== null) {
      s.error = stop.message;
      return 'stopped';
    }
  }
  const { market, financials } = account;
  const onePool = market === financials || (market.limit === financials.limit && market.remaining === financials.remaining);
  const shared = onePool ? classified : 0;

  // 3. The budget: usage's remaining less what this run's answers cost, and once a fundamentals request of this run answered, never
  // more than the Financials header says (an answer without the header leaves an older figure there, so it only ever lowers the
  // budget). The client is shared (a chart open makes Market calls on it meanwhile), so its call count proves nothing about this run.
  const used = (): number => s.calls;
  let answered = false;
  const left = (): number => {
    const own = account.financials.remaining - shared - used();
    return answered ? Math.min(client.financialsRemaining ?? Number.POSITIVE_INFINITY, own) : own;
  };
  /** Requests sent, also those refused without a charge: the cap counts every one. */
  let sent = 0;
  /** 4. Before every request: why not to send it, or null to send it. A budget that is not a number refuses. */
  const refusal = (): FundamentalsEnd | null => {
    if (!d.wanted()) {
      s.error = FUNDAMENTALS_UNWANTED_MESSAGE;
      return 'stopped';
    }
    if (Math.max(sent, used()) >= FUNDAMENTALS_MAX_CALLS) return 'cap';
    if (!(left() - 1 >= FUNDAMENTALS_RESERVE)) return 'reserve';
    return null;
  };

  let done = 0;
  const report = (handled = 0): void => {
    done += handled;
    d.onProgress?.({ calls: used(), done, total: due.length });
  };

  /**
   * One request. An error that is not Arthara's (a bug) is rethrown: the run ends `failed` at once. An answer the client could not
   * read (`format`) was still charged by Arthara: it counts as one request of this run.
   */
  const ask = async (codes: string[]): Promise<Asked> => {
    sent++;
    try {
      const page = await client.fundamentals({ codes, fields: FUNDAMENTALS_FIELDS });
      // An answer is charged at least one request, as the client counts it.
      s.calls += Number.isFinite(page.meta.cost) && page.meta.cost > 1 ? page.meta.cost : 1;
      answered = true;
      return { page };
    } catch (e) {
      if (e instanceof ArtharaError) {
        if (e.code === 'format') s.calls += 1;
        return { error: e };
      }
      throw e;
    }
  };

  let fails = 0;
  /**
   * 5. An answer: its rows into the snapshot, then its codes stamped with today, before the next request. An answer without a row
   * for any of `codes` is not a read (its rows came in a shape the client drops): nothing is stored or stamped, and false is returned.
   */
  const store = (codes: string[], rows: readonly FundamentalRow[]): boolean => {
    if (!rows.some((r) => codes.includes(r.code))) return false;
    mergeSnapshot(db, toSnapshots({ codes, rows, names: tickerNames(db, codes), closes: newestCloses(db, codes) }));
    for (const code of codes) read[code] = today;
    setStamp(ax, FUNDAMENTALS_READ_STAMP, read);
    s.stocks += codes.length;
    fails = 0;
    return true;
  };
  /** An answer that held no figures: the run ends, since the next answers would be read the same way. */
  const empty = (): FundamentalsEnd => {
    s.error = FUNDAMENTALS_EMPTY_MESSAGE;
    return 'failed';
  };
  /** 6. A stock refused on its own: not asked again until its skip ends. */
  const skip = (code: string): void => {
    read[code] = -addDaysYmd(today, FUNDAMENTALS_SKIP_DAYS);
    setStamp(ax, FUNDAMENTALS_READ_STAMP, read);
    s.skipped++;
  };
  const refused = (e: ArtharaError): boolean => !e.stop && e.status === 400;
  /** 7. A failure that is not a refusal: how the run ends, or null to go on with the next request. */
  const onFailure = (e: ArtharaError): FundamentalsEnd | null => {
    if (e.stop) {
      s.error = e.message;
      return 'stopped';
    }
    if (e.code === 'data_not_ready') {
      s.error = FUNDAMENTALS_NOT_READY_MESSAGE;
      return 'failed';
    }
    // A charged answer the app cannot read: asking again would be charged and read the same way.
    if (e.code === 'format') {
      s.error = e.message;
      return 'failed';
    }
    fails++;
    d.log.warn(`Arthara fundamentals call failed (${fails} in a row)`, e);
    if (fails < FUNDAMENTALS_MAX_FAILS) return null;
    s.error = e.message;
    return 'failed';
  };

  /** Every stock refused, alone too: the request is what Arthara refuses (a field it no longer knows), so no stock is skipped. */
  const refusedOutright = (): FundamentalsEnd => {
    s.error = FUNDAMENTALS_REFUSED_MESSAGE;
    return 'failed';
  };

  report();
  for (let i = 0; i < due.length; i += batch) {
    const group = due.slice(i, i + batch);
    const end = refusal();
    if (end !== null) return end;
    const answer = await ask(group);
    if ('page' in answer) {
      if (!store(group, answer.page.rows)) return empty();
      report(group.length);
      continue;
    }
    if (!refused(answer.error)) {
      const failed = onFailure(answer.error);
      if (failed !== null) return failed;
      report(group.length);
      continue;
    }
    // A lone stock refused before anything of this run answered: the request itself may be what Arthara refuses.
    if (group.length === 1) {
      if (!answered) return refusedOutright();
      skip(group[0]);
      report(1);
      continue;
    }
    // A refused group: each of its stocks alone, each under the same checks. A stock refused alone is skipped only once another
    // request of this run answered (of this group or an earlier one): when none has, the refusals are not about the stocks.
    const refusedAlone: string[] = [];
    let groupAnswered = false;
    let tried = 0;
    const flushSkips = (): void => {
      if (groupAnswered || answered) for (const code of refusedAlone) skip(code);
    };
    for (const code of group) {
      const before = refusal();
      if (before !== null) {
        flushSkips();
        return before;
      }
      tried++;
      const one = await ask([code]);
      if ('page' in one) {
        if (!store([code], one.page.rows)) {
          flushSkips();
          return empty();
        }
        groupAnswered = true;
      } else if (refused(one.error)) refusedAlone.push(code);
      else {
        const failed = onFailure(one.error);
        if (failed !== null) {
          flushSkips();
          return failed;
        }
      }
      report(1);
    }
    if (refusedAlone.length === tried && !groupAnswered && !answered) return refusedOutright();
    flushSkips();
  }
  return 'done';
}
