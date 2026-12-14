import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BULK_COST, createEodhdProvider, EODHD_BASE } from '../../../src/main/providers/eodhd';
import { createFakeEodhd } from '../../helpers/fake-eodhd';
import { eodRow } from '../../helpers/sync-env';

const fixture = (name: string): URL => new URL(`../../fixtures/eodhd/${name}`, import.meta.url);

/** Serves the fixture that matches the request path (and, for bulk, the date and type), else an empty array. */
function route(u: URL): unknown {
  let name: string | null = null;
  if (u.pathname === '/api/exchange-symbol-list/JK') name = 'exchange-symbol-list-JK.json';
  else if (u.pathname === '/api/eod/BBCA.JK') name = 'eod-BBCA.JK.json';
  else if (u.pathname === '/api/eod-bulk-last-day/JK') {
    const type = u.searchParams.get('type');
    name = `eod-bulk-last-day-JK-${u.searchParams.get('date')}${type ? `-${type}` : ''}.json`;
  }
  return name !== null && existsSync(fixture(name)) ? JSON.parse(readFileSync(fixture(name), 'utf8')) : [];
}

/** A provider whose fetch records every requested URL in `urls` and answers with `respond`. */
function make(respond: (u: URL) => Response = (u) => Response.json(route(u))) {
  const urls: URL[] = [];
  const fetch = vi.fn(async (url: string) => {
    const u = new URL(url);
    urls.push(u);
    return respond(u);
  });
  const p = createEodhdProvider({ token: 'SECRET123', fetch, sleep: async () => {} });
  return { p, urls };
}

