import { describe, expect, it } from 'vitest';
import type { PatternHit } from '../../../src/engine/index';
import { FEW_SIGNALS } from '../../../src/shared/backtest';
import type { ScannerRow } from '../../../src/shared/ipc';
import { emptyHistory, METRIC_KEYS, type Metrics, type ScreenFilter, type ScreenerRow } from '../../../src/shared/screener';
import {
  CSV_HEADER, DEFAULT_INTRADAY_MIN_AVG, DEFAULT_SCANNER_FILTER, DEFAULT_SORT, RP_BN, defaultAvgTexts, defaultMinAvg, filterByRules,
  filterBySearchAndWatchlist, filterScanner, groupRowsByStock, isDefaultFilter, parseMinAvgValue, noMarketRules, parseMinRR, parseMinVolRatio,
  setupRiskReward, sortScanner, toCsv, withAvgText, withMarketRules,
} from '../../../src/renderer/scanner/filter';

const row = (code: string, over: Partial<PatternHit> = {}, o: Partial<ScannerRow> = {}): ScannerRow => ({ code, name: `${code} Tbk`, tf: 'D',
  startDate: 20261001, endDate: 20261009, avgValue20: 5e9, volRatio20: 1.2,
  hit: { kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'breakout', startIdx: 0, endIdx: 5, points: [], score: 0.8, ...over }, ...o });
const F = DEFAULT_SCANNER_FILTER;
const CONF = [{ name: 'regular_bullish_rsi', kind: 'divergence' as const }];

it('defaults keep every pattern of liquid tickers, best score then newest first', () => {
  const rows = [row('AAAA', { score: 0.5 }), row('CCCC', { score: 0.9 }, { endDate: 20261008 }), row('BBBB', { score: 0.9 })];
  expect(filterScanner(rows, F).map(r => r.code)).toEqual(['BBBB', 'CCCC', 'AAAA']);
});
it('liquidity: the 20-day traded value must reach Rp1 billion; tickers without recent bars (0) are hidden', () => {
  const rows = [row('LIQD', {}, { avgValue20: 1e9 }), row('THIN', {}, { avgValue20: 999_999_999 }), row('SUSP', {}, { avgValue20: 0 })];
  expect(filterScanner(rows, F).map(r => r.code)).toEqual(['LIQD']);
  expect(filterScanner(rows, { ...F, minAvgValue: 0 }).map(r => r.code)).toEqual(['LIQD', 'SUSP', 'THIN']);
});
it('volume spikes: a floor on the latest volume vs its 20-day average hides rows below it and rows without a ratio', () => {
  const rows = [row('SPKE', {}, { volRatio20: 3.4 }), row('EDGE', {}, { volRatio20: 2.5 }), row('CALM', {}, { volRatio20: 0.9 }), row('NONE', {}, { volRatio20: null })];
  expect(filterScanner(rows, F).map(r => r.code)).toEqual(['CALM', 'EDGE', 'NONE', 'SPKE']);
  expect(filterScanner(rows, { ...F, minVolRatio: 2.5 }).map(r => r.code)).toEqual(['EDGE', 'SPKE']);
});
it('kind, name, bias, status and score filters', () => {
  const rows = [row('DBLB'), row('HAMR', { kind: 'candle', name: 'hammer', score: 0.45 }), row('DTOP', { name: 'double_top', bias: 'bearish', status: 'confirmed' })];
  expect(filterScanner(rows, { ...F, kinds: ['candle'] }).map(r => r.code)).toEqual(['HAMR']);
  expect(filterScanner(rows, { ...F, names: ['double_top'] }).map(r => r.code)).toEqual(['DTOP']);
  expect(filterScanner(rows, { ...F, biases: ['bearish'] }).map(r => r.code)).toEqual(['DTOP']);
  expect(filterScanner(rows, { ...F, statuses: ['breakout'] }).map(r => r.code)).toEqual(['DBLB', 'HAMR']);
  expect(filterScanner(rows, { ...F, minScore: 0.5 }).map(r => r.code)).toEqual(['DBLB', 'DTOP']);
});
it('confluence: "with" needs a confirmation, "reversal" also needs a reversal pattern', () => {
  const rows = [row('DBLB', { confluence: CONF }), row('TRIA', { name: 'ascending_triangle', confluence: CONF }), row('PLAIN')];
  expect(filterScanner(rows, { ...F, confluence: 'with' }).map(r => r.code)).toEqual(['DBLB', 'TRIA']);
  expect(filterScanner(rows, { ...F, confluence: 'reversal' }).map(r => r.code)).toEqual(['DBLB']);
});
it('toCsv writes a header and one CRLF line per row, quoting text that needs it', () => {
  const r = row('BBCA', { target: 121.5, invalidation: 99.5, confluence: CONF }, { name: 'Bank "BCA", Tbk', avgValue20: 106100 });
  expect(toCsv([r])).toBe(`${CSV_HEADER}\r\nBBCA,"Bank ""BCA"", Tbk",D,double_bottom,classic,bullish,breakout,0.80,2026-10-01,2026-10-09,121.5,99.5,regular_bullish_rsi,106100,1.20\r\n`);
  expect(toCsv([row('X', {}, { volRatio20: null })]).split('\r\n')[1]).toBe('X,X Tbk,D,double_bottom,classic,bullish,breakout,0.80,2026-10-01,2026-10-09,,,,5000000000,');
  expect(toCsv([row('Y', {}, { volRatio20: 2.5349 })]).split('\r\n')[1].endsWith(',2.53')).toBe(true);
});

