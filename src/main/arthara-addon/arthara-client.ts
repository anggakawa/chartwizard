// An ArtharaClient over the data relay: broker summary, foreign flow and intraday history for the add-on, without the user's own key (spec §6.5).
// The relay passes through only GETs on /v1/prices/intraday, /v1/broker-summary, /v1/foreign-flow, /v1/foreign-flow/market,
// /v1/tickers and /v1/brokers, so this client never asks for anything else: no /v1/status, /v1/usage, /v1/sectors or fundamentals.
import { ARTHARA_BATCH, type ArtharaAccount, type ArtharaDataset, ARTHARA_INTRADAY_BATCH, ARTHARA_PAGE_LIMIT } from '../../shared/arthara';
import type { StoredTf } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import { addDaysYmd, fromYmd, weekdaysBetween, wibDate } from '../sync/dates';
import {
  ArtharaError, format, isObj, pageMeta, parseBrokerNames, parseBrokerSummary, parseForeignFlow, parseTickers, str, TICKERS_PAGE_LIMIT, ymd,
  type ArtharaClient, type ArtharaPage, type EodStatus,
} from '../arthara/client';
import { intradayRow } from './intraday';
import { RelayError, type RelayClient } from './relay-client';

export const ADDON_MAX_IN_FLIGHT = 4;
/** Broker and flow history fill: REST calls a user may make in one WIB day. */
export const ADDON_DAILY_CAP = 2000;
/** How far back the EOD status looks for the newest published session, in days. */
const EOD_LOOKBACK_DAYS = 7;

/** How many relay calls the WIB day `day` has seen; kept across restarts by whoever owns the store. */
export type AddonCounter = {
  load(): { day: string; calls: number } | null;
  save(v: { day: string; calls: number }): void;
};

const dayOf = (at: Date): string => fromYmd(wibDate(at));

/** An HTTP status after which no later call can succeed. */
const STOPPING_STATUS = new Set([401, 402, 403, 429]);

export type IntradayHistoryQuery = { codes: readonly string[]; interval: StoredTf; from?: number; to: number; cursor?: string };

export type ArtharaAddonClient = ArtharaClient & {
  unmetered: true;
  intradayHistory(q: IntradayHistoryQuery): Promise<ArtharaPage<{ code: string; bar: Bar }>>;
};

