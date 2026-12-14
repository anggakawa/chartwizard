import { beforeEach, describe, expect, it } from 'vitest';
import { createArtharaClient } from '../../../src/main/arthara/client';
import { fakeArthara, fixture } from '../../helpers/fake-arthara';

const KEY = 'ak_live_SECRET';

let a: ReturnType<typeof fakeArthara>;
let c: ReturnType<typeof createArtharaClient>;

beforeEach(() => {
  a = fakeArthara();
  c = createArtharaClient({ key: KEY, userAgent: 'Chartwizard/9.9.9', fetch: a.fetch, sleep: a.sleep, now: a.now });
});

const meta = { as_of: '2026-11-13', cost: 1, next_cursor: null, from: '2026-11-13', to: '2026-11-13' };
const row = {
  ticker: 'BBCA', broker_code: 'AF', date: '2026-11-13', buy_volume: 9000, buy_value: 49500000, sell_volume: 18900,
  sell_value: 105840000, residency: 'local',
};
const q = { codes: ['BBCA'], from: 20261113, to: 20261113 };
const err = (code: string) => ({ error: { code, message: 'x', request_id: 'r' } });

describe('the Arthara client', () => {
  it('sends the key and the user agent as headers, never in the URL', async () => {
    a.reply({ body: fixture('usage') });
    await c.usage();
    expect(a.requests[0].url.href).toBe('https://data.arthara.id/v1/usage');
    expect(a.requests[0].headers).toMatchObject({ Authorization: 'Bearer ak_live_SECRET', 'User-Agent': 'Chartwizard/9.9.9' });
  });

  it('reads the account from /v1/usage', async () => {
    a.reply({ body: fixture('usage') });
    expect(await c.usage()).toEqual({
      plan: 'Investor (1 month)', batchMax: 3, historyYears: 3,
      market: { limit: 7500, remaining: 7500 }, financials: { limit: 2000, remaining: 2000 }, macro: { limit: 500, remaining: 500 },
      resetsAt: '2026-12-16T08:58:32Z',
    });
  });

  it('reports the total for every family when the account has one quota', async () => {
    const usage = structuredClone(fixture('usage')) as { data: { quota: Record<string, unknown> } };
    usage.data.quota.families = {};
    usage.data.quota.limit = 100;
    usage.data.quota.remaining = 97;
    a.reply({ body: usage });
    const account = await c.usage();
    for (const family of [account.market, account.financials, account.macro]) expect(family).toEqual({ limit: 100, remaining: 97 });
  });

  it('reads the as-of of each dataset from /v1/status/eod', async () => {
    a.reply({ body: fixture('status-eod') });
    expect(await c.eodStatus()).toEqual({ today: 20261116, tradingDay: true, session: 20261116, asOf: { brokers: 20261113, flow: 20261113 } });
    expect(a.requests[0].url.pathname).toBe('/v1/status/eod');
  });

  it('reads the broker names from /v1/brokers', async () => {
    a.reply({
      body: {
        data: [
          { broker_code: 'AF', name: 'Harita Kencana', short_name: 'Harita', active: true },
          { broker_code: 'ZZ', name: 'Old Broker', short_name: null, active: false },
          { broker_code: 'QQ', active: true },
        ],
        meta,
      },
    });
    expect(await c.brokerNames()).toEqual([
      { code: 'AF', name: 'Harita Kencana', shortName: 'Harita', active: true },
      { code: 'ZZ', name: 'Old Broker', shortName: null, active: false },
    ]);
    expect(a.requests[0].url.pathname).toBe('/v1/brokers');
  });

  it('reads a page that is not the last: one whole session across every ticker of the batch', async () => {
    a.reply({ body: fixture('broker-summary-page1-2026-11-11') });
    const page = await c.brokerSummary({ codes: ['BBCA', 'MAPI', 'WIFI'], from: 20261111, to: 20261113 });
    expect(page.rows).toHaveLength(162);
    expect(new Set(page.rows.map((r) => r.date))).toEqual(new Set([20261111]));
    expect(['BBCA', 'MAPI', 'WIFI'].map((code) => page.rows.filter((r) => r.code === code).length)).toEqual([79, 28, 55]);
    expect(page.meta).toMatchObject({ nextCursor: 'AWwOGmUri2eu0t-z4W0nkA', asOf: 20261111 });
  });

  it('asks broker summary with split desks and the page limit', async () => {
    a.reply({ body: fixture('broker-summary-split-2026-11-13') });
    const page = await c.brokerSummary({ codes: ['BBCA', 'MAPI', 'WIFI'], from: 20261113, to: 20261113 });
    const params = a.requests[0].url.searchParams;
    expect(a.requests[0].url.pathname).toBe('/v1/broker-summary');
    expect(Object.fromEntries(params)).toEqual({ ticker: 'BBCA,MAPI,WIFI', from: '2026-11-13', to: '2026-11-13', residency: 'split', limit: '5000' });
    expect(page.rows).toHaveLength(208);
    expect(page.rows.filter((r) => r.code === 'BBCA')).toHaveLength(98);
    expect(page.rows[0]).toEqual({ code: 'BBCA', date: 20261113, broker: 'AF', desk: 0, buyVol: 9000, buyVal: 49500000, sellVol: 18900, sellVal: 105840000 });
    expect(page.meta).toEqual({ asOf: 20261113, cost: 1, nextCursor: null, from: 20261113, to: 20261113 });
  });

  it('passes a cursor back unchanged', async () => {
    a.reply({ body: { data: [row], meta: { ...meta, next_cursor: 'AasO3W' } } });
    const page = await c.brokerSummary(q);
    expect(page.meta.nextCursor).toBe('AasO3W');
    a.reply({ body: { data: [row], meta } });
    await c.brokerSummary({ ...q, cursor: 'AasO3W' });
    expect(a.requests[1].url.searchParams.get('cursor')).toBe('AasO3W');
    expect(a.requests[0].url.searchParams.has('cursor')).toBe(false);
  });

  it('maps the foreign desk to 1 and rounds values to whole rupiah', async () => {
    a.reply({ body: { data: [{ ...row, residency: 'foreign', buy_value: 1000.6, sell_value: 2000.4 }], meta } });
    const page = await c.brokerSummary(q);
    expect(page.rows[0]).toMatchObject({ desk: 1, buyVal: 1001, sellVal: 2000 });
  });

  it('refuses an answer whose rows are not split by desk', async () => {
    a.reply({ body: { data: [{ ...row, residency: 'all' }], meta } });
    await expect(c.brokerSummary(q)).rejects.toMatchObject({ code: 'format', stop: false });
  });

  it('refuses a body that is not JSON or not {data, meta}', async () => {
    a.reply({ body: '<html>oops</html>' });
    await expect(c.usage()).rejects.toMatchObject({ code: 'format', stop: false });
    a.reply({ body: { rows: [] } });
    await expect(c.usage()).rejects.toMatchObject({ code: 'format', stop: false });
  });

  it('drops a row with a missing or non-numeric figure and keeps the rest', async () => {
    a.reply({
      body: { data: [row, { ...row, broker_code: 'BK', buy_value: null }, { ...row, broker_code: 'CC', sell_volume: 'many' }, { ...row, broker_code: 'DX' }], meta },
    });
    const page = await c.brokerSummary(q);
    expect(page.rows.map((r) => r.broker)).toEqual(['AF', 'DX']);
  });

  it('never has three calls in flight and starts them 1,100 ms apart', async () => {
    for (let i = 0; i < 5; i++) a.reply({ body: fixture('usage') });
    await Promise.all([1, 2, 3, 4, 5].map(() => c.usage()));
    expect(a.requests).toHaveLength(5);
    expect(a.maxInFlight()).toBeLessThanOrEqual(2);
    const starts = a.requests.map((r) => r.at);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(1100);
  });

  it('waits a short Retry-After out and tries again', async () => {
    a.reply({ status: 429, body: err('rate_limited'), headers: { 'Retry-After': '12' } });
    a.reply({ body: fixture('usage') });
    const t0 = a.now();
    await c.usage();
    expect(a.now() - t0).toBeGreaterThanOrEqual(12000);
    expect(a.requests).toHaveLength(2);
  });

  it('gives up after two waits, and stops: the third rate_limited answer of one call throws with stop', async () => {
    for (let i = 0; i < 3; i++) a.reply({ status: 429, body: err('rate_limited'), headers: { 'Retry-After': '12' } });
    await expect(c.usage()).rejects.toMatchObject({ code: 'rate_limited', stop: true, retryAfter: 12 });
    expect(a.requests).toHaveLength(3);
  });

  it('stops on a concurrency_limit that survived its waits', async () => {
    for (let i = 0; i < 3; i++) a.reply({ status: 429, body: err('concurrency_limit'), headers: { 'Retry-After': '1' } });
    await expect(c.usage()).rejects.toMatchObject({ code: 'concurrency_limit', stop: true });
    expect(a.requests).toHaveLength(3);
  });

  it('sends nothing for 60 seconds after 5 rate_limited answers within 60 seconds', async () => {
    for (let i = 0; i < 5; i++) {
      a.reply({ status: 429, body: err('rate_limited') });
      await expect(c.usage()).rejects.toMatchObject({ code: 'rate_limited', stop: true });
    }
    expect(a.requests).toHaveLength(5);
    const newest = a.requests[4].at;
    await expect(c.usage()).rejects.toMatchObject({ code: 'rate_limited', stop: true });
    expect(a.requests).toHaveLength(5);                                        // refused without a request
    await a.sleep(newest + 61_000 - a.now());
    a.reply({ body: fixture('usage') });
    await expect(c.usage()).resolves.toMatchObject({ batchMax: 3 });
    expect(a.requests).toHaveLength(6);
  });

  it('sends again once 5 rate_limited answers are spread over more than 60 seconds', async () => {
    for (let i = 0; i < 5; i++) {
      a.reply({ status: 429, body: err('rate_limited') });
      await expect(c.usage()).rejects.toMatchObject({ code: 'rate_limited' });
      await a.sleep(16_000);
    }
    a.reply({ body: fixture('usage') });
    await expect(c.usage()).resolves.toMatchObject({ batchMax: 3 });
    expect(a.requests).toHaveLength(6);
  });

  it('does not wait a Retry-After longer than 30 seconds', async () => {
    a.reply({ status: 503, body: err('data_not_ready'), headers: { 'Retry-After': '3600' } });
    await expect(c.usage()).rejects.toMatchObject({ code: 'data_not_ready', retryAfter: 3600 });
    expect(a.requests).toHaveLength(1);
  });

  it.each(['cooldown', 'quota_exhausted', 'key_limit_reached'])('stops on a 429 %s without retrying', async (code) => {
    a.reply({ status: 429, body: err(code), headers: { 'Retry-After': '5' } });
    await expect(c.usage()).rejects.toMatchObject({ code, status: 429, stop: true });
    expect(a.requests).toHaveLength(1);
  });

  it('stops on a 401 and on every 403', async () => {
    a.reply({ status: 401, body: err('invalid_key') });
    await expect(c.usage()).rejects.toMatchObject({ code: 'invalid_key', status: 401, stop: true });
    for (const code of ['key_disabled', 'terms_not_accepted']) {
      a.reply({ status: 403, body: err(code) });
      await expect(c.usage()).rejects.toMatchObject({ code, status: 403, stop: true });
    }
  });

  it('does not stop on a 400', async () => {
    a.reply({ status: 400, body: err('invalid_params') });
    await expect(c.brokerSummary(q)).rejects.toMatchObject({ code: 'invalid_params', status: 400, stop: false });
    expect(a.requests).toHaveLength(1);
  });

  it('retries a network error once, then stops', async () => {
    a.reply(new Error('socket hang up'));
    a.reply(new Error('socket hang up'));
    await expect(c.usage()).rejects.toMatchObject({ code: 'network', stop: true });
    expect(a.requests).toHaveLength(2);
    expect(a.requests[1].at - a.requests[0].at).toBeGreaterThanOrEqual(2000);
  });

  it('retries a network error once and succeeds when the second attempt answers', async () => {
    a.reply(new Error('socket hang up'));
    a.reply({ body: fixture('usage') });
    await expect(c.usage()).resolves.toMatchObject({ batchMax: 3 });
    expect(a.requests).toHaveLength(2);
  });

  it('retries a 500 once and does not stop', async () => {
    a.reply({ status: 500, body: err('internal_error') });
    a.reply({ status: 500, body: err('internal_error') });
    await expect(c.usage()).rejects.toMatchObject({ code: 'internal_error', status: 500, stop: false });
    expect(a.requests).toHaveLength(2);
    expect(a.requests[1].at - a.requests[0].at).toBeGreaterThanOrEqual(2000);
  });

  it('retries a 502 once', async () => {
    a.reply({ status: 502, body: 'Bad Gateway' });
    a.reply({ body: fixture('usage') });
    await c.usage();
    expect(a.requests).toHaveLength(2);
  });

  it('never puts the key in an error', async () => {
    a.reply(new Error('connect ECONNREFUSED Bearer ak_live_SECRET'));
    a.reply(new Error('ak_live_SECRET'));
    await expect(c.usage()).rejects.toSatisfy((e: Error) => !e.message.includes(KEY));
  });

  it('counts cost and remembers the market budget left', async () => {
    expect(c.calls).toBe(0);
    expect(c.marketRemaining).toBeNull();
    a.reply({ body: fixture('broker-summary-split-2026-11-13'), headers: { 'X-Quota-Family': 'market', 'X-Quota-Remaining': '7411' } });
    await c.brokerSummary(q);
    expect(c.calls).toBe(1);
    expect(c.marketRemaining).toBe(7411);
  });

  it('counts a metered answer without a numeric cost as 1, and a free one as 0', async () => {
    a.reply({ body: { data: [row], meta: { ...meta, cost: undefined } } });
    await c.brokerSummary(q);
    expect(c.calls).toBe(1);
    a.reply({ body: { data: [{ broker_code: 'AF', name: 'Harita Kencana' }], meta: { ...meta, cost: 'one' } } });
    await c.brokerNames();
    expect(c.calls).toBe(2);
    a.reply({ body: { ...(fixture('usage') as object), meta: {} } });
    await c.usage();
    expect(c.calls).toBe(2);
  });

  it('ignores the remaining budget of another family', async () => {
    a.reply({ body: { data: [row], meta }, headers: { 'X-Quota-Family': 'macro', 'X-Quota-Remaining': '12' } });
    await c.brokerSummary(q);
    expect(c.marketRemaining).toBeNull();
  });
});

