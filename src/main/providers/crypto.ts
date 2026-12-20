// The crypto market's prices: Binance first, OKX when Binance lacks the pair or fails, both the exchanges' public REST
// endpoints (no key, no account). Every pair maps to the app's `${BASE}-USD.CC` code and is the USDT market; volume is the
// quote (dollar) volume, which is what a crypto book counts as traded value.
import type { CorpAction, RawBar, SymbolInfo } from '../../shared/data-types';
import { minuteKey } from '../../shared/bar-time';
import { isCode } from '../../shared/codes';
import { coinOf, unixOf, utcDay } from '../../shared/crypto-live';
import { INTRADAY, type IntradayTf } from '../../shared/intraday';
import type { ForeignMarket } from '../../shared/markets';
import type { Bar } from '../../shared/types';
import { fromYmd, toYmd } from '../sync/dates';
import { createHttp } from './http';
import { pacedFetch } from './pace';
import { ProviderError } from './types';
import type { DataProvider, FetchFn, IntradayBars, LiveQuote, TakerBar } from './types';

export const BINANCE_BASE = 'https://api.binance.com';
export const OKX_BASE = 'https://www.okx.com';
/** The most daily bars one Binance kline request returns. */
const KLINE_LIMIT = 1000;
/** The most candles one OKX history request returns. */
const OKX_LIMIT = 100;
/** OKX's UTC day. Its plain `1D` opens at 00:00 in Hong Kong (16:00 UTC the day before), so its bars would be another day's. */
const OKX_DAY = '1Dutc';
/** Sliding-window request cap: well under Binance's weight budget and OKX's per-second limit. */
export const CRYPTO_MAX_PER_MIN = 120;
/** The most candles OKX's recent-candles request returns, and how far back that endpoint reaches. */
const OKX_RECENT_LIMIT = 300;
const OKX_RECENT_BARS = 1440;
/** How many intraday bars a chart gets from Binance: three requests, sent together. */
const INTRADAY_PAGES = 3;
/** How many intervals old the newest bar may be before the pair counts as no longer traded. */
const STALE_BARS = 10;
/** Tries for a chart someone is waiting on: a blocked Binance must reach OKX in seconds, not after a minute of retries. */
const INTRADAY_TRIES = 2;
/** The two exchanges' names for the app's timeframes. */
export const BINANCE_INTERVAL: Readonly<Record<IntradayTf, string>> = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h' };
export const OKX_BAR: Readonly<Record<IntradayTf, string>> = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H' };
const WIB_OFFSET_S = 7 * 3600;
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
  now?: () => number;
};

type Row = Record<string, unknown>;

export const isRow = (x: unknown): x is Row => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A finite number from a wire value, or NaN: numbers arrive as strings, and `Number('')` would be 0. */
export function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

/**
 * The coin of a CC code: `BTC-USD.CC` → `BTC`. EODHD tells coins that share a ticker apart by a number of four digits or more
 * (`TON11419`, `UNI7083`), which is dropped; a shorter one is the coin's own name (`C98`, `API3`), and `C` is another coin.
 */
function baseOf(code: string): string {
  if (!code.endsWith('.CC')) throw new ProviderError('format', `Crypto prices have no ${code}: only CC pairs`);
  const base = code.split('-')[0].replace(/(?<=[A-Z])\d{4,}$/, '');
  if (base === '' || !isCode(`${base}-USD.CC`)) throw new ProviderError('format', `Crypto prices have no ${code}`);
  return base;
}

export const binanceSymbol = (code: string): string => `${baseOf(code)}${QUOTE}`;
export const okxInstId = (code: string): string => `${baseOf(code)}-${QUOTE}`;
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
  // OKX stamps a candle with its open: 00:00 UTC of the day it belongs to, for the `OKX_DAY` bar.
  const date = toYmd(new Date(ts).toISOString().slice(0, 10));
  const quoteVol = row.length > 6 ? num(row[6]) : Number.NaN;
  const volume = Number.isFinite(quoteVol) ? quoteVol : num(row[5]);
  return { code, date, open, high, low, close, adjClose: close, volume: Number.isFinite(volume) ? volume : 0 };
}