describe('edge cases', () => {
  it('the default filter admits every kind, bias and status, names none in particular, and asks for Rp1 billion', () => {
    expect(F).toEqual({
      kinds: ['classic', 'level', 'candle', 'divergence'], names: [], biases: ['bullish', 'bearish', 'neutral'],
      statuses: ['forming', 'confirmed', 'breakout', 'failed'], minScore: 0, confluence: 'any', minAvgValue: 1e9, minVolRatio: 0,
    });
  });
  it('a hit without a confluence field counts as having none, and the input rows are not reordered', () => {
    const rows = [row('BBBB', { score: 0.2 }), row('AAAA', { score: 0.9, confluence: [] }), row('CCCC', { score: 0.5, confluence: CONF })];
    const before = rows.map(r => r.code);
    expect(filterScanner(rows, { ...F, confluence: 'with' }).map(r => r.code)).toEqual(['CCCC']);
    expect(filterScanner(rows, F).map(r => r.code)).toEqual(['AAAA', 'CCCC', 'BBBB']);
    expect(rows.map(r => r.code)).toEqual(before);
  });
  it('a score exactly at the minimum is kept', () => {
    const rows = [row('EDGE', { score: 0.5 }), row('LOWR', { score: 0.49 })];
    expect(filterScanner(rows, { ...F, minScore: 0.5 }).map(r => r.code)).toEqual(['EDGE']);
  });
  it('a neutral doji is shown by default and hidden only when the bias filter leaves neutral out', () => {
    const rows = [row('DOJI', { kind: 'candle', name: 'doji', bias: 'neutral', status: 'confirmed' })];
    expect(filterScanner(rows, F).map(r => r.code)).toEqual(['DOJI']);
    expect(filterScanner(rows, { ...F, biases: ['bullish', 'bearish'] })).toEqual([]);
  });
  it('toCsv joins several confirmations with "; ", quotes line breaks, and an empty table is just the header line', () => {
    const conf = [...CONF, { name: 'support', kind: 'level' as const }];
    const r = row('ANTM', { confluence: conf }, { name: 'Aneka\nTambang', avgValue20: 1234.5 });
    expect(toCsv([r])).toBe(`${CSV_HEADER}\r\nANTM,"Aneka\nTambang",D,double_bottom,classic,bullish,breakout,0.80,2026-10-01,2026-10-09,,,regular_bullish_rsi; support,1235,1.20\r\n`);
    expect(toCsv([])).toBe(`${CSV_HEADER}\r\n`);
  });
});

