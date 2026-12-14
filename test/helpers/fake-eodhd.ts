import type { FetchFn } from '../../src/main/providers/types';

type Rows = Record<string, unknown>[];

/**
 * What the fake serves. `history` is keyed by EODHD symbol (`BBCA.JK`, `JKSE.INDX`); `bulk`, `splits` and `dividends` by `YYYY-MM-DD`;
 * `screener` holds the screener endpoint's rows in market-cap order (none when absent); `live` the `real-time` rows by EODHD symbol.
 */
export type FakeData = {
  symbols: Rows;
  history: Record<string, Rows>;
  bulk: Record<string, Rows>;
  splits: Record<string, Rows>;
  dividends: Record<string, Rows>;
  screener?: Rows;
  live?: Record<string, Rows>;
  /** The `exchange-symbol-list` rows of the US and crypto markets (none when absent). */
  marketSymbols?: Partial<Record<'US' | 'CC', Rows>>;
};

export type FakeEodhd = {
  data: FakeData;
  /** Every requested URL, in request order. Tests may truncate it with `length = 0`. */
  requests: URL[];
  /** Answers a request before the fake does when it returns a Response; it may also throw, which simulates a network failure. */
  override: ((u: URL) => Response | undefined) | null;
  fetch: FetchFn;
};

const EOD_PREFIX = '/api/eod/';
const LIVE_PREFIX = '/api/real-time/';

const entry = (table: Record<string, Rows>, key: string | null): Rows | undefined =>
  key !== null && Object.hasOwn(table, key) ? table[key] : undefined;

/**
 * The screener rows a `filters` parameter keeps: `exchange =` matches the row's `exchange` case-insensitively (so `us` finds
 * rows tagged `US`), and `market_capitalization >=` keeps the rows at or above the value. Other filters are ignored.
 */
function screenerMatches(rows: Rows, filters: string | null): Rows {
  if (filters === null) return rows;
  let kept = rows;
  for (const [field, op, value] of JSON.parse(filters) as [string, string, unknown][]) {
    if (field === 'exchange' && op === '=') kept = kept.filter((row) => String(row.exchange).toLowerCase() === String(value).toLowerCase());
    if (field === 'market_capitalization' && op === '>=') kept = kept.filter((row) => Number(row.market_capitalization) >= Number(value));
  }
  return kept;
}

function serve(data: FakeData, u: URL): Response {
  const path = u.pathname;
  if (path === '/api/exchange-symbol-list/JK') return Response.json(data.symbols);
  if (path === '/api/exchange-symbol-list/US') return Response.json(data.marketSymbols?.US ?? []);
  if (path === '/api/exchange-symbol-list/CC') return Response.json(data.marketSymbols?.CC ?? []);
  if (path.startsWith(EOD_PREFIX)) {
    const rows = entry(data.history, decodeURIComponent(path.slice(EOD_PREFIX.length)));
    if (rows === undefined) return new Response('Ticker Not Found.', { status: 404 });
    const from = u.searchParams.get('from');
    return Response.json(from === null ? rows : rows.filter((row) => String(row.date) >= from));
  }
  if (path === '/api/eod-bulk-last-day/JK') {
    const type = u.searchParams.get('type');
    const table = type === 'splits' ? data.splits : type === 'dividends' ? data.dividends : data.bulk;
    return Response.json(entry(table, u.searchParams.get('date')) ?? []);
  }
  if (path.startsWith(LIVE_PREFIX)) {
    // EODHD answers one symbol with an object and several with an array.
    const symbols = [decodeURIComponent(path.slice(LIVE_PREFIX.length)), ...(u.searchParams.get('s')?.split(',') ?? [])];
    const rows = symbols.flatMap((symbol) => entry(data.live ?? {}, symbol) ?? []);
    return Response.json(rows.length === 1 ? rows[0] : rows);
  }
  if (path === '/api/screener') {
    const rows = screenerMatches(data.screener ?? [], u.searchParams.get('filters'));
    const sorted = u.searchParams.get('sort')?.endsWith('.asc') ? [...rows].reverse() : rows;
    const offset = Number(u.searchParams.get('offset') ?? 0), limit = Number(u.searchParams.get('limit') ?? 50);
    return Response.json({ data: sorted.slice(offset, offset + limit) });
  }
  return new Response('Not Found', { status: 404 });
}

/** An in-memory EODHD that answers the endpoints the sync and the company snapshot use from `data`. */
export function createFakeEodhd(data: FakeData): FakeEodhd {
  const fake: FakeEodhd = {
    data,
    requests: [],
    override: null,
    fetch: async (url) => {
      const u = new URL(url);
      fake.requests.push(u);
      const res = fake.override?.(u);
      return res ?? serve(fake.data, u);
    },
  };
  return fake;
}
