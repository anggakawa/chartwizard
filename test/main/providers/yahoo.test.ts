import { describe, expect, it } from 'vitest';
import { createYahooProvider, SCREENER_PAGE, USER_AGENT } from '../../../src/main/providers/yahoo';
import { INDEX_CODE } from '../../../src/shared/data-types';
import { createFakeYahoo, quoteRow, screenerRow, sessionTs, type FakeYahooData, type YahooBar } from '../../helpers/fake-yahoo';

const NOW = new Date('2026-10-12T11:00:00.000Z');
const bar = (date: string, close: number, over: Partial<YahooBar> = {}): YahooBar =>
  ({ date, open: close, high: close + 50, low: close - 50, close, volume: 1_000_000, ...over });

function make(data: Partial<FakeYahooData> = {}) {
  const fake = createFakeYahoo({ bars: {}, splits: {}, quotes: [], live: {}, noAdjClose: [], ...data });
  const p = createYahooProvider({ token: '', fetch: fake.fetch, sleep: async () => {}, now: () => NOW });
  return { p, fake, paths: () => fake.requests.map(r => r.url.pathname) };
}

const rejection = async (promise: Promise<unknown>): Promise<unknown> => promise.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e);

describe('createYahooProvider history', () => {
  it('returns traded prices and volumes across a split, with Yahoo\'s adjusted close', async () => {
    // A 5:1 split on 2026-10-07: Yahoo divides the earlier prices by 5 and multiplies their volume by 5. The volume stays
    // that way, as EODHD's does.
    const { p } = make({
      bars: { 'BBCA.JK': [bar('2026-10-05', 36000), bar('2026-10-06', 36500, { adjclose: 36000 }), bar('2026-10-07', 7400), bar('2026-10-08', 7500)] },
      splits: { 'BBCA.JK': [{ date: '2026-10-07', numerator: 5, denominator: 1 }] },
    });
    expect(await p.history('BBCA')).toEqual([
      { code: 'BBCA', date: 20261005, open: 36000, high: 36050, low: 35950, close: 36000, adjClose: 7200, volume: 5_000_000 },
      { code: 'BBCA', date: 20261006, open: 36500, high: 36550, low: 36450, close: 36500, adjClose: 7200, volume: 5_000_000 },
      { code: 'BBCA', date: 20261007, open: 7400, high: 7450, low: 7350, close: 7400, adjClose: 7400, volume: 1_000_000 },
      { code: 'BBCA', date: 20261008, open: 7500, high: 7550, low: 7450, close: 7500, adjClose: 7500, volume: 1_000_000 },
    ]);
  });

  it('undoes every later split of a bar, and a reverse split, without float noise', async () => {
    const { p } = make({
      bars: { 'ABCD.JK': [bar('2026-10-01', 300), bar('2026-10-05', 150), bar('2026-10-07', 450)] },
      splits: { 'ABCD.JK': [{ date: '2026-10-02', numerator: 2, denominator: 1 }, { date: '2026-10-06', numerator: 1, denominator: 3 }] },
    });
    expect((await p.history('ABCD')).map(b => [b.date, b.open, b.high, b.low, b.close])).toEqual([
      [20261001, 300, 350, 250, 300], [20261005, 150, 200, 100, 150], [20261007, 450, 500, 400, 450],
    ]);
  });

  it('asks from midnight WIB of `from`, or from the first trade, up to a day past now', async () => {
    const { p, fake } = make({ bars: { 'BBCA.JK': [bar('2026-10-07', 7400), bar('2026-10-08', 7500)] } });
    expect((await p.history('BBCA', 20261008)).map(b => b.date)).toEqual([20261008]);
    await p.history('BBCA');
    const [a, b] = fake.requests.map(r => r.url);
    expect(a.pathname).toBe('/v8/finance/chart/BBCA.JK');
    expect(a.searchParams.get('period1')).toBe(String(Date.parse('2026-10-07T17:00:00Z') / 1000));
    expect(a.searchParams.get('period2')).toBe(String(NOW.getTime() / 1000 + 86_400));
    expect(Object.fromEntries(['interval', 'events', 'includeAdjustedClose'].map(k => [k, a.searchParams.get(k)]))).toEqual({ interval: '1d', events: 'div,split', includeAdjustedClose: 'true' });
    expect(b.searchParams.get('period1')).toBe('0');
    expect(fake.requests.every(r => new Headers(r.init?.headers).get('user-agent') === USER_AGENT)).toBe(true);
  });

  it('maps the index to ^JKSE and uses its close when Yahoo sends no adjusted close', async () => {
    const { p, paths } = make({ bars: { '^JKSE': [bar('2026-10-08', 7000.5, { volume: 0 })] }, noAdjClose: ['^JKSE'] });
    expect(await p.history(INDEX_CODE)).toEqual([{ code: INDEX_CODE, date: 20261008, open: 7000.5, high: 7050.5, low: 6950.5, close: 7000.5, adjClose: 7000.5, volume: 0 }]);
    expect(paths()).toEqual([`/v8/finance/chart/${encodeURIComponent('^JKSE')}`]);
  });

  it('dates bars in the exchange\'s time zone, skips rows with a missing price, and keeps the later row of a day listed twice', async () => {
    const { p, fake } = make({ bars: { 'BBCA.JK': [bar('2026-10-07', 7400)] } });
    fake.override = u => (u.pathname.startsWith('/v8/') ? Response.json({ chart: { result: [{
      meta: { gmtoffset: 25200 },
      // 2026-10-07 23:30 UTC is 06:30 WIB on the 8th; the 8th then appears again as the session's latest update.
      timestamp: [sessionTs('2026-10-06'), sessionTs('2026-10-07'), Date.parse('2026-10-07T23:30:00Z') / 1000, Date.parse('2026-10-08T05:00:00Z') / 1000],
      indicators: { quote: [{ open: [1, null, 3, 4], high: [1, 2, 3, 4], low: [1, 2, 3, 4], close: [1, 2, 3, 4], volume: [10, 20, null, 40] }], adjclose: [{ adjclose: [1, 2, 3, 4] }] },
    }], error: null } }) : undefined);
    expect(await p.history('BBCA')).toEqual([
      { code: 'BBCA', date: 20261006, open: 1, high: 1, low: 1, close: 1, adjClose: 1, volume: 10 },
      { code: 'BBCA', date: 20261008, open: 4, high: 4, low: 4, close: 4, adjClose: 4, volume: 40 },
    ]);
  });

  it('a bad volume becomes 0, a symbol Yahoo lacks fails that request, and a dotted code is refused', async () => {
    const { p, fake } = make({ bars: { 'BBCA.JK': [bar('2026-10-08', 7500)] } });
    fake.override = u => (u.pathname.startsWith('/v8/') ? Response.json({ chart: { result: [{
      timestamp: [sessionTs('2026-10-08')], indicators: { quote: [{ open: [1], high: [1], low: [1], close: [1], volume: [null] }] },
    }] } }) : undefined);
    expect((await p.history('BBCA'))[0].volume).toBe(0);
    fake.override = null;
    expect(await rejection(p.history('ZZZZ'))).toMatchObject({ kind: 'http', status: 404, message: 'Yahoo Finance 404 on chart/ZZZZ.JK' });
    await expect(p.history('BBCA.JK')).rejects.toThrow('history expects a bare IDX code, got BBCA.JK');
    fake.override = u => (u.pathname.startsWith('/v8/') ? Response.json({ chart: { result: null, error: null } }) : undefined);
    expect(await rejection(p.history('BBCA'))).toMatchObject({ kind: 'format', message: 'Yahoo Finance chart/BBCA.JK returned no chart' });
  });
});