it('the traded-value box: empty is no floor, billions become rupiah, anything else is refused', () => {
  expect(parseMinAvgValue('')).toBe(0);
  expect(parseMinAvgValue('  ')).toBe(0);
  expect(parseMinAvgValue('1')).toBe(1e9);
  expect(parseMinAvgValue(' 0.25 ')).toBe(2.5e8);
  expect(parseMinAvgValue(String(DEFAULT_SCANNER_FILTER.minAvgValue / RP_BN))).toBe(DEFAULT_SCANNER_FILTER.minAvgValue);
  for (const bad of ['abc', '-1', '1,5', 'Infinity', '1e400']) expect(parseMinAvgValue(bad), bad).toBeNull();
});

it('the traded-value box reads millions of dollars for US and crypto, billions of rupiah for IDX', () => {
  expect([parseMinAvgValue('10', 'US'), parseMinAvgValue('10', 'CC'), parseMinAvgValue('10', 'IDX'), parseMinAvgValue('10')]).toEqual([1e7, 1e7, 1e10, 1e10]);
  expect([parseMinAvgValue('', 'US'), parseMinAvgValue('0.5', 'US'), parseMinAvgValue('abc', 'US'), parseMinAvgValue('-1', 'CC')]).toEqual([0, 5e5, null, null]);
});

it('the traded-value box keeps its own text per market, so switching to US and back keeps the IDX text', () => {
  const start = defaultAvgTexts();
  expect(start).toEqual({ IDX: '1', US: '10', CC: '10' });
  const typed = withAvgText(start, 'IDX', '2.5');
  const onUs = withAvgText(typed, 'US', '25');
  expect(onUs).toEqual({ IDX: '2.5', US: '25', CC: '10' });
  expect(typed).toEqual({ IDX: '2.5', US: '10', CC: '10' });   // the input is not mutated
  expect(start.IDX).toBe('1');
});

it('the technical rules are kept per market: an IDX rule set is not seen on US or crypto and comes back on IDX', () => {
  const start = noMarketRules();
  expect(start).toEqual({ IDX: [], US: [], CC: [] });
  const idxRules: ScreenFilter[] = [{ metric: 'avgValue20', op: 'gte', value: 2e9 }, { metric: 'pe', op: 'lte', value: 10 }];
  const onIdx = withMarketRules(start, 'IDX', idxRules);
  expect(onIdx.US).toEqual([]);
  expect(onIdx.CC).toEqual([]);
  const usRules: ScreenFilter[] = [{ metric: 'change1d', op: 'gt', value: 0 }];
  const onUs = withMarketRules(onIdx, 'US', usRules);
  expect(onUs).toEqual({ IDX: idxRules, US: usRules, CC: [] });
  expect(onIdx.US).toEqual([]);   // the input is not mutated
  expect(start.IDX).toEqual([]);
});

it('the volume box: empty is no floor, a multiple is kept as typed, anything else is refused', () => {
  expect([parseMinVolRatio(''), parseMinVolRatio(' 2.5 '), parseMinVolRatio('3'), parseMinVolRatio('0')]).toEqual([0, 2.5, 3, 0]);
  for (const bad of ['abc', '-1', '2,5', 'Infinity']) expect(parseMinVolRatio(bad), bad).toBeNull();
});

it('isDefaultFilter: true for the defaults in any order, false once anything is narrowed', () => {
  expect(isDefaultFilter(F, 'D')).toBe(true);
  expect(isDefaultFilter(F, 'W')).toBe(true);
  expect(isDefaultFilter({ ...F, biases: [...F.biases].reverse() }, 'D')).toBe(true);
  expect(isDefaultFilter({ ...F, biases: ['bullish'] }, 'D')).toBe(false);
  expect(isDefaultFilter({ ...F, names: ['hammer'] }, 'D')).toBe(false);
  expect(isDefaultFilter({ ...F, minScore: 0.5 }, 'D')).toBe(false);
  expect(isDefaultFilter({ ...F, minAvgValue: 0 }, 'D')).toBe(false);
  expect(isDefaultFilter({ ...F, minVolRatio: 2 }, 'D')).toBe(false);
  expect(isDefaultFilter({ ...F, confluence: 'with' }, 'D')).toBe(false);
});

