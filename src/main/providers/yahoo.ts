// Yahoo Finance, through the unofficial endpoints the yfinance library uses. Daily bars come from the chart endpoint, which
// needs no key. The symbol list, the company data and live quotes come from the screener and quote endpoints, which need a
// session: a cookie from fc.yahoo.com and the crumb issued for it. Yahoo has no bulk endpoint and no stock's sector here.
import { minuteKey } from '../../shared/bar-time';
import { INDEX_CODE } from '../../shared/data-types';
import { INTRADAY } from '../../shared/intraday';
import type { IntradayTf } from '../../shared/intraday';
import type { Bar } from '../../shared/types';
import type { CorpAction, RawBar, SymbolInfo } from '../../shared/data-types';
import type { CompanySnapshot } from '../../shared/screener';
import { UNIVERSE_TYPE } from '../db/tickers';
import { fromYmd, toYmd } from '../sync/dates';
import { runPool } from '../sync/pool';
import { createHttp } from './http';
import type { ProviderOptions } from './registry';
import { ProviderError } from './types';
import type { DataProvider, FetchFn, IntradayBars, LiveQuote } from './types';

export const YAHOO_BASE = 'https://query1.finance.yahoo.com';
/** Answers 404, with the session cookie the crumb is issued for. */
export const YAHOO_COOKIE_URL = 'https://fc.yahoo.com';
/** Yahoo answers requests without a browser's user agent with 429s. */
export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
/** The most rows one screener request returns. */
export const SCREENER_PAGE = 250;

const NAME = 'Yahoo Finance';
const SUFFIX = '.JK';
const INDEX_SYMBOL = '^JKSE';
const EXCHANGE = 'JKT';
const WIB_OFFSET_S = 7 * 3600;
const DAY_S = 86_400;

export type YahooOptions = ProviderOptions & { baseUrl?: string; cookieUrl?: string; now?: () => Date };

type Row = Record<string, unknown>;
type Session = { cookie: string; crumb: string };

const isRow = (x: unknown): x is Row => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A finite number, else NaN; Yahoo sends null for a session with no trade. */
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Index `i` of a column, or NaN when the column is missing. */
const at = (col: unknown, i: number): number => (Array.isArray(col) ? num(col[i]) : Number.NaN);

const toSymbol = (code: string): string => (code === INDEX_CODE ? INDEX_SYMBOL : `${code}${SUFFIX}`);

/** The stored code of a Yahoo symbol, or null for one outside the IDX. */
function fromSymbol(symbol: unknown): string | null {
  if (symbol === INDEX_SYMBOL) return INDEX_CODE;
  if (typeof symbol !== 'string' || !symbol.endsWith(SUFFIX) || symbol.length === SUFFIX.length) return null;
  return symbol.slice(0, -SUFFIX.length);
}

/** The `yyyymmdd` exchange date of a Unix timestamp, `offset` seconds east of UTC. */
const exchangeDate = (ts: number, offset: number): number => toYmd(new Date((ts + offset) * 1000).toISOString().slice(0, 10));

/** Yahoo's split events, oldest first; a malformed one is dropped. */
function splitEvents(events: unknown): { ts: number; ratio: number }[] {
  const splits = isRow(events) && isRow(events.splits) ? Object.values(events.splits) : [];
  return splits
    .filter(isRow)
    .map(s => ({ ts: num(s.date), ratio: num(s.numerator) / num(s.denominator) }))
    .filter(s => Number.isFinite(s.ts) && Number.isFinite(s.ratio) && s.ratio > 0)
    .sort((a, b) => a.ts - b.ts);
}

/** `x` times a split factor, rounded off the float noise the multiplication adds (IDX prices are whole rupiah). */
const unsplit = (x: number, factor: number): number => (factor === 1 ? x : Math.round(x * factor * 1e4) / 1e4);

/** The product of the ratios of every split dated after `ts`; a split dated at `ts` does not apply to it. */
function splitFactor(splits: { ts: number; ratio: number }[], ts: number): number {
  let factor = 1;
  for (const s of splits) if (s.ts > ts) factor *= s.ratio;
  return factor;
}