/** One daily row with every field valid; `over` replaces fields (or, with `undefined`, removes them). */
const bar = (over: Record<string, unknown> = {}) => ({
  date: '2026-10-08', open: 100, high: 110, low: 90, close: 105, adjusted_close: 105, volume: 1000, ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createEodhdProvider', () => {
  it('exports the documented constants and id', () => {
    expect([EODHD_BASE, BULK_COST]).toEqual(['https://eodhd.com/api', 100]);
    expect(make().p.id).toBe('eodhd');
  });

  it('listSymbols maps fields and rejects rows from other exchanges', async () => {
    const { p, urls } = make();
    expect(await p.listSymbols()).toEqual([
      { code: 'BBCA', name: 'Bank Central Asia Tbk', type: 'Common Stock', isin: 'ID1000109507' },
      { code: 'TLKM', name: 'Telkom Indonesia (Persero) Tbk', type: 'Common Stock', isin: 'ID1000129000' },
      { code: 'XETF', name: 'Example ETF', type: 'ETF', isin: null },
      { code: 'XWAR', name: 'Example Warrant', type: 'Warrant', isin: null }]);
    expect(urls[0].pathname).toBe('/api/exchange-symbol-list/JK');
    expect([urls[0].searchParams.get('api_token'), urls[0].searchParams.get('fmt')]).toEqual(['SECRET123', 'json']);
  });

  it('numeric strings parse, NA, null or empty prices drop the row, NA volume becomes 0', async () => {
    const { p, urls } = make();
    const rows = await p.history('BBCA', 20150101);
    expect(urls[0].pathname).toBe('/api/eod/BBCA.JK');
    expect(urls[0].searchParams.get('from')).toBe('2015-01-01');
    expect(rows.map(r => r.date)).toEqual([20261008, 20261009, 20261010, 20261013]);
    expect(rows[1]).toEqual({ code: 'BBCA', date: 20261009, open: 7703, high: 7772, low: 7588, close: 7662, adjClose: 7662, volume: 65532290 });
    expect(rows[3].volume).toBe(0);
  });

  it('a price that is blank, whitespace, null, missing or not finite is dropped, never stored as 0', async () => {
    const bad = [
      bar({ open: '   ' }), bar({ close: null }), bar({ adjusted_close: undefined }), bar({ low: 'abc' }),
      bar({ high: 'Infinity' }), bar({ close: true }), bar({ open: [] }), bar({ high: {} }),
    ];
    const { p } = make(() => Response.json([...bad, bar({ date: '2026-10-09' })]));
    expect((await p.history('BBCA')).map(r => r.date)).toEqual([20261009]);
  });

  it('a JSON number that overflows to Infinity drops the row', async () => {
    const body = `[${JSON.stringify(bar()).replace('"open":100', '"open":1e999')}, ${JSON.stringify(bar({ date: '2026-10-09' }))}]`;
    const { p } = make(() => new Response(body));
    expect((await p.history('BBCA')).map(r => r.date)).toEqual([20261009]);
  });

  it('a volume that is null, blank, missing or not numeric becomes 0, a valid string volume parses', async () => {
    const volumes = [null, '', '  ', undefined, 'n/a', ' 250 '];
    const { p } = make(() => Response.json(volumes.map((volume, i) => bar({ date: `2026-10-0${i + 1}`, volume }))));
    expect((await p.history('BBCA')).map(r => r.volume)).toEqual([0, 0, 0, 0, 0, 250]);
  });

  it('a row whose date is missing, not a string or not YYYY-MM-DD is dropped', async () => {
    const dates = [undefined, null, 20261008, '2026-10-8', '08/10/2026', '', '2026-10-09'];
    const { p } = make(() => Response.json(dates.map(date => bar({ date }))));
    expect((await p.history('BBCA')).map(r => r.date)).toEqual([20261009]);
  });

  it('array elements that are not objects are skipped instead of crashing the parse', async () => {
    const { p } = make(() => Response.json([null, 7, 'x', [], bar()]));
    expect((await p.history('BBCA')).map(r => r.date)).toEqual([20261008]);
  });

  it('history keeps JKSE.INDX unsuffixed, stores it under that code and omits from when not given', async () => {
    const { p, urls } = make(() => Response.json([bar()]));
    const rows = await p.history('JKSE.INDX');
    expect(urls[0].pathname).toBe('/api/eod/JKSE.INDX');
    expect(urls[0].searchParams.has('from')).toBe(false);
    expect(rows.map(r => r.code)).toEqual(['JKSE.INDX']);
  });

  it('.JK suffix enforcement: history rejects a code that already has a suffix', async () => {
    const { p, urls } = make();
    await expect(p.history('BBCA.JK')).rejects.toThrow(/bare IDX code/);
    await expect(p.history('BBCA.JK')).rejects.toThrow('history expects a bare IDX code, got BBCA.JK');
    expect(urls).toHaveLength(0);
  });

  it('bulkDay keeps only JK rows dated the requested day and never sends symbols', async () => {
    const { p, urls } = make();
    const rows = await p.bulkDay(20261012);
    expect(rows?.map(r => [r.code, r.date, r.close])).toEqual([['BBCA', 20261012, 3678], ['TLKM', 20261012, 7616]]);
    expect(urls[0].pathname).toBe('/api/eod-bulk-last-day/JK');
    expect(urls[0].searchParams.get('date')).toBe('2026-10-12');
    expect(urls[0].searchParams.has('symbols')).toBe(false);
    expect(urls[0].searchParams.has('type')).toBe(false);
  });

  it('bulkDay applies the same numeric parsing and drops rows without a code', async () => {
    const row = (over: Record<string, unknown>) => bar({ code: 'BBCA', exchange_short_name: 'JK', date: '2026-10-12', ...over });
    const { p } = make(() => Response.json([
      row({ code: 'TLKM', close: '3040' }), row({ code: 'ASII', close: 'NA' }), row({ code: 'BMRI', volume: null }),
      row({ code: '' }), row({ code: undefined }), row({ code: 42 })]));
    const rows = await p.bulkDay(20261012);
    expect(rows?.map(r => [r.code, r.close, r.volume])).toEqual([['TLKM', 3040, 1000], ['BMRI', 105, 0]]);
  });

  it('corpActions merges splits and dividends for JK rows on that day', async () => {
    const { p, urls } = make();
    expect(await p.corpActions(20261012)).toEqual([
      { code: 'TLKM', date: 20261012, type: 'split', value: '5.000000/1.000000' },
      { code: 'BBCA', date: 20261012, type: 'dividend', value: '55.00000' }]);
    expect(urls.map(u => u.searchParams.get('type'))).toEqual(['splits', 'dividends']);
    expect(urls.map(u => u.searchParams.get('date'))).toEqual(['2026-10-12', '2026-10-12']);
  });

  it('corpActions stringifies a numeric dividend and keeps a row with a null, blank or missing value as ""', async () => {
    const row = (over: Record<string, unknown>) => ({ code: 'BBCA', exchange: 'JK', date: '2026-10-12', ...over });
    const { p } = make((u) => Response.json(u.searchParams.get('type') === 'splits'
      ? [row({ split: null }), row({ split: '' }), row({}), row({ code: 'TLKM', split: '2.0/1.0' })]
      : [row({ dividend: 55 }), row({ dividend: null }), row({ dividend: '  ' }), row({ dividends: '9' })]));
    const action = (type: 'split' | 'dividend', code: string, value: string) => ({ code, date: 20261012, type, value });
    expect(await p.corpActions(20261012)).toEqual([
      action('split', 'BBCA', ''), action('split', 'BBCA', ''), action('split', 'BBCA', ''), action('split', 'TLKM', '2.0/1.0'),
      action('dividend', 'BBCA', '55'), action('dividend', 'BBCA', ''), action('dividend', 'BBCA', ''), action('dividend', 'BBCA', '')]);
  });

  it('corpActions drops rows without a code, from another exchange or dated another day, whatever their value', async () => {
    const row = (over: Record<string, unknown>) => ({ code: 'BBCA', exchange: 'JK', date: '2026-10-12', split: '2/1', dividend: '1', ...over });
    const { p } = make(() => Response.json([
      row({ code: '' }), row({ code: undefined }), row({ code: 7 }), row({ exchange: 'US' }), row({ exchange: undefined }),
      row({ date: '2026-10-09' }), row({ date: undefined }), row({ code: 'TLKM' })]));
    expect((await p.corpActions(20261012)).map(a => [a.type, a.code])).toEqual([['split', 'TLKM'], ['dividend', 'TLKM']]);
  });

  it('callsUsed charges 1 per symbol-list or history call and 100 per bulk, splits and dividends call', async () => {
    const { p } = make();
    await p.listSymbols(); await p.history('BBCA'); await p.bulkDay(20261012); await p.corpActions(20261012);
    expect(p.callsUsed).toBe(302);
  });

  it('errors never contain the token, and an empty token is refused', async () => {
    const { p } = make(() => new Response('', { status: 500 }));
    const e = (await p.history('BBCA').catch((x: unknown) => x)) as Error;
    expect(e.message).toBe('EODHD 500 on eod/BBCA.JK after 5 tries');
    expect(() => createEodhdProvider({ token: '' })).toThrow('EODHD token is empty');
  });

  it('scrubs the token from a network failure whose message echoes it', async () => {
    const fetch = async () => {
      throw new Error('connect ECONNRESET while sending SECRET123 to eodhd.com');
    };
    const p = createEodhdProvider({ token: 'SECRET123', fetch, sleep: async () => {} });
    const e = (await p.listSymbols().catch((x: unknown) => x)) as Error;
    expect(e).toMatchObject({ kind: 'network' });
    expect(e.message).toContain('exchange-symbol-list/JK');
    expect(e.message).not.toContain('SECRET123');
  });

  it('a JSON body that is not an array is a format error', async () => {
    const { p } = make(() => Response.json({ error: 'x' }));
    await expect(p.history('BBCA')).rejects.toMatchObject({ kind: 'format', message: 'EODHD eod/BBCA.JK returned a non-array body' });
  });

  it.each([
    ['null', null], ['an object', { error: 'x' }], ['a string', 'oops'], ['a number', 3],
  ])('%s as a body is a format error on every endpoint, labelled without the token', async (_name, body) => {
    const { p } = make(() => Response.json(body));
    const fail = (run: () => Promise<unknown>) => run().catch((x: unknown) => x);
    const errors = [
      await fail(() => p.listSymbols()),
      await fail(() => p.history('JKSE.INDX')),
      await fail(() => p.bulkDay(20261012)),
      await fail(() => p.corpActions(20261012)),
    ];
    expect(errors.map(e => (e as Error).message)).toEqual([
      'EODHD exchange-symbol-list/JK returned a non-array body',
      'EODHD eod/JKSE.INDX returned a non-array body',
      'EODHD eod-bulk-last-day/JK 2026-10-12 returned a non-array body',
      'EODHD eod-bulk-last-day/JK 2026-10-12 splits returned a non-array body',
    ]);
    expect(errors.every(e => (e as { kind?: string }).kind === 'format')).toBe(true);
  });

  it('a non-array dividends body fails the corpActions call with the dividends label', async () => {
    const { p } = make((u) => Response.json(u.searchParams.get('type') === 'dividends' ? { error: 'x' } : []));
    await expect(p.corpActions(20261012)).rejects.toMatchObject({
      kind: 'format', message: 'EODHD eod-bulk-last-day/JK 2026-10-12 dividends returned a non-array body' });
  });

  it('baseUrl overrides the API root', async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      return Response.json([]);
    };
    const p = createEodhdProvider({ token: 'SECRET123', fetch, baseUrl: 'http://localhost:9999/v9' });
    await p.listSymbols();
    expect(urls[0].startsWith('http://localhost:9999/v9/exchange-symbol-list/JK?')).toBe(true);
  });

  it('fetch defaults to globalThis.fetch', async () => {
    const stub = vi.fn(async (_url: string) => Response.json([]));
    vi.stubGlobal('fetch', stub);
    const p = createEodhdProvider({ token: 'SECRET123', sleep: async () => {} });
    expect(await p.listSymbols()).toEqual([]);
    expect(stub).toHaveBeenCalledTimes(1);
  });
});

