// The market-data providers the app can sync from. Main maps each id to its adapter in src/main/providers/registry.ts.

/**
 * `tokenEnv`: the environment variable the sync CLI reads the token from, and the worker's environment drops; null for a
 * provider that needs no token. `has`: what it supplies besides daily bars, so the window can leave the rest blank and
 * say why (`fundamentals`: market cap, EPS and dividend yield; `sectors`: each stock's sector; `live`: delayed quotes; `intraday`: 1m to 4h bars).
 * `experimental`: an unofficial source that may break at any time; the provider list labels it so.
 */
export const PROVIDERS = [
  { id: 'eodhd', name: 'EODHD', tokenEnv: 'EODHD_API_TOKEN', has: { fundamentals: true, sectors: true, live: true, intraday: false }, experimental: false },
  { id: 'yahoo', name: 'Yahoo Finance', tokenEnv: null, has: { fundamentals: true, sectors: false, live: true, intraday: true }, experimental: true },
  { id: 'crypto', name: 'Binance + OKX', tokenEnv: null, has: { fundamentals: false, sectors: false, live: true, intraday: false }, experimental: false },
] as const;

/** The provider's name as the provider list shows it: an experimental one says so. */
export const providerLabel = (p: ProviderInfo): string => (p.experimental ? `${p.name} (experimental, free, may break)` : p.name);

export type ProviderId = (typeof PROVIDERS)[number]['id'];
export type ProviderInfo = (typeof PROVIDERS)[number];

/** The provider used until the user picks another; the only one before providers were pluggable. */
export const DEFAULT_PROVIDER: ProviderId = 'eodhd';

/**
 * The crypto pair's provider: it serves only CC codes, so it has a pick of its own for that market (setting `provider.CC`) and
 * never becomes the app's main provider, the one its own IDX prices come from.
 */
export const CRYPTO_PROVIDER = 'crypto' as const;

/** Whether `id` may be the app's main provider: the Prices row's pick and the one IDX and US syncs download from. */
export const isMainProvider = (id: ProviderId): boolean => id !== CRYPTO_PROVIDER;

export const isProviderId = (x: unknown): x is ProviderId => PROVIDERS.some(p => p.id === x);

export function providerInfo(id: ProviderId): ProviderInfo {
  const p = PROVIDERS.find(q => q.id === id);
  if (p === undefined) throw new Error(`Unknown data provider: ${String(id)}`);
  return p;
}

export const needsToken = (id: ProviderId): boolean => providerInfo(id).tokenEnv !== null;
