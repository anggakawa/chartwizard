import { fromYmd, toYmd } from '../sync/dates';
import { scrubSecrets } from '../log';
import type { FetchFn } from '../providers/types';
import { ARTHARA_PAGE_LIMIT, type ArtharaAccount, type ArtharaDataset, type ArtharaQuota } from '../../shared/arthara';
import type { ClassificationRow } from '../db/arthara';

/** Tickers asked for in one page of `/v1/tickers`: Arthara's most. */
export const TICKERS_PAGE_LIMIT = 1000;

export const ARTHARA_BASE = 'https://data.arthara.id';
export const ARTHARA_MAX_IN_FLIGHT = 2;
/** Between two call starts: under the plan's 60 a minute. */
export const ARTHARA_GAP_MS = 1100;
/** The longest Retry-After that is waited out, in seconds. */
export const ARTHARA_WAIT_MAX_S = 30;
/** How often one call waits a Retry-After out. */
export const ARTHARA_WAIT_TRIES = 2;
/** Before the one retry of a network error, a 500 or a 502. */
export const ARTHARA_RETRY_MS = 2000;
/**
 * `rate_limited` answers within `ARTHARA_BREAKER_MS` after which nothing is sent until `ARTHARA_BREAKER_MS` after the newest of
 * them: Arthara locks the account for 5 minutes after 10 in 60 seconds.
 */
export const ARTHARA_RATE_BREAKER = 5;
export const ARTHARA_BREAKER_MS = 60_000;

/** Codes whose Retry-After is waited out when it is short. */
const WAITABLE = new Set(['rate_limited', 'concurrency_limit', 'data_not_ready', 'service_unavailable']);
/** Codes that still stand after their waits stop the caller: going on would only bring more of them, and then a cooldown. */
const STOPPING_LIMITS = new Set(['rate_limited', 'concurrency_limit']);
/** 429 codes after which no later call can succeed. */
const STOPPING_429 = new Set(['cooldown', 'quota_exhausted', 'key_limit_reached']);
/** The code of an error answer that names none, by status. */
const STATUS_CODES: Record<number, string> = {
  400: 'invalid_params', 401: 'invalid_key', 403: 'forbidden', 429: 'rate_limited', 500: 'internal_error', 502: 'bad_gateway',
  503: 'service_unavailable',
};

/** `stop`: no later call can succeed (a bad key, any 403, a cooldown, a used-up budget, the network down). */
export class ArtharaError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly retryAfter: number | null;
  readonly stop: boolean;

  constructor(code: string, message: string, o: { status?: number | null; retryAfter?: number | null; stop?: boolean } = {}) {
    super(message);
    this.name = 'ArtharaError';
    this.code = code;
    this.status = o.status ?? null;
    this.retryAfter = o.retryAfter ?? null;
    this.stop = o.stop ?? false;
  }
}

export type ArtharaMeta = { asOf: number | null; cost: number; nextCursor: string | null; from: number | null; to: number | null };
export type ArtharaPage<T> = { rows: T[]; meta: ArtharaMeta };
/** `desk`: 0 local, 1 foreign. Values are whole rupiah, volumes shares. */
export type BrokerRow = { code: string; date: number; broker: string; desk: 0 | 1; buyVol: number; buyVal: number; sellVol: number; sellVal: number };
/** Whole rupiah the exchange's foreign investors bought and sold of one stock in one session; both 0 when it did not trade. */
export type FlowExactRow = { code: string; date: number; buyVal: number; sellVal: number };
export type BrokerName = { code: string; name: string; shortName: string | null; active: boolean };
/**
 * One figure of the fundamentals snapshot: `field` is Arthara's dotted name; `value` is null when Arthara has none. `currency`: the
 * ISO 4217 code of the company's reporting currency a money figure is in (`'IDR'`, `'USD'`), null for a figure that is not money.
 */
export type FundamentalRow = { code: string; field: string; value: number | null; currency: string | null };
export type EodStatus = { today: number; tradingDay: boolean; session: number | null; asOf: Record<ArtharaDataset, number | null> };

