import { beforeEach, describe, expect, it } from 'vitest';
import { BENCHMARK, CRYPTO_UNIVERSE, US_UNIVERSE_SIZE } from '../../../src/shared/markets';
import type { CompanySnapshot } from '../../../src/shared/screener';
import { listSnapshot, replaceSnapshot } from '../../../src/main/db/companies';
import { scanMarkerKey } from '../../../src/main/db/patterns';
import { deleteSetting, getSetting, setSetting } from '../../../src/main/db/settings';
import { listTickers, universeCodes, upsertSymbols } from '../../../src/main/db/tickers';
import { runSync } from '../../../src/main/sync/run';
import { refreshUniverses } from '../../../src/main/sync/universes';
import { makeEnv, NOW } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const DAY_MS = 86_400_000;
const pad = (i: number): string => String(i).padStart(3, '0');
/** 540 common stocks `S000.US`..`S539.US` (S000 the largest), 30 ETFs larger than all of them, 30 OTC codes with no ticker row. */
const STOCKS = Array.from({ length: 540 }, (_, i) => `S${pad(i)}.US`);
const ETFS = Array.from({ length: 30 }, (_, i) => `E${pad(i)}.US`);
const OTC = Array.from({ length: 30 }, (_, i) => `O${pad(i)}.US`);

const snap = (code: string, marketCap: number): CompanySnapshot => ({ code, name: code, sector: null, industry: null, marketCap, eps: null, dividendYield: null });
/** S499 and S500 tie for the last place, so the lower code must win it. */
const capOf = (i: number): number => (1000 - (i === 500 ? 499 : i)) * 1e9;
const rows = (): CompanySnapshot[] => [
  ...ETFS.map((code, i) => snap(code, 9e13 - i)),
  ...OTC.map((code, i) => snap(code, 8e13 - i)),
  ...STOCKS.map((code, i) => snap(code, capOf(i))),
];
const usMembers = (env: Env): string[] => universeCodes(env.db, 'US').filter((c) => c !== BENCHMARK.US);
const sym = (code: string, type: string) => ({ code, name: code, type, isin: null });
/** US ticker rows (stocks and ETFs; the OTC codes have none) and a 600-row US snapshot. */
const seed = (env: Env, snapshot: CompanySnapshot[] = rows()): void => {
  upsertSymbols(env.db, [...STOCKS.map((c) => sym(c, 'Common Stock')), ...ETFS.map((c) => sym(c, 'ETF'))], NOW.toISOString(), 'US');
  replaceSnapshot(env.db, snapshot, 'US');
};
const screenerRequests = (env: Env) => env.fake.requests.filter((u) => u.pathname === '/api/screener');

let env: Env;
beforeEach(() => {
  env = makeEnv();
  deleteSetting(env.db, 'universe.US.at');
});

