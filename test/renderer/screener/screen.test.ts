import { describe, expect, it } from 'vitest';
import { fmtMetric, fromInput, toInput } from '../../../src/renderer/screener/metrics-meta';
import { PRESET_CATEGORIES, PRESETS } from '../../../src/renderer/screener/presets';
import {
  brokersFootnote, flowFootnote, runScreen, sameScreen, screenCsv, screenerVersion, sortRows, usesBrokers, usesFlow, usesFundamentals,
} from '../../../src/renderer/screener/screen';
import type { ArtharaAttempt } from '../../../src/shared/arthara';
import type { AppStatus } from '../../../src/shared/ipc';
import { emptyHistory, METRIC_KEYS, parseScreens, type Metrics, type ScreenerRow } from '../../../src/shared/screener';

const empty = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
const row = (code: string, m: Partial<Metrics> = {}): ScreenerRow => ({ code, name: `${code} Tbk`, sector: null, industry: null, metrics: { ...empty, ...m }, history: emptyHistory() });

describe('runScreen', () => {
  const rows = [row('AAAA', { change1d: 5, pe: 8 }), row('BBBB', { change1d: -2, pe: 20 }), row('CCCC', { change1d: 5 }), row('DDDD')];

  it('keeps rows passing every filter; a missing value never passes', () => {
    expect(runScreen(rows, { filters: [{ metric: 'change1d', op: 'gte', value: 5 }], sort: { key: 'code', dir: 'asc' } }).map(r => r.code))
      .toEqual(['AAAA', 'CCCC']);
    expect(runScreen(rows, { filters: [{ metric: 'pe', op: 'lte', value: 10 }], sort: { key: 'code', dir: 'asc' } }).map(r => r.code))
      .toEqual(['AAAA']);
    expect(runScreen(rows, { filters: [], sort: { key: 'code', dir: 'desc' } }).map(r => r.code)).toEqual(['DDDD', 'CCCC', 'BBBB', 'AAAA']);
  });

  it('runs ratio rules', () => {
    const levels = [row('UPPP', { price: 110, sma20: 100 }), row('DOWN', { price: 90, sma20: 100 }), row('NONE', { price: 90 })];
    expect(runScreen(levels, { filters: [{ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }], sort: { key: 'code', dir: 'asc' } }).map(r => r.code))
      .toEqual(['UPPP']);
  });

  it('sorts both ways with missing values last and ties by code', () => {
    expect(sortRows(rows, { key: 'pe', dir: 'asc' }).map(r => r.code)).toEqual(['AAAA', 'BBBB', 'CCCC', 'DDDD']);
    expect(sortRows(rows, { key: 'pe', dir: 'desc' }).map(r => r.code)).toEqual(['BBBB', 'AAAA', 'CCCC', 'DDDD']);
    expect(sortRows(rows, { key: 'change1d', dir: 'desc' }).map(r => r.code)).toEqual(['AAAA', 'CCCC', 'BBBB', 'DDDD']);
  });
});

describe('presets', () => {
  it('have unique ids, valid shapes and at least one filter each', () => {
    expect(new Set(PRESETS.map(p => p.id)).size).toBe(PRESETS.length);
    expect(parseScreens(PRESETS)).toEqual(PRESETS);
    expect(PRESETS.every(p => p.filters.length > 0 && p.columns.length > 0)).toBe(true);
    expect(PRESET_CATEGORIES.every(c => c.screens.length > 0)).toBe(true);
  });

  it('know whether they need company data', () => {
    expect(usesFundamentals(PRESETS.find(p => p.id === 'low-pe')!)).toBe(true);
    expect(usesFundamentals(PRESETS.find(p => p.id === 'price-momentum')!)).toBe(false);
    expect(usesFundamentals({ filters: [{ metric: 'change1d', op: 'gt', factor: 1, other: 'dividendYield' }] })).toBe(true);
  });

  it('include the technical-rule screens', () => {
    const find = (id: string) => PRESETS.find(p => p.id === id)!;
    expect(find('golden-cross').filters[0]).toEqual({ metric: 'sma50', op: 'crossAbove', factor: 1, other: 'sma200', days: 5 });
    expect(find('above-sma20-50').filters.slice(0, 2)).toEqual([
      { metric: 'price', op: 'gt', factor: 1, other: 'sma20' }, { metric: 'price', op: 'gt', factor: 1, other: 'sma50' },
    ]);
    expect(find('volume-surge').filters.slice(0, 2)).toEqual([
      { metric: 'volume', op: 'gte', factor: 2, other: 'volMa20' }, { metric: 'change1d', op: 'gt', value: 0 },
    ]);
    expect(PRESET_CATEGORIES.find(c => c.id === 'technical')!.screens.map(s => s.id)).toEqual(expect.arrayContaining(['golden-cross', 'above-sma20-50', 'volume-surge']));
  });

  it('sameScreen compares what a screen asks for and shows', () => {
    const p = PRESETS[0];
    expect(sameScreen(p, { ...p })).toBe(true);
    expect(sameScreen(p, { ...p, columns: [...p.columns, 'rsi14'] })).toBe(false);
  });
});