export type ArtharaClient = {
  /** Set on the add-on's client (through the relay): no quota of the user's, and a plan without `/v1/sectors`. */
  readonly unmetered?: true;
  usage(): Promise<ArtharaAccount>;
  eodStatus(): Promise<EodStatus>;
  brokerNames(): Promise<BrokerName[]>;
  /** One page of `/v1/tickers` (every status, 1,000 a page): each ticker's IDX-IC, English names only. */
  tickers(q: { cursor?: string }): Promise<ArtharaPage<ClassificationRow>>;
  /** `/v1/sectors`: each IDX-IC node's code to its Indonesian name; nodes without one are left out. */
  sectorNames(): Promise<Map<string, string>>;
  brokerSummary(q: { codes: readonly string[]; from: number; to: number; cursor?: string }): Promise<ArtharaPage<BrokerRow>>;
  foreignFlow(q: { codes: readonly string[]; from: number; to: number; cursor?: string }): Promise<ArtharaPage<FlowExactRow>>;
  /** `/v1/fundamentals/snapshot`: the named fields of a batch of tickers; not paged, so `meta.nextCursor` is null. */
  fundamentals(q: { codes: readonly string[]; fields: readonly string[] }): Promise<ArtharaPage<FundamentalRow>>;
  /** Requests charged so far: the sum of `meta.cost`. */
  readonly calls: number;
  /** The newest `X-Quota-Remaining` of an answer whose `X-Quota-Family` is `financials`; null before one. */
  readonly financialsRemaining: number | null;
  /** The newest `X-Quota-Remaining` of an answer whose `X-Quota-Family` is `market`; null before one. */
  readonly marketRemaining: number | null;
};

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
/** A string with something besides white space in it, trimmed; else null. */
const nonBlank = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
export const ymd = (v: unknown): number | null => {
  const d = typeof v === 'string' ? toYmd(v) : Number.NaN;
  return Number.isNaN(d) ? null : d;
};