/**
 * The bars of one chart result. Yahoo's open, high, low and close are split-adjusted; the sync stores the traded prices
 * (it tells a split by the change in `adjClose / close`), so each bar before a split is scaled back by its ratio. The
 * volume stays split-adjusted, as EODHD's is. `adjClose` is Yahoo's, adjusted for splits and dividends. A day Yahoo lists
 * twice (the session's open bar and its latest update) keeps the later row.
 */
function toBars(result: Row, code: string): RawBar[] {
  const meta = isRow(result.meta) ? result.meta : {};
  const offset = Number.isFinite(num(meta.gmtoffset)) ? num(meta.gmtoffset) : WIB_OFFSET_S;
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const indicators = isRow(result.indicators) ? result.indicators : {};
  const quote = Array.isArray(indicators.quote) && isRow(indicators.quote[0]) ? indicators.quote[0] : {};
  const adj = Array.isArray(indicators.adjclose) && isRow(indicators.adjclose[0]) ? indicators.adjclose[0].adjclose : undefined;
  const splits = splitEvents(result.events);
  const byDate = new Map<number, RawBar>();
  for (let i = 0; i < stamps.length; i++) {
    const ts = num(stamps[i]);
    const close = at(quote.close, i);
    // The index has no adjusted close; its close is the adjusted one.
    const adjClose = adj === undefined ? close : at(adj, i);
    const prices = [at(quote.open, i), at(quote.high, i), at(quote.low, i), close, adjClose];
    if (Number.isNaN(ts) || prices.some(Number.isNaN)) continue;
    const factor = splitFactor(splits, ts);
    const volume = at(quote.volume, i);
    const [open, high, low] = prices.map(p => unsplit(p, factor));
    byDate.set(exchangeDate(ts, offset), {
      code, date: exchangeDate(ts, offset), open, high, low, close: unsplit(close, factor), adjClose,
      volume: Number.isNaN(volume) ? 0 : volume,
    });
  }
  return [...byDate.values()].sort((a, b) => a.date - b.date);
}

/**
 * The intraday bars of one chart result, cleaned: rows with no price (the lunch break) are dropped; so is the quote stamp,
 * the last row Yahoo adds for the latest quote, when it is off the bar grid or is the quote's own time with no volume; a
 * minute key listed twice keeps the later row. Prices are scaled back to traded prices, as `toBars` does; the volume is
 * Yahoo's.
 */
function toIntradayBars(result: Row, tf: IntradayTf): IntradayBars {
  const meta = isRow(result.meta) ? result.meta : {};
  const offset = Number.isFinite(num(meta.gmtoffset)) ? num(meta.gmtoffset) : WIB_OFFSET_S;
  const asOf = Number.isFinite(num(meta.regularMarketTime)) ? num(meta.regularMarketTime) : null;
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const indicators = isRow(result.indicators) ? result.indicators : {};
  const quote = Array.isArray(indicators.quote) && isRow(indicators.quote[0]) ? indicators.quote[0] : {};
  const rows: { ts: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const ts = num(stamps[i]);
    const [o, h, l, c] = [at(quote.open, i), at(quote.high, i), at(quote.low, i), at(quote.close, i)];
    if (Number.isNaN(ts) || [o, h, l, c].some(Number.isNaN)) continue;
    const volume = at(quote.volume, i);
    rows.push({ ts, o, h, l, c, v: Number.isNaN(volume) ? 0 : volume });
  }
  const last = rows[rows.length - 1];
  if (last !== undefined) {
    const before = rows[rows.length - 2];
    const offGrid = before !== undefined && (last.ts - before.ts) % INTRADAY[tf].seconds !== 0;
    if (offGrid || (last.ts === asOf && last.v === 0)) rows.pop();
  }
  const splits = splitEvents(result.events);
  const byKey = new Map<number, Bar>();
  for (const r of rows) {
    const factor = splitFactor(splits, r.ts);
    const t = minuteKey(r.ts, offset);
    byKey.set(t, { t, o: unsplit(r.o, factor), h: unsplit(r.h, factor), l: unsplit(r.l, factor), c: unsplit(r.c, factor), v: r.v });
  }
  return { bars: [...byKey.values()].sort((a, b) => a.t - b.t), asOf };
}

