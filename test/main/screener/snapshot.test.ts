import { describe, expect, it, vi } from 'vitest';
import { listSnapshot, getSnapshotInfo, replaceSnapshot, setSnapshotInfo } from '../../../src/main/db/companies';
import { upsertBars } from '../../../src/main/db/bars';
import { storeFlowDay } from '../../../src/main/db/foreign-flow';
import { openDb } from '../../../src/main/db/open';
import { ensureTicker, setUniverse, upsertSymbols } from '../../../src/main/db/tickers';
import { enableFlow } from '../../../src/main/flow/settings';
import { lastRun, startRun, finishRun } from '../../../src/main/db/sync-runs';
import { createEodhdProvider, SCREENER_COST, SCREENER_PAGE } from '../../../src/main/providers/eodhd';
import { replaceLiveBars } from '../../../src/main/db/live';
import { screenerRows } from '../../../src/main/screener/rows';
import { addDaysYmd } from '../../../src/main/sync/dates';
import { refreshSnapshot } from '../../../src/main/sync/snapshot';
import type { CompanySnapshot } from '../../../src/shared/screener';
import { REG_BULL_ANCHORS, seedTickers } from '../../helpers/app-db';
import { captureLog } from '../../helpers/log';
import { synth } from '../../helpers/synth';

/** `n` screener rows, biggest market cap first: code S0000 has the largest. */
const wireRows = (n: number) => Array.from({ length: n }, (_, i) => ({
  code: `S${String(i).padStart(4, '0')}`, name: `Stock ${i}`, exchange: 'JK', market_capitalization: 1e15 - i * 1e9,
  earnings_share: i % 2 === 0 ? 10 : null, dividend_yield: '0.05', sector: 'Energy', industry: '',
}));

/** `n` US screener rows, biggest market cap first, on `exchange` (NASDAQ by default); codes start with `prefix`. */
const usWireRows = (n: number, exchange = 'NASDAQ', prefix = 'U') => Array.from({ length: n }, (_, i) => ({
  code: `${prefix}${String(i).padStart(4, '0')}`, name: `US Stock ${i}`, exchange, market_capitalization: 3e12 - i * 1e6,
  earnings_share: 5, dividend_yield: 0.01, sector: 'Technology', industry: 'Software',
}));

/** Answers a screener request from `rows`: the exchange filter matches the rows whose exchange has that name, in any case. */
const byExchange = (rows: Record<string, unknown>[]) => (u: URL): Response => {
  const want = String(JSON.parse(u.searchParams.get('filters')!)[0][2]).toLowerCase();
  const hit = rows.filter(r => String(r.exchange).toLowerCase() === want);
  const offset = Number(u.searchParams.get('offset'));
  return Response.json({ data: hit.slice(offset, offset + Number(u.searchParams.get('limit'))) });
};

/** A provider over a fake screener holding `rows`, sorted the way each request asks. */
function screenerProvider(rows: Record<string, unknown>[], respond?: (u: URL) => Response | undefined) {
  const urls: URL[] = [];
  const fetch = vi.fn(async (url: string) => {
    const u = new URL(url);
    urls.push(u);
    const custom = respond?.(u);
    if (custom) return custom;
    const asc = u.searchParams.get('sort')?.endsWith('.asc');
    const sorted = asc ? [...rows].reverse() : rows;
    const offset = Number(u.searchParams.get('offset')), limit = Number(u.searchParams.get('limit'));
    return Response.json({ data: sorted.slice(offset, offset + limit) });
  });
  return { p: createEodhdProvider({ token: 'SECRET123', fetch, sleep: async () => {} }), urls };
}

