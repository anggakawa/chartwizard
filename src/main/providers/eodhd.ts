import { INDEX_CODE } from '../../shared/data-types';
import type { CorpAction, RawBar, SymbolInfo } from '../../shared/data-types';
import { isCode } from '../../shared/codes';
import { marketOf } from '../../shared/markets';
import type { ForeignMarket } from '../../shared/markets';
import type { CompanySnapshot } from '../../shared/screener';
import { fromYmd, toYmd } from '../sync/dates';
import { createHttp } from './http';
import { ProviderError } from './types';
import type { DataProvider, FetchFn, LiveQuote } from './types';

export const EODHD_BASE = 'https://eodhd.com/api';
/** What a bulk, splits or dividends request costs against the daily quota. */
export const BULK_COST = 100;

const SINGLE_COST = 1;
const EXCHANGE = 'JK';
/** The US exchanges and security types worth charting: the `US` list also holds OTC, mutual funds, preferreds and more. */
const US_EXCHANGES: ReadonlySet<string> = new Set(['NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSE MKT', 'BATS']);
const US_TYPES: ReadonlySet<string> = new Set(['Common Stock', 'ETF']);
/** What one screener request costs, the most rows it returns, and the largest offset EODHD accepts. */
export const SCREENER_COST = 5;
export const SCREENER_PAGE = 100;
const SCREENER_MAX_OFFSET = 999;
/**
 * The US snapshot holds the stocks above this market cap on the two main exchanges, each asked on its own: the screener's `us`
 * exchange is dominated by OTC duplicates, preferreds and ETFs, so its biggest 1,000 rows hold too few common stocks.
 */
const US_SNAPSHOT_MIN_CAP = 2_000_000_000;
const US_SNAPSHOT_EXCHANGES = ['NYSE', 'NASDAQ'] as const;
/** The most rows the US snapshot reads from each exchange: 6 pages, so 12 requests (60 calls) at most. */
const US_SNAPSHOT_ROWS = 600;

export type EodhdOptions = {
  token: string;
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
  /** Sliding-window cap per minute (defaults to 840 when using real fetch, disabled for injected test fetches unless set). */
  rateLimitPerMinute?: number;
};

type Row = Record<string, unknown>;

const isRow = (x: unknown): x is Row => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * A finite number, or a non-blank string `Number()` turns into one. Everything else is NaN: `Number(null)` and
 * `Number('')` are 0, which would store a missing price as a zero price.
 */
function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

/** A non-blank string, or a finite number as a string; anything else is `null`. */
function text(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
}

const isoDate = (v: unknown): number => (typeof v === 'string' ? toYmd(v) : Number.NaN);

/** A finite number, or null: the screener sends null for what it does not know. */
function numOrNull(v: unknown): number | null {
  const n = num(v);
  return Number.isNaN(n) ? null : n;
}

/**
 * One screener row as a snapshot, or null when it has no usable code. IDX rows must say `JK`; the US request's exchange filter
 * already restricts its rows, whatever exchange name they carry, and their code gets the `.US` suffix a chart code needs.
 */
function toSnapshot(row: Row, market: 'IDX' | 'US'): CompanySnapshot | null {
  if (typeof row.code !== 'string' || row.code === '') return null;
  if (market === 'IDX' && row.exchange !== EXCHANGE) return null;
  const code = market === 'US' ? `${row.code}.US` : row.code;
  if (market === 'US' && !isCode(code)) return null;
  return {
    code,
    name: typeof row.name === 'string' ? row.name : '',
    sector: text(row.sector),
    industry: text(row.industry),
    marketCap: numOrNull(row.market_capitalization),
    eps: numOrNull(row.earnings_share),
    dividendYield: numOrNull(row.dividend_yield),
  };
}

/** A bar from one wire row, or `null` when the date or any price is unusable. A bad volume becomes 0. */
function toBar(row: Row, code: string): RawBar | null {
  const date = isoDate(row.date);
  const open = num(row.open);
  const high = num(row.high);
  const low = num(row.low);
  const close = num(row.close);
  const adjClose = num(row.adjusted_close);
  if ([date, open, high, low, close, adjClose].some(Number.isNaN)) return null;
  const volume = num(row.volume);
  return { code, date, open, high, low, close, adjClose, volume: Number.isNaN(volume) ? 0 : volume };
}

/** Sliding-window request cap safely below EODHD's 1,000 req/min limit. */
const EODHD_MAX_PER_MIN = 840;
const EODHD_WINDOW_MS = 60_000;
const EODHD_CONCURRENCY = 8;