const YAHOO_CONCURRENCY = 6;
const YAHOO_LIVE_BATCH = 100;
const YAHOO_SCREENER_CONCURRENCY = 3;
const YAHOO_429_COOLDOWN_MS = 2000;

export function createYahooProvider(o: YahooOptions): DataProvider {
  const baseUrl = o.baseUrl ?? YAHOO_BASE;
  const cookieUrl = o.cookieUrl ?? YAHOO_COOKIE_URL;
  const now = o.now ?? (() => new Date());
  const rawFetch: FetchFn = o.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Shared cooldown across concurrent workers when Yahoo signals 429, preventing IP throttle spirals.
  let cooldownUntil = 0;
  const fetchFn: FetchFn = async (url, init) => {
    const wait = cooldownUntil - Date.now();
    if (wait > 0) await sleep(wait);
    const res = await rawFetch(url, init);
    if (res.status === 429) {
      const ra = Number(res.headers?.get?.('Retry-After'));
      const pause = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30_000) : YAHOO_429_COOLDOWN_MS;
      cooldownUntil = Math.max(cooldownUntil, Date.now() + pause);
    }
    return res;
  };
  const http = createHttp({ name: NAME, fetch: fetchFn, sleep: o.sleep, secrets: [] });
  /** The cookie and crumb requests, which do not go through `http`. */
  let sessionCalls = 0;
  let session: Promise<Session> | null = null;
  /** Stashed screener rows from `listSymbols()` so a follow-up `companySnapshot()` in the same sync run reuses them once. */
  let stashedScreener: Row[] | null = null;

  /** One unretried request of the session handshake; a network failure is a network error, like any other request's. */
  async function handshake(url: string, label: string, headers: Record<string, string>): Promise<Response> {
    sessionCalls++;
    try {
      return await fetchFn(url, { headers: { 'User-Agent': USER_AGENT, ...headers } });
    } catch (e) {
      throw new ProviderError('network', `${NAME} network error on ${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function openSession(): Promise<Session> {
    const res = await handshake(cookieUrl, 'session cookie', {});
    const cookie = res.headers.getSetCookie().map(c => c.split(';')[0].trim()).filter(c => c !== '').join('; ');
    if (cookie === '') throw new ProviderError('http', `${NAME} sent no session cookie`, res.status);
    const r = await handshake(`${baseUrl}/v1/test/getcrumb`, 'getcrumb', { Cookie: cookie });
    if (!r.ok) throw new ProviderError(r.status === 401 || r.status === 403 ? 'auth' : 'http', `${NAME} ${r.status} on getcrumb`, r.status);
    const crumb = (await r.text()).trim();
    if (crumb === '' || /[\s<{]/.test(crumb)) throw new ProviderError('format', `${NAME} getcrumb returned no crumb`);
    return { cookie, crumb };
  }

  /**
   * `request` with a session, opened on first use and shared. A refused session (401/403: the crumb expired) is replaced
   * and the request made once more; a failed handshake is not kept, so the next request tries again.
   */
  async function withSession<T>(request: (s: Session) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      session ??= openSession();
      const current = session;
      let s: Session;
      try {
        s = await current;
      } catch (e) {
        if (session === current) session = null;
        throw e;
      }
      try {
        return await request(s);
      } catch (e) {
        if (attempt === 1 && e instanceof ProviderError && e.kind === 'auth') {
          if (session === current) session = null;
          continue;
        }
        throw e;
      }
    }
  }

  const sessionHeaders = (s: Session): Record<string, string> => ({ 'User-Agent': USER_AGENT, Cookie: s.cookie });

  /** Fetches one screener page at `offset`. */
  async function screenerPage(offset: number): Promise<{ page: Row[]; total: number }> {
    const label = `screener ${EXCHANGE} @${offset}`;
    const body = await withSession(s => {
      const u = new URL(`${baseUrl}/v1/finance/screener`);
      u.searchParams.set('crumb', s.crumb);
      u.searchParams.set('formatted', 'false');
      u.searchParams.set('lang', 'en-US');
      u.searchParams.set('region', 'ID');
      const query = {
        size: SCREENER_PAGE, offset, sortField: 'ticker', sortType: 'ASC', quoteType: 'EQUITY',
        query: { operator: 'AND', operands: [{ operator: 'EQ', operands: ['exchange', EXCHANGE] }] }, userId: '', userIdType: 'guid',
      };
      return http.getJson(u.toString(), label, 1, {
        method: 'POST', headers: { ...sessionHeaders(s), 'Content-Type': 'application/json' }, body: JSON.stringify(query),
      });
    });
    const finance = isRow(body) && isRow(body.finance) ? body.finance : null;
    const result = finance !== null && Array.isArray(finance.result) && isRow(finance.result[0]) ? finance.result[0] : null;
    if (result === null || !Array.isArray(result.quotes)) throw new ProviderError('format', `${NAME} ${label} returned no quote list`);
    return { page: result.quotes.filter(isRow), total: num(result.total) };
  }

  /** Every IDX equity the screener lists, in ticker order, as its raw quote rows (pages 1..N fetched concurrently). */
  async function screenerQuotes(): Promise<Row[]> {
    const first = await screenerPage(0);
    if (first.page.length < SCREENER_PAGE || (Number.isFinite(first.total) && SCREENER_PAGE >= first.total)) {
      return first.page;
    }
    if (Number.isFinite(first.total) && first.total > SCREENER_PAGE) {
      // Total is known from page 0: fetch remaining pages concurrently while preserving exact offset order.
      const offsets: number[] = [];
      for (let off = SCREENER_PAGE; off < first.total; off += SCREENER_PAGE) offsets.push(off);
      const pages = new Array<Row[]>(offsets.length);
      await runPool(offsets.map((off, idx) => ({ off, idx })), YAHOO_SCREENER_CONCURRENCY, async ({ off, idx }) => {
        pages[idx] = (await screenerPage(off)).page;
      });
      const rows = [...first.page];
      for (const p of pages) rows.push(...p);
      return rows;
    }
    // Fallback when Yahoo omits `total`: page sequentially until a short page.
    const rows = [...first.page];
    for (let offset = SCREENER_PAGE; ; offset += SCREENER_PAGE) {
      const next = await screenerPage(offset);
      rows.push(...next.page);
      if (next.page.length < SCREENER_PAGE || (Number.isFinite(next.total) && offset + SCREENER_PAGE >= next.total)) return rows;
    }
  }

  return {
    id: 'yahoo',
    concurrency: YAHOO_CONCURRENCY,
    liveBatchSize: YAHOO_LIVE_BATCH,
    get callsUsed() {
      return http.calls + sessionCalls;
    },

    async listSymbols() {
      const rows = await screenerQuotes();
      stashedScreener = rows;
      const byCode = new Map<string, SymbolInfo>();
      for (const q of rows) {
        const code = fromSymbol(q.symbol);
        if (code === null || code === INDEX_CODE || q.exchange !== EXCHANGE || byCode.has(code)) continue;
        const name = typeof q.longName === 'string' ? q.longName : typeof q.shortName === 'string' ? q.shortName : '';
        byCode.set(code, { code, name, type: q.quoteType === 'EQUITY' ? UNIVERSE_TYPE : String(q.quoteType ?? ''), isin: null });
      }
      return [...byCode.values()];
    },

    async history(code, from) {
      if (code.includes('.') && code !== INDEX_CODE) throw new Error(`history expects a bare IDX code, got ${code}`);
      const symbol = toSymbol(code);
      const u = new URL(`${baseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}`);
      // From midnight WIB of `from`, or from the first trade; to a day past now, so today's bar is in.
      u.searchParams.set('period1', String(from === undefined ? 0 : Date.parse(`${fromYmd(from)}T00:00:00Z`) / 1000 - WIB_OFFSET_S));
      u.searchParams.set('period2', String(Math.floor(now().getTime() / 1000) + DAY_S));
      u.searchParams.set('interval', '1d');
      u.searchParams.set('events', 'div,split');
      u.searchParams.set('includeAdjustedClose', 'true');
      const label = `chart/${symbol}`;
      const body = await http.getJson(u.toString(), label, 1, { headers: { 'User-Agent': USER_AGENT } });
      const chart = isRow(body) && isRow(body.chart) ? body.chart : null;
      const result = chart !== null && Array.isArray(chart.result) && isRow(chart.result[0]) ? chart.result[0] : null;
      if (result === null) throw new ProviderError('format', `${NAME} ${label} returned no chart`);
      return toBars(result, code);
    },

    async intraday(code, tf) {
      if (code.includes('.') && code !== INDEX_CODE) throw new Error(`intraday expects a bare IDX code, got ${code}`);
      const symbol = toSymbol(code);
      const u = new URL(`${baseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}`);
      const nowS = Math.floor(now().getTime() / 1000);
      // Yahoo returns the bar holding period1, so a start that followed the clock would drop the first bar at each interval
      // boundary and shift every bar index. Rounded up to the next UTC midnight, it stays put all day.
      u.searchParams.set('period1', String(Math.ceil((nowS - INTRADAY[tf].days * DAY_S) / DAY_S) * DAY_S));
      u.searchParams.set('period2', String(nowS + DAY_S));
      u.searchParams.set('interval', tf);
      u.searchParams.set('events', 'split');
      u.searchParams.set('includePrePost', 'false');
      const label = `chart/${symbol}`;
      const body = await http.getJson(u.toString(), label, 1, { headers: { 'User-Agent': USER_AGENT } });
      const chart = isRow(body) && isRow(body.chart) ? body.chart : null;
      const result = chart !== null && Array.isArray(chart.result) && isRow(chart.result[0]) ? chart.result[0] : null;
      if (result === null) throw new ProviderError('format', `${NAME} ${label} returned no chart`);
      return toIntradayBars(result, tf);
    },

    async bulkDay() {
      return null;
    },

    /** Yahoo reports splits and dividends per stock only; the sync asks for a day's after a bulk day, which Yahoo has none of. */
    async corpActions(): Promise<CorpAction[]> {
      return [];
    },

    /** One `quote` request for `codes`. A code Yahoo does not know is left out of the answer. */
    async liveQuotes(codes) {
      const body = await withSession(s => {
        const u = new URL(`${baseUrl}/v7/finance/quote`);
        u.searchParams.set('symbols', codes.map(toSymbol).join(','));
        u.searchParams.set('crumb', s.crumb);
        u.searchParams.set('formatted', 'false');
        return http.getJson(u.toString(), 'quote', 1, { headers: sessionHeaders(s) });
      });
      const response = isRow(body) && isRow(body.quoteResponse) ? body.quoteResponse : null;
      if (response === null || !Array.isArray(response.result)) throw new ProviderError('format', `${NAME} quote returned no result list`);
      const quotes: LiveQuote[] = [];
      for (const q of response.result.filter(isRow)) {
        const code = fromSymbol(q.symbol);
        const timestamp = num(q.regularMarketTime);
        if (code === null || Number.isNaN(timestamp)) continue;
        quotes.push({
          code, timestamp, open: num(q.regularMarketOpen), high: num(q.regularMarketDayHigh), low: num(q.regularMarketDayLow),
          close: num(q.regularMarketPrice), volume: num(q.regularMarketVolume),
        });
      }
      return quotes;
    },

    /**
     * Market cap, trailing EPS and dividend yield from the screener rows. Yahoo's screener has no sector or industry, and its
     * snapshot covers IDX only: a `'US'` request is answered with no rows.
     */
    async companySnapshot(market = 'IDX') {
      if (market === 'US') return [];
      const rows = stashedScreener ?? (await screenerQuotes());
      stashedScreener = null;
      const byCode = new Map<string, CompanySnapshot>();
      for (const q of rows) {
        const code = fromSymbol(q.symbol);
        if (code === null || code === INDEX_CODE || byCode.has(code)) continue;
        byCode.set(code, {
          code,
          name: typeof q.longName === 'string' ? q.longName : typeof q.shortName === 'string' ? q.shortName : '',
          sector: null,
          industry: null,
          marketCap: numOrNull(q.marketCap),
          eps: numOrNull(q.epsTrailingTwelveMonths),
          dividendYield: numOrNull(q.trailingAnnualDividendYield),
        });
      }
      return [...byCode.values()];
    },
  };
}
