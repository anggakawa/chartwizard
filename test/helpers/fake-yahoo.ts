import type { FetchFn } from '../../src/main/providers/types';
import { YAHOO_BASE, YAHOO_COOKIE_URL } from '../../src/main/providers/yahoo';

type Row = Record<string, unknown>;

/** One traded (unadjusted) daily bar. `adjclose` defaults to the close, adjusted for splits only. */
export type YahooBar = { date: string; open: number; high: number; low: number; close: number; volume: number; adjclose?: number };
export type YahooSplit = { date: string; numerator: number; denominator: number };

/**
 * What the fake serves, keyed by Yahoo symbol (`BBCA.JK`, `^JKSE`): the traded `bars` and the `splits`, which the chart
 * endpoint applies the way Yahoo does (prices divided, volume multiplied, before each split); the screener's `quotes`; and
 * the quote endpoint's `live` rows. A symbol without bars answers 404. `noAdjClose` symbols (the index) have no adjclose.
 */
export type FakeYahooData = {
  bars: Record<string, YahooBar[]>;
  splits: Record<string, YahooSplit[]>;
  quotes: Row[];
  live: Record<string, Row>;
  noAdjClose: string[];
};

export type FakeYahoo = {
  data: FakeYahooData;
  /** Every request, in order. Tests may truncate it with `length = 0`. */
  requests: { url: URL; init?: RequestInit }[];
  /** Answers before the fake when it returns a Response; it may also throw, which simulates a network failure. */
  override: ((u: URL, init?: RequestInit) => Response | undefined) | null;
  /** Issues a new crumb, so the one a client holds is refused (401) from now on. */
  expireCrumb(): void;
  /** The crumb the fake accepts now. */
  readonly crumb: string;
  fetch: FetchFn;
};

const COOKIE = 'A3=fakesession';
/** 09:00 WIB of `date`, the timestamp Yahoo gives a daily bar of the IDX. */
export const sessionTs = (date: string): number => Date.parse(`${date}T02:00:00Z`) / 1000;

const header = (init: RequestInit | undefined, name: string): string | null => new Headers(init?.headers).get(name);

function chart(data: FakeYahooData, symbol: string, u: URL): Response {
  const bars = data.bars[symbol];
  if (bars === undefined) {
    return Response.json({ chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } }, { status: 404 });
  }
  const p1 = Number(u.searchParams.get('period1') ?? 0), p2 = Number(u.searchParams.get('period2') ?? Infinity);
  const shown = bars.filter(b => sessionTs(b.date) >= p1 && sessionTs(b.date) < p2);
  const splits = data.splits[symbol] ?? [];
  const factor = (date: string) => splits.filter(s => s.date > date).reduce((f, s) => f * (s.numerator / s.denominator), 1);
  const adj = (b: YahooBar, x: number) => x / factor(b.date);
  const result: Row = {
    meta: { symbol, exchangeName: 'JKT', gmtoffset: 25200, timezone: 'WIB' },
    timestamp: shown.map(b => sessionTs(b.date)),
    indicators: {
      quote: [{
        open: shown.map(b => adj(b, b.open)), high: shown.map(b => adj(b, b.high)), low: shown.map(b => adj(b, b.low)),
        close: shown.map(b => adj(b, b.close)), volume: shown.map(b => b.volume * factor(b.date)),
      }],
      ...(data.noAdjClose.includes(symbol) ? {} : { adjclose: [{ adjclose: shown.map(b => adj(b, b.adjclose ?? b.close)) }] }),
    },
  };
  if (splits.length > 0) {
    result.events = { splits: Object.fromEntries(splits.map(s => [String(sessionTs(s.date)), { date: sessionTs(s.date), numerator: s.numerator, denominator: s.denominator, splitRatio: `${s.numerator}:${s.denominator}` }])) };
  }
  return Response.json({ chart: { result: [result], error: null } });
}

/** An in-memory Yahoo Finance answering the session handshake and the chart, screener and quote endpoints from `data`. */
export function createFakeYahoo(data: FakeYahooData): FakeYahoo {
  let crumbNo = 1;
  const crumb = () => `crumb${crumbNo}`;
  const authorised = (u: URL, init?: RequestInit) => header(init, 'cookie') === COOKIE && u.searchParams.get('crumb') === crumb();
  const unauthorised = () => Response.json({ finance: { result: null, error: { code: 'Unauthorized', description: 'Invalid Crumb' } } }, { status: 401 });

  function serve(u: URL, init?: RequestInit): Response {
    if (u.href === new URL(YAHOO_COOKIE_URL).href) return new Response('Not Found', { status: 404, headers: { 'Set-Cookie': `${COOKIE}; Domain=.yahoo.com; Path=/; Secure` } });
    if (u.origin !== new URL(YAHOO_BASE).origin) return new Response('Not Found', { status: 404 });
    const path = u.pathname;
    if (path === '/v1/test/getcrumb') return header(init, 'cookie') === COOKIE ? new Response(crumb()) : new Response('Unauthorized', { status: 401 });
    if (path.startsWith('/v8/finance/chart/')) return chart(data, decodeURIComponent(path.slice('/v8/finance/chart/'.length)), u);
    if (path === '/v1/finance/screener') {
      if (!authorised(u, init)) return unauthorised();
      const q = JSON.parse(String(init?.body)) as { size: number; offset: number };
      const quotes = data.quotes.slice(q.offset, q.offset + q.size);
      return Response.json({ finance: { result: [{ start: q.offset, count: quotes.length, total: data.quotes.length, quotes }], error: null } });
    }
    if (path === '/v7/finance/quote') {
      if (!authorised(u, init)) return unauthorised();
      const symbols = u.searchParams.get('symbols')?.split(',') ?? [];
      return Response.json({ quoteResponse: { result: symbols.flatMap(s => (data.live[s] ? [data.live[s]] : [])), error: null } });
    }
    return new Response('Not Found', { status: 404 });
  }

  const fake: FakeYahoo = {
    data,
    requests: [],
    override: null,
    expireCrumb: () => { crumbNo++; },
    get crumb() { return crumb(); },
    fetch: async (url, init) => {
      const u = new URL(url);
      fake.requests.push({ url: u, init });
      return fake.override?.(u, init) ?? serve(u, init);
    },
  };
  return fake;
}

/** One screener row of an IDX stock. */
export function screenerRow(code: string, over: Row = {}): Row {
  return {
    symbol: `${code}.JK`, exchange: 'JKT', quoteType: 'EQUITY', longName: `PT ${code} Tbk`, shortName: `${code} Tbk`,
    marketCap: 1e14, epsTrailingTwelveMonths: 100, trailingAnnualDividendYield: 0.03, ...over,
  };
}

/** One quote endpoint row, quoted at `ts` (Unix seconds). */
export function quoteRow(symbol: string, ts: number, close: number, over: Row = {}): Row {
  return {
    symbol, regularMarketTime: ts, regularMarketOpen: close, regularMarketDayHigh: close + 10, regularMarketDayLow: close - 10,
    regularMarketPrice: close, regularMarketVolume: 1_000_000, ...over,
  };
}
