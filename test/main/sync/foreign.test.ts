import { beforeEach, describe, expect, it } from 'vitest';
import { CRYPTO_UNIVERSE, US_UNIVERSE_MIN } from '../../../src/shared/markets';
import { avgTradedValue20, barAt } from '../../../src/main/db/bars';
import { deleteSetting } from '../../../src/main/db/settings';
import { getSyncState } from '../../../src/main/db/sync-state';
import { ensureTicker, setUniverse, universeCodes, upsertSymbols } from '../../../src/main/db/tickers';
import { ProviderError } from '../../../src/main/providers/types';
import type { SyncProgress } from '../../../src/main/sync/context';
import { syncForeignUniverses } from '../../../src/main/sync/foreign';
import { screenerRows } from '../../../src/main/screener/rows';
import { runSync } from '../../../src/main/sync/run';
import { eodRow, makeEnv, NOW } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

/** Monday 2026-10-12 17:00 in New York (21:00 UTC): the US session has closed, crypto's day has 3 hours to run. */
const MONDAY_CLOSE = new Date('2026-10-12T21:00:00.000Z');
/** Saturday 2026-10-17 12:00 UTC: the last US session is Friday 2026-10-16. */
const SATURDAY = new Date('2026-10-17T12:00:00.000Z');

/** `NOW` is Monday 07:00 in New York, so the 2026-10-12 US row is the morning's, not a final bar. */
const US_DATES = ['2015-01-02', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-12'];
/** Crypto trades daily; the row dated `NOW`'s UTC day (2026-10-12) is still forming. */
const CC_DATES = ['2015-01-02', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12'];
const rowsOf = (dates: readonly string[], first: number): Record<string, unknown>[] => dates.map((d, i) => eodRow(d, first + i));

/** Gives the fake a history for each code. */
function serve(env: Env, codes: readonly string[], dates: readonly string[]): void {
  codes.forEach((code, i) => {
    env.fake.data.history[code] = rowsOf(dates, 100 + 50 * i);
  });
}

/** A US universe of `GSPC.INDX` and `members`, a crypto universe of `BTC-USD.CC`. */
function seed(env: Env, members: readonly string[] = ['AAPL.US', 'MSFT.US']): void {
  const at = NOW.toISOString();
  ensureTicker(env.db, { code: 'GSPC.INDX', name: 'S&P 500', type: 'INDEX', market: 'US' }, at);
  upsertSymbols(env.db, members.map((code) => ({ code, name: code, type: 'Common Stock', isin: null })), at, 'US');
  setUniverse(env.db, 'US', members, at);
  ensureTicker(env.db, { code: 'BTC-USD.CC', name: 'BTC-USD', type: 'Currency', market: 'CC' }, at);
  setUniverse(env.db, 'CC', ['BTC-USD.CC'], at);
}

const lastDate = (env: Env, code: string): number | null => getSyncState(env.db, code)?.lastDate ?? null;
const eodCodes = (env: Env): string[] => env.fake.requests.filter((u) => u.pathname.startsWith('/api/eod/')).map((u) => u.pathname.slice('/api/eod/'.length));
const ALL = ['GSPC.INDX', 'AAPL.US', 'MSFT.US', 'BTC-USD.CC'];

let env: Env;
beforeEach(() => {
  env = makeEnv();
  seed(env);
  serve(env, ['GSPC.INDX', 'AAPL.US', 'MSFT.US'], US_DATES);
  serve(env, ['BTC-USD.CC'], CC_DATES);
});

describe('syncForeignUniverses', () => {
  it('the first run fetches each benchmark and member whole from 2015, benchmarks first', async () => {
    const ctx = env.ctx();
    await syncForeignUniverses(ctx);
    for (const code of ALL) {
      expect(env.eod(code)).toHaveLength(1);
      expect(env.eod(code)[0]?.searchParams.get('from')).toBe('2015-01-01');
      expect(getSyncState(env.db, code)).toMatchObject({ firstDate: 20150102 });
      expect(ctx.fullyFetched.has(code)).toBe(true);
      expect(ctx.updated.has(code)).toBe(true);
    }
    expect(eodCodes(env)[0]).toBe('GSPC.INDX');
    expect(eodCodes(env).indexOf('BTC-USD.CC')).toBeGreaterThan(eodCodes(env).indexOf('AAPL.US'));
    expect(ctx.failures).toEqual([]);
  });

  it('keeps each market to its own clock: the New York morning bar is not stored, nor the UTC day still forming', async () => {
    await syncForeignUniverses(env.ctx());
    // Monday 07:00 in New York: the 2026-10-12 US row is not final, although the WIB rule would keep it.
    expect(lastDate(env, 'AAPL.US')).toBe(20261009);
    expect(barAt(env.db, 'AAPL.US', 20261012)).toBeNull();
    expect(lastDate(env, 'GSPC.INDX')).toBe(20261009);
    // Crypto's 2026-10-12 bar is still open.
    expect(lastDate(env, 'BTC-USD.CC')).toBe(20261011);
    expect(barAt(env.db, 'BTC-USD.CC', 20261012)).toBeNull();
  });

  it('a later run catches up only the codes behind their market\'s last completed session', async () => {
    await syncForeignUniverses(env.ctx());
    env.fake.requests.length = 0;

    // An hour later: every code already holds its market's last completed session.
    env.deps.now = () => new Date(NOW.getTime() + 3_600_000);
    await syncForeignUniverses(env.ctx());
    expect(env.fake.requests).toHaveLength(0);

    // After the US close the US codes are behind (Monday's bar is final now); crypto's last session is still Sunday.
    env.deps.now = () => MONDAY_CLOSE;
    const ctx = env.ctx();
    await syncForeignUniverses(ctx);
    expect(eodCodes(env).sort()).toEqual(['AAPL.US', 'GSPC.INDX', 'MSFT.US']);
    for (const code of ['GSPC.INDX', 'AAPL.US', 'MSFT.US']) {
      expect(env.eod(code)[0]?.searchParams.get('from')).toBe('2026-10-09');
      expect(lastDate(env, code)).toBe(20261012);
      expect(ctx.updated.has(code)).toBe(true);
    }
    expect(ctx.fullyFetched.size).toBe(0);
    expect(lastDate(env, 'BTC-USD.CC')).toBe(20261011);
  });

  it('a member that joined later is fetched whole and the others are left alone', async () => {
    await syncForeignUniverses(env.ctx());
    env.fake.requests.length = 0;
    serve(env, ['NVDA.US'], US_DATES);
    upsertSymbols(env.db, [{ code: 'NVDA.US', name: 'NVDA', type: 'Common Stock', isin: null }], NOW.toISOString(), 'US');
    setUniverse(env.db, 'US', ['AAPL.US', 'MSFT.US', 'NVDA.US'], NOW.toISOString());
    await syncForeignUniverses(env.ctx());
    expect(eodCodes(env)).toEqual(['NVDA.US']);
    expect(env.eod('NVDA.US')[0]?.searchParams.get('from')).toBe('2015-01-01');
    expect(lastDate(env, 'NVDA.US')).toBe(20261009);
  });

  it('a US member behind on a Saturday is caught up once, not on every run', async () => {
    await syncForeignUniverses(env.ctx());
    env.fake.data.history['AAPL.US'] = rowsOf([...US_DATES, '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'], 100);
    env.fake.requests.length = 0;
    env.deps.now = () => SATURDAY;

    await syncForeignUniverses(env.ctx());
    expect(env.eod('AAPL.US')).toHaveLength(1);
    expect(lastDate(env, 'AAPL.US')).toBe(20261016);

    await syncForeignUniverses(env.ctx());
    expect(env.eod('AAPL.US')).toHaveLength(1);
  });

  it('on a US weekday holiday the benchmark gets no new bar, so no member is asked for one', async () => {
    const noMonday = US_DATES.filter((d) => d !== '2026-10-12');
    serve(env, ['GSPC.INDX', 'AAPL.US', 'MSFT.US'], noMonday);
    await syncForeignUniverses(env.ctx());
    env.fake.requests.length = 0;

    // Monday 2026-10-12 after the close, a holiday: only the benchmark is asked, and it has nothing new.
    env.deps.now = () => MONDAY_CLOSE;
    await syncForeignUniverses(env.ctx());
    expect(eodCodes(env)).toEqual(['GSPC.INDX']);
    expect(lastDate(env, 'GSPC.INDX')).toBe(20261009);
    expect(lastDate(env, 'AAPL.US')).toBe(20261009);

    // Tuesday after the close the market traded: the benchmark first, then the members, each up to Tuesday.
    for (const code of ['GSPC.INDX', 'AAPL.US', 'MSFT.US']) env.fake.data.history[code].push(eodRow('2026-10-13', 999));
    env.fake.requests.length = 0;
    env.deps.now = () => new Date(MONDAY_CLOSE.getTime() + 86_400_000);
    await syncForeignUniverses(env.ctx());
    expect(eodCodes(env)[0]).toBe('GSPC.INDX');
    expect(eodCodes(env).filter((c) => c.endsWith('.US')).sort()).toEqual(['AAPL.US', 'MSFT.US']);
    for (const code of ['GSPC.INDX', 'AAPL.US', 'MSFT.US']) expect(lastDate(env, code)).toBe(20261013);
  });

  it('crypto pairs follow BTC-USD.CC, which is asked once although it is a member too', async () => {
    ensureTicker(env.db, { code: 'ETH-USD.CC', name: 'ETH-USD', type: 'Currency', market: 'CC' }, NOW.toISOString());
    setUniverse(env.db, 'CC', ['BTC-USD.CC', 'ETH-USD.CC'], NOW.toISOString());
    serve(env, ['BTC-USD.CC', 'ETH-USD.CC'], CC_DATES.filter((d) => d !== '2026-10-12'));
    await syncForeignUniverses(env.ctx());
    expect(env.eod('BTC-USD.CC')).toHaveLength(1);
    expect(lastDate(env, 'ETH-USD.CC')).toBe(20261011);
    env.fake.requests.length = 0;

    // A day on, BTC has no new bar (the provider is late): ETH is not asked either.
    env.deps.now = () => new Date(NOW.getTime() + 86_400_000);
    await syncForeignUniverses(env.ctx());
    expect(eodCodes(env).filter((c) => c.endsWith('.CC'))).toEqual(['BTC-USD.CC']);

    // Once BTC has the day, ETH is caught up to it.
    for (const code of ['BTC-USD.CC', 'ETH-USD.CC']) env.fake.data.history[code].push(eodRow('2026-10-12', 500));
    env.fake.requests.length = 0;
    env.deps.now = () => new Date(NOW.getTime() + 2 * 86_400_000);
    await syncForeignUniverses(env.ctx());
    expect(eodCodes(env).filter((c) => c.endsWith('.CC'))).toEqual(['BTC-USD.CC', 'ETH-USD.CC']);
    expect(lastDate(env, 'ETH-USD.CC')).toBe(20261012);
    expect(lastDate(env, 'BTC-USD.CC')).toBe(20261012);
  });

  it('a member whose complete history came back empty is asked again only after 7 days, and an empty answer then is logged', async () => {
    upsertSymbols(env.db, [{ code: 'NEW.US', name: 'NEW', type: 'Common Stock', isin: null }], NOW.toISOString(), 'US');
    setUniverse(env.db, 'US', ['AAPL.US', 'MSFT.US', 'NEW.US'], NOW.toISOString());
    env.fake.data.history['NEW.US'] = [];
    await syncForeignUniverses(env.ctx());
    expect(env.eod('NEW.US')).toHaveLength(1);
    expect(getSyncState(env.db, 'NEW.US')).toMatchObject({ lastDate: null, lastFullFetch: NOW.toISOString() });

    for (const days of [0.5, 6.9]) {
      env.deps.now = () => new Date(NOW.getTime() + days * 86_400_000);
      await syncForeignUniverses(env.ctx());
    }
    expect(env.eod('NEW.US')).toHaveLength(1);
    expect(env.logs.filter((l) => l.includes('NEW.US'))).toEqual([]);

    const later = new Date(NOW.getTime() + 7 * 86_400_000);
    env.deps.now = () => later;
    await syncForeignUniverses(env.ctx());
    expect(env.eod('NEW.US')).toHaveLength(2);
    expect(env.logs.filter((l) => l.includes('NEW.US'))).toEqual(['info foreign: NEW.US still has no bars; it is asked again in 7 days']);
    expect(getSyncState(env.db, 'NEW.US')?.lastFullFetch).toBe(later.toISOString());

    // Once the provider has its bars, the next refetch stores them.
    env.fake.data.history['NEW.US'] = rowsOf(US_DATES, 40);
    env.deps.now = () => new Date(later.getTime() + 7 * 86_400_000);
    await syncForeignUniverses(env.ctx());
    expect(env.eod('NEW.US')).toHaveLength(3);
    expect(lastDate(env, 'NEW.US')).toBe(20261012);
  });

  it('a code that already failed in this run is not requested', async () => {
    const ctx = env.ctx();
    ctx.failed.add('MSFT.US');
    await syncForeignUniverses(ctx);
    expect(env.eod('MSFT.US')).toHaveLength(0);
    expect(env.eod('AAPL.US')).toHaveLength(1);
  });

  it('a 404 for one member is one failure and the rest continue', async () => {
    // A history key makes the fake request go out (the helper answers codes without one for free); the override turns it into a 404.
    env.fake.data.history['AAPL.US'] = [];
    env.fake.override = (u) => (u.pathname === '/api/eod/AAPL.US' ? new Response('Ticker Not Found.', { status: 404 }) : undefined);
    const ctx = env.ctx();
    await syncForeignUniverses(ctx);
    expect(ctx.failures).toHaveLength(1);
    expect(ctx.failures[0]).toMatch(/^AAPL\.US: /);
    expect(ctx.failed.has('AAPL.US')).toBe(true);
    for (const code of ['GSPC.INDX', 'MSFT.US', 'BTC-USD.CC']) expect(lastDate(env, code)).not.toBeNull();
  });

  it('a 402 ends the run', async () => {
    env.fake.override = (u) => (u.pathname === '/api/eod/AAPL.US' ? new Response('Payment Required', { status: 402 }) : undefined);
    const ctx = env.ctx();
    const err = await syncForeignUniverses(ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe('quota');
    expect(ctx.failures).toEqual([]);
    // Crypto comes after the US market, so it was never reached.
    expect(env.eod('BTC-USD.CC')).toHaveLength(0);
  });

  it('reports progress per market in the foreign phase', async () => {
    const events: SyncProgress[] = [];
    await syncForeignUniverses({ ...env.ctx(), onProgress: (p) => events.push(p) });
    expect(events.every((e) => e.phase === 'foreign')).toBe(true);
    expect(events.map((e) => `${e.done}/${e.total}`)).toEqual(['1/3', '2/3', '3/3', '1/1']);
  });

  it('leaves the run\'s own provisional rule alone', async () => {
    const ctx = env.ctx();
    const rule = ctx.opts.provisional;
    await syncForeignUniverses(ctx);
    expect(ctx.opts.provisional).toBe(rule);
  });
});

describe('runSync', () => {
  /** A fresh database with no US snapshot: 410 US stocks in the symbol list and the screener, and a history for everything. */
  function freshEnv(): { env: Env; stocks: string[] } {
    const fresh = makeEnv();
    deleteSetting(fresh.db, 'universe.US.at');
    const stocks = Array.from({ length: 410 }, (_, i) => `S${String(i).padStart(3, '0')}`);
    fresh.fake.data.marketSymbols = {
      US: stocks.map((code) => ({ Code: code, Name: code, Exchange: 'NASDAQ', Type: 'Common Stock', Isin: null })),
      CC: [],
    };
    fresh.fake.data.screener = [
      ...(fresh.fake.data.screener ?? []),
      ...stocks.map((code, i) => ({ code, name: code, exchange: 'NASDAQ', market_capitalization: (1000 - i) * 1e10, earnings_share: 1, dividend_yield: 0.01, sector: 'Tech', industry: 'Software' })),
    ];
    serve(fresh, ['GSPC.INDX', ...stocks.map((c) => `${c}.US`)], US_DATES);
    serve(fresh, CRYPTO_UNIVERSE, CC_DATES);
    return { env: fresh, stocks };
  }

  it('a full first sync on a fresh database ends with US members and crypto pairs holding bars', async () => {
    const { env: fresh, stocks } = freshEnv();
    const r = await runSync(fresh.deps);
    expect(r.failures).toEqual([]);
    expect(r.status).toBe('ok');
    const us = universeCodes(fresh.db, 'US');
    expect(us).toHaveLength(stocks.length + 1);
    expect(us[0]).toBe('GSPC.INDX');
    for (const code of us) expect(lastDate(fresh, code)).toBe(20261009);
    const cc = universeCodes(fresh.db, 'CC');
    expect(cc).toHaveLength(CRYPTO_UNIVERSE.length);
    for (const code of cc) expect(lastDate(fresh, code)).toBe(20261011);
    expect(r.updatedCodes).toEqual(expect.arrayContaining(['GSPC.INDX', 'S000.US', 'BTC-USD.CC']));
  });

  it('end to end: NYSE and NASDAQ pages full of other listings still fill the US universe, crypto values are dollars, two runs end ok', async () => {
    const fresh = makeEnv();
    deleteSetting(fresh.db, 'universe.US.at');
    // 300 screener rows per exchange, interleaved by market cap, as EODHD's main exchanges mix them: 7 in 10 are common stocks;
    // the rest are ETFs, preferreds (a type the US list leaves out) and OTC lines (an exchange it leaves out), none of them members.
    const usList: Record<string, unknown>[] = [];
    const screener: Record<string, unknown>[] = [];
    const commons: string[] = [];
    const prefix = { NYSE: 'N', NASDAQ: 'Q' } as const;
    for (let i = 0; i < 300; i++) {
      for (const [n, exchange] of (['NYSE', 'NASDAQ'] as const).entries()) {
        const code = `${prefix[exchange]}${String(i).padStart(3, '0')}`;
        const kind = ['Common Stock', 'Common Stock', 'Common Stock', 'ETF', 'Common Stock', 'Common Stock', 'Common Stock', 'Preferred Stock', 'Common Stock', 'OTC'][i % 10];
        usList.push({ Code: code, Name: code, Exchange: kind === 'OTC' ? 'OTC' : exchange, Type: kind === 'OTC' ? 'Common Stock' : kind, Isin: null });
        screener.push({ code, name: code, exchange, market_capitalization: (3000 - 2 * i - n) * 1e9, earnings_share: 1, dividend_yield: 0.01, sector: 'Tech', industry: 'Software' });
        if (kind === 'Common Stock') commons.push(`${code}.US`);
      }
    }
    fresh.fake.data.marketSymbols = {
      US: usList,
      CC: CRYPTO_UNIVERSE.map((code) => ({ Code: code.slice(0, -'.CC'.length), Name: code, Exchange: 'CC', Type: 'Currency', Isin: null })),
    };
    fresh.fake.data.screener = [...(fresh.fake.data.screener ?? []), ...screener];
    serve(fresh, ['GSPC.INDX', ...commons], US_DATES);
    // EODHD's crypto volume is in dollars: BTC trades about $40 bn a day at about $77,775, SHIB about $200 M at a fraction of a cent.
    const coin = (close: number, volume: number) => CC_DATES.map((d) => eodRow(d, close, { volume, high: close * 1.01, low: close * 0.99 }));
    for (const code of CRYPTO_UNIVERSE) fresh.fake.data.history[code] = coin(10, 5e7);
    fresh.fake.data.history['BTC-USD.CC'] = coin(77_775, 4e10);
    fresh.fake.data.history['SHIB-USD.CC'] = coin(0.0000123, 2e8);

    const first = await runSync(fresh.deps);
    expect(first.failures).toEqual([]);
    expect(first.status).toBe('ok');
    const members = universeCodes(fresh.db, 'US').slice(1);
    expect(commons.length).toBeGreaterThanOrEqual(US_UNIVERSE_MIN);
    expect(members.length).toBeGreaterThanOrEqual(US_UNIVERSE_MIN);
    expect(new Set(members)).toEqual(new Set(commons));
    for (const code of members.slice(0, 5)) expect(lastDate(fresh, code)).toBe(20261009);

    const value = avgTradedValue20(fresh.db, undefined, 'CC');
    expect(value.get('BTC-USD.CC')).toBeCloseTo(4e10, 0);
    expect(value.get('SHIB-USD.CC')).toBeCloseTo(2e8, 0);
    const btcRow = screenerRows(fresh.db, 'CC').find((r) => r.code === 'BTC-USD.CC');
    expect(btcRow?.metrics.avgValue20).toBeCloseTo(4e10, 0);

    // After the US close the members' Monday bars are final: the second run catches them up and ends ok too.
    fresh.fake.requests.length = 0;
    fresh.deps.now = () => MONDAY_CLOSE;
    const second = await runSync(fresh.deps);
    expect(second.failures).toEqual([]);
    expect(second.status).toBe('ok');
    expect(lastDate(fresh, 'GSPC.INDX')).toBe(20261012);
    expect(lastDate(fresh, members[0])).toBe(20261012);
    expect(fresh.fake.requests.filter((u) => u.pathname === '/api/screener')).toEqual([]);
  });

  it('a run limited to some codes fetches no foreign history', async () => {
    await runSync(env.deps, { codes: ['BBCA'] });
    expect(eodCodes(env).filter((c) => !/^(BBCA|JKSE)/.test(c))).toEqual([]);
  });
});
