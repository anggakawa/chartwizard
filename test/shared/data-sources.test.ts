import { expect, it } from 'vitest';
import { DATA_KINDS, DATA_PROVIDERS, dataKind, dataProvider } from '../../src/shared/data-sources';
import { EXTRA_SOURCES } from '../../src/shared/invezgo';
import { CRYPTO_PROVIDER, PROVIDERS } from '../../src/shared/providers';

it('offers each kind of data only providers that exist', () => {
  const ids = DATA_PROVIDERS.map(p => p.id);
  expect(ids).toEqual(['eodhd', 'yahoo', 'idx', 'arthara', 'invezgo', 'artharaAddon']);
  for (const k of DATA_KINDS) for (const p of k.providers) expect(ids).toContain(p);
});

it('lists the five kinds with their providers', () => {
  expect(DATA_KINDS.map(k => [k.id, k.providers, k.canBeOff])).toEqual([
    ['prices', ['eodhd', 'yahoo'], false], ['fundamentals', ['arthara'], false], ['flowEstimate', ['idx'], true],
    ['brokers', ['arthara', 'invezgo', 'artharaAddon'], false], ['orderflow', ['invezgo', 'artharaAddon'], true],
  ]);
  expect(DATA_KINDS.map(k => k.label)).toEqual([
    'Prices', 'Fundamentals and sectors', 'Foreign flow (estimated)', 'Broker summary and exact foreign flow', 'Order flow',
  ]);
});

it('takes the price providers and the extra sources from their own tables', () => {
  expect(DATA_KINDS[0].providers).toEqual(PROVIDERS.flatMap(p => (p.id === CRYPTO_PROVIDER ? [] : [p.id])));
  expect(DATA_KINDS[3].providers).toEqual([...EXTRA_SOURCES]);
  expect(dataProvider('invezgo')).toEqual({ id: 'invezgo', name: 'Invezgo', needsKey: true, charges: true });
  expect(dataProvider('yahoo')).toMatchObject({ name: 'Yahoo Finance', needsKey: false, charges: false });
  expect(dataProvider('idx')).toEqual({ id: 'idx', name: 'idx.co.id', needsKey: false, charges: false });
});

it('offers Arthara for fundamentals, which may also follow prices', () => {
  expect(dataKind('fundamentals')).toMatchObject({ label: 'Fundamentals and sectors', providers: ['arthara'], followsPrices: true });
  expect(dataKind('prices').label).toBe('Prices');
  expect(DATA_KINDS.map(k => k.id)).toEqual(['prices', 'fundamentals', 'flowEstimate', 'brokers', 'orderflow']);
  expect(DATA_KINDS.filter(k => k.followsPrices).map(k => k.id)).toEqual(['fundamentals']);
});

it('data-sources offers artharaAddon for brokers and orderflow only', () => {
  expect(dataProvider('artharaAddon')).toEqual({ id: 'artharaAddon', name: 'Arthara live (add-on)', needsKey: false, charges: false });
  expect(DATA_KINDS.filter(k => k.providers.includes('artharaAddon')).map(k => k.id)).toEqual(['brokers', 'orderflow']);
  expect(EXTRA_SOURCES).toEqual(['arthara', 'invezgo', 'artharaAddon']);
});
