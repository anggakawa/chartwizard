// One stock's broker summary or exact foreign flow, brought up to date when its panel or chart needs it (spec §4.6, §4.9).
import { addDaysYmd, wibDate } from '../sync/dates';
import { getCoverage, setAtFloor, setSkip, type Coverage } from '../db/arthara';
import type { Db } from '../db/open';
import type { Log } from '../log';
import {
  ARTHARA_SKIP_DAYS, BROKERS_OPEN_SESSIONS, FLOW_FIRST_FROM, type ArtharaDataset, type ArtharaMode, type ArtharaSettings,
} from '../../shared/arthara';
import { INDEX_CODE } from '../../shared/data-types';
import { marketOf } from '../../shared/markets';
import { ArtharaError, type ArtharaClient, type EodStatus } from './client';
import { brokerSource, collectBackward, collectForward, ensureBrokerNames, flowSource, type CollectDeps, type Source } from './collect';
import { refreshIfMoved } from './metrics';
import { readArtharaSettings } from './settings';
import { sessionsThrough } from './universe';

/** How long an asked as-of is reused. */
export const AS_OF_TTL_MS = 600_000;
/** How long a checked stock is left alone. */
export const ENSURE_TTL_MS = 3_600_000;
/** How soon a stock is tried again after a network or stop failure, which a reconnect or a fixed key can clear. */
export const ENSURE_RETRY_MS = 120_000;

/** `off`: no key, no agreement, mode `off`, or not an IDX stock. `notice`: what went wrong, for the panel to show. */
export type EnsureResult = { state: 'off' | 'fresh' | 'updated' } | { state: 'notice'; text: string };

