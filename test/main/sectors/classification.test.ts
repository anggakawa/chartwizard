import { afterEach, expect, it } from 'vitest';
import { groupNames, industryOf, loadClassification, sectorOf } from '../../../src/main/sectors/classification';
import { openArtharaDb, replaceClassification, type ClassificationRow } from '../../../src/main/db/arthara';
import type { Db } from '../../../src/main/db/open';

const open: Db[] = [];
afterEach(() => {
  for (const d of open.splice(0)) if (d.open) d.close();
});
function mem(rows: ClassificationRow[] = []): Db {
  const ax = openArtharaDb(':memory:');
  open.push(ax);
  replaceClassification(ax, rows);
  return ax;
}

const row = (code: string, o: Partial<ClassificationRow> = {}): ClassificationRow => ({
  code, status: 'active', sectorCode: 'A', sector: 'Energy', sectorId: null, subsectorCode: 'A1', subsector: 'Oil, Gas & Coal', subsectorId: null,
  industryCode: 'A12', industry: 'Coal', industryId: null, subIndustryCode: 'A121', subIndustry: 'Coal Production', subIndustryId: null, ...o,
});

it('IDX-IC wins at every level', () => {
  const c = loadClassification(mem([row('AADI')]));
  const snap = { sector: 'Basic Materials', industry: 'Mining' };
  expect(sectorOf('AADI', 'sector', c, snap)).toBe('Energy');
  expect(sectorOf('AADI', 'subsector', c, snap)).toBe('Oil, Gas & Coal');
  expect(sectorOf('AADI', 'industry', c, snap)).toBe('Coal');
  expect(industryOf('AADI', c, snap)).toBe('Coal');
});

it('a code missing from a stored table has no sector or industry', () => {
  const c = loadClassification(mem([row('AADI')]));
  expect(sectorOf('NEWIPO', 'sector', c, { sector: 'Energy' })).toBeNull();
  expect(industryOf('NEWIPO', c, { industry: 'Coal' })).toBeNull();
});

it('without a table the snapshot answers the sector level only', () => {
  expect(sectorOf('X', 'sector', null, { sector: 'Energy' })).toBe('Energy');
  expect(sectorOf('X', 'industry', null, { sector: 'Energy' })).toBeNull();
  expect(sectorOf('X', 'sector', null, undefined)).toBeNull();
  expect(industryOf('X', null, { industry: 'Coal' })).toBe('Coal');
});

it('duplicate names at a level are told apart by code', () => {
  const c = loadClassification(mem([
    row('TPIA', { industryCode: 'B11', industry: 'Chemicals' }),
    row('XYZ', { industryCode: 'C11', industry: 'Chemicals' }),
  ]))!;
  expect(groupNames(c, 'industry')).toEqual(new Map([['B11', 'Chemicals'], ['C11', 'Chemicals (C11)']]));
  expect(sectorOf('XYZ', 'industry', c, undefined)).toBe('Chemicals (C11)');
});

it('loadClassification is null for an empty table and for no handle', () => {
  expect(loadClassification(mem())).toBeNull();
  expect(loadClassification(null)).toBeNull();
});