describe('EODHD companySnapshot', () => {
  it('pages through the exchange 100 at a time until a short page, 5 calls each', async () => {
    const { p, urls } = screenerProvider(wireRows(250));
    const snaps = await p.companySnapshot!();
    expect(snaps).toHaveLength(250);
    expect(urls.map(u => u.searchParams.get('offset'))).toEqual(['0', '100', '200']);
    expect(urls[0].pathname).toBe('/api/screener');
    expect(JSON.parse(urls[0].searchParams.get('filters')!)).toEqual([['exchange', '=', 'JK']]);
    expect(p.callsUsed).toBe(3 * SCREENER_COST);
    expect(snaps[1]).toEqual({ code: 'S0001', name: 'Stock 1', sector: 'Energy', industry: null, marketCap: 1e15 - 1e9, eps: null, dividendYield: 0.05 });
  });

  it('past the 1,000-row offset limit it sweeps again from the smallest and merges the two', async () => {
    const { p, urls } = screenerProvider(wireRows(1150));
    const snaps = await p.companySnapshot!();
    expect(new Set(snaps.map(s => s.code)).size).toBe(1150);
    expect(urls.filter(u => u.searchParams.get('sort') === 'market_capitalization.desc')).toHaveLength(10);
    expect(urls.filter(u => u.searchParams.get('sort') === 'market_capitalization.asc').length).toBeGreaterThan(0);
    expect(urls.every(u => Number(u.searchParams.get('offset')) + Number(u.searchParams.get('limit')) <= 1000)).toBe(true);
  });

  it('rows of other exchanges are dropped and a body without a data list is a format error', async () => {
    const { p } = screenerProvider([{ ...wireRows(1)[0], exchange: 'US' }, ...wireRows(2).slice(1)]);
    expect((await p.companySnapshot!()).map(s => s.code)).toEqual(['S0001']);
    const bad = screenerProvider([], () => Response.json([]));
    await expect(bad.p.companySnapshot!()).rejects.toMatchObject({ kind: 'format' });
    expect(SCREENER_PAGE).toBe(100);
  });
});

describe('EODHD companySnapshot for the US', () => {
  it('asks NYSE and then NASDAQ above the market-cap floor, biggest first, merges them and suffixes the codes', async () => {
    const rows = [...usWireRows(150, 'NYSE', 'N'), ...usWireRows(30, 'NASDAQ', 'Q')];
    const { p, urls } = screenerProvider([], byExchange(rows));
    const snaps = await p.companySnapshot!('US');
    expect(snaps).toHaveLength(180);
    const asked = urls.map(u => [JSON.parse(u.searchParams.get('filters')!), u.searchParams.get('offset'), u.searchParams.get('limit')]);
    const filter = (exchange: string) => [['exchange', '=', exchange], ['market_capitalization', '>=', 2_000_000_000]];
    expect(asked).toEqual([[filter('NYSE'), '0', '100'], [filter('NYSE'), '100', '100'], [filter('NASDAQ'), '0', '100']]);
    expect(urls.every(u => u.searchParams.get('sort') === 'market_capitalization.desc')).toBe(true);
    expect(p.callsUsed).toBe(3 * SCREENER_COST);
    expect(snaps[0]).toEqual({ code: 'N0000.US', name: 'US Stock 0', sector: 'Technology', industry: 'Software', marketCap: 3e12, eps: 5, dividendYield: 0.01 });
    expect(snaps.map(s => s.code)).toContain('Q0029.US');
  });

  it('stops at 600 rows per exchange: 12 requests, 60 calls at most', async () => {
    const rows = [...usWireRows(700, 'NYSE', 'N'), ...usWireRows(700, 'NASDAQ', 'Q')];
    const { p, urls } = screenerProvider([], byExchange(rows));
    const snaps = await p.companySnapshot!('US');
    expect(snaps).toHaveLength(1200);
    expect(urls).toHaveLength(12);
    expect(p.callsUsed).toBe(60);
    expect(urls.map(u => u.searchParams.get('offset'))).toEqual(['0', '100', '200', '300', '400', '500', '0', '100', '200', '300', '400', '500']);
    expect(urls.every(u => u.searchParams.get('limit') === '100')).toBe(true);
    expect(snaps.some(s => s.code === 'N0600.US' || s.code === 'Q0600.US')).toBe(false);
  });

  it('a code on both exchanges is kept once', async () => {
    const { p } = screenerProvider([], byExchange([...usWireRows(2, 'NYSE'), ...usWireRows(3, 'NASDAQ')]));
    expect((await p.companySnapshot!('US')).map(s => s.code)).toEqual(['U0000.US', 'U0001.US', 'U0002.US']);
  });

  it('drops a code a chart would reject, keeps a row whatever its exchange field says, and rejects a body without a data list', async () => {
    const rows = [{ ...usWireRows(1)[0], code: 'aapl' }, { ...usWireRows(2)[1], exchange: 'US' }, { ...usWireRows(3)[2], code: 'BRK-B', exchange: 'NYSE' }];
    const { p } = screenerProvider(rows);
    expect((await p.companySnapshot!('US')).map(s => s.code)).toEqual(['U0001.US', 'BRK-B.US']);
    const bad = screenerProvider([], () => Response.json([]));
    await expect(bad.p.companySnapshot!('US')).rejects.toMatchObject({ kind: 'format' });
  });

  it('an explicit IDX request is the default one', async () => {
    const { p, urls } = screenerProvider(wireRows(3));
    expect((await p.companySnapshot!('IDX')).map(s => s.code)).toEqual(['S0000', 'S0001', 'S0002']);
    expect(JSON.parse(urls[0].searchParams.get('filters')!)).toEqual([['exchange', '=', 'JK']]);
  });
});