it('isDefaultFilter: the traded-value floor is the default of the timeframe asked about', () => {
  const intraday = { ...F, minAvgValue: DEFAULT_INTRADAY_MIN_AVG };
  expect(isDefaultFilter(intraday, '1h')).toBe(true);
  expect(isDefaultFilter(intraday, '4h')).toBe(true);
  expect(isDefaultFilter(intraday, 'D')).toBe(false);
  expect(isDefaultFilter(F, '1h')).toBe(false);
  expect(isDefaultFilter({ ...intraday, minScore: 0.5 }, '1h')).toBe(false);
});

it('isDefaultFilter measures the liquidity floor against the market’s own default', () => {
  const us = { ...F, minAvgValue: 1e7 };
  expect(isDefaultFilter(us, 'D', 'US')).toBe(true);
  expect(isDefaultFilter(us, 'D', 'CC')).toBe(true);
  expect(isDefaultFilter(us, 'D')).toBe(false);
  expect(isDefaultFilter(F, 'D', 'US')).toBe(false);
  expect(isDefaultFilter(F, 'D', 'IDX')).toBe(true);
});

describe('sortScanner', () => {
  const rows = filterScanner([
    row('BBBB', { score: 0.9, target: 120, status: 'forming' }, { volRatio20: null }),
    row('AAAA', { score: 0.5, status: 'failed' }, { volRatio20: 3 }),
    row('CCCC', { score: 0.9, target: 80, bias: 'bearish' }, { endDate: 20261008, volRatio20: 1 }),
  ], F);

  it('the default sort is filterScanner\'s order, untouched', () => {
    expect(sortScanner(rows, DEFAULT_SORT)).toBe(rows);
  });
  it('sorts text and numbers both ways', () => {
    expect(sortScanner(rows, { key: 'code', dir: 'asc' }).map(r => r.code)).toEqual(['AAAA', 'BBBB', 'CCCC']);
    expect(sortScanner(rows, { key: 'code', dir: 'desc' }).map(r => r.code)).toEqual(['CCCC', 'BBBB', 'AAAA']);
    expect(sortScanner(rows, { key: 'score', dir: 'asc' }).map(r => r.code)).toEqual(['AAAA', 'BBBB', 'CCCC']);
  });
  it('status and bias sort in their lifecycle / chip order', () => {
    expect(sortScanner(rows, { key: 'status', dir: 'asc' }).map(r => r.code)).toEqual(['BBBB', 'CCCC', 'AAAA']);
    expect(sortScanner(rows, { key: 'bias', dir: 'desc' }).map(r => r.code)).toEqual(['CCCC', 'BBBB', 'AAAA']);
  });
  it('rows without a value come last in either direction', () => {
    expect(sortScanner(rows, { key: 'target', dir: 'asc' }).map(r => r.code)).toEqual(['CCCC', 'BBBB', 'AAAA']);
    expect(sortScanner(rows, { key: 'target', dir: 'desc' }).map(r => r.code)).toEqual(['BBBB', 'CCCC', 'AAAA']);
    expect(sortScanner(rows, { key: 'volRatio', dir: 'desc' }).map(r => r.code)).toEqual(['AAAA', 'CCCC', 'BBBB']);
  });
  it('sorts by record: win rate, rows without a record or with few signals last in either direction', () => {
    const e = { signals: 100, median: 0.01, targetRate: null };
    const summary = {
      'double_bottom|breakout|bullish': { ...e, winRate: 0.56 }, 'bull_flag|breakout|bullish': { ...e, winRate: 0.4 },
      'cup|breakout|bullish': { ...e, signals: FEW_SIGNALS - 1, winRate: 0.9 },   // reads `few`: no value to sort by
    };
    const recs = [row('FEW', { name: 'cup' }), row('NONE', { name: 'triangle' }), row('LOW', { name: 'bull_flag' }), row('HIGH')];
    expect(sortScanner(recs, { key: 'record', dir: 'desc' }, summary).map(r => r.code)).toEqual(['HIGH', 'LOW', 'FEW', 'NONE']);
    expect(sortScanner(recs, { key: 'record', dir: 'asc' }, summary).map(r => r.code)).toEqual(['LOW', 'HIGH', 'FEW', 'NONE']);
    expect(sortScanner(recs, { key: 'record', dir: 'desc' }).map(r => r.code)).toEqual(['FEW', 'NONE', 'LOW', 'HIGH']);
    // At FEW_SIGNALS the record counts again.
    const enough = { ...summary, 'cup|breakout|bullish': { ...e, signals: FEW_SIGNALS, winRate: 0.9 } };
    expect(sortScanner(recs, { key: 'record', dir: 'desc' }, enough).map(r => r.code)).toEqual(['FEW', 'HIGH', 'LOW', 'NONE']);
  });
});

