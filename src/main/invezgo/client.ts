// The Invezgo API as the app reads it (spec §4.3): the account, the broker list and one broker's rows of one session.
import { fromYmd } from '../sync/dates';
import { scrubSecrets } from '../log';
import type { FetchFn } from '../providers/types';
import type { InvezgoAccount } from '../../shared/invezgo';
import { OF_INTERVAL_MINUTES, OF_MAX_TRADES, type LargeTrade, type OfPrice, type OfTime } from '../../shared/orderflow';
import type { BrokerRow } from '../arthara/client';

export const INVEZGO_BASE = 'https://api.invezgo.com';
export const INVEZGO_TIMEOUT_MS = 30_000;
/** The longest wait for the minute's limit to reset or for a Retry-After, in milliseconds. */
export const INVEZGO_WAIT_MAX_MS = 60_000;
/** Safe concurrent Invezgo requests in flight (well within Advance's 250 req/min with header-driven rate gating). */
export const INVEZGO_MAX_IN_FLIGHT = 4;

/**
 * `stop`: no later call can succeed (a bad key, a plan without the endpoint, a used-up quota). The code `gone` is Invezgo's answer
 * for a date it no longer serves (a `503` whose message ends "data is not available"): not a failed call, and not charged.
 */
export class InvezgoError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly stop: boolean;
  /** The request parameter Invezgo rejected, for the code `params`; null otherwise. */
  readonly param: string | null;

  constructor(code: string, message: string, o: { status?: number | null; stop?: boolean; param?: string | null } = {}) {
    super(message);
    this.name = 'InvezgoError';
    this.code = code;
    this.status = o.status ?? null;
    this.stop = o.stop ?? false;
    this.param = o.param ?? null;
  }
}

/**
 * The parameter a validation answer names: Invezgo answers a request whose parameter breaks its schema with a `400` or `422`
 * whose message starts with the parameter in backticks ("`limit`: Number must be less than or equal to 500"). Such an answer is
 * about the request the app builds, not about the stock asked for: every stock gets it, so it is never stored as a refusal.
 */
