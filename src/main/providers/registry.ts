import type { ProviderId } from '../../shared/providers';
import { createCryptoProvider } from './crypto';
import { createEodhdProvider } from './eodhd';
import type { DataProvider, FetchFn } from './types';
import { createYahooProvider } from './yahoo';

/** What every adapter takes. `fetch` defaults to `globalThis.fetch`. `token` is '' for a provider that needs none. */
export type ProviderOptions = {
  token: string;
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  rateLimitPerMinute?: number;
};

/** One adapter a provider; the `Record` fails typecheck when a provider in `PROVIDERS` has none. */
const FACTORIES: Record<ProviderId, (o: ProviderOptions) => DataProvider> = {
  eodhd: createEodhdProvider,
  yahoo: createYahooProvider,
  crypto: createCryptoProvider,
};

export function createProvider(id: ProviderId, o: ProviderOptions): DataProvider {
  return FACTORIES[id](o);
}
