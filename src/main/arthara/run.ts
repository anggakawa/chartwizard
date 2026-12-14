// The Arthara run (spec §4.5): the sweeps of foreign flow and then of broker summary for the stocks that are due, then broker history
// for the liquid stocks, within the Market budget the owner keeps in reserve and the cap of a run.
import { addDaysYmd, weekdaysBetween, wibDate } from '../sync/dates';
import {
  allCoverage, brokerRowsPerSession, getCoverage, getStamp, setAtFloor, setSkip, setStamp, type Coverage,
} from '../db/arthara';
import type { Db } from '../db/open';
import type { Log } from '../log';
import {
  ARTHARA_ATTEMPT_STAMP, ARTHARA_BATCH, ARTHARA_MAX_CALLS_PER_RUN, ARTHARA_MAX_FAILS, ARTHARA_SKIP_DAYS, BROKERS_FIRST_SESSIONS,
  FLOW_FIRST_FROM, isSweepMode, type ArtharaAttempt, type ArtharaDataset, type ArtharaEnd, type ArtharaMode, type ArtharaProgress,
} from '../../shared/arthara';
import { ArtharaError, type ArtharaClient, type BrokerRow, type FlowExactRow } from './client';
import {
  brokerSource, CLASSIFICATION_MAX_CALLS, collectBackward, collectForward, ensureBrokerNames, ensureClassification, flowSource,
  type CollectDeps, type Source,
} from './collect';
import { refreshIfMoved } from './metrics';
import { dueGroups, historyTarget, historyWindow, seenAsOf, sweepNeed, weekdaysLeft, type DueGroup } from './plan';
import { readArtharaSettings } from './settings';
import { artharaUniverse, sessionsThrough } from './universe';

/** Sessions the run reads: enough for the 750-session history target. */
const SESSIONS_READ = 760;

export type ArtharaRunDeps = {
  client: ArtharaClient; ax: Db;
  /** The market database, read only here. */
  db: Db;
  now: () => Date; log: Log; onProgress?: (p: ArtharaProgress) => void;
  /**
   * Asked before every call of a dataset: false (the key was removed or replaced, or that dataset's mode left the sweeps) ends that
   * dataset's part of the run; once no dataset the run sweeps is wanted, the run ends `stopped`.
   */
  wanted: (dataset: ArtharaDataset) => boolean;
};

/** Why a run that is no longer wanted ended. */
export const UNWANTED_MESSAGE = 'stopped: the key or the collection mode changed';

/** What the run has learned so far, so an unexpected error still records it. `due`: the due stocks of both datasets. */
type State = { asOf: number | null; brokers: number; flow: number; due: number; historyLeft: () => number; error: string };