describe('snapshot storage per market', () => {
  const row = (code: string): CompanySnapshot => ({ code, name: code, sector: null, industry: null, marketCap: 1, eps: 1, dividendYield: null });

  it('replaceSnapshot replaces only its own market, in both directions', () => {
    const db = openDb(':memory:');
    replaceSnapshot(db, [row('BBCA'), row('TLKM')]);
    replaceSnapshot(db, [row('AAPL.US'), row('MSFT.US')], 'US');
    expect(listSnapshot(db).map(s => s.code)).toEqual(['AAPL.US', 'BBCA', 'MSFT.US', 'TLKM']);   // no market: every row, as before
    expect(listSnapshot(db, 'IDX').map(s => s.code)).toEqual(['BBCA', 'TLKM']);
    expect(listSnapshot(db, 'US').map(s => s.code)).toEqual(['AAPL.US', 'MSFT.US']);
    replaceSnapshot(db, [row('NVDA.US')], 'US');
    expect(listSnapshot(db, 'US').map(s => s.code)).toEqual(['NVDA.US']);
    expect(listSnapshot(db, 'IDX').map(s => s.code)).toEqual(['BBCA', 'TLKM']);
    replaceSnapshot(db, [row('ASII')]);
    expect(listSnapshot(db, 'US').map(s => s.code)).toEqual(['NVDA.US']);
    expect(listSnapshot(db, 'IDX').map(s => s.code)).toEqual(['ASII']);
  });

  it('the snapshot info of each market has its own key', () => {
    const db = openDb(':memory:');
    setSnapshotInfo(db, { date: 20261019, count: 3, error: null });
    expect(getSnapshotInfo(db, 'US')).toBeNull();
    setSnapshotInfo(db, { date: 20261020, count: 500, error: null }, 'US');
    expect(getSnapshotInfo(db)).toEqual({ date: 20261019, count: 3, error: null });
    expect(getSnapshotInfo(db, 'US')).toEqual({ date: 20261020, count: 500, error: null });
  });
});

