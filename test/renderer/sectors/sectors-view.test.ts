import { expect, it } from 'vitest';
import { LEVEL_LABEL, sectorsEmpty, sectorsVersion, sourceNote } from '../../../src/renderer/sectors/sectors-view';
import type { SectorPayload } from '../../../src/shared/sectors';

const payload = (o: Partial<SectorPayload> = {}): SectorPayload => ({
  latestDate: 20261117, snapshot: { date: 20261117, count: 800, error: null }, minValue: 1e9, level: 'sector', source: 'idx-ic',
  index: { d1: null, w1: null, m1: null, m3: null, m6: null, y1: null },
  sectors: [{ sector: 'Energy', members: [], returns: { d1: null, w1: null, m1: null, m3: null, m6: null, y1: null }, rrg: { D: [], W: [] }, quadrant: { D: null, W: null }, tooFew: false }],
  ...o,
});
const base = { loadError: null, providerHasSectors: false, screenerHasSector: true };

it('the level control offers Sector, Subsector and Industry', () => {
  expect(LEVEL_LABEL).toEqual({ sector: 'Sector', subsector: 'Subsector', industry: 'Industry' });
});

it('a Yahoo user with IDX-IC sees sectors, not the provider notice', () => {
  expect(sectorsEmpty({ ...base, payload: payload() })).toBeNull();
});

it('the provider notice shows only when the sectors come from a provider that has none', () => {
  expect(sectorsEmpty({ ...base, payload: payload({ source: 'provider', sectors: [] }) })).toBe('provider');
  expect(sectorsEmpty({ ...base, providerHasSectors: true, payload: payload({ source: 'provider', sectors: [] }) }))
    .toBe('No sector has stocks above this liquidity threshold. Lower it to include more.');
});

it('keeps the loading and sync states', () => {
  expect(sectorsEmpty({ ...base, payload: null })).toBe('Loading…');
  expect(sectorsEmpty({ ...base, payload: null, loadError: 'boom' })).toBeNull();
  expect(sectorsEmpty({ ...base, payload: payload({ latestDate: null }) })).toBe('sync');
});

it('the tab asks again after an Arthara run, which may have stored a new classification', () => {
  const status = (at: number | null) => ({ arthara: { lastAttempt: at === null ? null : { at } } }) as unknown as Parameters<typeof sectorsVersion>[0];
  expect(sectorsVersion(null)).toBe(sectorsVersion(status(null)));
  expect(sectorsVersion(status(1794990000))).not.toBe(sectorsVersion(status(null)));
  expect(sectorsVersion(status(1794990000))).not.toBe(sectorsVersion(status(1794999999)));
  expect(sectorsVersion(status(1794990000))).toBe(sectorsVersion(status(1794990000)));
});

it('names the source of the sectors', () => {
  expect(sourceNote('idx-ic', 'Yahoo Finance')).toBe('Sectors are IDX-IC from Arthara.');
  expect(sourceNote('provider', 'EODHD')).toBe('Sectors come from EODHD.');
});
