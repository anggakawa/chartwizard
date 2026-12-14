import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createYahooProvider, USER_AGENT } from '../../../src/main/providers/yahoo';
import { INDEX_CODE } from '../../../src/shared/data-types';
import { isMinuteKey } from '../../../src/shared/bar-time';
import { createFakeYahoo } from '../../helpers/fake-yahoo';

const NOW = new Date('2026-10-12T11:00:00.000Z');
const FIXTURES = join(__dirname, '../../fixtures/yahoo/intraday');

const fake = createFakeYahoo({ bars: {}, splits: {}, quotes: [], live: {}, noAdjClose: [] });
const p = createYahooProvider({ token: '', fetch: fake.fetch, sleep: async () => {}, now: () => NOW });

const rejection = async (promise: Promise<unknown>): Promise<unknown> => promise.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e);

const wib = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00+07:00`) / 1000; // '2026-11-10 11:50'
type Row = [time: string, o: number | null, h: number | null, l: number | null, c: number | null, v: number | null];

/** A chart response of `rows`; `meta` and `splits` as Yahoo sends them. */
function chart(rows: Row[], meta: Record<string, unknown> = {}, splits: { date: number; numerator: number; denominator: number }[] = []): Response {
  const result: Record<string, unknown> = {
    meta,
    timestamp: rows.map(r => wib(r[0])),
    indicators: { quote: [{ open: rows.map(r => r[1]), high: rows.map(r => r[2]), low: rows.map(r => r[3]), close: rows.map(r => r[4]), volume: rows.map(r => r[5]) }] },
  };
  if (splits.length > 0) result.events = { splits: Object.fromEntries(splits.map(s => [String(s.date), { ...s, splitRatio: `${s.numerator}:${s.denominator}` }])) };
  return Response.json({ chart: { result: [result], error: null } });
}

/** Answers every later chart request with a copy of `res`, until the next `serve`. */
function serve(res: Response): void {
  fake.override = u => (u.pathname.startsWith('/v8/') ? res.clone() : undefined);
}

beforeEach(() => {
  fake.requests.length = 0;
  fake.override = null;
});

describe('createYahooProvider intraday', () => {
  it('drops the lunch-break nulls and the off-grid quote stamp', async () => {
    // Rows as Yahoo sent them for BBCA.JK at 5m, moved to after the break.
    serve(chart([
      ['2026-11-10 11:50', 5350, 5350, 5325, 5350, 273700], ['2026-11-10 11:55', 5325, 5350, 5325, 5350, 312900],
      ['2026-11-10 12:00', null, null, null, null, null], ['2026-11-10 13:30', 5350, 5350, 5325, 5325, 402000],
      ['2026-11-10 13:34', 5325, 5325, 5325, 5325, 0],
    ], { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 13:34') }));
    expect(await p.intraday!('BBCA', '5m')).toEqual({ asOf: wib('2026-11-10 13:34'), bars: [
      { t: 202611101150, o: 5350, h: 5350, l: 5325, c: 5350, v: 273700 }, { t: 202611101155, o: 5325, h: 5350, l: 5325, c: 5350, v: 312900 },
      { t: 202611101330, o: 5350, h: 5350, l: 5325, c: 5325, v: 402000 },
    ] });
  });

  it('drops a quote stamp that sits on the grid, and keeps a zero-volume bar that is not one', async () => {
    serve(chart([['2026-11-10 15:30', 10, 11, 9, 10, 500], ['2026-11-10 15:45', 10, 12, 10, 11, 700], ['2026-11-10 16:00', 11, 11, 11, 11, 0]],
      { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 16:00') }));
    expect((await p.intraday!('BBCA', '15m')).bars.map(b => b.t)).toEqual([202611101530, 202611101545]);
    // The index never has volume: its last bar is a bar.
    serve(chart([['2026-11-10 11:40', 7000, 7001, 6999, 7000, 0], ['2026-11-10 11:45', 7000, 7002, 7000, 7001, 0]],
      { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 11:49') }));
    expect((await p.intraday!(INDEX_CODE, '5m')).bars.map(b => b.t)).toEqual([202611101140, 202611101145]);
  });

  it('returns no bars for only a quote stamp, and keeps a lone real bar', async () => {
    serve(chart([['2026-11-10 09:02', 5325, 5325, 5325, 5325, 0]], { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 09:02') }));
    expect(await p.intraday!('BBCA', '5m')).toEqual({ bars: [], asOf: wib('2026-11-10 09:02') });
    serve(chart([['2026-11-10 09:00', 5325, 5350, 5325, 5350, 100]], { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 09:03') }));
    expect((await p.intraday!('BBCA', '5m')).bars).toHaveLength(1);
    serve(chart([], { gmtoffset: 25200 }));
    expect(await p.intraday!('BBCA', '5m')).toEqual({ bars: [], asOf: null });
  });

  it('scales prices before a split back to traded prices and leaves the volume', async () => {
    serve(chart([['2026-11-09 15:00', 111.25, 112, 110.5, 111.26, 1000], ['2026-11-10 09:00', 111, 112, 110, 111.5, 2000]],
      { gmtoffset: 25200, regularMarketTime: wib('2026-11-10 09:30') }, [{ date: wib('2026-11-10 09:00'), numerator: 10, denominator: 1 }]));
    expect((await p.intraday!('ABCD', '1h')).bars).toEqual([
      { t: 202611091500, o: 1112.5, h: 1120, l: 1105, c: 1112.6, v: 1000 }, { t: 202611100900, o: 111, h: 112, l: 110, c: 111.5, v: 2000 },
    ]);
  });

  it('keeps the later row of a key listed twice, assumes WIB without an offset and reads a missing volume as 0', async () => {
    serve(chart([['2026-11-10 09:00', 1, 1, 1, 1, 10], ['2026-11-10 09:00', 2, 2, 2, 2, null]], { regularMarketTime: wib('2026-11-10 09:04') }));
    expect((await p.intraday!('BBCA', '5m')).bars).toEqual([{ t: 202611100900, o: 2, h: 2, l: 2, c: 2, v: 0 }]);
  });

  it('asks for the timeframe\'s history with splits only', async () => {
    serve(chart([], { gmtoffset: 25200 }));
    await p.intraday!('BBCA', '15m'); await p.intraday!(INDEX_CODE, '4h');
    const [a, b] = fake.requests.map(r => r.url);
    const nowS = Math.floor(NOW.getTime() / 1000);
    // The start is rounded up to the next UTC midnight, so it does not move during the day.
    const from = (days: number): string => String(Math.ceil((nowS - days * 86_400) / 86_400) * 86_400);
    expect(a.pathname).toBe('/v8/finance/chart/BBCA.JK');
    expect(Object.fromEntries(['interval', 'period1', 'period2', 'events', 'includePrePost'].map(k => [k, a.searchParams.get(k)]))).toEqual({
      interval: '15m', period1: from(59), period2: String(nowS + 86_400), events: 'split', includePrePost: 'false' });
    expect(b.pathname).toBe(`/v8/finance/chart/${encodeURIComponent('^JKSE')}`);
    expect([b.searchParams.get('interval'), b.searchParams.get('period1')]).toEqual(['4h', from(729)]);
    expect(fake.requests.every(r => new Headers(r.init?.headers).get('user-agent') === USER_AGENT)).toBe(true);
  });

  it('starts the history at the same UTC midnight all day, and does not round a clock already on one', async () => {
    serve(chart([], { gmtoffset: 25200 }));
    const period1 = async (at: string): Promise<string | null> => {
      fake.requests.length = 0;
      const q = createYahooProvider({ token: '', fetch: fake.fetch, sleep: async () => {}, now: () => new Date(at) });
      await q.intraday!('BBCA', '15m');
      return fake.requests[0].url.searchParams.get('period1');
    };
    const midnight = String(Date.parse('2026-08-15T00:00:00Z') / 1000);
    expect(await period1('2026-10-12T03:00:00Z')).toBe(midnight);
    expect(await period1('2026-10-12T09:59:59Z')).toBe(midnight);
    expect(await period1('2026-10-13T00:00:00Z')).toBe(midnight);
  });

  it('fails as history does', async () => {
    serve(Response.json({ chart: { result: null, error: null } }));
    expect(await rejection(p.intraday!('BBCA', '5m'))).toMatchObject({ name: 'ProviderError', kind: 'format' });
    expect(await rejection(p.intraday!('AAPL.US', '5m'))).toMatchObject({ message: 'intraday expects a bare IDX code, got AAPL.US' });
  });

  it('reads the synthetic 5m response, dropping the lunch null and the off-grid quote stamp', async () => {
    serve(Response.json(JSON.parse(readFileSync(join(FIXTURES, 'BBCA.JK-5m.json'), 'utf8'))));
    const { asOf, bars } = await p.intraday!('BBCA', '5m');
    expect(asOf).toBe(wib('2026-11-10 14:29'));
    expect(bars).toHaveLength(23);
    expect([bars[0].t, bars.at(-1)!.t]).toEqual([202611100900, 202611101420]);
    expect(bars.map(b => b.t)).not.toContain(202611101200);   // the lunch-break row of nulls
    expect(bars.map(b => b.t)).not.toContain(202611101429);   // the quote stamp, off the 5m grid
    expect(bars.every((b, i) => isMinuteKey(b.t) && (b.t % 10000) % 5 === 0 && (i === 0 || b.t > bars[i - 1].t))).toBe(true);
    expect(bars.every(b => [b.o, b.h, b.l, b.c, b.v].every(Number.isFinite))).toBe(true);
  });

  it('reads the synthetic 4h response, a bar per 4h slot', async () => {
    serve(Response.json(JSON.parse(readFileSync(join(FIXTURES, 'BBCA.JK-4h.json'), 'utf8'))));
    const { asOf, bars } = await p.intraday!('BBCA', '4h');
    expect(asOf).toBe(wib('2026-11-06 13:00'));
    expect(bars).toHaveLength(10);
    expect(bars.map(b => b.t).slice(0, 2)).toEqual([202611020900, 202611021300]);
    expect(bars.every((b, i) => isMinuteKey(b.t) && (b.t % 10000) % 100 === 0 && (i === 0 || b.t > bars[i - 1].t))).toBe(true);
    expect(bars.every(b => [b.o, b.h, b.l, b.c, b.v].every(Number.isFinite))).toBe(true);
  });
});
