import { describe, expect, it } from 'vitest';
import { dueCodes, readsToReset, toSnapshots } from '../../../src/main/arthara/fundamentals-rows';

describe('toSnapshots', () => {
  it('builds a row a code, with null where Arthara or the bars have no number', () => {
    const rows = toSnapshots({
      codes: ['BBCA', 'GOTO', 'NEWX'],
      rows: [
        { code: 'BBCA', field: 'valuation.shares_outstanding', value: 100, currency: null },
        { code: 'BBCA', field: 'income_statement.eps_ttm', value: 450, currency: 'IDR' },
        { code: 'BBCA', field: 'dividend.yield_ttm_pct', value: 3.2, currency: null },
        { code: 'GOTO', field: 'valuation.shares_outstanding', value: 1000, currency: null },
        { code: 'GOTO', field: 'income_statement.eps_ttm', value: null, currency: 'IDR' },
      ],
      names: new Map([['BBCA', 'Bank Central Asia Tbk.']]), closes: new Map([['BBCA', 9000]]),
    });
    expect(rows).toEqual([
      { code: 'BBCA', name: 'Bank Central Asia Tbk.', sector: null, industry: null, marketCap: 900000, eps: 450, dividendYield: 0.032 },
      { code: 'GOTO', name: '', sector: null, industry: null, marketCap: null, eps: null, dividendYield: null },
      { code: 'NEWX', name: '', sector: null, industry: null, marketCap: null, eps: null, dividendYield: null },
    ]);
  });

  it('keeps EPS in rupiah or without a currency, and leaves it blank in any other currency', () => {
    const rows = toSnapshots({
      codes: ['BUMI', 'BBRI', 'TLKM'],
      rows: [
        // BUMI reports in US dollars: its EPS is a fraction of a dollar, not of a rupiah. Market cap and yield still hold.
        { code: 'BUMI', field: 'valuation.shares_outstanding', value: 1000, currency: null },
        { code: 'BUMI', field: 'income_statement.eps_ttm', value: 0.0004, currency: 'USD' },
        { code: 'BUMI', field: 'dividend.yield_ttm_pct', value: 1.5, currency: null },
        { code: 'BBRI', field: 'income_statement.eps_ttm', value: 380, currency: 'IDR' },
        { code: 'TLKM', field: 'income_statement.eps_ttm', value: 250, currency: null },
      ],
      names: new Map(), closes: new Map([['BUMI', 120]]),
    });
    expect(rows.map((r) => [r.code, r.eps, r.marketCap, r.dividendYield])).toEqual([
      ['BUMI', null, 120000, 0.015], ['BBRI', 380, null, null], ['TLKM', 250, null, null],
    ]);
    // The currency's case does not matter.
    const cased = toSnapshots({
      codes: ['BBNI', 'INCO'],
      rows: [
        { code: 'BBNI', field: 'income_statement.eps_ttm', value: 410, currency: 'idr' },
        { code: 'INCO', field: 'income_statement.eps_ttm', value: 0.02, currency: 'usd' },
      ],
      names: new Map(), closes: new Map(),
    });
    expect(cased.map((r) => [r.code, r.eps])).toEqual([['BBNI', 410], ['INCO', null]]);
  });
});

describe('dueCodes', () => {
  it('leaves out what was read this week and what is skipped', () => {
    expect(dueCodes({ codes: ['A', 'B', 'C', 'D'], read: { A: 20261120, B: 20261113, C: -20261201 }, today: 20261122, days: 7 })).toEqual(['B', 'D']);
    expect(dueCodes({ codes: ['C'], read: { C: -20261201 }, today: 20261201, days: 7 })).toEqual(['C']);
  });
});

describe('readsToReset', () => {
  it('counts the reads of each stock from its next due date, every `days`, before the reset', () => {
    const read = { A: 20261110, B: -20261201, C: -20261216, D: 20261116 };
    const i = { read, today: 20261116, reset: 20261216, days: 14 };
    expect(readsToReset({ ...i, codes: ['NEW'] })).toBe(3); // 16 Nov, 30 Nov, 14 Dec
    expect(readsToReset({ ...i, codes: ['A'] })).toBe(2); // 24 Nov, 8 Dec
    expect(readsToReset({ ...i, codes: ['B'] })).toBe(2); // 1 Dec, 15 Dec
    expect(readsToReset({ ...i, codes: ['C'] })).toBe(0);
    expect(readsToReset({ ...i, codes: ['D'] })).toBe(2); // 30 Nov, 14 Dec
    expect(readsToReset({ ...i, codes: ['NEW', 'A', 'B', 'C', 'D'], reset: 20261116 })).toBe(0);
  });
});
