import { INDEX_CODE } from '../../src/shared/data-types';
import { marketOf } from '../../src/shared/markets';
import type { Db } from '../../src/main/db/open';
import { openDb } from '../../src/main/db/open';
import { setSetting } from '../../src/main/db/settings';
import type { Log } from '../../src/main/log';
import { createEodhdProvider } from '../../src/main/providers/eodhd';
import type { DataProvider } from '../../src/main/providers/types';
import { backfillPending } from '../../src/main/sync/backfill';
import { createCtx } from '../../src/main/sync/context';
import type { SyncCtx, SyncDeps, SyncOptions } from '../../src/main/sync/context';
import { refreshSymbols } from '../../src/main/sync/symbols';
import { createFakeEodhd } from './fake-eodhd';
import type { FakeEodhd } from './fake-eodhd';

export const TOKEN = 'SECRET123';
/** 18:00 WIB on Monday 2026-10-12: the session has closed. */
export const NOW = new Date('2026-10-12T11:00:00.000Z');
export const BASE_DATES: readonly string[] = ['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];
/** Close on `BASE_DATES[0]` per EODHD symbol; each later base date adds 10. Stock order everywhere is BBCA, TLKM, ASII. */
export const FIRST_CLOSE: Readonly<Record<string, number>> = { 'JKSE.INDX': 7000, 'BBCA.JK': 7500, 'TLKM.JK': 3000, 'ASII.JK': 5000 };

const STOCK_SYMBOLS = ['BBCA.JK', 'TLKM.JK', 'ASII.JK'] as const;
const bare = (symbol: string): string => symbol.replace(/\.JK$/, '');
/** The index reports zero volume, as it did before 2019. */
const indexOver = (symbol: string): Record<string, unknown> => (symbol === INDEX_CODE ? { volume: 0 } : {});

/** One `/api/eod/<SYM>` row. */
export function eodRow(date: string, close: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { date, open: close, high: close + 10, low: close - 10, close, adjusted_close: close, volume: 1_000_000, ...over };
}

/** One `/api/eod-bulk-last-day/JK` row. */
export function bulkRow(code: string, date: string, close: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { code, exchange_short_name: 'JK', ...eodRow(date, close), ...over };
}

/** One `/api/real-time/<SYM>` row, quoted at `ts` (Unix seconds). */
export function liveRow(symbol: string, ts: number, close: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { code: symbol, timestamp: ts, gmtoffset: 0, open: close, high: close + 10, low: close - 10, close, volume: 1_000_000, previousClose: close, change: 0, change_p: 0, ...over };
}

/** One `/api/exchange-symbol-list/JK` row. */
export function symbolRow(code: string, type = 'Common Stock'): Record<string, unknown> {
  return { Code: code, Name: `${code} Tbk`, Country: 'Indonesia', Exchange: 'JK', Currency: 'IDR', Type: type, Isin: `ID${code}` };
}

/**
 * The provider with the US and crypto history the fake does not hold answered empty and free, instead of a 404 request. The
 * foreign-bars step then makes no request and stores no bar for the benchmarks and pairs every full run adds, so the runs that
 * predate the US and crypto universes keep their call counts and failures. A test that gives the fake a foreign history (say
 * `fake.data.history['GSPC.INDX']`) gets real requests for that code.
 */
export function withoutForeignBars(provider: DataProvider, fake: FakeEodhd): DataProvider {
  return new Proxy(provider, {
    get: (target, key) =>
      key === 'history'
        ? (code: string, from?: number) =>
            marketOf(code) === 'IDX' || Object.hasOwn(fake.data.history, code) ? target.history(code, from) : Promise.resolve([])
        : Reflect.get(target, key, target),
  });
}

export type Env = {
  db: Db;
  fake: FakeEodhd;
  provider: DataProvider;
  /** Tests may reassign `deps.now` before calling `ctx()` to simulate a sync during the session. */
  deps: SyncDeps;
  /** Every log line as `${level} ${msg}`. */
  logs: string[];
  ctx(opts?: SyncOptions): SyncCtx;
  /** Appends a bar dated `date` to all four histories (and, unless `bulk` is false, the stocks' bulk rows for that date). */
  addTradingDay(date: string, o?: { bulk?: boolean; close?: Record<string, number> }): void;
  /** The `/api/eod/<symbol>` requests. */
  eod(symbol: string): URL[];
};

/** A fresh in-memory database and a fake EODHD with BBCA, TLKM, ASII and a warrant, each with bars on `BASE_DATES`. */
export function makeEnv(): Env {
  const history: Record<string, Record<string, unknown>[]> = {};
  for (const [symbol, first] of Object.entries(FIRST_CLOSE)) {
    history[symbol] = BASE_DATES.map((date, i) => eodRow(date, first + 10 * i, indexOver(symbol)));
  }
  const fake = createFakeEodhd({
    symbols: [...STOCK_SYMBOLS.map((symbol) => symbolRow(bare(symbol))), symbolRow('XWAR', 'Warrant')],
    history,
    bulk: {},
    splits: {},
    dividends: {},
    marketSymbols: { US: [], CC: [] },
    screener: STOCK_SYMBOLS.map((symbol, i) => ({
      code: bare(symbol), name: `${bare(symbol)} Tbk`, exchange: 'JK', market_capitalization: (3 - i) * 1e14, earnings_share: 100, dividend_yield: 0.03,
      sector: 'Financial Services', industry: 'Banks',
    })),
  });
  const eodhd = createEodhdProvider({ token: TOKEN, fetch: fake.fetch, sleep: async () => {} });
  const provider = withoutForeignBars(eodhd, fake);
  const logs: string[] = [];
  const log: Log = {
    info: (msg) => {
      logs.push(`info ${msg}`);
    },
    warn: (msg) => {
      logs.push(`warn ${msg}`);
    },
    error: (msg) => {
      logs.push(`error ${msg}`);
    },
  };
  const deps: SyncDeps = { db: openDb(':memory:'), provider, now: () => NOW, log };
  // The US membership is refreshed weekly; existing runs start inside the week, so they make no US membership request.
  setSetting(deps.db, 'universe.US.at', NOW.toISOString());

  return {
    db: deps.db,
    fake,
    provider,
    deps,
    logs,
    ctx: (opts) => createCtx(deps, opts),
    addTradingDay(date, o = {}) {
      const closes = new Map<string, number>();
      for (const symbol of Object.keys(FIRST_CLOSE)) {
        const rows = (fake.data.history[symbol] ??= []);
        const last = rows.at(-1);
        const close = o.close?.[symbol] ?? (last === undefined ? FIRST_CLOSE[symbol] : Number(last.close) + 10);
        rows.push(eodRow(date, close, indexOver(symbol)));
        closes.set(symbol, close);
      }
      if (o.bulk !== false) fake.data.bulk[date] = STOCK_SYMBOLS.map((symbol) => bulkRow(bare(symbol), date, closes.get(symbol) as number));
    },
    eod: (symbol) => fake.requests.filter((u) => u.pathname === `/api/eod/${symbol}`),
  };
}

/** `makeEnv()` after a complete first sync (symbols and backfill), with the request log cleared. */
export async function backfilledEnv(): Promise<Env> {
  const env = makeEnv();
  await refreshSymbols(env.ctx());
  await backfillPending(env.ctx());
  env.fake.requests.length = 0;
  return env;
}
