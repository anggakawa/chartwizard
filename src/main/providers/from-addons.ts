// The price provider the app runs for a provider id: the add-on that carries it, or the crypto pair, which is no add-on.
import { ADDON_IDS, type AddonId } from '../../shared/addon-sdk';
import { CRYPTO_PROVIDER, type ProviderId } from '../../shared/providers';
import type { AddonInstance } from '../addons/context';
import { createCryptoProvider, CRYPTO_MAX_PER_MIN } from './crypto';
import type { DataProvider, FetchFn } from './types';

/** Every id but the crypto pair's names its add-on here, so a new provider cannot fall through to another one's. */
const ADDON_OF: Record<Exclude<ProviderId, typeof CRYPTO_PROVIDER>, AddonId> = { eodhd: ADDON_IDS.eodhd, yahoo: ADDON_IDS.yahoo };
const ADDON_MAX_PER_MIN = 840;

export type PriceProviderDeps = {
  instance: (id: AddonId) => AddonInstance | null;
  /** The crypto pair's fetch, which must time out by itself. */
  fetch: FetchFn;
  timeoutMs: number;
  /** The build's name, for the error about a provider it leaves out. */
  flavor: string;
};

export function priceProvider(id: ProviderId, d: PriceProviderDeps): DataProvider {
  if (id === CRYPTO_PROVIDER) return createCryptoProvider({ fetch: d.fetch, rateLimitPerMinute: CRYPTO_MAX_PER_MIN });
  const inst = d.instance(ADDON_OF[id]);
  if (!inst?.createPriceProvider) throw new Error(`Provider "${id}" is not available in the ${d.flavor} build.`);
  return inst.createPriceProvider({ rateLimitPerMinute: ADDON_MAX_PER_MIN, timeoutMs: d.timeoutMs });
}