describe('refreshSnapshot', () => {
  const at = (iso: string) => () => new Date(iso);

  it('stores the snapshot once per WIB day and charges the calls to the sync run', async () => {
    const db = openDb(':memory:');
    const { log } = captureLog();
    const runId = startRun(db, '2026-10-19T11:00:00.000Z');
    finishRun(db, runId, { kind: 'daily', finishedIso: '2026-10-19T11:01:00.000Z', apiCalls: 300, status: 'ok', message: '' });
    const { p, urls } = screenerProvider(wireRows(3));
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T11:05:00.000Z'), log, runId })).toBe('fetched');
    expect(listSnapshot(db).map(s => s.code)).toEqual(['S0000', 'S0001', 'S0002']);
    expect(getSnapshotInfo(db)).toEqual({ date: 20261019, count: 3, error: null });
    expect(lastRun(db)!.apiCalls).toBe(300 + SCREENER_COST);
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T15:00:00.000Z'), log, runId })).toBe('skipped');
    expect(urls).toHaveLength(1);
    // 17:30 UTC is 00:30 WIB the next day.
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T17:30:00.000Z'), log, runId: 0 })).toBe('fetched');
  });

  it('a refused endpoint keeps the previous rows, records why, and is not retried the same day', async () => {
    const db = openDb(':memory:');
    const { log, lines } = captureLog();
    replaceSnapshot(db, [{ code: 'OLD', name: 'Old', sector: null, industry: null, marketCap: 1, eps: 1, dividendYield: null }]);
    const { p, urls } = screenerProvider([], () => new Response('Forbidden', { status: 403 }));
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T11:00:00.000Z'), log, runId: 0 })).toBe('failed');
    expect(listSnapshot(db).map(s => s.code)).toEqual(['OLD']);
    expect(getSnapshotInfo(db)).toMatchObject({ date: 20261019, count: 0 });
    expect(getSnapshotInfo(db)!.error).toContain('403');
    expect(getSnapshotInfo(db)!.error).not.toContain('SECRET123');
    expect(lines.some(l => l.includes('company snapshot failed'))).toBe(true);
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T12:00:00.000Z'), log, runId: 0 })).toBe('skipped');
    expect(urls).toHaveLength(1);
  });

  it('the US snapshot keeps its own day, key and rows, and charges its calls to the run', async () => {
    const db = openDb(':memory:');
    const { log } = captureLog();
    const runId = startRun(db, '2026-10-19T11:00:00.000Z');
    finishRun(db, runId, { kind: 'daily', finishedIso: '2026-10-19T11:01:00.000Z', apiCalls: 300, status: 'ok', message: '' });
    const { p, urls } = screenerProvider([], byExchange([...wireRows(2), ...usWireRows(3)]));
    const now = at('2026-10-19T11:05:00.000Z');
    expect(await refreshSnapshot({ db, provider: p, now, log, runId })).toBe('fetched');
    expect(await refreshSnapshot({ db, provider: p, now, log, runId }, 'US')).toBe('fetched');
    expect(listSnapshot(db, 'IDX').map(s => s.code)).toEqual(['S0000', 'S0001']);
    expect(listSnapshot(db, 'US').map(s => s.code)).toEqual(['U0000.US', 'U0001.US', 'U0002.US']);
    expect(getSnapshotInfo(db)).toEqual({ date: 20261019, count: 2, error: null });
    expect(getSnapshotInfo(db, 'US')).toEqual({ date: 20261019, count: 3, error: null });
    expect(lastRun(db)!.apiCalls).toBe(300 + 3 * SCREENER_COST);   // IDX, then the US snapshot's NYSE and NASDAQ pages
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T15:00:00.000Z'), log, runId }, 'US')).toBe('skipped');
    expect(urls).toHaveLength(3);
    // 17:30 UTC is 00:30 WIB the next day.
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T17:30:00.000Z'), log, runId: 0 }, 'US')).toBe('fetched');
  });

  it('a US attempt does not use up the IDX day, nor the other way round', async () => {
    const db = openDb(':memory:');
    const { log } = captureLog();
    const { p } = screenerProvider([], byExchange(wireRows(2)));
    const now = at('2026-10-19T11:00:00.000Z');
    expect(await refreshSnapshot({ db, provider: p, now, log, runId: 0 }, 'US')).toBe('failed');
    expect(getSnapshotInfo(db)).toBeNull();
    expect(await refreshSnapshot({ db, provider: p, now, log, runId: 0 })).toBe('fetched');
    expect(await refreshSnapshot({ db, provider: p, now, log, runId: 0 }, 'US')).toBe('skipped');
  });

  it('an empty US answer is a failure that keeps the previous US and IDX rows', async () => {
    const db = openDb(':memory:');
    const { log, lines } = captureLog();
    const row = (code: string): CompanySnapshot => ({ code, name: code, sector: null, industry: null, marketCap: 1, eps: 1, dividendYield: null });
    replaceSnapshot(db, [row('BBCA')]);
    replaceSnapshot(db, [row('AAPL.US')], 'US');
    const { p } = screenerProvider([], byExchange([]));
    expect(await refreshSnapshot({ db, provider: p, now: at('2026-10-19T11:00:00.000Z'), log, runId: 0 }, 'US')).toBe('failed');
    expect(getSnapshotInfo(db, 'US')).toEqual({ date: 20261019, count: 0, error: 'the screener returned no US stocks' });
    expect(listSnapshot(db, 'US').map(s => s.code)).toEqual(['AAPL.US']);
    expect(listSnapshot(db, 'IDX').map(s => s.code)).toEqual(['BBCA']);
    expect(lines.some(l => l.includes('company snapshot failed'))).toBe(true);
  });

  it('a provider without the endpoint is skipped', async () => {
    const db = openDb(':memory:');
    const { log } = captureLog();
    const { p } = screenerProvider([]);
    const bare = { ...p, companySnapshot: undefined, callsUsed: 0 };
    expect(await refreshSnapshot({ db, provider: bare, now: at('2026-10-19T11:00:00.000Z'), log, runId: 0 })).toBe('skipped');
  });
});

