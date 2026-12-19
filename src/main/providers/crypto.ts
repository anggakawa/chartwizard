// The crypto market's prices: Binance first, OKX when Binance lacks the pair or fails, both the exchanges' public REST
// endpoints (no key, no account). Every pair maps to the app's `${BASE}-USD.CC` code and is the USDT market; volume is the
// quote (dollar) volume, which is what a crypto book counts as traded value.
import type { CorpAction, RawBar, SymbolInfo } from '../../shared/data-types';
import { isCode } from '../../shared/codes';
import type { ForeignMarket } from '../../shared/markets';
import { fromYmd, toYmd } from '../sync/dates';
import { createHttp } from './http';
import { ProviderError } from './types';
import type { DataProvider, FetchFn, LiveQuote } from './types';

export const BINANCE_BASE = 'https://api.binance.com';
export const OKX_BASE = 'https://www.okx.com';
/** The most daily bars one Binance kline request returns. */
const KLINE_LIMIT = 1000;
/** The most candles one OKX history request returns. */
const OKX_LIMIT = 100;
/** Sliding-window request cap: well under Binance's weight budget and OKX's per-second limit. */
const CRYPTO_MAX_PER_MIN = 120;
const WINDOW_MS = 60_000;
const CRYPTO_CONCURRENCY = 2;
const CRYPTO_LIVE_BATCH = 50;
/** Every pair is the USDT market, which the app quotes as its USD. */
const QUOTE = 'USDT';

export type CryptoOptions = {
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  /** Sliding-window cap per minute (defaults to 120 when using real fetch, disabled for injected test fetches unless set). */
  rateLimitPerMinute?: number;
  binanceBaseUrl?: string;
  okxBaseUrl?: string;
};

type Row = Record<string, unknown>;

const isRow = (x: unknown): x is Row => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A finite number from a wire value, or NaN: numbers arrive as strings, and `Number('')` would be 0. */
function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

/** The coin of a CC code: `BTC-USD.CC` → `BTC`. EODHD's aliases carry digits (`TON11419`, `UNI7083`) the exchanges never do. */
function baseOf(code: string): string {
  if (!code.endsWith('.CC')) throw new ProviderError('format', `Crypto prices have no ${code}: only CC pairs`);
  const base = code.split('-')[0].replace(/\d+$/, '');
  if (base === '' || !isCode(`${base}-USD.CC`)) throw new ProviderError('format', `Crypto prices have no ${code}`);
  return base;
}

const binanceSymbol = (code: string): string => `${baseOf(code)}${QUOTE}`;
const okxInstId = (code: string): string => `${baseOf(code)}-${QUOTE}`;
/** UTC midnight of a `yyyymmdd` date, in epoch milliseconds: what `startTime` asks for. */
const utcStart = (ymd: number): number => Date.parse(`${fromYmd(ymd)}T00:00:00Z`);

/** One Binance kline row to a bar: [openTime, o, h, l, c, baseVol, closeTime, quoteVol, …]. */
function binanceKline(row: readonly unknown[], code: string): RawBar | null {
  if (row.length < 8) return null;
  const closeTime = num(row[6]);
  const open = num(row[1]), high = num(row[2]), low = num(row[3]), close = num(row[4]);
  if (![closeTime, open, high, low, close].every(Number.isFinite)) return null;
  // A daily kline closes at 23:59:59.999 UTC of its own day, so its UTC date is the bar's date.
  const date = toYmd(new Date(closeTime).toISOString().slice(0, 10));
  const volume = num(row[7]);
  return { code, date, open, high, low, close, adjClose: close, volume: Number.isFinite(volume) ? volume : 0 };
}

/** One OKX candle row to a bar: [ts, o, h, l, c, baseVol, quoteVol, quoteVolQuote, confirm]. */
function okxCandle(row: readonly unknown[], code: string): RawBar | null {
  if (row.length < 6) return null;
  const ts = num(row[0]);
  const open = num(row[1]), high = num(row[2]), low = num(row[3]), close = num(row[4]);
  if (![ts, open, high, low, close].every(Number.isFinite)) return null;
  // OKX stamps a candle with its open: 00:00 UTC of the day it belongs to.
  const date = toYmd(new Date(ts).toISOString().slice(0, 10));
  const quoteVol = row.length > 6 ? num(row[6]) : Number.NaN;
  const volume = Number.isFinite(quoteVol) ? quoteVol : num(row[5]);
  return { code, date, open, high, low, close, adjClose: close, volume: Number.isFinite(volume) ? volume : 0 };
}