describe('filterByRules', () => {
  const emptyMetrics = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
  const stock = (code: string, price: number, sma20: number): ScreenerRow => ({ code, name: code, sector: null, industry: null,
    metrics: { ...emptyMetrics, price, sma20 }, history: emptyHistory() });
  const byCode = new Map([['AAAA', stock('AAAA', 110, 100)], ['BBBB', stock('BBBB', 90, 100)]]);
  const rules: ScreenFilter[] = [{ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }];
  const hits = [row('AAAA'), row('BBBB'), row('GONE')];
  it('no rules keeps every hit', () => expect(filterByRules(hits, [], null)).toBe(hits));
  it('keeps hits whose stock passes; a stock without a row fails', () =>
    expect(filterByRules(hits, rules, byCode).map(r => r.code)).toEqual(['AAAA']));
  it('rows not loaded yet hide everything', () => expect(filterByRules(hits, rules, null)).toEqual([]));
});

it('defaults the traded-value floor by timeframe group', () => {
  expect(DEFAULT_INTRADAY_MIN_AVG).toBe(5e9);
  expect([defaultMinAvg('1h'), defaultMinAvg('4h'), defaultMinAvg('D'), defaultMinAvg('W')]).toEqual([5e9, 5e9, 1e9, 1e9]);
});
it('the higher intraday floor is IDX only: another market keeps its own default on every timeframe', () => {
  expect([defaultMinAvg('1h', 'IDX'), defaultMinAvg('D', 'IDX')]).toEqual([5e9, 1e9]);
  expect([defaultMinAvg('D', 'US'), defaultMinAvg('W', 'CC'), defaultMinAvg('1h', 'US')]).toEqual([1e7, 1e7, 1e7]);
  expect(isDefaultFilter({ ...F, minAvgValue: DEFAULT_INTRADAY_MIN_AVG }, '1h', 'IDX')).toBe(true);
});
it("writes an intraday hit's dates with their time and its timeframe", () => {
  const line = toCsv([row('BBCA', {}, { tf: '1h', startDate: 202611100900, endDate: 202611101100 })]).split('\r\n')[1].split(',');
  expect([line[2], line[8], line[9]]).toEqual(['1h', '2026-11-10 09:00', '2026-11-10 11:00']);
});