export const format = (what: string): ArtharaError => new ArtharaError('format', `Arthara answered ${what} in an unexpected shape`);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function retryAfterOf(res: Response): number | null {
  const header = res.headers.get('Retry-After');
  const seconds = header === null || header.trim() === '' ? Number.NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function quotaOf(limit: unknown, remaining: unknown): ArtharaQuota | null {
  const l = num(limit), r = num(remaining);
  return l === null || r === null ? null : { limit: l, remaining: r };
}

export function pageMeta(meta: Obj): ArtharaMeta {
  return { asOf: ymd(meta.as_of), cost: num(meta.cost) ?? 0, nextCursor: str(meta.next_cursor), from: ymd(meta.from), to: ymd(meta.to) };
}

/** A broker-summary row as the app reads it, or null when a field it needs is missing or not a number. */
export function brokerRow(raw: unknown): BrokerRow | null {
  if (!isObj(raw)) return null;
  const code = str(raw.ticker), broker = str(raw.broker_code), date = ymd(raw.date);
  const buyVol = num(raw.buy_volume), buyVal = num(raw.buy_value), sellVol = num(raw.sell_volume), sellVal = num(raw.sell_value);
  if (code === null || broker === null || date === null) return null;
  if (buyVol === null || buyVal === null || sellVol === null || sellVal === null) return null;
  return {
    code, date, broker, desk: raw.residency === 'foreign' ? 1 : 0,
    buyVol: Math.round(buyVol), buyVal: Math.round(buyVal), sellVol: Math.round(sellVol), sellVal: Math.round(sellVal),
  };
}

/** A foreign-flow row as the app reads it, or null when a figure it needs is missing, negative or not a number. */
export function flowRow(raw: unknown): FlowExactRow | null {
  if (!isObj(raw)) return null;
  const code = str(raw.ticker), date = ymd(raw.date);
  const buyVal = num(raw.foreign_buy_value), sellVal = num(raw.foreign_sell_value);
  if (code === null || date === null || buyVal === null || sellVal === null || buyVal < 0 || sellVal < 0) return null;
  return { code, date, buyVal: Math.round(buyVal), sellVal: Math.round(sellVal) };
}

/** The `data` of `/v1/brokers`; throws the `format` error for any other shape. */
export function parseBrokerNames(data: unknown): BrokerName[] {
  if (!Array.isArray(data)) throw format('/v1/brokers');
  const names: BrokerName[] = [];
  for (const r of data) {
    if (!isObj(r)) continue;
    const code = str(r.broker_code), name = str(r.name);
    if (code === null || name === null) continue;
    names.push({ code, name, shortName: str(r.short_name), active: r.active !== false });
  }
  return names;
}

/** The `data` of `/v1/tickers`. */
export function parseTickers(data: unknown): ClassificationRow[] {
  if (!Array.isArray(data)) throw format('/v1/tickers');
  const rows: ClassificationRow[] = [];
  for (const r of data) {
    if (!isObj(r)) continue;
    const code = str(r.ticker);
    if (code === null) continue;
    rows.push({
      code, status: str(r.status),
      sectorCode: str(r.sector_code), sector: str(r.sector_name), sectorId: null,
      subsectorCode: str(r.subsector_code), subsector: str(r.subsector_name), subsectorId: null,
      industryCode: str(r.industry_code), industry: str(r.industry_name), industryId: null,
      subIndustryCode: str(r.sub_industry_code), subIndustry: str(r.sub_industry_name), subIndustryId: null,
    });
  }
  return rows;
}

/** The `data` of `/v1/broker-summary` asked with `residency=split`. */
export function parseBrokerSummary(data: unknown): BrokerRow[] {
  if (!Array.isArray(data)) throw format('/v1/broker-summary');
  // A row that is not split by desk would be stored as if it were local: refuse the whole answer.
  if (data.some((r) => !isObj(r) || (r.residency !== 'local' && r.residency !== 'foreign'))) throw format('/v1/broker-summary');
  const rows: BrokerRow[] = [];
  for (const r of data) {
    const parsed = brokerRow(r);
    if (parsed !== null) rows.push(parsed);
  }
  return rows;
}

/** The `data` of `/v1/foreign-flow`. */
export function parseForeignFlow(data: unknown): FlowExactRow[] {
  if (!Array.isArray(data)) throw format('/v1/foreign-flow');
  const rows: FlowExactRow[] = [];
  for (const r of data) {
    const parsed = flowRow(r);
    if (parsed !== null) rows.push(parsed);
  }
  return rows;
}

export function createArtharaClient(o: {
  key: string;
  userAgent: string;
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  baseUrl?: string;
}): ArtharaClient {
  const doFetch: FetchFn = o.fetch ?? ((url, init) => fetch(url, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = o.now ?? Date.now;
  const base = o.baseUrl ?? ARTHARA_BASE;
  const scrub = (text: string): string => scrubSecrets(text, [o.key]);

  let inFlight = 0;
  const waiting: (() => void)[] = [];
  let nextStart = Number.NEGATIVE_INFINITY;
  let calls = 0;
  let marketRemaining: number | null = null;
  let financialsRemaining: number | null = null;
  /** When the newest `ARTHARA_RATE_BREAKER` `rate_limited` answers arrived, oldest first. */
  const limited: number[] = [];

  /** Whether the breaker holds every call back now: `ARTHARA_RATE_BREAKER` answers within the window, the newest less than a window ago. */
  function breakerOpen(): boolean {
    if (limited.length < ARTHARA_RATE_BREAKER) return false;
    const newest = limited[limited.length - 1];
    return newest - limited[0] <= ARTHARA_BREAKER_MS && now() < newest + ARTHARA_BREAKER_MS;
  }

  /** A slot of the in-flight limit: a finished call hands its slot straight to the next waiter. */
  async function acquire(): Promise<void> {
    if (inFlight < ARTHARA_MAX_IN_FLIGHT) {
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

  /** One request, paced: it holds a slot and starts at least `ARTHARA_GAP_MS` after the one before it. */
  async function send(url: string): Promise<{ res: Response; text: string }> {
    await acquire();
    try {
      const startAt = Math.max(now(), nextStart);
      nextStart = startAt + ARTHARA_GAP_MS;
      if (startAt > now()) await sleep(startAt - now());
      const res = await doFetch(url, { headers: { Authorization: `Bearer ${o.key}`, 'User-Agent': o.userAgent, Accept: 'application/json' } });
      return { res, text: await res.text() };
    } finally {
      release();
    }
  }

  /**
   * One call: pacing, waiting out a short Retry-After, the one retry, and the mapping of an error answer to `ArtharaError`.
   * `metered`: the call is charged, so an answer without a numeric `meta.cost` counts as 1.
   */
  async function call(path: string, params: Record<string, string>, metered = false): Promise<{ data: unknown; meta: Obj }> {
    const query = new URLSearchParams(params).toString();
    const url = query === '' ? `${base}${path}` : `${base}${path}?${query}`;
    let waits = 0;
    let retried = false;
    for (;;) {
      if (breakerOpen()) {
        throw new ArtharaError('rate_limited', 'Arthara refused too many requests in a minute; waiting before asking again', { stop: true });
      }
      let sent: { res: Response; text: string };
      try {
        sent = await send(url);
      } catch (e) {
        if (!retried) {
          retried = true;
          await sleep(ARTHARA_RETRY_MS);
          continue;
        }
        throw new ArtharaError('network', scrub(`Arthara could not be reached: ${e instanceof Error ? e.message : String(e)}`), { stop: true });
      }
      const { res, text } = sent;
      const body = parseJson(text);

      if (res.ok) {
        if (!isObj(body) || !('data' in body) || !isObj(body.meta)) throw format(path);
        calls += num(body.meta.cost) ?? (metered ? 1 : 0);
        const remaining = Number(res.headers.get('X-Quota-Remaining'));
        if (res.headers.get('X-Quota-Remaining') !== null && Number.isFinite(remaining)) {
          const family = res.headers.get('X-Quota-Family');
          if (family === 'market') marketRemaining = remaining;
          if (family === 'financials') financialsRemaining = remaining;
        }
        const rlRem = res.headers.get('X-RateLimit-Remaining');
        const rlVal = rlRem !== null && rlRem.trim() !== '' ? Number(rlRem) : Number.NaN;
        if (Number.isFinite(rlVal) && rlVal <= 2) {
          // Ease pacing before hitting 429 so we stay clear of Arthara's 10-in-60s 5-minute cooldown.
          nextStart = Math.max(nextStart, now() + ARTHARA_GAP_MS * 2);
        }
        return { data: body.data, meta: body.meta };
      }

      const status = res.status;
      const failure = isObj(body) && isObj(body.error) ? body.error : {};
      const code = str(failure.code) ?? STATUS_CODES[status] ?? 'http';
      const retryAfter = retryAfterOf(res);
      if (code === 'rate_limited') {
        limited.push(now());
        if (limited.length > ARTHARA_RATE_BREAKER) limited.shift();
      }
      if ((status === 500 || status === 502) && !retried) {
        retried = true;
        await sleep(ARTHARA_RETRY_MS);
        continue;
      }
      if (WAITABLE.has(code) && retryAfter !== null && retryAfter <= ARTHARA_WAIT_MAX_S && waits < ARTHARA_WAIT_TRIES) {
        waits++;
        await sleep(retryAfter * 1000);
        continue;
      }
      const stop = status === 401 || status === 403 || (status === 429 && STOPPING_429.has(code)) || STOPPING_LIMITS.has(code);
      throw new ArtharaError(code, scrub(str(failure.message) ?? `Arthara answered ${status}`), { status, retryAfter, stop });
    }
  }

  return {
    async usage() {
      const { data } = await call('/v1/usage', {});
      if (!isObj(data) || !isObj(data.plan) || !isObj(data.limits) || !isObj(data.quota)) throw format('/v1/usage');
      const { plan, limits, quota } = data;
      const total = quotaOf(quota.limit, quota.remaining);
      const families = isObj(quota.families) ? quota.families : {};
      const family = (name: string): ArtharaQuota | null => {
        const f = families[name];
        return isObj(f) ? quotaOf(f.limit, f.remaining) : null;
      };
      const market = family('market') ?? total, financials = family('financials') ?? total, macro = family('macro') ?? total;
      const name = str(plan.name), batchMax = num(limits.batch_max), historyYears = num(limits.history_years), resetsAt = str(quota.resets_at);
      if (name === null || batchMax === null || historyYears === null || resetsAt === null) throw format('/v1/usage');
      if (market === null || financials === null || macro === null) throw format('/v1/usage');
      return { plan: name, batchMax, historyYears, market, financials, macro, resetsAt };
    },

    async eodStatus() {
      const { data } = await call('/v1/status/eod', {});
      if (!isObj(data)) throw format('/v1/status/eod');
      const today = ymd(data.today);
      if (today === null || typeof data.trading_day !== 'boolean') throw format('/v1/status/eod');
      const asOf: Record<ArtharaDataset, number | null> = { brokers: null, flow: null };
      for (const d of Array.isArray(data.datasets) ? data.datasets : []) {
        if (!isObj(d)) continue;
        if (d.dataset === 'broker_summary') asOf.brokers = ymd(d.as_of);
        if (d.dataset === 'foreign_flow') asOf.flow = ymd(d.as_of);
      }
      return { today, tradingDay: data.trading_day, session: ymd(data.session), asOf };
    },

    async brokerNames() {
      const { data } = await call('/v1/brokers', {}, true);
      return parseBrokerNames(data);
    },

    async tickers(q) {
      const params: Record<string, string> = { limit: String(TICKERS_PAGE_LIMIT) };
      if (q.cursor !== undefined) params.cursor = q.cursor;
      const { data, meta } = await call('/v1/tickers', params, true);
      const rows = parseTickers(data);
      return { rows, meta: pageMeta(meta) };
    },

    async sectorNames() {
      const { data } = await call('/v1/sectors', {}, true);
      if (!Array.isArray(data)) throw format('/v1/sectors');
      const names = new Map<string, string>();
      for (const r of data) {
        if (!isObj(r)) continue;
        const code = str(r.sector_code), name = str(r.name_id);
        if (code !== null && name !== null) names.set(code, name);
      }
      return names;
    },

    async brokerSummary(q) {
      const params: Record<string, string> = {
        ticker: q.codes.join(','), from: fromYmd(q.from), to: fromYmd(q.to), residency: 'split', limit: String(ARTHARA_PAGE_LIMIT),
      };
      if (q.cursor !== undefined) params.cursor = q.cursor;
      const { data, meta } = await call('/v1/broker-summary', params, true);
      const rows = parseBrokerSummary(data);
      return { rows, meta: pageMeta(meta) };
    },

    async foreignFlow(q) {
      const params: Record<string, string> = { ticker: q.codes.join(','), from: fromYmd(q.from), to: fromYmd(q.to), limit: String(ARTHARA_PAGE_LIMIT) };
      if (q.cursor !== undefined) params.cursor = q.cursor;
      const { data, meta } = await call('/v1/foreign-flow', params, true);
      const rows = parseForeignFlow(data);
      return { rows, meta: pageMeta(meta) };
    },

    async fundamentals(q) {
      const { data, meta } = await call('/v1/fundamentals/snapshot', { ticker: q.codes.join(','), fields: q.fields.join(',') }, true);
      if (!Array.isArray(data)) throw format('/v1/fundamentals/snapshot');
      const rows: FundamentalRow[] = [];
      for (const r of data) {
        if (!isObj(r)) continue;
        const code = str(r.ticker), field = str(r.field);
        if (code !== null && field !== null) rows.push({ code, field, value: num(r.value), currency: nonBlank(r.currency) });
      }
      return { rows, meta: { ...pageMeta(meta), nextCursor: null } };
    },

    get calls() {
      return calls;
    },
    get marketRemaining() {
      return marketRemaining;
    },
    get financialsRemaining() {
      return financialsRemaining;
    },
  };
}