export function createArtharaAddonClient(d: {
  relay: RelayClient;
  maxInFlight?: number;
  dailyCap?: number;
  now: () => Date;
  counter?: AddonCounter;
}): ArtharaAddonClient {
  const maxInFlight = d.maxInFlight ?? ADDON_MAX_IN_FLIGHT;
  const cap = d.dailyCap ?? ADDON_DAILY_CAP;
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  /** Relay calls this client made: what a run's call count is taken from. */
  let calls = 0;
  let today = dayOf(d.now());
  let todayCalls = 0;
  try {
    const saved = d.counter?.load() ?? null;
    if (saved !== null && saved.day === today) todayCalls = saved.calls;
  } catch {
    // An unreadable counter starts the day at 0: the cap is a courtesy to the relay, which keeps its own limits.
  }

  /** A slot of the in-flight limit: a finished call hands its slot straight to the next one waiting. */
  async function acquire(): Promise<void> {
    if (inFlight < maxInFlight) {
      inFlight++;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  function release(): void {
    const next = waiting.shift();
    if (next !== undefined) next();
    else inFlight--;
  }

  /** Counts one call against the WIB day's cap; throws once the cap is spent. */
  function charge(): void {
    const day = dayOf(d.now());
    if (day !== today) {
      today = day;
      todayCalls = 0;
    }
    if (todayCalls >= cap) {
      throw new ArtharaError('daily_cap', `The add-on's daily cap of ${cap.toLocaleString('en-US')} calls is used up; it resumes tomorrow (WIB)`, { stop: true });
    }
    todayCalls++;
    calls++;
    try {
      d.counter?.save({ day: today, calls: todayCalls });
    } catch {
      // Not saving only means a restart forgets today's count.
    }
  }

  /** One GET through the relay: the `{ data, meta }` body of a 200, or the ArtharaError its refusal maps to. */
  async function call(path: string, query: Record<string, string>): Promise<{ data: unknown; meta: Record<string, unknown> }> {
    await acquire();
    try {
      charge();
      let res: { status: number; body: unknown };
      try {
        res = await d.relay.get(path, query);
      } catch (e) {
        const code = e instanceof RelayError ? e.code : 'network_error';
        const status = e instanceof RelayError && e.status > 0 ? e.status : null;
        throw new ArtharaError(code === 'network_error' ? 'network' : code, `The data relay could not be reached (${code})`, { status, stop: status === null || STOPPING_STATUS.has(status) });
      }
      const { status, body } = res;
      if (status !== 200) {
        const failure = isObj(body) && isObj(body.error) ? body.error : {};
        const code = str(failure.code) ?? `http_${status}`;
        throw new ArtharaError(code, str(failure.message) ?? `The data relay answered ${status}`, { status, stop: STOPPING_STATUS.has(status) });
      }
      if (!isObj(body) || !('data' in body) || !isObj(body.meta)) throw format(path);
      return { data: body.data, meta: body.meta };
    } finally {
      release();
    }
  }

  const refused = (what: string): ArtharaError => new ArtharaError('plan_upgrade_required', `${what} is not part of the add-on`, { stop: true });
  const askOf = (q: { codes: readonly string[]; from: number; to: number; cursor?: string }): Record<string, string> => {
    const params: Record<string, string> = { ticker: q.codes.join(','), from: fromYmd(q.from), to: fromYmd(q.to) };
    return params;
  };

  return {
    unmetered: true,

    /** No call: the add-on has no quota to plan against. */
    usage() {
      const account: ArtharaAccount = {
        plan: 'Arthara live data (add-on)', batchMax: ARTHARA_BATCH, historyYears: 3,
        market: { limit: Number.MAX_SAFE_INTEGER, remaining: Number.MAX_SAFE_INTEGER },
        financials: { limit: 0, remaining: 0 }, macro: { limit: 0, remaining: 0 },
        resetsAt: new Date(d.now().getTime() + 864e5).toISOString(),
      };
      return Promise.resolve(account);
    },

    async eodStatus(): Promise<EodStatus> {
      const day = wibDate(d.now());
      const { meta } = await call('/v1/foreign-flow/market', { from: fromYmd(addDaysYmd(day, -EOD_LOOKBACK_DAYS)), to: fromYmd(day) });
      const asOf = ymd(meta.as_of);
      const tradingDay = weekdaysBetween(addDaysYmd(day, -1), addDaysYmd(day, 1)).length === 1;
      const both: Record<ArtharaDataset, number | null> = { brokers: asOf, flow: asOf };
      return { today: day, tradingDay, session: tradingDay ? day : null, asOf: both };
    },

    async brokerNames() {
      const { data } = await call('/v1/brokers', {});
      return parseBrokerNames(data);
    },

    async tickers(q) {
      const params: Record<string, string> = { limit: String(TICKERS_PAGE_LIMIT) };
      if (q.cursor !== undefined) params.cursor = q.cursor;
      const { data, meta } = await call('/v1/tickers', params);
      return { rows: parseTickers(data), meta: pageMeta(meta) };
    },

    sectorNames: () => Promise.reject(refused('The Indonesian sector names')),

    async brokerSummary(q) {
      const params = { ...askOf(q), residency: 'split', limit: String(ARTHARA_PAGE_LIMIT) };
      if (q.cursor !== undefined) Object.assign(params, { cursor: q.cursor });
      const { data, meta } = await call('/v1/broker-summary', params);
      return { rows: parseBrokerSummary(data), meta: pageMeta(meta) };
    },

    async foreignFlow(q) {
      const params = { ...askOf(q), limit: String(ARTHARA_PAGE_LIMIT) };
      if (q.cursor !== undefined) Object.assign(params, { cursor: q.cursor });
      const { data, meta } = await call('/v1/foreign-flow', params);
      return { rows: parseForeignFlow(data), meta: pageMeta(meta) };
    },

    async intradayHistory(q) {
      if (q.codes.length === 0 || q.codes.length > ARTHARA_INTRADAY_BATCH) {
        throw new RangeError(`Intraday history takes 1 to ${ARTHARA_INTRADAY_BATCH} tickers per call`);
      }
      const params: Record<string, string> = { ticker: q.codes.join(','), interval: q.interval, to: fromYmd(q.to), limit: String(ARTHARA_PAGE_LIMIT) };
      if (q.from !== undefined) params.from = fromYmd(q.from);
      if (q.cursor !== undefined) params.cursor = q.cursor;
      const { data, meta } = await call('/v1/prices/intraday', params);
      if (!Array.isArray(data)) throw format('/v1/prices/intraday');
      const rows: { code: string; bar: Bar }[] = [];
      for (const raw of data) {
        const row = intradayRow(raw);
        if (row !== null) rows.push(row);
      }
      return { rows, meta: pageMeta(meta) };
    },

    fundamentals: () => Promise.reject(refused('Fundamentals')),

    get calls() {
      return calls;
    },
    financialsRemaining: null,
    marketRemaining: null,
  };
}