describe('liveQuotes', () => {
  const T = Date.parse('2026-10-12T06:27:00Z') / 1000;
  const quote = (code: string, over: Record<string, unknown> = {}) => ({
    code, timestamp: T, gmtoffset: 0, open: 100, high: 110, low: 90, close: 105, volume: 1000, previousClose: 100, change: 5, change_p: 5, ...over,
  });

  it('asks for one batch, charges one call a symbol and strips .JK', async () => {
    const { p, urls } = make(() => Response.json([quote('JKSE.INDX', { volume: 0 }), quote('BBCA.JK')]));
    const q = await p.liveQuotes!(['JKSE.INDX', 'BBCA', 'TLKM']);
    expect(urls[0].pathname).toBe('/api/real-time/JKSE.INDX');
    expect(urls[0].searchParams.get('s')).toBe('BBCA.JK,TLKM.JK');
    expect(p.callsUsed).toBe(3);
    expect(q).toEqual([
      { code: 'JKSE.INDX', timestamp: T, open: 100, high: 110, low: 90, close: 105, volume: 0 },
      { code: 'BBCA', timestamp: T, open: 100, high: 110, low: 90, close: 105, volume: 1000 },
    ]);
  });

  it('accepts the single-object body EODHD sends for one symbol', async () => {
    const { p, urls } = make(() => Response.json(quote('BBCA.JK')));
    expect((await p.liveQuotes!(['BBCA'])).map((x) => x.code)).toEqual(['BBCA']);
    expect(urls[0].pathname).toBe('/api/real-time/BBCA.JK');
    expect(urls[0].searchParams.has('s')).toBe(false);
  });

  it('turns "NA" prices into NaN instead of dropping the row, and drops rows without a code or timestamp', async () => {
    const { p } = make(() => Response.json([quote('BBCA.JK', { close: 'NA' }), quote('TLKM.JK', { timestamp: 'NA' }), { timestamp: T }]));
    const q = await p.liveQuotes!(['BBCA', 'TLKM', 'ASII']);
    expect(q.map((x) => x.code)).toEqual(['BBCA']);
    expect(Number.isNaN(q[0].close)).toBe(true);
  });

  it('a 403 is an http error about the plan; a 401 stays auth', async () => {
    const forbidden = make(() => new Response('Forbidden', { status: 403 })).p;
    await expect(forbidden.liveQuotes!(['BBCA'])).rejects.toMatchObject({
      kind: 'http', status: 403, message: 'EODHD 403 on real-time: live quotes unavailable on this plan',
    });
    const unauthorized = make(() => new Response('Unauthorized', { status: 401 })).p;
    await expect(unauthorized.liveQuotes!(['BBCA'])).rejects.toMatchObject({ kind: 'auth', status: 401 });
  });

  it('a body that is neither an object nor an array is a format error', async () => {
    const { p } = make(() => Response.json('nope'));
    await expect(p.liveQuotes!(['BBCA'])).rejects.toMatchObject({ kind: 'format' });
  });
});

