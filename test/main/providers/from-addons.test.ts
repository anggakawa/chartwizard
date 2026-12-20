import { expect, it, vi } from 'vitest';
import type { AddonInstance } from '../../../src/main/addons/context';
import { priceProvider } from '../../../src/main/providers/from-addons';
import type { DataProvider } from '../../../src/main/providers/types';
import { ADDON_IDS } from '../../../src/shared/addon-sdk';

const addon = (id: string): AddonInstance => ({
  deactivate() {},
  getStatus: () => ({ ready: true, headline: '' }),
  createPriceProvider: () => ({ id }) as DataProvider,
}) as AddonInstance;

const deps = (instance: (id: string) => AddonInstance | null) => ({
  instance, fetch: vi.fn(async (_url: string) => Response.json([])), timeoutMs: 1000, flavor: 'community',
});

it('takes EODHD and Yahoo from their add-ons, and says so when the build lacks one', () => {
  const d = deps(id => (id === ADDON_IDS.eodhd ? addon('eodhd') : null));
  expect(priceProvider('eodhd', d).id).toBe('eodhd');
  expect(() => priceProvider('yahoo', d)).toThrow('Provider "yahoo" is not available in the community build.');
});

it('gives the crypto pair its own provider, never an add-on\'s', async () => {
  const instance = vi.fn(() => addon('eodhd'));
  const d = deps(instance);
  const p = priceProvider('crypto', d);
  expect(p.id).toBe('crypto');
  await p.history('BTC-USD.CC', 20261001);
  expect(d.fetch.mock.calls.map(c => String(c[0]).split('?')[0])).toEqual(['https://api.binance.com/api/v3/klines']);
  expect(instance).not.toHaveBeenCalled();
});