describe('fundamentals', () => {
  it('asks the fundamentals snapshot for a batch and the fields, and maps the rows', async () => {
    a.reply({ body: { data: [
      { ticker: 'BBCA', field: 'valuation.shares_outstanding', value: 123275050000, currency: null },
      { ticker: 'BBCA', field: 'income_statement.eps_ttm', value: null, currency: 'IDR' },
      { ticker: 'BUMI', field: 'income_statement.eps_ttm', value: 0.0004, currency: 'USD' },
      { ticker: 'BBCA', field: 'dividend.yield_ttm_pct', value: '3.1', currency: '  ' },
      { ticker: 'BBRI', field: 'dividend.yield_ttm_pct', value: 2.5, currency: 7 },
      { ticker: 'BBRI', field: 'valuation.shares_outstanding', value: 1 },
      { field: 'dividend.yield_ttm_pct', value: 1 },
    ], meta: { as_of: '2026-11-20', cost: 1, next_cursor: null } }, headers: { 'X-Quota-Family': 'financials', 'X-Quota-Remaining': '1999' } });
    const page = await c.fundamentals({ codes: ['BBCA', 'BBRI'], fields: ['valuation.shares_outstanding', 'dividend.yield_ttm_pct'] });
    expect(a.requests[0].url.pathname).toBe('/v1/fundamentals/snapshot');
    expect(a.requests[0].url.searchParams.get('ticker')).toBe('BBCA,BBRI');
    expect(a.requests[0].url.searchParams.get('fields')).toBe('valuation.shares_outstanding,dividend.yield_ttm_pct');
    expect(page.rows).toEqual([
      { code: 'BBCA', field: 'valuation.shares_outstanding', value: 123275050000, currency: null },
      { code: 'BBCA', field: 'income_statement.eps_ttm', value: null, currency: 'IDR' },
      { code: 'BUMI', field: 'income_statement.eps_ttm', value: 0.0004, currency: 'USD' },
      // A blank, a non-string or a missing currency is null.
      { code: 'BBCA', field: 'dividend.yield_ttm_pct', value: null, currency: null },
      { code: 'BBRI', field: 'dividend.yield_ttm_pct', value: 2.5, currency: null },
      { code: 'BBRI', field: 'valuation.shares_outstanding', value: 1, currency: null },
    ]);
    expect(c.calls).toBe(1);
    expect(c.financialsRemaining).toBe(1999);
    expect(c.marketRemaining).toBeNull();
  });

  it('throws a format error when the data of a charged answer is not a list', async () => {
    a.reply({ body: { data: { BBCA: {} }, meta: { as_of: '2026-11-20', cost: 1, next_cursor: null } } });
    await expect(c.fundamentals({ codes: ['BBCA'], fields: ['valuation.shares_outstanding'] })).rejects.toMatchObject({ code: 'format' });
    // Arthara charged the answer: the client counts it.
    expect(c.calls).toBe(1);
  });
});

