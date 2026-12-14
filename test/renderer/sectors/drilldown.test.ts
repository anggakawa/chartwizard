import { expect, it } from 'vitest';
import { drillRows, sortDrill } from '../../../src/renderer/sectors/drilldown';
import { emptyHistory, METRIC_KEYS, type Metrics, type ScreenerRow } from '../../../src/shared/screener';
import { returns, sector } from './fixtures';

const metrics = (o: Partial<Metrics>): Metrics => ({ ...Object.fromEntries(METRIC_KEYS.map(k => [k, null])), ...o }) as Metrics;
const row = (code: string, o: Partial<Metrics>): ScreenerRow => ({ code, name: `${code} Tbk`, sector: 'Energy', industry: null, metrics: metrics(o), history: emptyHistory() });

const energy = sector('Energy', {
  returns: returns({ m1: -14 }),
  members: [{ code: 'ADRO', weight: 0.5 }, { code: 'PTBA', weight: 0.3 }, { code: 'GONE', weight: 0.2 }],
});
const screener = [
  row('ADRO', { price: 2500, change1w: -3, change1m: -10, rs1m: 5, vsMa50: 1.5, avgValue20: 2e11 }),
  row('PTBA', { price: 2700, change1m: -20 }),
  row('BBCA', { change1m: 3 }),
];

it('joins the members to the screener rows and measures them against the sector', () => {
  expect(drillRows(energy, screener)).toEqual([
    { code: 'ADRO', name: 'ADRO Tbk', price: 2500, change1w: -3, change1m: -10, rs1m: 5, rsSector1m: 4, vsMa50: 1.5, avgValue20: 2e11, weight: 0.5 },
    { code: 'PTBA', name: 'PTBA Tbk', price: 2700, change1w: null, change1m: -20, rs1m: null, rsSector1m: -6, vsMa50: null, avgValue20: null, weight: 0.3 },
  ]);
});

it('has no RS vs sector when the sector has no 1M return', () => {
  expect(drillRows({ ...energy, returns: returns() }, screener)[0].rsSector1m).toBeNull();
});

it('sorts with missing values last, ties by code', () => {
  const rows = drillRows(energy, [...screener, row('GONE', { change1m: -10 })]);
  expect(sortDrill(rows, 'rsSector1m', 'desc').map(r => r.code)).toEqual(['ADRO', 'GONE', 'PTBA']);
  expect(sortDrill(rows, 'rs1m', 'asc').map(r => r.code)).toEqual(['ADRO', 'GONE', 'PTBA']);
  expect(sortDrill(rows, 'code', 'desc').map(r => r.code)).toEqual(['PTBA', 'GONE', 'ADRO']);
});