describe('screenerRows', () => {
  it('lists traded stocks with their snapshot, and leaves out stocks that stopped trading', () => {
    const db = openDb(':memory:');
    const bars = synth([100, 130, 100, 112, 99, 115]);
    seedTickers(db, { LIVE: bars, GONE: bars.slice(0, 20) });
    const snap: CompanySnapshot = { code: 'LIVE', name: 'Live', sector: 'Energy', industry: 'Coal', marketCap: 2e12, eps: 5, dividendYield: 0.02 };
    replaceSnapshot(db, [snap]);
    const rows = screenerRows(db);
    expect(rows.map(r => r.code)).toEqual(['LIVE']);
    expect(rows[0]).toMatchObject({ name: 'LIVE Tbk', sector: 'Energy', industry: 'Coal' });
    expect(rows[0].metrics.price).toBe(bars.at(-1)!.c);
    expect(rows[0].metrics.marketCap).toBe(2e12);
    expect(rows[0].metrics.dividendYield).toBeCloseTo(2, 10);
  });

  it('leaves out a US stock that would otherwise qualify', () => {
    const db = openDb(':memory:');
    const bars = synth([100, 130, 100, 112, 99, 115]);
    seedTickers(db, { LIVE: bars });
    upsertSymbols(db, [{ code: 'AAPL.US', name: 'Apple', type: 'Common Stock', isin: null }], '2026-10-12T11:00:00.000Z', 'US');
    upsertBars(db, bars.map(b => ({ code: 'AAPL.US', date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false })));
    expect(screenerRows(db).map(r => r.code)).toEqual(['LIVE']);
  });

  /** A US and a crypto universe over REGB's bars: a rising GSPC.INDX (JKSE.INDX stays flat), AAPL.US, BTC-USD.CC and a coin without bars. */
  const seedForeign = (db: ReturnType<typeof openDb>): number[] => {
    const at = '2026-10-12T11:00:00.000Z';
    const bars = synth(REG_BULL_ANCHORS);
    ensureTicker(db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, at);
    ensureTicker(db, { code: 'AAPL.US', name: 'Apple', type: 'Common Stock', market: 'US' }, at);
    ensureTicker(db, { code: 'BTC-USD.CC', name: 'Bitcoin', type: 'Currency', market: 'CC' }, at);
    ensureTicker(db, { code: 'ETH-USD.CC', name: 'Ethereum', type: 'Currency', market: 'CC' }, at);
    setUniverse(db, 'US', ['AAPL.US'], at);
    setUniverse(db, 'CC', ['BTC-USD.CC', 'ETH-USD.CC'], at);
    const gspc = bars.map((_, i) => 5000 + i * 10);
    upsertBars(db, bars.map((b, i) => ({ code: 'GSPC.INDX', date: b.t, open: gspc[i], high: gspc[i], low: gspc[i], close: gspc[i], adjClose: gspc[i], volume: 0, suspect: false })));
    for (const code of ['AAPL.US', 'BTC-USD.CC']) {
      upsertBars(db, bars.map(b => ({ code, date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false })));
    }
    return gspc;
  };

  it('compares a US stock with GSPC.INDX and leaves out the index and the IDX stocks', () => {
    const db = openDb(':memory:');
    const bars = synth(REG_BULL_ANCHORS);
    seedTickers(db, { LIVE: bars });
    const gspc = seedForeign(db);
    replaceSnapshot(db, [{ code: 'AAPL.US', name: 'Apple Inc', sector: 'Technology', industry: 'Hardware', marketCap: 3e12, eps: 6, dividendYield: 0.005 }], 'US');
    const rows = screenerRows(db, 'US');
    expect(rows.map(r => r.code)).toEqual(['AAPL.US']);
    const { metrics } = rows[0];
    const indexChange3m = (gspc.at(-1)! / gspc.at(-1 - 63)! - 1) * 100;
    expect(metrics.change3m).not.toBeNull();
    expect(metrics.rs3m).toBeCloseTo(metrics.change3m! - indexChange3m, 10);
    expect(screenerRows(db, 'IDX').map(r => r.code)).toEqual(['LIVE']);
    expect(screenerRows(db)[0].metrics.rs3m).toBeCloseTo(screenerRows(db)[0].metrics.change3m!, 10);   // JKSE.INDX is flat: no excess over it
    expect(rows[0]).toMatchObject({ name: 'Apple', sector: 'Technology', industry: 'Hardware' });
    expect(metrics.marketCap).toBe(3e12);
  });

  it('lists the crypto universe, the benchmark among it, with no fundamentals and the benchmark as a null excess', () => {
    const db = openDb(':memory:');
    seedForeign(db);
    const rows = screenerRows(db, 'CC');
    expect(rows.map(r => r.code)).toEqual(['BTC-USD.CC']);        // ETH-USD.CC has no bars
    expect(rows[0]).toMatchObject({ name: 'Bitcoin', sector: null, industry: null });
    expect(rows[0].metrics).toMatchObject({ marketCap: null, eps: null, pe: null, earningsYield: null, dividendYield: null });
    expect(rows[0].metrics.rs3m).toBeCloseTo(0, 10);                // BTC against itself
    expect(rows[0].metrics.price).toBe(synth(REG_BULL_ANCHORS).at(-1)!.c);
  });

  it('a crypto row reads a year of calendar days and takes its dollar volume as the traded value', () => {
    const db = openDb(':memory:');
    const at = '2026-10-12T11:00:00.000Z';
    for (const code of ['BTC-USD.CC', 'SHIB-USD.CC']) ensureTicker(db, { code, name: code, type: 'Currency', market: 'CC' }, at);
    setUniverse(db, 'CC', ['BTC-USD.CC', 'SHIB-USD.CC'], at);
    const days = Array.from({ length: 400 }, (_, i) => addDaysYmd(20251001, i));
    const bar = (code: string, date: number, close: number, volume: number) => ({ code, date, open: close, high: close, low: close, close, adjClose: close, volume, suspect: false });
    upsertBars(db, days.map((d, i) => bar('BTC-USD.CC', d, 70_000 + i, 4e10)));
    upsertBars(db, days.map((d, i) => bar('SHIB-USD.CC', d, 0.00001 * (1 + i / 1000), 2e8)));
    const rows = screenerRows(db, 'CC');
    const btc = rows.find(r => r.code === 'BTC-USD.CC')!.metrics, shib = rows.find(r => r.code === 'SHIB-USD.CC')!.metrics;
    expect(btc.avgValue20).toBeCloseTo(4e10, 0);
    expect(shib.avgValue20).toBeCloseTo(2e8, 0);
    expect(btc.change1y).toBeCloseTo(((70_000 + 399) / (70_000 + 399 - 365) - 1) * 100, 6);
    expect(shib.change1y).not.toBeNull();
  });

  it('is empty for a market without benchmark bars', () => {
    const db = openDb(':memory:');
    seedTickers(db, { LIVE: synth(REG_BULL_ANCHORS) });
    expect(screenerRows(db, 'US')).toEqual([]);
    expect(screenerRows(db, 'CC')).toEqual([]);
  });

  it('with foreign flow on, gives each stock its flow metrics, and 0 on a downloaded day where it has no row', () => {
    const db = openDb(':memory:');
    const bars = synth([100, 130, 100, 112, 99, 115]);
    seedTickers(db, { AAAA: bars, BBBB: bars });
    enableFlow(db);
    const last5 = bars.slice(-5).map(b => b.t);
    for (const [i, date] of last5.entries()) {
      // AAAA nets +600 every day; BBBB nets -100 on the two oldest days and has no row after them.
      const rows = [{ code: 'AAAA', buy: 10, sell: 4, avgPrice: 100 }, ...(i < 2 ? [{ code: 'BBBB', buy: 0, sell: 2, avgPrice: 50 }] : [])];
      storeFlowDay(db, date, rows, '2026-10-12T11:00:00.000Z');
    }
    const byCode = new Map(screenerRows(db).map(r => [r.code, r.metrics]));
    expect(byCode.get('AAAA')).toMatchObject({ foreignNet1d: 600, foreignNet5d: 3000, foreignNet20d: null, foreignStreak: 5 });
    expect(byCode.get('BBBB')).toMatchObject({ foreignNet1d: 0, foreignNet5d: -200, foreignNet20d: null, foreignStreak: 0 });
  });

  it('is empty without index bars', () => {
    expect(screenerRows(openDb(':memory:'))).toEqual([]);
  });

  it("prices a stock at today's live bar", () => {
    const db = openDb(':memory:');
    const bars = synth([100, 130, 100, 112, 99, 115]);
    seedTickers(db, { LIVE: bars });
    const date = addDaysYmd(bars.at(-1)!.t, 1), c = bars.at(-1)!.c + 5;
    replaceLiveBars(db, ['LIVE', 'JKSE.INDX'].map(code =>
      ({ code, date, open: c, high: c + 1, low: c - 1, close: c, adjClose: c, volume: 1000, asOf: 1 })));
    expect(screenerRows(db)[0].metrics.price).toBe(c);
  });
});