describe('foreign markets', () => {
  function makeFake() {
    const fake = createFakeEodhd({ symbols: [], history: {}, bulk: {}, splits: {}, dividends: {} });
    const provider = createEodhdProvider({ token: 'SECRET123', fetch: fake.fetch, sleep: async () => {} });
    return { fake, provider };
  }

  it('US list keeps stocks and ETFs on the main exchanges, suffixed', async () => {
    const { fake, provider } = makeFake();
    fake.data.marketSymbols = { US: [
      { Code: 'AAPL', Name: 'Apple Inc', Exchange: 'NASDAQ', Type: 'Common Stock', Isin: 'US0378331005' },
      { Code: 'SPY', Name: 'SPDR S&P 500', Exchange: 'NYSE ARCA', Type: 'ETF', Isin: '' },
      { Code: 'XYZQ', Name: 'Pink Co', Exchange: 'PINK', Type: 'Common Stock', Isin: '' },
      { Code: 'VFIAX', Name: 'Vanguard', Exchange: 'NMFQS', Type: 'FUND', Isin: '' },
      { Code: 'BAC-PL', Name: 'Pref', Exchange: 'NYSE', Type: 'Preferred Stock', Isin: '' },
    ] };
    expect((await provider.listMarketSymbols!('US')).map((s) => s.code)).toEqual(['AAPL.US', 'SPY.US']);
    expect(provider.callsUsed).toBe(1);
    expect(fake.requests[0].pathname).toBe('/api/exchange-symbol-list/US');
  });

  it('US list maps fields and turns a blank Isin into null', async () => {
    const { fake, provider } = makeFake();
    fake.data.marketSymbols = { US: [
      { Code: 'AAPL', Name: 'Apple Inc', Exchange: 'NASDAQ', Type: 'Common Stock', Isin: 'US0378331005' },
      { Code: 'SPY', Name: 'SPDR S&P 500', Exchange: 'NYSE ARCA', Type: 'ETF', Isin: '' },
    ] };
    expect(await provider.listMarketSymbols!('US')).toEqual([
      { code: 'AAPL.US', name: 'Apple Inc', type: 'Common Stock', isin: 'US0378331005' },
      { code: 'SPY.US', name: 'SPDR S&P 500', type: 'ETF', isin: null },
    ]);
  });

  it('CC list suffixes every pair', async () => {
    const { fake, provider } = makeFake();
    fake.data.marketSymbols = { CC: [{ Code: 'BTC-USD', Name: 'Bitcoin', Exchange: 'CC', Type: 'Currency', Isin: '' }] };
    expect(await provider.listMarketSymbols!('CC')).toEqual([{ code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Currency', isin: null }]);
  });

  it('CC list drops rows without a code, whatever their exchange', async () => {
    const { fake, provider } = makeFake();
    fake.data.marketSymbols = { CC: [
      { Code: '', Name: 'Blank', Exchange: 'CC', Type: 'Currency' },
      { Name: 'Missing', Exchange: 'CC', Type: 'Currency' },
      { Code: 'ETH-USD', Name: 'Ether', Type: 'Currency' },
    ] };
    expect((await provider.listMarketSymbols!('CC')).map((s) => s.code)).toEqual(['ETH-USD.CC']);
  });

  it('drops codes a chart would reject: lowercase or over twenty characters once suffixed', async () => {
    const { fake, provider } = makeFake();
    fake.data.marketSymbols = { CC: [
      { Code: 'btc-usd', Name: 'Lowercase', Exchange: 'CC', Type: 'Currency' },
      { Code: 'LONGERTOKENNAME-USD', Name: 'Long', Exchange: 'CC', Type: 'Currency' },
      { Code: 'ETH-USD', Name: 'Ether', Exchange: 'CC', Type: 'Currency' },
    ] };
    expect((await provider.listMarketSymbols!('CC')).map((s) => s.code)).toEqual(['ETH-USD.CC']);
  });

  it('a market list that is not an array is a format error', async () => {
    const provider = createEodhdProvider({ token: 'SECRET123', fetch: async () => Response.json({ error: 'x' }), sleep: async () => {} });
    await expect(provider.listMarketSymbols!('US')).rejects.toMatchObject({ kind: 'format', message: 'EODHD exchange-symbol-list/US returned a non-array body' });
  });

  it('history passes a suffixed code through', async () => {
    const { fake, provider } = makeFake();
    fake.data.history['AAPL.US'] = [eodRow('2026-10-09', 230)];
    expect((await provider.history('AAPL.US'))[0]).toMatchObject({ code: 'AAPL.US', close: 230 });
    expect(fake.requests.at(-1)?.pathname).toBe('/api/eod/AAPL.US');
    await expect(provider.history('BBCA.JK')).rejects.toThrow('bare IDX code');
  });

  it('history passes the S&P 500 index through unsuffixed and still rejects other dotted index codes', async () => {
    const { fake, provider } = makeFake();
    fake.data.history['GSPC.INDX'] = [eodRow('2026-10-09', 6000)];
    expect((await provider.history('GSPC.INDX'))[0]).toMatchObject({ code: 'GSPC.INDX', close: 6000 });
    expect(fake.requests.at(-1)?.pathname).toBe('/api/eod/GSPC.INDX');
    await expect(provider.history('NDX.INDX')).rejects.toThrow('bare IDX code');
  });

  it('history passes a crypto code through and still adds .JK to a bare IDX code', async () => {
    const { fake, provider } = makeFake();
    fake.data.history['BTC-USD.CC'] = [eodRow('2026-10-09', 65000)];
    fake.data.history['BBCA.JK'] = [eodRow('2026-10-09', 7500)];
    expect((await provider.history('BTC-USD.CC'))[0]).toMatchObject({ code: 'BTC-USD.CC', close: 65000 });
    expect((await provider.history('BBCA'))[0]).toMatchObject({ code: 'BBCA', close: 7500 });
    expect(fake.requests.map((u) => u.pathname)).toEqual(['/api/eod/BTC-USD.CC', '/api/eod/BBCA.JK']);
  });
});