/** One dataset's sweep: what differs between foreign flow and broker summary. */
type Part<T extends { code: string; date: number }> = {
  dataset: ArtharaDataset;
  /** How the log names the dataset. */
  label: string;
  source: Source<T>;
  /** The dataset's own as-of: every group asks up to it. */
  asOf: number;
  groups: DueGroup[];
  /** Where the first fetch of a stock without coverage starts. */
  firstFrom: number;
  /** Runs before each of the part's calls. */
  beforeCall: () => Promise<void>;
  /** Called as a group starts; what it returns runs once the group is over, also when it was cut short or failed. */
  onGroup: (codes: readonly string[]) => () => void;
  /** `data_not_ready` was answered: the part is over for this run. */
  notReady: boolean;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isRefusal = (e: unknown): boolean => e instanceof ArtharaError && e.code === 'invalid_params';

/** One run (spec §4.5). Never throws. Stores and returns its attempt. */
export async function runArthara(d: ArtharaRunDeps): Promise<ArtharaAttempt> {
  const at = Math.floor(d.now().getTime() / 1000);
  const start = d.client.calls;
  const s: State = { asOf: null, brokers: 0, flow: 0, due: 0, historyLeft: () => 0, error: '' };
  let ended: ArtharaEnd;
  try {
    ended = await run(d, s, start);
  } catch (e) {
    ended = e instanceof ArtharaError && e.stop ? 'stopped' : 'failed';
    s.error = messageOf(e);
  }
  const calls = d.client.calls - start;
  let historyLeft = 0;
  try {
    historyLeft = s.historyLeft();
  } catch (e) {
    d.log.warn('Could not count the stocks still short of broker history', e);
  }
  const behind = s.due - s.brokers - s.flow;
  const message =
    ended === 'done' ? `brokers ${s.brokers} stocks, flow ${s.flow} stocks, ${calls} calls`
    : ended === 'idle' ? 'nothing to collect'
    : ended === 'reserve' ? `stopped at the reserve, ${behind} stocks still behind`
    : ended === 'cap' ? `stopped at ${ARTHARA_MAX_CALLS_PER_RUN} calls, ${behind} stocks still behind`
    : s.error;
  const attempt: ArtharaAttempt = { at, asOf: s.asOf, calls, brokers: s.brokers, flow: s.flow, historyLeft, ended, message };
  try {
    setStamp(d.ax, ARTHARA_ATTEMPT_STAMP, attempt);
  } catch (e) {
    d.log.warn('Could not store the Arthara run outcome', e);
  }
  if (ended === 'stopped' || ended === 'failed') d.log.warn(`Arthara run: ${message}`);
  else d.log.info(`Arthara run: ${message}`);
  return attempt;
}

/** The newest run's attempt, null before the first. */
export function lastArtharaAttempt(ax: Db): ArtharaAttempt | null {
  return getStamp<ArtharaAttempt>(ax, ARTHARA_ATTEMPT_STAMP);
}

/** The run's steps in order; returns why it ended. An error it does not handle is the outcome `runArthara` records. */
async function run(d: ArtharaRunDeps, s: State, start: number): Promise<ArtharaEnd> {
  const { client, ax, db } = d;
  const account = await client.usage();
  const eod = await client.eodStatus();
  const settings = readArtharaSettings(db);
  // The IDX-IC classification is refreshed whatever the dataset modes are, within the budget kept in reserve.
  if (account.market.remaining > settings.reserve + CLASSIFICATION_MAX_CALLS) await ensureClassification({ client, ax }, d.now(), d.log);
  const modes: Record<ArtharaDataset, ArtharaMode> = { brokers: settings.brokersMode, flow: settings.flowMode };
  s.asOf = seenAsOf(eod.asOf, modes);
  const sweeps = (dataset: ArtharaDataset): boolean => isSweepMode(modes[dataset]) && eod.asOf[dataset] !== null;
  if (!sweeps('flow') && !sweeps('brokers')) return 'idle';

  const universe = artharaUniverse(db, settings.liquidMin);
  const today = wibDate(d.now());
  const batch = Math.min(ARTHARA_BATCH, account.batchMax);
  /**
   * A dataset the run sweeps (a sweep mode and an as-of): its as-of, its sessions and coverage, and its due groups. The market can
   * hold a session Arthara has not published yet, or not hold the as-of yet: the sessions run up to the dataset's as-of, ending at it.
   */
  const plan = (dataset: ArtharaDataset) => {
    const asOf = eod.asOf[dataset];
    if (!sweeps(dataset) || asOf === null) return null;
    const sessions = sessionsThrough(db, SESSIONS_READ, asOf);
    if (sessions.length === 0) return null;
    const coverage = allCoverage(ax, dataset);
    const groups = dueGroups({
      mode: modes[dataset], codes: universe.codes, liquid: universe.liquid, coverage, sessions, asOf, today, batch,
    });
    return { asOf, sessions, coverage, groups };
  };
  const flowPlan = plan('flow');
  const brokersPlan = plan('brokers');
  if (flowPlan === null && brokersPlan === null) return 'idle';

  // History belongs to broker summary: without a broker sweep no stock is asked for it.
  const brokerSessions = brokersPlan?.sessions ?? [];
  const target = historyTarget(brokerSessions, settings.history) ?? 0;
  const brokersFirstFrom = brokerSessions[Math.max(0, brokerSessions.length - BROKERS_FIRST_SESSIONS)] ?? 0;
  const liquid = brokersPlan === null ? [] : universe.codes.filter((code) => universe.liquid.has(code));

  const skipped = (cov: Coverage | null | undefined): boolean => cov?.skipUntil != null && cov.skipUntil > today;
  /** History can be asked for: coverage with a `first` later than the target, not at the floor. */
  const canAskHistory = (cov: Coverage | null | undefined): boolean =>
    !!cov && !skipped(cov) && cov.first !== null && !cov.atFloor && cov.first > target;
  /** Short of history, counting a stock without coverage by where its first fetch will start. */
  const shortOfHistory = (cov: Coverage | null | undefined): boolean =>
    !skipped(cov) && (cov?.first == null ? brokersFirstFrom > target : canAskHistory(cov));
  s.historyLeft = () => {
    const now = allCoverage(ax, 'brokers');
    return liquid.filter((code) => shortOfHistory(now.get(code))).length;
  };

  s.due = [flowPlan, brokersPlan].reduce((n, p) => n + (p?.groups.reduce((m, g) => m + g.codes.length, 0) ?? 0), 0);
  const brokerCoverage = brokersPlan?.coverage ?? new Map<string, Coverage>();
  const total = s.due + liquid.filter((code) => shortOfHistory(brokerCoverage.get(code))).length;
  if (total === 0) return 'idle';

  // The budget: the quota header once a charged call of this run has refreshed it, else what usage said less what this run spent.
  // A header from before the run is stale (usage and the EOD status are free and carry none), so it is never trusted.
  const used = (): number => client.calls - start;
  const left = (): number =>
    used() > 0 && client.marketRemaining !== null ? client.marketRemaining : account.market.remaining - used();
  const underCap = (): boolean => used() < ARTHARA_MAX_CALLS_PER_RUN;
  /** The datasets this run sweeps. */
  const sweeping: ArtharaDataset[] = [];
  if (flowPlan !== null) sweeping.push('flow');
  if (brokersPlan !== null) sweeping.push('brokers');
  const unwanted = new Set<ArtharaDataset>();
  /** Whether the owner still wants the dataset; once not, it stays not. */
  const stillWanted = (dataset: ArtharaDataset): boolean => {
    if (!unwanted.has(dataset) && !d.wanted(dataset)) unwanted.add(dataset);
    return !unwanted.has(dataset);
  };
  const maySweep = (dataset: ArtharaDataset): boolean => stillWanted(dataset) && underCap() && left() > settings.reserve;
  // While the as-of is before today, a weekday's own sweep is still to come tonight: today counts as one more weekday.
  const oldestAsOf = Math.min(...[flowPlan, brokersPlan].flatMap((p) => (p === null ? [] : [p.asOf])));
  const tonight = oldestAsOf < today && weekdaysBetween(addDaysYmd(today, -1), addDaysYmd(today, 1)).length === 1 ? 1 : 0;
  const weekdays = weekdaysLeft(today, account.resetsAt) + tonight;
  const need = (Object.keys(modes) as ArtharaDataset[])
    .reduce((n, dataset) => n + sweepNeed(modes[dataset], universe.codes.length, universe.liquid.size, weekdays), 0);
  const mayHistory = (): boolean => stillWanted('brokers') && underCap() && left() > settings.reserve + need;
  /**
   * How a dataset's part ends when `maySweep` or `mayHistory` said no: `budget` when the budget was the reason; null (the part is over,
   * the run goes on) when the dataset is no longer wanted but another the run sweeps still is; `stopped` once none is. Every swept
   * dataset is asked, also one whose part is already over, so a key removed late ends the run `stopped` whichever part it was in.
   */
  const refusedEnd = (dataset: ArtharaDataset, budget: ArtharaEnd): ArtharaEnd | null => {
    if (!unwanted.has(dataset)) return budget;
    if (!sweeping.every((x) => !stillWanted(x))) return null;
    s.error = UNWANTED_MESSAGE;
    return 'stopped';
  };
  const budgetEnd = (dataset: ArtharaDataset): ArtharaEnd | null => refusedEnd(dataset, underCap() ? 'reserve' : 'cap');

  const cd: CollectDeps = { client, ax };
  let done = 0;
  const report = (finished = 0): void => {
    done += finished;
    d.onProgress?.({ calls: used(), done, total });
  };
  let named = false;
  /** The broker names are read once, just before the run's first broker-summary call. */
  const nameBrokers = async (): Promise<void> => {
    if (named) return;
    named = true;
    await ensureBrokerNames(cd, d.now(), d.log);
  };
  let fails = 0;
  /**
   * A failed call other than a refusal: how the run ends, or null to go on. An error that is not Arthara's (a database error while
   * storing a page) is not a failed call: it is rethrown, and the run ends `failed` at once. `data_not_ready` ends the part.
   */
  const onFailure = <T extends { code: string; date: number }>(e: unknown, p: Part<T>): ArtharaEnd | null => {
    if (!(e instanceof ArtharaError)) throw e;
    if (e.stop) {
      s.error = e.message;
      return 'stopped';
    }
    if (e.code === 'data_not_ready') {
      p.notReady = true;
      d.log.info(`Arthara ${p.label} is not ready: ${e.message}`);
      return null;
    }
    fails++;
    d.log.warn(`Arthara ${p.label} call failed (${fails} in a row)`, e);
    if (fails < ARTHARA_MAX_FAILS) return null;
    s.error = messageOf(e);
    return 'failed';
  };
  /** The part is over for this run: not ready, or its dataset no longer wanted. */
  const over = <T extends { code: string; date: number }>(p: Part<T>): boolean => p.notReady || unwanted.has(p.dataset);

  /** A dataset's sweep of its due groups: how the run ends, or null to go on with the next step. Flow and brokers both run through it. */
  const sweepPart = async <T extends { code: string; date: number }>(p: Part<T>): Promise<ArtharaEnd | null> => {
    /**
     * One due group up to the as-of. A group refused on its first page is asked again one stock at a time; a single stock refused
     * there is skipped only when it has never been accepted. A refusal of a later page (a cursor problem) is a failed call.
     */
    const sweep = async (codes: readonly string[], through: number | null): Promise<ArtharaEnd | null> => {
      if (!maySweep(p.dataset)) return budgetEnd(p.dataset);
      await p.beforeCall();
      let pages = 0;
      /** `maySweep`, counting the pages it lets through. */
      const mayPage = (): boolean => {
        if (!maySweep(p.dataset)) return false;
        pages++;
        return true;
      };
      const groupOver = p.onGroup(codes);
      let collected;
      try {
        try {
          collected = await collectForward(p.source, codes, through === null ? p.firstFrom : addDaysYmd(through, 1), p.asOf, mayPage);
        } finally {
          groupOver();
        }
      } catch (e) {
        const firstPage = pages <= 1;
        if (isRefusal(e) && firstPage && codes.length > 1) {
          for (const code of codes) {
            const end = await sweep([code], through);
            if (end !== null || over(p)) return end;
          }
          return null;
        }
        if (isRefusal(e) && firstPage && getCoverage(ax, p.dataset, codes[0])?.first == null) {
          setSkip(ax, p.dataset, codes[0], addDaysYmd(today, ARTHARA_SKIP_DAYS));
          report(1);
          return null;
        }
        const end = onFailure(e, p);
        if (end === null && !p.notReady) report(codes.length);
        return end;
      }
      if (collected === 'cut') return budgetEnd(p.dataset);
      fails = 0;
      s[p.dataset] += codes.length;
      report(codes.length);
      return null;
    };

    for (const g of p.groups) {
      const end = await sweep(g.codes, g.through);
      if (end !== null || over(p)) return end;
    }
    return null;
  };

  const flowPart: Part<FlowExactRow> | null = flowPlan && {
    dataset: 'flow', label: 'foreign flow', source: flowSource(cd), asOf: flowPlan.asOf, groups: flowPlan.groups,
    firstFrom: FLOW_FIRST_FROM, beforeCall: async () => {}, onGroup: () => () => {}, notReady: false,
  };
  const brokersPart: Part<BrokerRow> | null = brokersPlan && {
    dataset: 'brokers', label: 'broker summary', source: brokerSource(cd), asOf: brokersPlan.asOf, groups: brokersPlan.groups,
    firstFrom: brokersFirstFrom, beforeCall: nameBrokers, notReady: false,
    // Once a group is over, the broker metrics of each of its stocks whose coverage moved are computed again: the pages it stored
    // moved `through`, also when it was cut short or failed part-way.
    onGroup: (codes) => {
      const before = codes.map((code) => [code, getCoverage(ax, 'brokers', code)] as const);
      return () => {
        ax.transaction(() => {
          for (const [code, was] of before) refreshIfMoved(ax, code, was, brokersPlan.sessions);
        }).immediate();
      };
    },
  };

  report();
  if (flowPart !== null) {
    const end = await sweepPart(flowPart);
    if (end !== null) return end;
  }
  if (brokersPart === null) return 'done';
  const end = await sweepPart(brokersPart);
  if (end !== null) return end;
  if (brokersPart.notReady) return 'done';

  // History: one request a stock in turn, in value order, until each reaches the target or the budget says no.
  const rowsPerSessionCache = new Map<string, number>();
  const rowsPerSessionOf = (code: string): number => {
    let v = rowsPerSessionCache.get(code);
    if (v === undefined) {
      v = brokerRowsPerSession(ax, code) ?? 0;
      rowsPerSessionCache.set(code, v);
    }
    return v;
  };
  let pending = liquid.filter((code) => canAskHistory(getCoverage(ax, 'brokers', code)));
  while (pending.length > 0) {
    const again: string[] = [];
    for (const code of pending) {
      if (!mayHistory()) return refusedEnd('brokers', 'done') ?? 'done';
      const cov = getCoverage(ax, 'brokers', code) as Coverage;
      const window = historyWindow(brokerSessions, cov.first as number, target, rowsPerSessionOf(code));
      if (window === null) {
        report(1);
        continue;
      }
      await nameBrokers();
      let collected;
      try {
        collected = await collectBackward(brokersPart.source, code, window.from, window.to, mayHistory);
      } catch (e) {
        // A history request Arthara refuses reaches before the plan's first readable date: the depth is reached.
        if (isRefusal(e)) setAtFloor(ax, 'brokers', code);
        else {
          const end = onFailure(e, brokersPart);
          if (end !== null) return end;
          if (brokersPart.notReady) return 'done';
        }
        report(1);
        continue;
      }
      if (collected === 'cut') return refusedEnd('brokers', 'done') ?? 'done';
      fails = 0;
      if (canAskHistory(getCoverage(ax, 'brokers', code))) again.push(code);
      else report(1);
    }
    pending = again;
  }
  return 'done';
}
