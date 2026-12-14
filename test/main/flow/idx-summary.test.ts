import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createIdxSummary, flowUserAgent, parseSummary } from '../../../src/main/flow/idx-summary';
import type { FetchFn } from '../../../src/main/providers/types';

const excerpt = readFileSync('test/fixtures/idx/stocksummary_20261016_excerpt.json', 'utf8');
const noTrading = readFileSync('test/fixtures/idx/stocksummary_20261018_no_trading.json', 'utf8');
const answering = (status: number, body: string) => vi.fn(async () => new Response(body, { status }));
const source = (fetch: FetchFn) => createIdxSummary({ fetch, userAgent: flowUserAgent('0.4.5') });
const row = (over: Record<string, unknown>) => JSON.stringify({ data: [{ StockCode: 'BBCA', Date: '2026-10-16T00:00:00', Volume: 100, Value: 500000, ForeignBuy: 10, ForeignSell: 4, ...over }] });

it('parses a synthetic trading day and drops the stocks that did not trade', () => {
  const r = parseSummary(excerpt, 20261016);
  if (r.kind !== 'rows') throw new Error(r.kind);
  expect(r.rows).toHaveLength(26);
  for (const idle of ['ABBA', 'ADCP', 'BIMA', 'CMPP']) expect(r.rows.map(x => x.code)).not.toContain(idle);
  const bbca = r.rows.find(x => x.code === 'BBCA')!;
  expect(bbca).toMatchObject({ buy: 19160526, sell: 11098628 });
  expect(bbca.avgPrice).toBeCloseTo(1708.5, 3);          // 130244140298 / 76233035
});
it('a day without trading is empty', () => expect(parseSummary(noTrading, 20261018)).toEqual({ kind: 'empty' }));
it('a day whose rows are all dropped is empty', () => expect(parseSummary(row({ Volume: 0 }), 20261016)).toEqual({ kind: 'empty' }));
it.each([{ ForeignBuy: -1 }, { Value: 0 }, { Volume: 0 }, { StockCode: '' }])(
  'a lone row with %j carries the numbers but is not usable: empty', over => expect(parseSummary(row(over), 20261016)).toEqual({ kind: 'empty' }));
it.each([{ ForeignBuy: null }, { ForeignSell: 'abc' }, { Volume: null }])(
  'a lone row with %j has not the expected fields: the shape changed, failed', over =>
    expect(parseSummary(row(over), 20261016)).toEqual({ kind: 'failed', message: 'no row has the expected fields' }));
it.each([{ ForeignBuy: null }, { ForeignSell: 'abc' }, { Volume: null }])('drops a row with %j next to a good one', over => {
  const bad = JSON.parse(row({ ...over, StockCode: 'TLKM' })).data[0];
  const two = JSON.stringify({ data: [bad, JSON.parse(row({})).data[0]] });
  expect(parseSummary(two, 20261016)).toEqual({ kind: 'rows', rows: [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }] });
});
it('a renamed field in every row is failed, not empty', () => {
  const renamed = JSON.stringify({ data: [{ StockCode: 'BBCA', Date: '2026-10-16T00:00:00', Volume: 100, Value: 500000, ForeignBuyVolume: 10, ForeignSell: 4 }] });
  expect(parseSummary(renamed, 20261016)).toEqual({ kind: 'failed', message: 'no row has the expected fields' });
});
it('keeps the later of two rows for one stock', () => {
  const two = JSON.stringify({ data: [JSON.parse(row({})).data[0], JSON.parse(row({ ForeignBuy: 99 })).data[0]] });
  expect(parseSummary(two, 20261016)).toEqual({ kind: 'rows', rows: [{ code: 'BBCA', buy: 99, sell: 4, avgPrice: 5000 }] });
});
it.each(['not json', '{}', '{"data":{}}', '[]'])('fails on %s', body => expect(parseSummary(body, 20261016).kind).toBe('failed'));
it('fails when a row is dated another day', () => expect(parseSummary(excerpt, 20261015).kind).toBe('failed'));

it.each([403, 429, 503])('HTTP %i is a refusal', async status =>
  expect(await source(answering(status, '<html><title>Just a moment...</title></html>')).day(20261016)).toEqual({ kind: 'refused', status }));
it('HTTP 500 is a failure', async () => expect((await source(answering(500, 'oops')).day(20261016)).kind).toBe('failed'));
it('a rejected fetch is a failure, not a throw', async () =>
  expect((await source(vi.fn(async () => { throw new TypeError('fetch failed'); })).day(20261016)).kind).toBe('failed'));
it('asks for the day as Chartwizard, with no cookie or referer', async () => {
  const fetch = answering(200, excerpt);
  expect((await source(fetch).day(20261016)).kind).toBe('rows');
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://www.idx.co.id/primary/TradingSummary/GetStockSummary?date=20261016&start=0&length=9999');
  expect(init.headers).toEqual({ 'User-Agent': 'Chartwizard/0.4.5', Accept: 'application/json' });
  expect(init.signal).toBeInstanceOf(AbortSignal);
});
