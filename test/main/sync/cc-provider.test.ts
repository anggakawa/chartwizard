import { expect, it } from 'vitest';
import { getSyncState } from '../../../src/main/db/sync-state';
import { ensureTicker, setUniverse, universeCodes } from '../../../src/main/db/tickers';
import { ProviderError, type DataProvider } from '../../../src/main/providers/types';
import { syncForeignUniverses } from '../../../src/main/sync/foreign';
import { runSync } from '../../../src/main/sync/run';
import { CRYPTO_UNIVERSE } from '../../../src/shared/markets';
import { makeEnv, NOW } from '../../helpers/sync-env';

/** A crypto provider that answers every code asked for with one bar on 2026-10-09 and remembers what it was asked. */
function cryptoProvider(asked: string[]): DataProvider {
  return {
    id: 'crypto',
    callsUsed: 0,
    concurrency: 2,
    liveBatchSize: 50,
    listSymbols: async () => [],
    listMarketSymbols: async () => [],
    history: async (code) => {
      asked.push(code);
      return [{ code, date: 20261009, open: 1, high: 2, low: 0.5, close: 1.5, adjClose: 1.5, volume: 10 }];
    },
    bulkDay: async () => null,
    corpActions: async () => [],
  };
}

it('downloads the crypto universe from the ccProvider, never from the main provider', async () => {
  const env = makeEnv();
  const at = NOW.toISOString();
  ensureTicker(env.db, { code: 'BTC-USD.CC', name: 'BTC-USD', type: 'Currency', market: 'CC' }, at);
  setUniverse(env.db, 'CC', ['BTC-USD.CC'], at);
  const asked: string[] = [];
  await syncForeignUniverses({ ...env.ctx(), ccProvider: cryptoProvider(asked) });
  expect(asked).toEqual(['BTC-USD.CC']);
  expect(env.eod('BTC-USD.CC')).toHaveLength(0);
  expect(getSyncState(env.db, 'BTC-USD.CC')?.lastDate).toBe(20261009);
});

it('paces the crypto universe by the ccProvider\'s own concurrency', async () => {
  const env = makeEnv();
  const at = NOW.toISOString();
  const codes = ['BTC-USD.CC', 'ETH-USD.CC', 'SOL-USD.CC', 'XRP-USD.CC', 'ADA-USD.CC', 'DOT-USD.CC'];
  for (const code of codes) ensureTicker(env.db, { code, name: code, type: 'Currency', market: 'CC' }, at);
  setUniverse(env.db, 'CC', codes, at);
  let running = 0;
  let most = 0;
  const base = cryptoProvider([]);
  const ccProvider: DataProvider = {
    ...base,
    history: async (code, from) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return base.history(code, from);
    },
  };
  await syncForeignUniverses({ ...env.ctx(), ccProvider });
  expect(most).toBe(2);
});

it('an unreachable ccProvider is a failed item, not a failed run', async () => {
  const env = makeEnv();
  const down = async (): Promise<never> => { throw new ProviderError('network', 'Crypto network error'); };
  const r = await runSync({ ...env.deps, ccProvider: { ...cryptoProvider([]), listMarketSymbols: down, history: down } });
  expect(r.status).toBe('partial');
  expect(r.failures).toEqual(['symbols CC: Crypto network error', 'crypto: Crypto network error']);
  expect(r.latestDate).toBe(20261009);
});

it('runs the crypto universe on a full run whose main provider cannot list markets, when a ccProvider is given', async () => {
  const env = makeEnv();
  const asked: string[] = [];
  // Yahoo-like: the snapshot and the market lists are what it lacks.
  const provider: DataProvider = { ...env.provider, companySnapshot: undefined, listMarketSymbols: undefined };
  await runSync({ ...env.deps, provider, ccProvider: cryptoProvider(asked) });
  expect([...universeCodes(env.db, 'CC')].sort()).toEqual([...CRYPTO_UNIVERSE].sort());
  expect(asked).toContain('BTC-USD.CC');
  expect(env.eod('BTC-USD.CC')).toHaveLength(0);
});
