import { beforeEach, describe, expect, it } from 'vitest';
import { scanMarkerKey } from '../../../src/main/db/patterns';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { listTickers } from '../../../src/main/db/tickers';
import { runSync } from '../../../src/main/sync/run';
import { refreshMarketSymbols } from '../../../src/main/sync/symbols';
import { makeEnv, NOW } from '../../helpers/sync-env';
import type { Env } from '../../helpers/sync-env';

const usRow = (code: string): Record<string, unknown> => ({ Code: code, Name: `${code} Inc`, Exchange: 'NASDAQ', Type: 'Common Stock', Isin: `US${code}` });
const ccRow = (code: string): Record<string, unknown> => ({ Code: code, Name: code, Exchange: 'CC', Type: 'Crypto', Isin: null });
const foreign = (env: Env) => listTickers(env.db).filter((t) => t.market !== 'IDX').map((t) => t.code);
const listPaths = (env: Env) => env.fake.requests.map((u) => u.pathname).filter((p) => p.startsWith('/api/exchange-symbol-list/') && !p.endsWith('/JK'));

let env: Env;
beforeEach(() => {
  env = makeEnv();
});

describe('refreshMarketSymbols', () => {
  it('refreshes both lists once, then not again within 7 days', async () => {
    env.fake.data.marketSymbols = { US: [usRow('AAPL')], CC: [ccRow('BTC-USD')] };
    await refreshMarketSymbols(env.ctx());
    expect(foreign(env)).toEqual(['AAPL.US', 'BTC-USD.CC']);
    expect(getSetting(env.db, 'marketSymbols.US.at')).toBe(NOW.toISOString());
    expect(getSetting(env.db, 'marketSymbols.CC.at')).toBe(NOW.toISOString());
    env.fake.requests.length = 0;
    env.deps.now = () => new Date(NOW.getTime() + 6 * 86_400_000);
    await refreshMarketSymbols(env.ctx());
    expect(env.fake.requests).toHaveLength(0);
    env.deps.now = () => new Date(NOW.getTime() + 7 * 86_400_000);
    await refreshMarketSymbols(env.ctx());
    expect(env.fake.requests.map((u) => u.pathname)).toEqual(['/api/exchange-symbol-list/US', '/api/exchange-symbol-list/CC']);
  });

  it('a failing US list is one failure and CC still refreshes', async () => {
    env.fake.data.marketSymbols = { US: [usRow('AAPL')], CC: [ccRow('BTC-USD')] };
    env.fake.override = (u) => (u.pathname === '/api/exchange-symbol-list/US' ? new Response('boom', { status: 500 }) : undefined);
    const ctx = env.ctx();
    await refreshMarketSymbols(ctx);
    expect(ctx.failures).toHaveLength(1);
    expect(ctx.failures[0]).toMatch(/^symbols US: /);
    expect(env.logs.some((l) => l.startsWith('warn symbols US: '))).toBe(true);
    expect(foreign(env)).toEqual(['BTC-USD.CC']);
    expect(getSetting(env.db, 'marketSymbols.US.at')).toBeNull();
    expect(getSetting(env.db, 'marketSymbols.CC.at')).toBe(NOW.toISOString());
  });

  it('drops the cached scans of a US or crypto row the refreshed list deactivates', async () => {
    env.fake.data.marketSymbols = { US: [usRow('AAPL'), usRow('GONE')], CC: [ccRow('BTC-USD'), ccRow('OLD-USD')] };
    await refreshMarketSymbols(env.ctx());
    for (const code of ['AAPL.US', 'GONE.US', 'BTC-USD.CC', 'OLD-USD.CC']) setSetting(env.db, scanMarkerKey('D', code), 'marker');
    env.fake.data.marketSymbols = { US: [usRow('AAPL')], CC: [ccRow('BTC-USD')] };
    env.deps.now = () => new Date(NOW.getTime() + 7 * 86_400_000);
    await refreshMarketSymbols(env.ctx());
    expect(listTickers(env.db).filter((t) => !t.active).map((t) => t.code)).toEqual(['GONE.US', 'OLD-USD.CC']);
    expect(getSetting(env.db, scanMarkerKey('D', 'GONE.US'))).toBeNull();
    expect(getSetting(env.db, scanMarkerKey('D', 'OLD-USD.CC'))).toBeNull();
    expect(getSetting(env.db, scanMarkerKey('D', 'AAPL.US'))).toBe('marker');
    expect(getSetting(env.db, scanMarkerKey('D', 'BTC-USD.CC'))).toBe('marker');
  });

  it('an empty list is a refresh, not a failure', async () => {
    const ctx = env.ctx();
    await refreshMarketSymbols(ctx);
    expect(ctx.failures).toEqual([]);
    expect(getSetting(env.db, 'marketSymbols.US.at')).toBe(NOW.toISOString());
  });

  it('a provider without listMarketSymbols is skipped', async () => {
    const provider = { ...env.provider, listMarketSymbols: undefined };
    env.deps.provider = provider;
    await refreshMarketSymbols(env.ctx());
    expect(listPaths(env)).toEqual([]);
    expect(getSetting(env.db, 'marketSymbols.US.at')).toBeNull();
  });

  it('an unparseable stored time refreshes', async () => {
    env.db.prepare("INSERT INTO settings (key, value) VALUES ('marketSymbols.US.at', 'garbage')").run();
    await refreshMarketSymbols(env.ctx());
    expect(listPaths(env)).toEqual(['/api/exchange-symbol-list/US', '/api/exchange-symbol-list/CC']);
  });
});

describe('runSync', () => {
  it('refreshes the market lists after the IDX steps', async () => {
    env.fake.data.marketSymbols = { US: [usRow('AAPL')], CC: [ccRow('BTC-USD')] };
    const r = await runSync(env.deps);
    expect(r.status).toBe('ok');
    // The universe step then adds the S&P 500 index and the crypto pairs the list lacks.
    expect(foreign(env)).toEqual(expect.arrayContaining(['AAPL.US', 'BTC-USD.CC']));
  });

  it('with opts.codes skips the market lists, which a full run then fetches', async () => {
    env.fake.data.marketSymbols = { US: [usRow('AAPL')], CC: [ccRow('BTC-USD')] };
    await runSync(env.deps, { codes: ['BBCA'] });
    expect(listPaths(env)).toEqual([]);
    expect(foreign(env)).toEqual([]);
    await runSync(env.deps);
    expect(listPaths(env)).toEqual(['/api/exchange-symbol-list/US', '/api/exchange-symbol-list/CC']);
  });
});