describe('refreshUniverses, US', () => {
  it('takes the 500 largest active US common stocks, never an ETF or an OTC code', async () => {
    seed(env);
    await refreshUniverses(env.ctx());
    const members = usMembers(env);
    expect(members).toHaveLength(US_UNIVERSE_SIZE);
    expect(members).toEqual(STOCKS.slice(0, 500));
    expect(members.some((c) => ETFS.includes(c) || OTC.includes(c))).toBe(false);
    expect(universeCodes(env.db, 'US')[0]).toBe(BENCHMARK.US);
    expect(getSetting(env.db, 'universe.US.at')).toBe(NOW.toISOString());
  });

  it('an inactive common stock is no member', async () => {
    seed(env);
    env.db.prepare('UPDATE tickers SET active = 0 WHERE code = ?').run('S000.US');
    await refreshUniverses(env.ctx());
    expect(usMembers(env)).toEqual(STOCKS.slice(1, 501));
  });

  it('ensures GSPC.INDX as the S&P 500 index of the US market', async () => {
    seed(env);
    await refreshUniverses(env.ctx());
    expect(listTickers(env.db).find((t) => t.code === 'GSPC.INDX')).toMatchObject({ name: 'S&P 500', type: 'INDEX', market: 'US', active: true });
  });

  it('keeps GSPC.INDX on every run, also within the week and after the symbol list deactivated it', async () => {
    seed(env);
    await refreshUniverses(env.ctx());
    env.db.prepare("UPDATE tickers SET active = 0 WHERE code = 'GSPC.INDX'").run();
    env.deps.now = () => new Date(NOW.getTime() + DAY_MS);
    await refreshUniverses(env.ctx());
    expect(listTickers(env.db).find((t) => t.code === 'GSPC.INDX')?.active).toBe(true);
  });

  it('changes nothing within 7 days, then a dropped stock leaves and its scans are invalidated', async () => {
    seed(env);
    await refreshUniverses(env.ctx());
    setSetting(env.db, scanMarkerKey('D', 'S010.US'), 'marker');
    replaceSnapshot(env.db, rows().filter((r) => r.code !== 'S010.US'), 'US');

    env.deps.now = () => new Date(NOW.getTime() + 6 * DAY_MS);
    await refreshUniverses(env.ctx());
    expect(usMembers(env)).toEqual(STOCKS.slice(0, 500));
    expect(getSetting(env.db, scanMarkerKey('D', 'S010.US'))).toBe('marker');
    expect(getSetting(env.db, 'universe.US.at')).toBe(NOW.toISOString());

    const later = new Date(NOW.getTime() + 7 * DAY_MS);
    env.deps.now = () => later;
    await refreshUniverses(env.ctx());
    const members = usMembers(env);
    expect(members).not.toContain('S010.US');
    expect(members).toHaveLength(US_UNIVERSE_SIZE);
    expect(members).toContain('S500.US');
    expect(getSetting(env.db, scanMarkerKey('D', 'S010.US'))).toBeNull();
    expect(getSetting(env.db, 'universe.US.at')).toBe(later.toISOString());
  });

  it('a stored snapshot of 300 changes nothing and is only a warning: this run did not fetch it', async () => {
    seed(env);
    await refreshUniverses(env.ctx());
    const before = usMembers(env);
    deleteSetting(env.db, 'universe.US.at');
    setSetting(env.db, scanMarkerKey('D', 'S010.US'), 'marker');
    replaceSnapshot(env.db, STOCKS.slice(0, 300).map((c, i) => snap(c, 1e12 - i)), 'US');
    const ctx = env.ctx();
    await refreshUniverses(ctx);
    expect(ctx.failures).toEqual([]);
    expect(env.logs).toContain('warn universe US: only 300 US stocks in the snapshot');
    expect(screenerRequests(env)).toEqual([]);
    expect(usMembers(env)).toEqual(before);
    expect(getSetting(env.db, scanMarkerKey('D', 'S010.US'))).toBe('marker');
    expect(getSetting(env.db, 'universe.US.at')).toBeNull();
  });

  it('an empty snapshot is fetched once from the screener and then applied', async () => {
    upsertSymbols(env.db, STOCKS.map((c) => sym(c, 'Common Stock')), NOW.toISOString(), 'US');
    env.fake.data.screener = STOCKS.map((code, i) => ({
      code: code.replace(/\.US$/, ''), name: code, exchange: 'NYSE', market_capitalization: (1000 - i) * 1e9, earnings_share: 1, dividend_yield: 0,
      sector: 'Technology', industry: 'Software',
    }));
    expect(listSnapshot(env.db, 'US')).toEqual([]);
    const ctx = env.ctx();
    await refreshUniverses(ctx);
    expect(ctx.failures).toEqual([]);
    const fetched = screenerRequests(env).length;
    expect(fetched).toBeGreaterThan(0);
    expect(usMembers(env)).toEqual(STOCKS.slice(0, 500));
    // A week on, the snapshot exists, so there is no further US fetch.
    env.deps.now = () => new Date(NOW.getTime() + 8 * DAY_MS);
    await refreshUniverses(env.ctx());
    expect(screenerRequests(env)).toHaveLength(fetched);
  });

  it('an empty snapshot the screener cannot fill is one failure naming why, once per snapshot attempt', async () => {
    upsertSymbols(env.db, STOCKS.map((c) => sym(c, 'Common Stock')), NOW.toISOString(), 'US');
    const ctx = env.ctx();
    await refreshUniverses(ctx);
    expect(ctx.failures).toEqual(['universe US: only 0 US stocks in the snapshot (snapshot error: the screener returned no US stocks)']);
    expect(usMembers(env)).toEqual([]);

    // Later the same day the snapshot is not asked again, so the run is not failed again: a warning only.
    const requests = screenerRequests(env).length;
    env.deps.now = () => new Date(NOW.getTime() + 3_600_000);
    const again = env.ctx();
    await refreshUniverses(again);
    expect(again.failures).toEqual([]);
    expect(screenerRequests(env)).toHaveLength(requests);
    expect(env.logs.filter((l) => l === 'warn universe US: only 0 US stocks in the snapshot')).toHaveLength(2);   // one per run

    // The next day's attempt fails again, and says so.
    env.deps.now = () => new Date(NOW.getTime() + DAY_MS);
    const nextDay = env.ctx();
    await refreshUniverses(nextDay);
    expect(nextDay.failures).toHaveLength(1);
  });

  it('a screener error is named in the failure', async () => {
    upsertSymbols(env.db, STOCKS.map((c) => sym(c, 'Common Stock')), NOW.toISOString(), 'US');
    env.fake.override = (u) => (u.pathname === '/api/screener' ? new Response('boom', { status: 500 }) : undefined);
    const ctx = env.ctx();
    await refreshUniverses(ctx);
    expect(ctx.failures).toHaveLength(1);
    expect(ctx.failures[0]).toMatch(/^universe US: only 0 US stocks in the snapshot \(snapshot error: .*500.*\)$/);
    expect(universeCodes(env.db, 'CC')).toHaveLength(CRYPTO_UNIVERSE.length);
  });
});

