import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openArtharaDb, replaceClassification, type ClassificationRow } from '../../../src/main/db/arthara';
import { upsertBars } from '../../../src/main/db/bars';
import { replaceSnapshot } from '../../../src/main/db/companies';
import { replaceLiveBars } from '../../../src/main/db/live';
import { openDb, type Db } from '../../../src/main/db/open';
import { upsertSymbols } from '../../../src/main/db/tickers';
import { sectorRows } from '../../../src/main/sectors/rows';
import type { CompanySnapshot } from '../../../src/shared/screener';
import { seedTickers } from '../../helpers/app-db';
import { barsFromCloses } from '../../helpers/synth';

/** `n` bars near 1000 with volume 1e6, so the stock trades about Rp1B a day. */
const stock = (n: number, k: number) => barsFromCloses(Array.from({ length: n }, (_, i) => 1000 + ((i * k) % 7)), { start: 20200102, vol: 1e6 });
const snap = (code: string, sector: string | null, marketCap: number | null): CompanySnapshot =>
  ({ code, name: code, sector, industry: null, marketCap, eps: null, dividendYield: null });

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  seedTickers(db, {
    AAA: stock(300, 1), BBB: stock(300, 2), CCC: stock(300, 3),
    DDD: stock(300, 4), EEE: stock(300, 5), FFF: stock(300, 6),
    GGG: stock(300, 1), HHH: stock(300, 2), OLD: stock(100, 3),
  });
  replaceSnapshot(db, [
    snap('AAA', 'Energy', 1e12), snap('BBB', 'Energy', 1e12), snap('CCC', 'Energy', 1e12),
    snap('DDD', 'Financials', 1e12), snap('EEE', 'Financial Services', 1e12), snap('FFF', 'Financial Services', 1e12),
    snap('GGG', null, 1e12), snap('HHH', 'Energy', null), snap('OLD', 'Energy', 1e12), snap('JKSE.INDX', 'Energy', 1e12),
  ]);
});
afterEach(() => { db.close(); });

it('groups the liquid, weighable, active stocks by sector, folding Financials', () => {
  const r = sectorRows(db, 5e8);
  expect(r.sectors.map(s => [s.sector, s.members.map(m => m.code)])).toEqual([
    ['Energy', ['AAA', 'BBB', 'CCC']],
    ['Financial Services', ['DDD', 'EEE', 'FFF']],
  ]);
  expect(r.sectors.every(s => !s.tooFew && s.rrg.D.length === 10)).toBe(true);
  expect(r.index.d1).toBeCloseTo(0, 10);
});

it('leaves out a US stock that has a sector and market cap', () => {
  upsertSymbols(db, [{ code: 'AAPL.US', name: 'Apple', type: 'Common Stock', isin: null }], '2026-10-12T11:00:00.000Z', 'US');
  upsertBars(db, stock(300, 1).map(b => ({ code: 'AAPL.US', date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false })));
  replaceSnapshot(db, [
    snap('AAA', 'Energy', 1e12), snap('BBB', 'Energy', 1e12), snap('CCC', 'Energy', 1e12), snap('AAPL.US', 'Energy', 1e12),
  ]);
  const members = sectorRows(db, 5e8).sectors.flatMap(s => s.members.map(m => m.code));
  expect(members).toEqual(['AAA', 'BBB', 'CCC']);
});

it("counts today's live bars in the returns", () => {
  const date = 20261012;   // after every seeded bar
  replaceLiveBars(db, ['JKSE.INDX', 'AAA', 'BBB', 'CCC'].map(code => {
    const c = code === 'JKSE.INDX' ? 7700 : 1100;
    return { code, date, open: c, high: c + 1, low: c - 1, close: c, adjClose: c, volume: 1e6, asOf: 1 };
  }));
  const r = sectorRows(db, 5e8);
  expect(r.index.d1).toBeGreaterThan(0);
  expect(r.sectors.find(s => s.sector === 'Energy')?.returns.d1).toBeGreaterThan(0);
});

it('leaves out stocks under the liquidity threshold', () => {
  expect(sectorRows(db, 5e9).sectors).toEqual([]);
});

it('is empty before the first sync', () => {
  expect(sectorRows(openDb(':memory:'), 5e8)).toEqual({
    index: { d1: null, w1: null, m1: null, m3: null, m6: null, y1: null }, sectors: [], source: 'provider',
  });
});

describe('with an IDX-IC classification', () => {
  const cls = (code: string, sector: string, industryCode: string, industry: string): ClassificationRow => ({
    code, status: 'active', sectorCode: sector[0], sector, sectorId: null, subsectorCode: `${sector[0]}1`, subsector: `${sector} sub`,
    subsectorId: null, industryCode, industry, industryId: null, subIndustryCode: `${industryCode}1`, subIndustry: industry, subIndustryId: null,
  });
  let ax: Db;
  beforeEach(() => {
    // A Yahoo snapshot: market caps, no sectors.
    replaceSnapshot(db, ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG'].map(c => snap(c, null, 1e12)));
    ax = openArtharaDb(':memory:');
    replaceClassification(ax, [
      cls('AAA', 'Energy', 'A12', 'Coal'), cls('BBB', 'Energy', 'A12', 'Coal'), cls('CCC', 'Energy', 'A11', 'Oil & Gas'),
      cls('DDD', 'Financials', 'G11', 'Banks'), cls('EEE', 'Financials', 'G11', 'Banks'), cls('FFF', 'Financials', 'G11', 'Banks'),
    ]);
  });
  afterEach(() => { ax.close(); });

  it('the members follow IDX-IC at the chosen level', () => {
    const bySector = sectorRows(db, 5e8, 'sector', ax);
    expect(bySector.source).toBe('idx-ic');
    expect(bySector.sectors.map(s => s.sector)).toEqual(['Energy', 'Financials']);
    expect(sectorRows(db, 5e8, 'industry', ax).sectors.map(s => s.sector)).toEqual(['Banks', 'Coal', 'Oil & Gas']);
  });

  it('a stock missing from the classification is no member', () => {
    const members = sectorRows(db, 5e8, 'sector', ax).sectors.flatMap(s => s.members.map(m => m.code));
    expect(members).not.toContain('GGG');
  });
});

it('without a classification the provider sector is used', () => {
  const r = sectorRows(db, 5e8, 'sector', null);
  expect(r.source).toBe('provider');
  expect(r.sectors.map(s => s.sector)).toEqual(['Energy', 'Financial Services']);
});