describe('foreign flow', () => {
  const fq = { codes: ['BBCA'], from: 20261027, to: 20261029 };
  const fmeta = { as_of: '2026-10-29', cost: 1, next_cursor: null, from: '2026-10-27', to: '2026-10-29' };
  const frow = (over: Record<string, unknown> = {}) => ({
    ticker: 'BBCA', date: '2026-10-28', currency: 'IDR', foreign_buy_value: 100, foreign_sell_value: 40, foreign_net_value: 60, ...over,
  });

  it('asks foreign flow with the page limit and no other parameter', async () => {
    a.reply({ body: fixture('foreign-flow-example') });
    const page = await c.foreignFlow({ codes: ['BBCA', 'MAPI'], from: 20261027, to: 20261029 });
    expect(a.requests[0].url.pathname).toBe('/v1/foreign-flow');
    expect(Object.fromEntries(a.requests[0].url.searchParams)).toEqual({ ticker: 'BBCA,MAPI', from: '2026-10-27', to: '2026-10-29', limit: '5000' });
    expect(page.rows).toEqual([
      { code: 'BBCA', date: 20261027, buyVal: 917336899000, sellVal: 977086064000 },
      { code: 'BBCA', date: 20261028, buyVal: 2180167240000, sellVal: 1005468896000 },
      { code: 'BBCA', date: 20261029, buyVal: 500465673000, sellVal: 1003956506500 },
      { code: 'MAPI', date: 20261029, buyVal: 0, sellVal: 0 },
    ]);
    expect(page.meta).toEqual({ asOf: 20261029, cost: 1, nextCursor: null, from: 20261027, to: 20261029 });
  });

  it('passes a foreign-flow cursor back unchanged', async () => {
    a.reply({ body: { data: [frow()], meta: { ...fmeta, next_cursor: 'AasO3W' } } });
    const page = await c.foreignFlow(fq);
    expect(page.meta.nextCursor).toBe('AasO3W');
    a.reply({ body: { data: [frow()], meta: fmeta } });
    await c.foreignFlow({ ...fq, cursor: 'AasO3W' });
    expect(a.requests[1].url.searchParams.get('cursor')).toBe('AasO3W');
    expect(a.requests[0].url.searchParams.has('cursor')).toBe(false);
  });

  it('drops a foreign-flow row with a missing, negative or non-numeric figure and keeps the rest', async () => {
    a.reply({
      body: {
        data: [
          frow(), frow({ date: '2026-10-27', foreign_buy_value: null }), frow({ date: '2026-10-26', foreign_sell_value: -1 }),
          frow({ date: '2026-10-23', foreign_buy_value: 'x' }), frow({ date: '2026-10-22', foreign_buy_value: 7.6, foreign_sell_value: 0 }),
        ],
        meta: fmeta,
      },
    });
    const page = await c.foreignFlow(fq);
    expect(page.rows).toEqual([
      { code: 'BBCA', date: 20261028, buyVal: 100, sellVal: 40 },
      { code: 'BBCA', date: 20261022, buyVal: 8, sellVal: 0 },
    ]);
  });

  it('counts a foreign-flow answer without a cost as one call', async () => {
    a.reply({ body: { data: [frow()], meta: { ...fmeta, cost: undefined } } });
    await c.foreignFlow(fq);
    expect(c.calls).toBe(1);
  });
});