describe('refreshUniverses, crypto', () => {
  it('applies the fixed list on every run, adding the pairs the symbol list lacks', async () => {
    const pairs = (): string[] => universeCodes(env.db, 'CC');
    expect(pairs()).toEqual([]);
    await refreshUniverses(env.ctx());
    expect(pairs()).toHaveLength(CRYPTO_UNIVERSE.length);
    expect(pairs()[0]).toBe(BENCHMARK.CC);
    expect(new Set(pairs())).toEqual(new Set(CRYPTO_UNIVERSE));
    expect(listTickers(env.db).find((t) => t.code === 'ETH-USD.CC')).toMatchObject({ name: 'ETH-USD', type: 'Currency', market: 'CC', active: true });

    // A flagged pair outside the fixed list is dropped on the next run, its scans with it.
    upsertSymbols(env.db, [sym('FOO-USD.CC', 'Crypto')], NOW.toISOString(), 'CC');
    env.db.prepare("UPDATE tickers SET universe = 1 WHERE code = 'FOO-USD.CC'").run();
    setSetting(env.db, scanMarkerKey('D', 'FOO-USD.CC'), 'marker');
    await refreshUniverses(env.ctx());
    expect(new Set(pairs())).toEqual(new Set(CRYPTO_UNIVERSE));
    expect(getSetting(env.db, scanMarkerKey('D', 'FOO-USD.CC'))).toBeNull();
  });

  it('keeps a symbol-list pair as it is and reactivates one the list dropped', async () => {
    upsertSymbols(env.db, [{ code: 'ETH-USD.CC', name: 'Ethereum', type: 'Crypto', isin: null }], NOW.toISOString(), 'CC');
    await refreshUniverses(env.ctx());
    expect(listTickers(env.db).find((t) => t.code === 'ETH-USD.CC')).toMatchObject({ name: 'Ethereum', type: 'Crypto' });
    env.db.prepare("UPDATE tickers SET active = 0 WHERE code = 'SOL-USD.CC'").run();
    await refreshUniverses(env.ctx());
    expect(universeCodes(env.db, 'CC')).toContain('SOL-USD.CC');
  });

  it('warns about a pair the stored crypto symbol list lacks, and still makes it a member', async () => {
    const listed = CRYPTO_UNIVERSE.filter((c) => c !== 'TON11419-USD.CC');
    upsertSymbols(env.db, [...listed, 'TON-USD.CC'].map((c) => sym(c, 'Currency')), NOW.toISOString(), 'CC');
    await refreshUniverses(env.ctx());
    expect(env.logs).toContain('warn universe CC: not in the crypto symbol list: TON11419-USD.CC');
    expect(universeCodes(env.db, 'CC')).toContain('TON11419-USD.CC');
  });

  it('does not warn without a stored crypto symbol list', async () => {
    await refreshUniverses(env.ctx());
    await refreshUniverses(env.ctx());
    expect(env.logs.some((l) => l.startsWith('warn universe CC'))).toBe(false);
  });

  it('still applies when the US snapshot is too short', async () => {
    const ctx = env.ctx();
    await refreshUniverses(ctx);
    expect(ctx.failures).toHaveLength(1);
    expect(universeCodes(env.db, 'CC')).toHaveLength(CRYPTO_UNIVERSE.length);
  });
});

describe('runSync', () => {
  it('a full run applies the universes after the market lists', async () => {
    seed(env);
    const r = await runSync(env.deps);
    expect(r.failures).toEqual([]);
    expect(usMembers(env)).toEqual(STOCKS.slice(0, 500));
    expect(universeCodes(env.db, 'CC')).toHaveLength(CRYPTO_UNIVERSE.length);
    expect(listTickers(env.db).find((t) => t.code === 'GSPC.INDX')?.active).toBe(true);
  });

  it('with opts.codes skips the step', async () => {
    seed(env);
    await runSync(env.deps, { codes: ['BBCA'] });
    expect(usMembers(env)).toEqual([]);
    expect(universeCodes(env.db, 'CC')).toEqual([]);
    expect(getSetting(env.db, 'universe.US.at')).toBeNull();
    expect(listTickers(env.db).some((t) => t.code === 'GSPC.INDX')).toBe(false);
  });

  it.each(['companySnapshot', 'listMarketSymbols'] as const)('a provider without %s skips the step', async (missing) => {
    seed(env);
    env.deps.provider = { ...env.provider, [missing]: undefined };
    await runSync(env.deps);
    expect(usMembers(env)).toEqual([]);
    expect(universeCodes(env.db, 'CC')).toEqual([]);
  });
});