describe('parseScreens', () => {
  const ok = { id: 'x1', name: ' Mine ', description: '', filters: [{ metric: 'pe', op: 'lte', value: 10 }], sort: { key: 'pe', dir: 'asc' }, columns: ['pe', 'pe', 'price'] };
  it('accepts a valid list, trimming the name and dropping repeated columns', () => {
    expect(parseScreens([ok])).toEqual([{ ...ok, name: 'Mine', columns: ['pe', 'price'] }]);
    expect(parseScreens([])).toEqual([]);
  });
  it('refuses anything malformed', () => {
    for (const bad of [null, {}, [{ ...ok, id: '' }], [{ ...ok, name: '  ' }], [{ ...ok, filters: [{ metric: 'nope', op: 'lte', value: 1 }] }],
      [{ ...ok, filters: [{ metric: 'pe', op: 'eq', value: 1 }] }], [{ ...ok, filters: [{ metric: 'pe', op: 'lte', value: Infinity }] }],
      [{ ...ok, sort: { key: 'pe', dir: 'up' } }], [{ ...ok, columns: ['bad'] }]]) {
      expect(parseScreens(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it('a 0.4.2 screen parses unchanged', () => {
    const old = { id: 'x', name: 'Old', description: '', filters: [{ metric: 'pe', op: 'lte', value: 10 }], sort: { key: 'pe', dir: 'asc' }, columns: ['pe'] };
    expect(parseScreens([old])).toEqual([old]);
  });
  it('accepts ratio rules and cross ops on series metrics', () => {
    const s = { ...ok, filters: [
      { metric: 'price', op: 'gt', factor: 1, other: 'sma20' },
      { metric: 'sma50', op: 'crossAbove', factor: 1, other: 'sma200', days: 5 },
      { metric: 'rsi14', op: 'crossBelow', value: 70, days: 1 },
    ] };
    expect(parseScreens([s])?.[0].filters).toEqual(s.filters);
  });
  it('refuses malformed rules', () => {
    const bad = [
      { metric: 'pe', op: 'crossAbove', value: 10, days: 1 },                 // pe has no history
      { metric: 'price', op: 'crossAbove', factor: 1, other: 'pe', days: 1 },  // other has no history
      { metric: 'price', op: 'crossAbove', value: 1, days: 0 },
      { metric: 'price', op: 'crossAbove', value: 1, days: 11 },
      { metric: 'price', op: 'crossAbove', value: 1, days: 2.5 },
      { metric: 'price', op: 'gt', value: 1, days: 3 },                       // days only on a cross op
      { metric: 'price', op: 'gt', factor: Infinity, other: 'sma20' },
      { metric: 'price', op: 'gt', factor: 1, other: 'nope' },
      { metric: 'price', op: 'gt', value: 1, factor: 1, other: 'sma20' },     // both shapes at once
      { metric: 'price', op: 'eq', value: 1 },
    ];
    for (const f of bad) expect(parseScreens([{ ...ok, filters: [f] }]), JSON.stringify(f)).toBeNull();
  });
});

describe('formatting and filter input', () => {
  it('formats each kind of metric', () => {
    expect(fmtMetric('change1d', 2.345)).toBe('+2.35%');
    expect(fmtMetric('change1d', -1)).toBe('−1.00%');
    expect(fmtMetric('dividendYield', 4)).toBe('4.00%');
    expect(fmtMetric('marketCap', 2.5e12)).toBe('Rp2.5 T');
    expect(fmtMetric('volRatio20', 3)).toBe('3.00×');
    expect(fmtMetric('pe', null)).toBe('—');
  });
  it('rupiah filters are typed in billions', () => {
    expect(fromInput('avgValue20', '2.5')).toBe(2.5e9);
    expect(toInput('avgValue20', 2.5e9)).toBe('2.5');
    expect(fromInput('pe', ' 12 ')).toBe(12);
    expect(fromInput('pe', 'x')).toBeNull();
    expect(fromInput('pe', '')).toBeNull();
  });
});

it('screenCsv writes the chosen columns as raw numbers', () => {
  const csv = screenCsv([row('AAAA', { price: 1000, pe: 8.123456 }), { ...row('B,B'), sector: 'Energy' }], ['price', 'pe']);
  expect(csv.split('\r\n')).toEqual(['code,name,sector,industry,price,pe', 'AAAA,AAAA Tbk,,,1000,8.1235', '"B,B","B,B Tbk",Energy,,,', '']);
});

describe('foreign flow in a screen', () => {
  const fl = (over = {}) => ({ enabled: true, through: 20261109, missing: 0, arthara: false, ...over });
  const base = { filters: [{ metric: 'price' as const, op: 'gt' as const, value: 100 }], columns: ['price' as const, 'change1d' as const] };

  it('usesFlow sees a filter, a ratio partner and a column', () => {
    expect(usesFlow({ ...base, filters: [{ metric: 'foreignNet5d', op: 'lt', value: -5e9 }] })).toBe(true);
    expect(usesFlow({ ...base, filters: [{ metric: 'avgValue20', op: 'gt', factor: 2, other: 'foreignNet20d' }] })).toBe(true);
    expect(usesFlow({ ...base, columns: ['price', 'foreignStreak'] })).toBe(true);
    expect(usesFlow(base)).toBe(false);
  });

  it.each([[false, fl(), null],
    [true, fl({ enabled: false }), 'Foreign flow is off: turn it on in Settings to fill those columns.'],
    [true, fl({ missing: 3 }), 'Foreign flow is not downloaded for 3 of the last 20 trading days, so some of those columns are blank.'],
    [true, fl(), 'Foreign flow from idx.co.id through 2026-11-09; rupiah amounts are estimates.']] as const)(
    'flowFootnote(%s, %j)', (uses, flow, text) => expect(flowFootnote(uses, flow)).toBe(text));
  it.each([
    [{ enabled: false, through: null, missing: 20, arthara: false }, 'Foreign flow is off: turn it on in Settings to fill those columns.'],
    [{ enabled: true, through: 20261113, missing: 3, arthara: true }, 'Foreign flow is not downloaded for 3 of the last 20 trading days, so some of those columns are blank.'],
    [{ enabled: true, through: 20261113, missing: 0, arthara: false }, 'Foreign flow from idx.co.id through 2026-11-13; rupiah amounts are estimates.'],
    [{ enabled: true, through: 20261113, missing: 0, arthara: true }, 'Foreign flow through 2026-11-13; figures from idx.co.id are estimates, figures from Arthara are exact. Data: Arthara'],
  ])('flow footnote %j', (flow, text) => { expect(flowFootnote(true, flow)).toBe(text); });

  it('a net-foreign cell shows a net sale with a minus', () => expect(fmtMetric('foreignNet1d', -4.5e9)).toBe('−Rp4.5 bn'));
});

describe('broker metrics in a screen', () => {
  const br = (over = {}) => ({ enabled: true, through: 20261113, stale: 0, ...over });
  const base = { filters: [{ metric: 'price' as const, op: 'gt' as const, value: 100 }], columns: ['price' as const, 'change1d' as const] };

  it('usesBrokers sees a filter, a ratio partner and a column', () => {
    expect(usesBrokers({ ...base, filters: [{ metric: 'brokerAccum5d', op: 'gt', value: 5 }] })).toBe(true);
    expect(usesBrokers({ ...base, filters: [{ metric: 'avgValue20', op: 'gt', factor: 2, other: 'foreignDeskNet20d' }] })).toBe(true);
    expect(usesBrokers({ ...base, columns: ['price', 'foreignDeskNet5d'] })).toBe(true);
    expect(usesBrokers(base)).toBe(false);
    expect(usesFlow({ ...base, columns: ['price', 'brokerAccum20d'] })).toBe(false);
  });

  it.each([[false, 0, 'Broker summary is off: add your Arthara key in Settings to fill those columns.'],
    [true, 12, 'Broker summary is not up to date for 12 stocks, so those columns are blank for them.'],
    [true, 0, 'Broker summary from Arthara through 2026-11-13. Data: Arthara']] as const)('footnote (%s, %s)', (enabled, stale, text) =>
    expect(brokersFootnote(true, br({ enabled, stale }))).toBe(text));

  it('a null date reads as a dash', () => expect(brokersFootnote(true, br({ through: null }))).toBe('Broker summary from Arthara through —. Data: Arthara'));
  it('no footnote for a screen that uses no broker metric', () => expect(brokersFootnote(false, br({ enabled: false }))).toBeNull());
});

describe('screenerVersion', () => {
  const attempt = (at: number): ArtharaAttempt => ({ at, asOf: 20261113, calls: 1, brokers: 0, flow: 0, historyLeft: 0, ended: 'done', message: 'x' });
  const status = (flowVersion: number, lastAttempt: ArtharaAttempt | null, calls = 0): Pick<AppStatus, 'arthara'> =>
    ({ arthara: { running: false, calls, done: 0, total: 0, lastAttempt, flowVersion } });
  it('changes with the flow version and with the last Arthara attempt', () => {
    const base = screenerVersion(status(0, null));
    expect(screenerVersion(status(1, null))).not.toBe(base);
    expect(screenerVersion(status(0, attempt(1000)))).not.toBe(base);
    expect(screenerVersion(status(0, attempt(2000)))).not.toBe(screenerVersion(status(0, attempt(1000))));
  });
  it('is stable otherwise: a run in progress, or no status yet', () => {
    expect(screenerVersion(status(2, attempt(1000), 40))).toBe(screenerVersion(status(2, attempt(1000))));
    expect(screenerVersion(null)).toBe(screenerVersion(null));
  });
});