describe('IDX-IC classification', () => {
  const ticker = {
    ticker: 'AADI', status: 'active', board: 'main', sector_code: 'A', sector_name: 'Energy', subsector_code: 'A1', subsector_name: 'Oil, Gas & Coal',
    industry_code: 'A12', industry_name: 'Coal', sub_industry_code: 'A121', sub_industry_name: 'Coal Production',
  };

  it('tickers maps the four IDX-IC levels and passes the cursor back', async () => {
    a.reply({ body: { data: [ticker], meta: { as_of: null, cost: 1, next_cursor: 'c2' } } });
    const page = await c.tickers({});
    expect(page.rows).toEqual([{
      code: 'AADI', status: 'active', sectorCode: 'A', sector: 'Energy', sectorId: null, subsectorCode: 'A1', subsector: 'Oil, Gas & Coal',
      subsectorId: null, industryCode: 'A12', industry: 'Coal', industryId: null, subIndustryCode: 'A121', subIndustry: 'Coal Production',
      subIndustryId: null,
    }]);
    expect(page.meta.nextCursor).toBe('c2');
    expect(a.requests[0].url.pathname).toBe('/v1/tickers');
    expect(a.requests[0].url.searchParams.get('limit')).toBe('1000');
    expect(a.requests[0].url.searchParams.has('status')).toBe(false);
    a.reply({ body: { data: [], meta: { as_of: null, cost: 1, next_cursor: null } } });
    await c.tickers({ cursor: 'c2' });
    expect(a.requests[1].url.searchParams.get('cursor')).toBe('c2');
  });

  it('sectorNames maps codes to Indonesian names', async () => {
    a.reply({ body: { data: [{ sector_code: 'A', name: 'Energy', name_id: 'Energi' }, { sector_code: 'A1', name: 'x', name_id: null }], meta } });
    expect(await c.sectorNames()).toEqual(new Map([['A', 'Energi']]));
    expect(a.requests[0].url.pathname).toBe('/v1/sectors');
  });

  it('tickers refuses an answer that is not a list', async () => {
    a.reply({ body: { data: {}, meta } });
    await expect(c.tickers({})).rejects.toMatchObject({ code: 'format' });
  });
});