describe('createYahooProvider session endpoints', () => {
  const quotes = [screenerRow('BBCA'), screenerRow('TLKM', { longName: undefined }), screenerRow('XOTH', { exchange: 'NMS' }), { symbol: 'AAPL', exchange: 'JKT' }];

  it('lists the screener\'s IDX equities with one shared session', async () => {
    const { p, paths } = make({ quotes });
    expect(await p.listSymbols()).toEqual([
      { code: 'BBCA', name: 'PT BBCA Tbk', type: 'Common Stock', isin: null },
      { code: 'TLKM', name: 'TLKM Tbk', type: 'Common Stock', isin: null },
    ]);
    await p.listSymbols();
    expect(paths()).toEqual(['/', '/v1/test/getcrumb', '/v1/finance/screener', '/v1/finance/screener']);
    expect(p.callsUsed).toBe(4);
  });

  it('pages through the screener until it has every row', async () => {
    const many = Array.from({ length: SCREENER_PAGE + 3 }, (_, i) => screenerRow(`S${String(i).padStart(3, '0')}`));
    const { p, fake } = make({ quotes: many });
    expect(await p.listSymbols()).toHaveLength(SCREENER_PAGE + 3);
    const bodies = fake.requests.filter(r => r.url.pathname === '/v1/finance/screener').map(r => JSON.parse(String(r.init?.body)));
    expect(bodies.map(b => [b.offset, b.size, b.sortField])).toEqual([[0, SCREENER_PAGE, 'ticker'], [SCREENER_PAGE, SCREENER_PAGE, 'ticker']]);
    expect(bodies[0].query).toEqual({ operator: 'AND', operands: [{ operator: 'EQ', operands: ['exchange', 'JKT'] }] });
  });

  it('opens a new session once when the crumb expires, and gives up on a second refusal', async () => {
    const { p, fake, paths } = make({ quotes });
    await p.listSymbols();
    fake.expireCrumb();
    fake.requests.length = 0;
    expect(await p.listSymbols()).toHaveLength(2);
    expect(paths()).toEqual(['/v1/finance/screener', '/', '/v1/test/getcrumb', '/v1/finance/screener']);
    fake.override = u => (u.pathname === '/v1/finance/screener' ? new Response('', { status: 401 }) : undefined);
    expect(await rejection(p.listSymbols())).toMatchObject({ kind: 'auth', status: 401 });
  });

  it('a failed handshake fails the request and is tried again on the next one', async () => {
    const { p, fake } = make({ quotes });
    fake.override = u => (u.pathname === '/' ? new Response('Not Found', { status: 404 }) : undefined);
    expect(await rejection(p.listSymbols())).toMatchObject({ kind: 'http', message: 'Yahoo Finance sent no session cookie' });
    fake.override = u => { if (u.pathname === '/v1/test/getcrumb') throw new TypeError('fetch failed'); return undefined; };
    expect(await rejection(p.listSymbols())).toMatchObject({ kind: 'network', message: 'Yahoo Finance network error on getcrumb: fetch failed' });
    fake.override = u => (u.pathname === '/v1/test/getcrumb' ? new Response('<html>') : undefined);
    expect(await rejection(p.listSymbols())).toMatchObject({ kind: 'format' });
    fake.override = null;
    expect(await p.listSymbols()).toHaveLength(2);
  });

  it('builds the company snapshot from the screener rows, with no sector or industry', async () => {
    const { p } = make({ quotes: [screenerRow('BBCA'), screenerRow('TLKM', { marketCap: null, epsTrailingTwelveMonths: 'x', trailingAnnualDividendYield: undefined })] });
    expect(await p.companySnapshot!()).toEqual([
      { code: 'BBCA', name: 'PT BBCA Tbk', sector: null, industry: null, marketCap: 1e14, eps: 100, dividendYield: 0.03 },
      { code: 'TLKM', name: 'PT TLKM Tbk', sector: null, industry: null, marketCap: null, eps: null, dividendYield: null },
    ]);
  });

  it('has no US company snapshot: it answers an empty list without a request', async () => {
    const { p, fake } = make({ quotes: [screenerRow('BBCA')] });
    expect(await p.companySnapshot!('US')).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });

  it('quotes up to a batch of codes in one request and leaves out the codes Yahoo does not know', async () => {
    const ts = sessionTs('2026-10-12') + 3600;
    const { p, fake } = make({ live: { 'BBCA.JK': quoteRow('BBCA.JK', ts, 7600), '^JKSE': quoteRow('^JKSE', ts, 7100.5, { regularMarketVolume: 0 }) } });
    expect(await p.liveQuotes!(['BBCA', INDEX_CODE, 'ZZZZ'])).toEqual([
      { code: 'BBCA', timestamp: ts, open: 7600, high: 7610, low: 7590, close: 7600, volume: 1_000_000 },
      { code: INDEX_CODE, timestamp: ts, open: 7100.5, high: 7110.5, low: 7090.5, close: 7100.5, volume: 0 },
    ]);
    const q = fake.requests.find(r => r.url.pathname === '/v7/finance/quote')!.url;
    expect(q.searchParams.get('symbols')).toBe('BBCA.JK,^JKSE,ZZZZ.JK');
    expect(q.searchParams.get('crumb')).toBe(fake.crumb);
  });
});

describe('createYahooProvider without bulk data', () => {
  it('has no bulk day and no market-wide corporate actions', async () => {
    const { p, fake } = make();
    expect(p.id).toBe('yahoo');
    expect(await p.bulkDay(20261008)).toBeNull();
    expect(await p.corpActions(20261008)).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });
});