/** OKX answers 200 with its own code string: anything but '0' is that endpoint failing. */
function okxRows(body: unknown, label: string): unknown[] {
  if (!isRow(body) || !Array.isArray(body.data)) throw new ProviderError('format', `OKX ${label} returned no data list`);
  if (String(body.code) !== '0') throw new ProviderError('http', `OKX ${label}: ${String(body.msg ?? body.code)}`);
  return body.data;
}

export function createCryptoProvider(o: CryptoOptions = {}): DataProvider {
  const binanceBase = o.binanceBaseUrl ?? BINANCE_BASE;
  const okxBase = o.okxBaseUrl ?? OKX_BASE;
  const rawFetch: FetchFn = o.fetch ?? ((url) => globalThis.fetch(url));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxPerMin = o.rateLimitPerMinute ?? (o.fetch === undefined ? CRYPTO_MAX_PER_MIN : 0);
  // Sliding-window timestamps, the same shape as EODHD's limiter: the exchanges refuse a burst long before they ban an IP.
  const recentStarts: number[] = [];
  const pacedFetch: FetchFn = maxPerMin <= 0
    ? rawFetch
    : async (u, init) => {
      for (;;) {
        const now = Date.now();
        while (recentStarts.length > 0 && now - recentStarts[0] >= WINDOW_MS) recentStarts.shift();
        if (recentStarts.length < maxPerMin) {
          recentStarts.push(now);
          break;
        }
        const wait = WINDOW_MS - (now - recentStarts[0]) + 25;
        if (wait > 0) await sleep(wait);
      }
      return rawFetch(u, init);
    };
  const http = createHttp({ name: 'Crypto', fetch: pacedFetch, sleep: o.sleep, secrets: [] });

  const binance = (path: string, params: Record<string, string> = {}): string => {
    const u = new URL(`${binanceBase}${path}`);
    for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value);
    return u.toString();
  };
  const okx = (path: string, params: Record<string, string> = {}): string => {
    const u = new URL(`${okxBase}${path}`);
    for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value);
    return u.toString();
  };

  /** Binance's daily klines: one call of the newest 1000 bars, or pages from `from` with `startTime`. */
  async function binanceHistory(code: string, from?: number): Promise<RawBar[]> {
    const symbol = binanceSymbol(code);
    const bars = new Map<number, RawBar>();
    const read = (body: unknown): readonly unknown[][] => {
      // Binance answers an unknown symbol with a { code, msg } object rather than a list.
      if (!Array.isArray(body)) throw new ProviderError('format', `Binance klines ${symbol} returned no rows`);
      return body.filter(Array.isArray) as unknown[][];
    };
    if (from === undefined) {
      const rows = read(await http.getJson(binance('/api/v3/klines', { symbol, interval: '1d', limit: String(KLINE_LIMIT) }), `klines ${symbol}`, 1));
      for (const row of rows) { const bar = binanceKline(row, code); if (bar !== null) bars.set(bar.date, bar); }
      return [...bars.values()].sort((a, b) => a.date - b.date);
    }
    let start = utcStart(from);
    for (let pages = 0; pages < 20; pages++) {
      const rows = read(await http.getJson(binance('/api/v3/klines', { symbol, interval: '1d', limit: String(KLINE_LIMIT), startTime: String(start) }), `klines ${symbol}`, 1));
      for (const row of rows) { const bar = binanceKline(row, code); if (bar !== null && bar.date >= from) bars.set(bar.date, bar); }
      if (rows.length < KLINE_LIMIT) break;
      const last = num(rows[rows.length - 1][6]);
      if (!Number.isFinite(last) || last < start) break;
      start = last + 1;
    }
    return [...bars.values()].sort((a, b) => a.date - b.date);
  }

  /** OKX's daily candles, newest first: pages older with `after`, and stops at `from` or once it holds as many as one
   * Binance page would. */
  async function okxHistory(code: string, from?: number): Promise<RawBar[]> {
    const instId = okxInstId(code);
    const bars = new Map<number, RawBar>();
    let after: number | undefined;
    for (let pages = 0; pages < 20; pages++) {
      const params: Record<string, string> = { instId, bar: '1D', limit: String(OKX_LIMIT) };
      if (after !== undefined) params.after = String(after);
      const rows = okxRows(await http.getJson(okx('/api/v5/market/history-candles', params), `history-candles ${instId}`, 1), 'history-candles').filter(Array.isArray) as unknown[][];
      for (const row of rows) {
        const bar = okxCandle(row, code);
        if (bar !== null && (from === undefined || bar.date >= from)) bars.set(bar.date, bar);
      }
      if (rows.length < OKX_LIMIT) break;
      const oldest = num(rows[rows.length - 1][0]);
      if (!Number.isFinite(oldest) || (after !== undefined && oldest >= after)) break;
      after = oldest;
      if (from !== undefined && oldest <= utcStart(from)) break;
      if (from === undefined && bars.size >= KLINE_LIMIT) break;
    }
    return [...bars.values()].sort((a, b) => a.date - b.date);
  }

  /** Binance's 24h tickers for the codes, or a throw that `liveQuotes` answers with OKX. */
  async function binanceQuotes(codes: readonly string[]): Promise<LiveQuote[]> {
    const bySymbol = new Map(codes.map((code) => [binanceSymbol(code), code]));
    const url = `${binance('/api/v3/ticker/24hr')}?symbols=${encodeURIComponent(JSON.stringify([...bySymbol.keys()]))}`;
    const body = await http.getJson(url, 'ticker/24hr', 1);
    if (!Array.isArray(body)) throw new ProviderError('format', 'Binance ticker/24hr returned no rows');
    const quotes: LiveQuote[] = [];
    for (const row of body.filter(isRow)) {
      const code = typeof row.symbol === 'string' ? bySymbol.get(row.symbol) : undefined;
      const closeTime = num(row.closeTime);
      if (code === undefined || !Number.isFinite(closeTime)) continue;
      quotes.push({
        code, timestamp: Math.floor(closeTime / 1000), open: num(row.openPrice), high: num(row.highPrice), low: num(row.lowPrice),
        close: num(row.lastPrice), volume: num(row.quoteVolume),
      });
    }
    return quotes;
  }

  /** OKX's whole SPOT ticker book in one call; `volCcy24h` is the quote-currency volume of a SPOT pair. */
  async function okxQuotes(codes: readonly string[]): Promise<LiveQuote[]> {
    const byInst = new Map(codes.map((code) => [okxInstId(code), code]));
    const rows = okxRows(await http.getJson(okx('/api/v5/market/tickers', { instType: 'SPOT' }), 'tickers', 1), 'tickers').filter(isRow);
    const quotes: LiveQuote[] = [];
    for (const row of rows) {
      const code = typeof row.instId === 'string' ? byInst.get(row.instId) : undefined;
      const ts = num(row.ts);
      if (code === undefined || !Number.isFinite(ts)) continue;
      quotes.push({
        code, timestamp: Math.floor(ts / 1000), open: num(row.open24h), high: num(row.high24h), low: num(row.low24h),
        close: num(row.last), volume: num(row.volCcy24h),
      });
    }
    return quotes;
  }

  return {
    id: 'crypto',
    concurrency: CRYPTO_CONCURRENCY,
    liveBatchSize: CRYPTO_LIVE_BATCH,
    get callsUsed() {
      return http.calls;
    },

    /** No IDX symbols: the pair serves only CC codes. */
    async listSymbols() {
      return [];
    },

    /**
     * Every USDT pair trading now on either exchange, as `${BASE}-USD.CC`: Binance's exchangeInfo first, OKX's SPOT
     * instruments beside it. One exchange failing still gives the other's pairs; both failing throws the first error.
     */
    async listMarketSymbols(market: ForeignMarket) {
      if (market !== 'CC') return [];
      const symbols: SymbolInfo[] = [];
      const seen = new Set<string>();
      const add = (base: unknown) => {
        if (typeof base !== 'string' || base === '') return;
        const code = `${base}-USD.CC`;
        if (seen.has(code) || !isCode(code)) return;
        seen.add(code);
        symbols.push({ code, name: `${base}-USD`, type: 'Currency', isin: null });
      };
      let firstError: unknown = null;
      try {
        const body = await http.getJson(binance('/api/v3/exchangeInfo'), 'exchangeInfo', 1);
        const rows = isRow(body) && Array.isArray(body.symbols) ? body.symbols.filter(isRow) : null;
        if (rows === null) throw new ProviderError('format', 'Binance exchangeInfo returned no symbol list');
        for (const row of rows) if (row.status === 'TRADING' && row.quoteAsset === QUOTE) add(row.baseAsset);
      } catch (e) {
        firstError = e;
      }
      try {
        const rows = okxRows(await http.getJson(okx('/api/v5/public/instruments', { instType: 'SPOT' }), 'instruments', 1), 'instruments').filter(isRow);
        for (const row of rows) if (row.state === 'live' && row.quoteCcy === QUOTE) add(row.baseCcy);
      } catch (e) {
        if (firstError !== null) throw firstError;
        throw e;
      }
      return symbols;
    },

    async history(code, from) {
      baseOf(code);
      try {
        return await binanceHistory(code, from);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        return okxHistory(code, from);
      }
    },

    async bulkDay() {
      return null;
    },

    async corpActions(): Promise<CorpAction[]> {
      return [];
    },

    async liveQuotes(codes) {
      if (codes.length === 0) return [];
      for (const code of codes) baseOf(code);
      try {
        return await binanceQuotes(codes);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        return okxQuotes(codes);
      }
    },
  };
}