export type ArtharaOnDemand = {
  /**
   * Brings one IDX stock's broker rows up to date with the as-of, and covers the newest 60 sessions the panel can show. It may spend
   * the reserve. Never throws.
   */
  ensureBrokers(code: string): Promise<EnsureResult>;
  /**
   * Brings one IDX stock's exact foreign flow up to the flow as-of: the plan's whole depth on its first fetch (1 call), the missing
   * sessions later. It may spend the reserve. Never throws.
   */
  ensureFlow(code: string): Promise<EnsureResult>;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isRefusal = (e: unknown): boolean => e instanceof ArtharaError && e.code === 'invalid_params';

/** Arthara refused a stock it never accepted: it does not know the code. Carries the refusal's message. */
class Unknown extends Error {
  constructor(cause: unknown) {
    super(messageOf(cause));
  }
}
const noData = (code: string): EnsureResult => ({ state: 'notice', text: `Arthara has no data for ${code}` });

/** What one dataset brings to the shared check. */
type Part = {
  dataset: ArtharaDataset;
  /** How the log names the dataset. */
  label: string;
  mode(settings: ArtharaSettings): ArtharaMode;
  /** Brings `code` up to `asOf`; true when it stored a page. Throws `Unknown` for a stock Arthara never accepted. */
  fetch(client: ArtharaClient, code: string, asOf: number): Promise<boolean>;
};

/**
 * Asks one stock's rows forward from `from` to `to`. `before`: the stock's coverage before the ask. Only a stock Arthara never
 * accepted is unknown to it; a refusal of one it did is a failure like another.
 */
async function forward<T extends { code: string; date: number }>(
  source: Source<T>, code: string, before: Coverage | null, from: number, to: number,
): Promise<void> {
  try {
    await collectForward(source, [code], from, to, () => true);
  } catch (e) {
    if (isRefusal(e) && before?.first == null) throw new Unknown(e);
    throw e;
  }
}

/**
 * `client()` is null without a ready key. One instance for the app, so its timers and in-flight map outlast one panel or chart.
 * `onUpdated` hears of each attempt that answered `updated`, once however many callers share it; it must not throw.
 */
export function createArtharaOnDemand(d: {
  db: Db; ax: Db; client: () => ArtharaClient | null; now: () => Date; log: Log; onUpdated?: (dataset: ArtharaDataset) => void;
}): ArtharaOnDemand {
  // Keyed by dataset and code: a broker check and a flow check of one stock never share an attempt, a due time or a notice.
  /** When each stock checked in this app session may be checked again (epoch ms). */
  const dueAt = new Map<string, number>();
  /** The last attempt's failure notice per stock, repeated until it is due so the panel still says why it may be behind. */
  const notices = new Map<string, EnsureResult>();
  const running = new Map<string, Promise<EnsureResult>>();
  /** The EOD status asked last, shared by every stock and both datasets until it is old. */
  let asked: { at: number; eod: Promise<EodStatus> } | null = null;

  function askEod(client: ArtharaClient, now: number): Promise<EodStatus> {
    if (asked !== null && now - asked.at < AS_OF_TTL_MS) return asked.eod;
    const eod = client.eodStatus();
    const entry = { at: now, eod };
    asked = entry;
    // A failed ask is not kept: the next stock asks again.
    eod.catch(() => {
      if (asked === entry) asked = null;
    });
    return eod;
  }

  const brokers: Part = {
    dataset: 'brokers',
    label: 'broker summary',
    mode: (s) => s.brokersMode,
    async fetch(client, code, asOf) {
      // The market can hold a session Arthara has not published yet, or not hold the as-of yet: count back from the as-of.
      const sessions = sessionsThrough(d.db, BROKERS_OPEN_SESSIONS, asOf);
      if (sessions.length === 0) return false;
      const target = sessions[Math.max(0, sessions.length - BROKERS_OPEN_SESSIONS)];
      const cd: CollectDeps = { client, ax: d.ax };
      let named = false;
      /** The broker names are read once, just before the first broker-summary call, so the panel has them in `open` mode too. */
      const beforeCall = async (): Promise<void> => {
        if (named) return;
        named = true;
        await ensureBrokerNames(cd, d.now(), d.log);
      };

      let fetched = false;
      const before = getCoverage(d.ax, 'brokers', code);
      const through = before?.through ?? null;
      try {
        if (through === null || through < asOf) {
          await beforeCall();
          await forward(brokerSource(cd), code, before, through === null ? target : addDaysYmd(through, 1), asOf);
          fetched = true;
        }
        const after = getCoverage(d.ax, 'brokers', code);
        if (after?.first != null && after.first > target && !after.atFloor) {
          await beforeCall();
          try {
            await collectBackward(brokerSource(cd), code, target, addDaysYmd(after.first, -1), () => true);
            fetched = true;
          } catch (e) {
            if (!isRefusal(e)) throw e;
            // The sessions asked for lie before the plan's first readable date: the depth is reached.
            setAtFloor(d.ax, 'brokers', code);
          }
        }
      } finally {
        // Also after a fetch that failed part-way: the pages it stored moved `through`.
        refreshIfMoved(d.ax, code, before, sessions);
      }
      return fetched;
    },
  };

  const flow: Part = {
    dataset: 'flow',
    label: 'foreign flow',
    mode: (s) => s.flowMode,
    async fetch(client, code, asOf) {
      const before = getCoverage(d.ax, 'flow', code);
      const through = before?.through ?? null;
      if (through !== null && through >= asOf) return false;
      // A first fetch asks from the first session Arthara holds; Arthara cuts it to the plan's depth.
      await forward(flowSource({ client, ax: d.ax }), code, before, through === null ? FLOW_FIRST_FROM : addDaysYmd(through, 1), asOf);
      return true;
    },
  };

  async function refresh(part: Part, client: ArtharaClient, code: string, key: string, startedAt: number): Promise<EnsureResult> {
    try {
      const asOf = (await askEod(client, startedAt)).asOf[part.dataset];
      if (asOf === null) {
        dueAt.set(key, startedAt + AS_OF_TTL_MS);
        return { state: 'fresh' };
      }
      const fetched = await part.fetch(client, code, asOf);
      notices.delete(key);
      if (!fetched) return { state: 'fresh' };
      d.onUpdated?.(part.dataset);
      return { state: 'updated' };
    } catch (e) {
      let notice: EnsureResult;
      if (e instanceof Unknown) {
        try {
          setSkip(d.ax, part.dataset, code, addDaysYmd(wibDate(d.now()), ARTHARA_SKIP_DAYS));
        } catch (writeError) {
          d.log.warn(`${code}: could not record that Arthara refused it: ${messageOf(writeError)}`);
        }
        notice = noData(code);
      } else {
        // Only an answer from Arthara that is not a stop is left for the hour: anything else may clear in minutes.
        if (!(e instanceof ArtharaError) || e.stop) dueAt.set(key, startedAt + ENSURE_RETRY_MS);
        notice = { state: 'notice', text: `Could not refresh ${code}: ${messageOf(e)}` };
      }
      d.log.warn(`Arthara ${part.label} for ${code}: ${messageOf(e)}`);
      notices.set(key, notice);
      return notice;
    }
  }

  function ensure(part: Part, code: string): Promise<EnsureResult> {
    try {
      if (marketOf(code) !== 'IDX' || code === INDEX_CODE) return Promise.resolve({ state: 'off' });
      const client = d.client();
      if (client === null || part.mode(readArtharaSettings(d.db)) === 'off') return Promise.resolve({ state: 'off' });
      const key = `${part.dataset}:${code}`;
      // Before the due check: the running attempt has already recorded when the stock is next due.
      const pending = running.get(key);
      if (pending !== undefined) return pending;
      const cov = getCoverage(d.ax, part.dataset, code);
      const now = d.now().getTime();
      if (cov?.skipUntil != null && cov.skipUntil > wibDate(d.now())) return Promise.resolve(noData(code));
      const due = dueAt.get(key);
      if (due !== undefined && now < due) return Promise.resolve(notices.get(key) ?? { state: 'fresh' });
      dueAt.set(key, now + ENSURE_TTL_MS);
      const attempt = refresh(part, client, code, key, now).finally(() => running.delete(key));
      running.set(key, attempt);
      return attempt;
    } catch (e) {
      return Promise.resolve({ state: 'notice', text: `Could not refresh ${code}: ${messageOf(e)}` });
    }
  }

  return {
    ensureBrokers: (code) => ensure(brokers, code),
    ensureFlow: (code) => ensure(flow, code),
  };
}