/** A candle's numbers as an intraday bar keyed on the WIB clock, or null when one is unusable. Volume is in dollars, as a day bar's is. */
export function cryptoBar(openMs: unknown, o: unknown, h: unknown, l: unknown, c: unknown, quoteVol: unknown): Bar | null {
  const [ms, open, high, low, close, v] = [openMs, o, h, l, c, quoteVol].map(num);
  if (![ms, open, high, low, close].every(Number.isFinite) || !(close > 0)) return null;
  return { t: minuteKey(Math.floor(ms / 1000), WIB_OFFSET_S), o: open, h: high, l: low, c: close, v: Number.isFinite(v) ? v : 0 };
}

/** The dollars bought and sold by the side that started the trade: a kline's taker buy volume, and the rest of its volume. */
function takerOf(row: readonly unknown[], t: number): TakerBar | null {
  const total = num(row[7]), buy = num(row[10]);
  return Number.isFinite(total) && Number.isFinite(buy) ? { t, buy, sell: Math.max(0, total - buy) } : null;
}

const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The one error of a coin neither exchange gave: they do not trade it, or they could not be read. */
export function neitherServed(code: string, first: unknown, second: unknown): ProviderError {
  const unlisted = (e: unknown): boolean => e instanceof ProviderError && e.kind === 'http' && (e.status === 400 || /51001|doesn't exist|not trading/.test(e.message));
  if (unlisted(first) && unlisted(second)) return new ProviderError('http', `Neither Binance nor OKX trades ${coinOf(code)} against USDT`);
  return new ProviderError('network', `Binance and OKX could not be read. Binance: ${textOf(first)}. OKX: ${textOf(second)}`);
}

/** OKX answers 200 with its own code string: anything but '0' is that endpoint failing. */
export function okxRows(body: unknown, label: string): unknown[] {
  if (!isRow(body)) throw new ProviderError('format', `OKX ${label} returned no data list`);
  if (body.code !== undefined && String(body.code) !== '0') throw new ProviderError('http', `OKX ${label}: ${String(body.msg || body.code)} (${String(body.code)})`);
  if (!Array.isArray(body.data)) throw new ProviderError('format', `OKX ${label} returned no data list`);
  return body.data;
}

export function createCryptoProvider(o: CryptoOptions = {}): DataProvider {
  const rawFetch: FetchFn = o.fetch ?? ((url) => globalThis.fetch(url));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxPerMin = o.rateLimitPerMinute ?? (o.fetch === undefined ? CRYPTO_MAX_PER_MIN : 0);
  const now = o.now ?? Date.now;
  const paced = pacedFetch(rawFetch, maxPerMin, sleep);
  const http = createHttp({ name: 'Crypto', fetch: paced, sleep: o.sleep, secrets: [] });
  const quick = createHttp({ name: 'Crypto', fetch: paced, sleep: o.sleep, secrets: [], maxTries: INTRADAY_TRIES });

  const urlOn = (base: string) => (path: string, params: Record<string, string> = {}): string => {
    const u = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value);
    return u.toString();
  };
  const binance = urlOn(o.binanceBaseUrl ?? BINANCE_BASE);
  const okx = urlOn(o.okxBaseUrl ?? OKX_BASE);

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
      const params: Record<string, string> = { instId, bar: OKX_DAY, limit: String(OKX_LIMIT) };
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

  /** The newest klines of an interval, `pages` requests side by side, as the rows Binance sends, oldest first. */
  async function binanceRows(code: string, interval: string, seconds: number, pages: number): Promise<(readonly unknown[])[]> {
    const symbol = binanceSymbol(code);
    const spanMs = KLINE_LIMIT * seconds * 1000;
    // The grid starts after the newest bar, so the pages meet exactly and the forming bar is in the last one.
    const end = (Math.floor(now() / 1000 / seconds) + 1) * seconds * 1000;
    const answers = await Promise.all(Array.from({ length: pages }, (_, i) => quick.getJson(binance('/api/v3/klines', {
      symbol, interval, limit: String(KLINE_LIMIT), startTime: String(end - (pages - i) * spanMs), endTime: String(end - (pages - i - 1) * spanMs - 1),
    }), `klines ${symbol} ${interval}`, 1)));
    return answers.flatMap((body) => {
      if (!Array.isArray(body)) throw new ProviderError('format', `Binance klines ${symbol} returned no rows`);
      return body.filter(Array.isArray) as unknown[][];
    });
  }

  async function binanceIntraday(code: string, tf: IntradayTf): Promise<IntradayBars> {
    const bars: Bar[] = [], flow: TakerBar[] = [];
    for (const row of await binanceRows(code, BINANCE_INTERVAL[tf], INTRADAY[tf].seconds, INTRADAY_PAGES)) {
      const bar = cryptoBar(row[0], row[1], row[2], row[3], row[4], row[7]);
      if (bar === null) continue;
      bars.push(bar);
      const taker = takerOf(row, bar.t);
      if (taker !== null) flow.push(taker);
    }
    return { bars, asOf: Math.floor(now() / 1000), venue: 'binance', flow };
  }

  /** OKX's recent candles, newest first, older pages with `after`, as far back as that endpoint goes. */
  async function okxIntraday(code: string, tf: IntradayTf): Promise<IntradayBars> {
    const instId = okxInstId(code);
    const bars = new Map<number, Bar>();
    let after: number | undefined;
    while (bars.size < OKX_RECENT_BARS) {
      const params: Record<string, string> = { instId, bar: OKX_BAR[tf], limit: String(OKX_RECENT_LIMIT), ...(after === undefined ? {} : { after: String(after) }) };
      const rows = okxRows(await quick.getJson(okx('/api/v5/market/candles', params), `candles ${instId}`, 1), 'candles').filter(Array.isArray) as unknown[][];
      for (const row of rows) {
        const bar = cryptoBar(row[0], row[1], row[2], row[3], row[4], row[7]);
        if (bar !== null) bars.set(bar.t, bar);
      }
      const oldest = num(rows.at(-1)?.[0]);
      if (rows.length < OKX_RECENT_LIMIT || !Number.isFinite(oldest) || (after !== undefined && oldest >= after)) break;
      after = oldest;
    }
    return { bars: [...bars.values()].sort((a, b) => a.t - b.t), asOf: Math.floor(now() / 1000), venue: 'okx' };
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
      return http.calls + quick.calls;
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

    async intraday(code, tf) {
      baseOf(code);
      let first: unknown;
      try {
        const r = await binanceIntraday(code, tf);
        // Binance still answers for a pair it stopped trading, with nothing recent; a quiet one gets an empty bar each interval.
        const newest = r.bars.at(-1);
        if (newest !== undefined && now() / 1000 - unixOf(newest.t) < STALE_BARS * INTRADAY[tf].seconds) return r;
        first = new ProviderError('http', `Binance is not trading ${binanceSymbol(code)}`);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        first = e;
      }
      try {
        return await okxIntraday(code, tf);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        throw neitherServed(code, first, e);
      }
    },

    async venueOf(code) {
      const symbol = binanceSymbol(code), instId = okxInstId(code);
      let first: unknown;
      try {
        const body = await quick.getJson(binance('/api/v3/exchangeInfo', { symbol }), `symbol ${symbol}`, 1);
        const found: unknown = isRow(body) && Array.isArray(body.symbols) ? body.symbols[0] : undefined;
        if (isRow(found) && found.status === 'TRADING') return 'binance';
        first = new ProviderError('http', `Binance is not trading ${symbol}`);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        first = e;
      }
      try {
        const rows = okxRows(await quick.getJson(okx('/api/v5/public/instruments', { instType: 'SPOT', instId }), `instrument ${instId}`, 1), 'instruments');
        if (rows.some((r) => isRow(r) && r.state === 'live')) return 'okx';
        throw new ProviderError('http', `OKX is not trading ${instId}`);
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        throw neitherServed(code, first, e);
      }
    },

    async takerDays(code) {
      baseOf(code);
      try {
        const rows = await binanceRows(code, '1d', 86_400, 2);
        const days = rows.flatMap((row) => {
          const openMs = num(row[0]);
          return Number.isFinite(openMs) ? (takerOf(row, utcDay(openMs)) ?? []) : [];
        });
        return days.length > 0 ? days : null;
      } catch (e) {
        if (e instanceof ProviderError && e.status === 400) return null;
        throw e;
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