describe('trend channel and trendline structure filters', () => {
  const rows = [
    row('UPCH', {}, { trend: { dir: 'up', pct: 18.4, r2: 0.88, structure: 'Uptrend channel' } }),
    row('CONV', {}, { trend: { dir: 'flat', pct: 1.2, r2: 0.15, structure: 'Converging' } }),
    row('DNCH', {}, { trend: { dir: 'down', pct: -14.7, r2: 0.81, structure: 'Downtrend channel' } }),
    row('NONE', {}, { trend: null }),
  ];

  it('default filter admits every trend direction and rows without trend data', () => {
    expect(filterScanner(rows, F).map(r => r.code)).toEqual(['CONV', 'DNCH', 'NONE', 'UPCH']);
    expect(filterScanner(rows, { ...F, trendDirs: ['up', 'flat', 'down'] }).map(r => r.code)).toEqual(['CONV', 'DNCH', 'NONE', 'UPCH']);
  });

  it('filters by Trend Channel direction and excludes rows without trend data when narrowed', () => {
    expect(filterScanner(rows, { ...F, trendDirs: ['up'] }).map(r => r.code)).toEqual(['UPCH']);
    expect(filterScanner(rows, { ...F, trendDirs: ['up', 'flat'] }).map(r => r.code)).toEqual(['CONV', 'UPCH']);
    expect(filterScanner(rows, { ...F, trendDirs: ['down'] }).map(r => r.code)).toEqual(['DNCH']);
  });

  it('filters by Auto Trendlines structure and combines with direction', () => {
    expect(filterScanner(rows, { ...F, trendStructure: 'Converging' }).map(r => r.code)).toEqual(['CONV']);
    expect(filterScanner(rows, { ...F, trendStructure: 'any' }).map(r => r.code)).toEqual(['CONV', 'DNCH', 'NONE', 'UPCH']);
    expect(filterScanner(rows, { ...F, trendDirs: ['up'], trendStructure: 'Downtrend channel' })).toEqual([]);
  });

  it('isDefaultFilter detects narrowed trend direction or structure', () => {
    expect(isDefaultFilter({ ...F, trendDirs: ['down', 'up', 'flat'] }, 'D')).toBe(true);
    expect(isDefaultFilter({ ...F, trendStructure: 'any' }, 'D')).toBe(true);
    expect(isDefaultFilter({ ...F, trendDirs: ['up'] }, 'D')).toBe(false);
    expect(isDefaultFilter({ ...F, trendStructure: 'Uptrend channel' }, 'D')).toBe(false);
  });

  it('sorts by trend channel percentage with missing trends last in either direction', () => {
    expect(sortScanner(rows, { key: 'trend', dir: 'desc' }).map(r => r.code)).toEqual(['UPCH', 'CONV', 'DNCH', 'NONE']);
    expect(sortScanner(rows, { key: 'trend', dir: 'asc' }).map(r => r.code)).toEqual(['DNCH', 'CONV', 'UPCH', 'NONE']);
  });
});

describe('search, watchlist, and group by stock', () => {
  const rows = [
    row('BBCA', { name: 'double_bottom', score: 0.9 }, { name: 'Bank Central Asia Tbk' }),
    row('BBCA', { name: 'hammer', kind: 'candle', score: 0.7 }, { name: 'Bank Central Asia Tbk' }),
    row('TLKM', { name: 'ascending_triangle', score: 0.8 }, { name: 'Telkom Indonesia Tbk' }),
    row('BMRI', { name: 'support', kind: 'level', score: 0.6 }, { name: 'Bank Mandiri Tbk' }),
  ];

  it('filters by ticker or company name case-insensitively and by watchlist', () => {
    const watch = new Set(['BBCA', 'BMRI']);
    expect(filterBySearchAndWatchlist(rows, '', false, watch)).toBe(rows);
    expect(filterBySearchAndWatchlist(rows, 'telkom', false, watch).map(r => r.code)).toEqual(['TLKM']);
    expect(filterBySearchAndWatchlist(rows, 'bank', true, watch).map(r => r.code)).toEqual(['BBCA', 'BBCA', 'BMRI']);
    expect(filterBySearchAndWatchlist(rows, 'tlkm', true, watch)).toEqual([]);
  });

  it('groupRowsByStock keeps the top row per ticker and counts collapsed setups', () => {
    const ungrouped = groupRowsByStock(rows, false);
    expect(ungrouped).toHaveLength(4);
    expect(ungrouped.every(g => g.extraCount === 0)).toBe(true);

    const grouped = groupRowsByStock(rows, true);
    expect(grouped.map(g => g.row.code)).toEqual(['BBCA', 'TLKM', 'BMRI']);
    expect(grouped[0].row.hit.name).toBe('double_bottom');
    expect(grouped[0].extraCount).toBe(1);
    expect(grouped[0].otherNames).toEqual(['hammer']);
    expect(grouped[1].extraCount).toBe(0);
  });
});