function rejectedParam(status: number, said: string): string | null {
  return status === 400 || status === 422 ? (/^`([^`]+)`\s*:/.exec(said)?.[1] ?? null) : null;
}

/** The cap a rejected `limit` names ("less than or equal to 500", "<=100"); null when the message names none. */
function limitCap(said: string): number | null {
  const m = /(?:<=|less than or equal to|at most)\s*(\d+)/i.exec(said);
  const n = m ? Number(m[1]) : Number.NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/**
 * The `limit` the running trade is asked with: `OF_MAX_TRADES`, or less once Invezgo answered that its cap is lower. Kept for the
 * process, so a lowered cap costs one refused request, not one a stock-session.
 */
let tapeLimit = OF_MAX_TRADES;
export const currentTapeLimit = (): number => tapeLimit;
/** For tests: forgets a lowered cap. */
export function resetTapeLimit(): void {
  tapeLimit = OF_MAX_TRADES;
}

/** `f`: foreign investors, `d`: domestic. */
export type InvezgoSide = 'f' | 'd';

export type InvezgoClient = {
  /** Free. */
  usage(): Promise<InvezgoAccount>;
  /** Every exchange member. */
  brokers(): Promise<{ code: string; name: string }[]>;
  /** The broker's rows of the regular board for one session and one side: `desk` 1 for `f`, 0 for `d`. Rows of all zeros are left out. */
  brokerDay(q: { broker: string; date: number; side: InvezgoSide }): Promise<BrokerRow[]>;
  /** A stock's session in 5-minute intervals: shares bought at the offer and sold at the bid. Intervals of all zeros are left out. */
  timeTable(q: { code: string; date: number }): Promise<OfTime[]>;
  /** A stock's session by price. Prices of all zeros are left out. */
  priceTable(q: { code: string; date: number }): Promise<OfPrice[]>;
  /** The largest trades of a stock's session on the regular board, each of `minimum` shares or more, largest first: at most `OF_MAX_TRADES`. `cut`: there were more. */
  largeTrades(q: { code: string; date: number; minimum: number }): Promise<{ trades: LargeTrade[]; cut: boolean }>;
  /** A stock's trades of a session on the negotiated board, by time: at most `OF_MAX_TRADES`. `cut`: there were more. */
  offBoardTrades(q: { code: string; date: number }): Promise<{ trades: LargeTrade[]; cut: boolean }>;
  /** 2xx answers received so far, `/usage/api` not counted: what the quota was charged. */
  readonly calls: number;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A whole number at most `Number.MAX_SAFE_INTEGER`, sent as a numeric string or a number; null for anything else. */
function whole(v: unknown): number | null {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : Number.NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

const format = (what: string): InvezgoError => new InvezgoError('format', `Invezgo answered ${what} in an unexpected shape`);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A header as a number of seconds, null when it is absent or not a number. */
function seconds(res: Response, name: string): number | null {
  const header = res.headers.get(name);
  const n = header === null || header.trim() === '' ? Number.NaN : Number(header);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function createInvezgoClient(o: {
  key: string;
  userAgent: string;
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  baseUrl?: string;
}): InvezgoClient {
  const doFetch: FetchFn = o.fetch ?? ((url, init) => fetch(url, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = o.now ?? Date.now;
  const base = o.baseUrl ?? INVEZGO_BASE;
  const scrub = (text: string): string => scrubSecrets(text, [o.key]);

  let calls = 0;
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  /** When the minute's limit resets, in milliseconds, once an answer said remaining is exhausted; null otherwise. */
  let resetAt: number | null = null;
  /** Last observed X-RateLimit-Remaining header value (null until seen). */
  let rateRemaining: number | null = null;

  async function acquireSlot(): Promise<void> {
    if (inFlight < INVEZGO_MAX_IN_FLIGHT) {
      inFlight++;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }

  function releaseSlot(): void {
    const next = waiting.shift();
    if (next !== undefined) next();
    else inFlight--;
  }

  /** One request, bounded to INVEZGO_MAX_IN_FLIGHT and gated by X-RateLimit-Remaining / X-RateLimit-Reset headers. */
  async function send(path: string): Promise<{ res: Response; text: string }> {
    await acquireSlot();
    try {
      // Wait if the minute's budget is exhausted (or fewer slots remain than currently in flight).
      while (resetAt !== null && (rateRemaining === 0 || (rateRemaining !== null && rateRemaining < inFlight))) {
        const wait = Math.min(resetAt - now(), INVEZGO_WAIT_MAX_MS);
        if (wait <= 0) {
          resetAt = null;
          rateRemaining = null;
          break;
        }
        await sleep(wait);
        if (resetAt !== null && now() >= resetAt) {
          resetAt = null;
          rateRemaining = null;
        }
      }
      const res = await doFetch(`${base}${path}`, {
        headers: { Authorization: `Bearer ${o.key}`, 'User-Agent': o.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(INVEZGO_TIMEOUT_MS),
      });
      const text = await res.text();
      const remHeader = res.headers.get('X-RateLimit-Remaining');
      const rem = remHeader !== null && remHeader.trim() !== '' ? Number(remHeader) : Number.NaN;
      const reset = seconds(res, 'X-RateLimit-Reset');
      if (Number.isFinite(rem) && rem >= 0) {
        rateRemaining = rem;
        if (rem <= 1 && reset !== null) resetAt = reset * 1000;
        else if (rem > 1 && resetAt !== null && now() >= resetAt) resetAt = null;
      }
      return { res, text };
    } finally {
      releaseSlot();
    }
  }

  /** What an error answer says, without the key: its `message` (a string or a list of them), else its status. */
  function failureMessage(body: unknown, status: number): string {
    const m = isObj(body) ? body.message : undefined;
    const text = Array.isArray(m) ? m.filter((x) => typeof x === 'string').join('; ') : str(m);
    return scrub(text || `Invezgo answered ${status}`);
  }

  /** One call: the parsed body of a 2xx answer, or an `InvezgoError`. `free`: not charged, so not counted. */
  async function call(path: string, free = false): Promise<unknown> {
    let retried = false;
    for (;;) {
      let sent: { res: Response; text: string };
      try {
        sent = await send(path);
      } catch (e) {
        throw new InvezgoError('network', scrub(`Invezgo could not be reached: ${e instanceof Error ? e.message : String(e)}`));
      }
      const { res, text } = sent;
      const body = parseJson(text);
      const status = res.status;
      if (res.ok) {
        if (!free) calls++;
        if (body === undefined) throw format(path.split('?')[0]);
        return body;
      }
      if (status === 429) {
        if (!retried) {
          retried = true;
          await sleep(Math.min((seconds(res, 'Retry-After') ?? 60) * 1000, INVEZGO_WAIT_MAX_MS));
          continue;
        }
        // The minute's limit and the month's quota both answer 429: the account says which.
        let exhausted = false;
        try {
          const account = await usage();
          exhausted = account.blocked || account.remaining <= 0;
        } catch {
          // The account could not be read: the call is a failed one, and the run's own count of failures decides.
        }
        if (exhausted) throw new InvezgoError('quota_exhausted', "The month's Invezgo quota is used up", { status, stop: true });
        throw new InvezgoError('rate_limited', failureMessage(body, status), { status });
      }
      const said = failureMessage(body, status);
      if (status === 503 && /not available.?$/i.test(said)) throw new InvezgoError('gone', said, { status });
      const param = rejectedParam(status, said);
      const code = status === 401 ? 'invalid_key' : status === 402 ? 'plan' : status >= 500 ? 'server' : param !== null ? 'params' : 'refused';
      throw new InvezgoError(code, said, { status, stop: status === 401 || status === 402, param });
    }
  }

  async function usage(): Promise<InvezgoAccount> {
    const data = await call('/usage/api', true);
    if (!isObj(data)) throw format('/usage/api');
    const plan = str(data.role), limit = num(data.limit), remaining = num(data.remaining), resetsAt = str(data.expire);
    if (plan === null || limit === null || remaining === null || resetsAt === null) throw format('/usage/api');
    return { plan, limit, remaining, blocked: data.isBlocked === true, resetsAt };
  }

  return {
    usage,

    async brokers() {
      const data = await call('/analysis/list/broker');
      if (!Array.isArray(data)) throw format('/analysis/list/broker');
      const list: { code: string; name: string }[] = [];
      for (const r of data) {
        if (!isObj(r)) continue;
        const code = str(r.code);
        if (code !== null) list.push({ code, name: str(r.name) ?? code });
      }
      return list;
    },

    async brokerDay(q) {
      const day = fromYmd(q.date);
      const params = new URLSearchParams({ from: day, to: day, investor: q.side, market: 'RG' });
      const path = `/analysis/summary/broker/${encodeURIComponent(q.broker)}`;
      const data = await call(`${path}?${params.toString()}`);
      if (!Array.isArray(data)) throw format(path);
      const rows: BrokerRow[] = [];
      for (const r of data) {
        // A row that cannot be read would be stored as if the broker had not traded the stock: refuse the whole answer.
        if (!isObj(r)) throw format(path);
        const code = str(r.code);
        const buyVol = whole(r.buy_volume), buyVal = whole(r.buy_value), sellVol = whole(r.sell_volume), sellVal = whole(r.sell_value);
        if (code === null || buyVol === null || buyVal === null || sellVol === null || sellVal === null) throw format(path);
        if (buyVol === 0 && buyVal === 0 && sellVol === 0 && sellVal === 0) continue;
        rows.push({ code, date: q.date, broker: q.broker, desk: q.side === 'f' ? 1 : 0, buyVol, buyVal, sellVol, sellVal });
      }
      return rows;
    },

    async timeTable(q) {
      const path = `/analysis/time-table/${encodeURIComponent(q.code)}`;
      const data = await call(`${path}?${new URLSearchParams({ date: fromYmd(q.date), range: String(OF_INTERVAL_MINUTES) }).toString()}`);
      if (!Array.isArray(data)) throw format(path);
      const rows: OfTime[] = [];
      for (const r of data) {
        if (!isObj(r)) throw format(path);
        const m = typeof r.time === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(r.time) : null;
        const buy = num(r.buy_lot), sell = num(r.sell_lot);
        if (m === null || buy === null || sell === null || buy < 0 || sell < 0) throw format(path);
        // Lots with fractions (odd lots): shares are whole.
        const buyVol = Math.round(buy * 100), sellVol = Math.round(sell * 100);
        if (buyVol === 0 && sellVol === 0) continue;
        rows.push({ minute: Number(m[1]) * 60 + Number(m[2]), buyVol, sellVol });
      }
      return rows.sort((a, b) => a.minute - b.minute);
    },

    async priceTable(q) {
      const path = `/analysis/price-table/${encodeURIComponent(q.code)}`;
      const data = await call(`${path}?${new URLSearchParams({ date: fromYmd(q.date) }).toString()}`);
      if (!Array.isArray(data)) throw format(path);
      const rows: OfPrice[] = [];
      for (const r of data) {
        if (!isObj(r)) throw format(path);
        const price = whole(r.price), buyVol = whole(r.buy_volume), sellVol = whole(r.sell_volume);
        const buyFreq = whole(r.buy_freq), sellFreq = whole(r.sell_freq);
        if (price === null || price === 0 || buyVol === null || sellVol === null || buyFreq === null || sellFreq === null) throw format(path);
        if (buyVol === 0 && sellVol === 0) continue;
        rows.push({ price, buyVol, sellVol, buyFreq, sellFreq });
      }
      return rows.sort((a, b) => a.price - b.price);
    },

    largeTrades(q) {
      return tape(q.code, { date: fromYmd(q.date), market: 'RG', orderby: 'VOLUME', sort: 'DESC', minimum: String(q.minimum) });
    },

    offBoardTrades(q) {
      return tape(q.code, { date: fromYmd(q.date), market: 'NG' });
    },

    get calls() {
      return calls;
    },
  };

  /**
   * Page 1 of a stock's running trade, asked with the largest `limit` Invezgo is known to accept. When Invezgo rejects the
   * `limit` and names a lower cap, the cap is remembered and the read is asked once more with it; a refused request is not charged.
   */
  async function tape(code: string, query: Record<string, string>): Promise<{ trades: LargeTrade[]; cut: boolean }> {
    {
      const path = `/analysis/running-trade/${encodeURIComponent(code)}`;
      let body: unknown;
      for (;;) {
        const limit = tapeLimit;
        try {
          body = await call(`${path}?${new URLSearchParams({ ...query, limit: String(limit) }).toString()}`);
          break;
        } catch (e) {
          const cap = e instanceof InvezgoError && e.code === 'params' && e.param === 'limit' ? limitCap(e.message) : null;
          // No cap named, or one this request already respected: asking again would be refused again.
          if (cap === null || cap >= limit) throw e;
          tapeLimit = Math.min(tapeLimit, cap);
        }
      }
      if (!isObj(body) || !Array.isArray(body.data)) throw format(path);
      const trades: LargeTrade[] = [];
      for (const r of body.data) {
        if (!isObj(r)) throw format(path);
        const t = typeof r.time === 'string' ? /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(r.time) : null;
        const price = whole(r.price), volume = whole(r.volume), buyer = str(r.buyer), seller = str(r.seller);
        if (t === null || price === null || volume === null || buyer === null || seller === null) throw format(path);
        trades.push({
          second: Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]), price, volume,
          side: r.type === 'BUY' ? 1 : r.type === 'SELL' ? -1 : 0,
          buyer, seller, buyerForeign: r.buyer_dom === 'F', sellerForeign: r.seller_dom === 'F',
          // The order numbers fit a double; the trade number (`order_id`) does not and is never read.
          buyOrder: whole(r.buy_order_id) ?? 0, sellOrder: whole(r.sell_order_id) ?? 0,
        });
      }
      const pages = num(body.totalPage);
      return { trades, cut: body.nextPage != null || (pages !== null && pages > 1) };
    }
  }
}