export function createEodhdProvider(o: EodhdOptions): DataProvider {
  if (!o.token) throw new Error('EODHD token is empty');
  const baseUrl = o.baseUrl ?? EODHD_BASE;
  const rawFetch: FetchFn = o.fetch ?? ((url) => globalThis.fetch(url));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxPerMin = o.rateLimitPerMinute ?? (o.fetch === undefined ? EODHD_MAX_PER_MIN : 0);
  // Sliding-window timestamps: enforces safe cap below EODHD's 1,000 req/min limit on real network calls.
  const recentStarts: number[] = [];
  const pacedFetch: FetchFn = maxPerMin <= 0
    ? rawFetch
    : async (u, init) => {
      for (;;) {
        const now = Date.now();
        while (recentStarts.length > 0 && now - recentStarts[0] >= EODHD_WINDOW_MS) recentStarts.shift();
        if (recentStarts.length < maxPerMin) {
          recentStarts.push(now);
          break;
        }
        const wait = EODHD_WINDOW_MS - (now - recentStarts[0]) + 25;
        if (wait > 0) await sleep(wait);
      }
      return rawFetch(u, init);
    };
  const http = createHttp({ name: 'EODHD', fetch: pacedFetch, sleep: o.sleep, secrets: [o.token] });

  function url(path: string, params: Record<string, string> = {}): string {
    const u = new URL(`${baseUrl}/${path}`);
    u.searchParams.set('api_token', o.token);
    u.searchParams.set('fmt', 'json');
    for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value);
    return u.toString();
  }

  /** The object rows of an array body. Any other body is a failure of this one request, not of the run. */
  async function getRows(path: string, params: Record<string, string>, label: string, cost: number): Promise<Row[]> {
    const body = await http.getJson(url(path, params), label, cost);
    if (!Array.isArray(body)) throw new ProviderError('format', `EODHD ${label} returned a non-array body`);
    return body.filter(isRow);
  }

  async function bulkActions(date: number, type: 'splits' | 'dividends'): Promise<CorpAction[]> {
    const day = fromYmd(date);
    const rows = await getRows(`eod-bulk-last-day/${EXCHANGE}`, { date: day, type }, `eod-bulk-last-day/${EXCHANGE} ${day} ${type}`, BULK_COST);
    const actions: CorpAction[] = [];
    for (const row of rows) {
      if (row.exchange !== EXCHANGE || typeof row.code !== 'string' || row.code === '' || isoDate(row.date) !== date) continue;
      // The row's existence is the signal (it queues a history refetch), so a missing or blank value is kept as ''.
      const value = text(type === 'splits' ? row.split : row.dividend) ?? '';
      actions.push({ code: row.code, date, type: type === 'splits' ? 'split' : 'dividend', value });
    }
    return actions;
  }

  return {
    id: 'eodhd',
    concurrency: EODHD_CONCURRENCY,
    liveBatchSize: 20,
    get callsUsed() {
      return http.calls;
    },

    async listSymbols() {
      const rows = await getRows(`exchange-symbol-list/${EXCHANGE}`, {}, `exchange-symbol-list/${EXCHANGE}`, SINGLE_COST);
      const symbols: SymbolInfo[] = [];
      for (const row of rows) {
        if (row.Exchange !== EXCHANGE || typeof row.Code !== 'string' || row.Code === '') continue;
        symbols.push({
          code: row.Code,
          name: typeof row.Name === 'string' ? row.Name : '',
          type: typeof row.Type === 'string' ? row.Type : '',
          isin: typeof row.Isin === 'string' && row.Isin !== '' ? row.Isin : null,
        });
      }
      return symbols;
    },

    /**
     * One `exchange-symbol-list` call. US keeps common stocks and ETFs on the main exchanges; CC keeps every pair with a code.
     * A suffixed code a chart would reject (`isCode`) is dropped, so search never offers it.
     */
    async listMarketSymbols(market: ForeignMarket) {
      const rows = await getRows(`exchange-symbol-list/${market}`, {}, `exchange-symbol-list/${market}`, SINGLE_COST);
      const symbols: SymbolInfo[] = [];
      for (const row of rows) {
        if (typeof row.Code !== 'string' || row.Code === '') continue;
        if (market === 'US' && !(US_EXCHANGES.has(String(row.Exchange)) && US_TYPES.has(String(row.Type)))) continue;
        const code = `${row.Code}.${market}`;
        if (!isCode(code)) continue;
        symbols.push({
          code,
          name: typeof row.Name === 'string' ? row.Name : '',
          type: typeof row.Type === 'string' ? row.Type : '',
          isin: typeof row.Isin === 'string' && row.Isin !== '' ? row.Isin : null,
        });
      }
      return symbols;
    },

    async history(code, from) {
      const foreign = marketOf(code) !== 'IDX';
      if (code.includes('.') && code !== INDEX_CODE && !foreign) throw new Error(`history expects a bare IDX code, got ${code}`);
      const symbol = code === INDEX_CODE || foreign ? code : `${code}.${EXCHANGE}`;
      const rows = await getRows(`eod/${symbol}`, from === undefined ? {} : { from: fromYmd(from) }, `eod/${symbol}`, SINGLE_COST);
      return rows.flatMap((row) => toBar(row, code) ?? []);
    },

    async bulkDay(date) {
      const day = fromYmd(date);
      const rows = await getRows(`eod-bulk-last-day/${EXCHANGE}`, { date: day }, `eod-bulk-last-day/${EXCHANGE} ${day}`, BULK_COST);
      const bars: RawBar[] = [];
      for (const row of rows) {
        if (row.exchange_short_name !== EXCHANGE || typeof row.code !== 'string' || row.code === '') continue;
        const bar = toBar(row, row.code);
        if (bar !== null && bar.date === date) bars.push(bar);
      }
      return bars;
    },

    async corpActions(date) {
      const [splits, dividends] = await Promise.all([bulkActions(date, 'splits'), bulkActions(date, 'dividends')]);
      return [...splits, ...dividends];
    },

    /**
     * One `real-time` request for `codes`: the first in the path, the rest in `s`. EODHD answers one symbol with an object and
     * several with an array. A 403 means the plan lacks the endpoint, not a bad token, so it fails this request only.
     */
    async liveQuotes(codes) {
      const symbols = codes.map((code) => (code === INDEX_CODE ? code : `${code}.${EXCHANGE}`));
      const [first, ...rest] = symbols;
      let body: unknown;
      try {
        body = await http.getJson(url(`real-time/${first}`, rest.length > 0 ? { s: rest.join(',') } : {}), 'real-time', codes.length);
      } catch (e) {
        if (e instanceof ProviderError && e.kind === 'auth' && e.status === 403) {
          throw new ProviderError('http', 'EODHD 403 on real-time: live quotes unavailable on this plan', 403);
        }
        throw e;
      }
      const rows = isRow(body) ? [body] : Array.isArray(body) ? body.filter(isRow) : null;
      if (rows === null) throw new ProviderError('format', 'EODHD real-time returned neither an object nor an array');
      const quotes: LiveQuote[] = [];
      for (const row of rows) {
        const timestamp = num(row.timestamp);
        if (typeof row.code !== 'string' || row.code === '' || Number.isNaN(timestamp)) continue;
        const code = row.code.endsWith(`.${EXCHANGE}`) ? row.code.slice(0, -(EXCHANGE.length + 1)) : row.code;
        quotes.push({ code, timestamp, open: num(row.open), high: num(row.high), low: num(row.low), close: num(row.close), volume: num(row.volume) });
      }
      return quotes;
    },

    /**
     * Pages through the screener endpoint, biggest market cap first. EODHD refuses offsets past 999, so when that sweep is cut off
     * the IDX one sweeps again smallest first; the two meet in the middle for up to 2,000 stocks. The US one asks NYSE and then
     * NASDAQ for their stocks above `US_SNAPSHOT_MIN_CAP`, the `US_SNAPSHOT_ROWS` biggest of each, merged by code.
     */
    async companySnapshot(market = 'IDX') {
      const byCode = new Map<string, CompanySnapshot>();
      /** Reads one sweep up to `rows` rows deep; true when a short page showed it reached the end. */
      const sweep = async (exchange: string, filters: string, sort: string, rows: number): Promise<boolean> => {
        for (let offset = 0; offset < rows; offset += SCREENER_PAGE) {
          const limit = Math.min(SCREENER_PAGE, rows - offset);
          const label = `screener/${exchange} ${sort} @${offset}`;
          const body = await http.getJson(url('screener', { filters, sort, limit: String(limit), offset: String(offset) }), label, SCREENER_COST);
          const data = isRow(body) ? body.data : undefined;
          if (!Array.isArray(data)) throw new ProviderError('format', `EODHD ${label} returned no data list`);
          for (const row of data.filter(isRow)) {
            const snap = toSnapshot(row, market);
            if (snap !== null && !byCode.has(snap.code)) byCode.set(snap.code, snap);
          }
          if (data.length < limit) return true;
        }
        return false;
      };
      if (market === 'US') {
        for (const exchange of US_SNAPSHOT_EXCHANGES) {
          const filters = JSON.stringify([['exchange', '=', exchange], ['market_capitalization', '>=', US_SNAPSHOT_MIN_CAP]]);
          await sweep(exchange, filters, 'market_capitalization.desc', US_SNAPSHOT_ROWS);
        }
      } else {
        const filters = JSON.stringify([['exchange', '=', EXCHANGE]]);
        for (const sort of ['market_capitalization.desc', 'market_capitalization.asc']) {
          if (await sweep(EXCHANGE, filters, sort, SCREENER_MAX_OFFSET + 1)) break;
        }
      }
      return [...byCode.values()];
    },
  };
}