describe('risk:reward, with-trend, and channel position filters', () => {
  const rows = [
    row('HIGH', { bias: 'bullish', target: 130, invalidation: 90 }, {
      lastClose: 100, trend: { dir: 'up', pct: 15, r2: 0.85, structure: 'Uptrend channel', pos: 0.2, zone: 'lower' },
    }),
    row('LOWR', { bias: 'bullish', target: 105, invalidation: 90 }, {
      lastClose: 100, trend: { dir: 'up', pct: 12, r2: 0.7, structure: 'Uptrend channel', pos: 0.85, zone: 'upper' },
    }),
    row('CNTR', { bias: 'bullish', target: 125, invalidation: 90 }, {
      lastClose: 100, trend: { dir: 'down', pct: -12, r2: 0.8, structure: 'Downtrend channel', pos: 0.2, zone: 'lower' },
    }),
    row('BEAR', { bias: 'bearish', target: 72, invalidation: 110 }, {
      lastClose: 100, trend: { dir: 'down', pct: -15, r2: 0.8, structure: 'Downtrend channel', pos: 0.5, zone: 'mid' },
    }),
    row('BROK', { bias: 'bullish', target: 120, invalidation: 105 }, { lastClose: 100 }),
  ];

  it('setupRiskReward computes live R:R for bullish and bearish setups and rejects broken/reached setups', () => {
    const bull = setupRiskReward({ bias: 'bullish', target: 130, invalidation: 90 }, 100)!;
    expect(bull.rr).toBeCloseTo(3, 6);
    expect(bull.upsidePct).toBeCloseTo(30, 6);
    expect(bull.riskPct).toBeCloseTo(10, 6);
    const bear = setupRiskReward({ bias: 'bearish', target: 75, invalidation: 110 }, 100)!;
    expect(bear.rr).toBeCloseTo(2.5, 6);
    expect(setupRiskReward({ bias: 'bullish', target: 120, invalidation: 105 }, 100)).toBeNull(); // already below invalidation
    expect(setupRiskReward({ bias: 'bullish', target: 95, invalidation: 90 }, 100)).toBeNull(); // already past target
    expect(setupRiskReward({ bias: 'bullish', target: 120 }, 100)).toBeNull();
  });

  it('filters by withTrend, channelZone, and minRR', () => {
    expect(filterScanner(rows, { ...F, withTrend: true }).map(r => r.code)).toEqual(['BEAR', 'HIGH', 'LOWR']);
    expect(filterScanner(rows, { ...F, channelZone: 'lower' }).map(r => r.code)).toEqual(['CNTR', 'HIGH']);
    expect(filterScanner(rows, { ...F, minRR: 2 }).map(r => r.code)).toEqual(['BEAR', 'CNTR', 'HIGH']);
    expect(filterScanner(rows, { ...F, withTrend: true, channelZone: 'lower', minRR: 2 }).map(r => r.code)).toEqual(['HIGH']);
  });

  it('sorts by R:R with missing/broken setups last, and tracks isDefaultFilter & parseMinRR', () => {
    expect(sortScanner(rows, { key: 'rr', dir: 'desc' }).map(r => r.code)).toEqual(['HIGH', 'BEAR', 'CNTR', 'LOWR', 'BROK']);
    expect(sortScanner(rows, { key: 'rr', dir: 'asc' }).map(r => r.code)).toEqual(['LOWR', 'CNTR', 'BEAR', 'HIGH', 'BROK']);
    expect(isDefaultFilter({ ...F, withTrend: true }, 'D')).toBe(false);
    expect(isDefaultFilter({ ...F, channelZone: 'lower' }, 'D')).toBe(false);
    expect(isDefaultFilter({ ...F, minRR: 2 }, 'D')).toBe(false);
    expect([parseMinRR(''), parseMinRR('2.5'), parseMinRR('-1')]).toEqual([0, 2.5, null]);
  });
});
