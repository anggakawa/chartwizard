// The kinds of data the app collects and which provider can supply each
// (docs/superpowers/specs/2026-11-22-data-sources-settings-design.md §4.1). The only place that says which provider Settings offers where.
import { EXTRA_SOURCE_NAMES, EXTRA_SOURCES } from './invezgo';
import { CRYPTO_PROVIDER, PROVIDERS, providerInfo } from './providers';

export type DataKind = 'prices' | 'fundamentals' | 'flowEstimate' | 'brokers' | 'orderflow';
export type DataProviderId = 'eodhd' | 'yahoo' | 'idx' | 'arthara' | 'invezgo' | 'artharaAddon';

/** `needsKey`: nothing is downloaded from it without a key or token. `charges`: its requests come out of a quota the app reads. */
export type DataProvider = { id: DataProviderId; name: string; needsKey: boolean; charges: boolean };

export const DATA_PROVIDERS: readonly DataProvider[] = [
  { id: 'eodhd', name: providerInfo('eodhd').name, needsKey: true, charges: false },
  { id: 'yahoo', name: providerInfo('yahoo').name, needsKey: false, charges: false },
  { id: 'idx', name: 'idx.co.id', needsKey: false, charges: false },
  { id: 'arthara', name: EXTRA_SOURCE_NAMES.arthara, needsKey: true, charges: true },
  { id: 'invezgo', name: EXTRA_SOURCE_NAMES.invezgo, needsKey: true, charges: true },
  { id: 'artharaAddon', name: EXTRA_SOURCE_NAMES.artharaAddon, needsKey: false, charges: false },
];

/** `providers`: the ones Settings offers for it, in the order listed. `canBeOff`: it may be collected from no one. `followsPrices`: it may also come with the price provider's own. */
export type DataKindInfo = { id: DataKind; label: string; providers: readonly DataProviderId[]; canBeOff: boolean; followsPrices: boolean };

export const DATA_KINDS: readonly DataKindInfo[] = [
  // The crypto pair's provider has its own pick for the CC market (setting `provider.CC`), so it is not one of Prices'.
  { id: 'prices', label: 'Prices', providers: PROVIDERS.flatMap(p => (p.id === CRYPTO_PROVIDER ? [] : [p.id])), canBeOff: false, followsPrices: false },
  { id: 'fundamentals', label: 'Fundamentals and sectors', providers: ['arthara'], canBeOff: false, followsPrices: true },
  { id: 'flowEstimate', label: 'Foreign flow (estimated)', providers: ['idx'], canBeOff: true, followsPrices: false },
  { id: 'brokers', label: 'Broker summary and exact foreign flow', providers: [...EXTRA_SOURCES], canBeOff: false, followsPrices: false },
  { id: 'orderflow', label: 'Order flow', providers: ['invezgo', 'artharaAddon'], canBeOff: true, followsPrices: false },
];

export function dataProvider(id: DataProviderId): DataProvider {
  const p = DATA_PROVIDERS.find(q => q.id === id);
  if (p === undefined) throw new Error(`Unknown data provider: ${String(id)}`);
  return p;
}

export function dataKind(id: DataKind): DataKindInfo {
  const k = DATA_KINDS.find(q => q.id === id);
  if (k === undefined) throw new Error(`Unknown kind of data: ${String(id)}`);
  return k;
}
