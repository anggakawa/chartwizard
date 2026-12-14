import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Outcome } from '../../../src/shared/backtest';
import {
  BACKTEST_SCHEMA, allProgress, builtCodes, getProgress, openBacktestDb, openSignals, saveStock, selectOccurrences, selectStatInputs, selectStockSignals, signalSpans,
  storeChanges, storeCoverage, type NewSignal, type SignalQuery, type StatQuery,
} from '../../../src/main/db/backtest';

const finalOutcome = (over: Partial<Outcome> = {}): Outcome => ({
  entryDate: 20240102, ret5: 0.01, ret10: 0.02, ret20: 0.04, xs5: 0.005, xs10: 0.01, xs20: 0.02, race: 'target', raceBars: 7, raceFull: true, final: true, ...over,
});
const pendingOutcome = (): Outcome => ({
  entryDate: null, ret5: null, ret10: null, ret20: null, xs5: null, xs10: null, xs20: null, race: null, raceBars: null, raceFull: false, final: false,
});

const sig = (over: Partial<NewSignal> = {}): NewSignal => ({
  kind: 'classic', name: 'double_bottom', bias: 'bullish', status: 'breakout', signalDate: 20240101, startDate: 20231201, endDate: 20231220,
  score: 0.5, avgValue20: 2e9, targetRatio: 1.1, invalidationRatio: 0.95, outcome: finalOutcome(), ...over,
});

const save = (s: ReturnType<typeof openBacktestDb>, code: string, added: NewSignal[], over: Partial<Parameters<typeof saveStock>[1]> = {}) =>
  saveStock(s, { code, version: 'v1', throughDate: 20240131, lastFullFetch: null, reset: false, added, measured: [], dropped: [], ...over });

const query = (over: Partial<StatQuery> = {}): StatQuery => ({
  version: 'v1', kind: 'classic', horizon: 20, from: 0, bias: 'all', minAvgValue: 0, minScore: 0, codes: null, ...over,
});

const inTempDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-bt-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

it('a fresh store has the schema and its version', () => {
  const s = openBacktestDb(':memory:');
  expect(s.pragma('user_version', { simple: true })).toBe(BACKTEST_SCHEMA);
  expect(getProgress(s, 'BBCA')).toBeNull();
  expect(storeCoverage(s, 'v1')).toEqual({ built: 0, through: null });
  s.close();
});

it('a file with another schema version or that is not a database is recreated', () => {
  inTempDir(dir => {
    const file = join(dir, 'backtest.sqlite');
    let s = openBacktestDb(file);
    save(s, 'BBCA', [sig()]);
    expect(signalSpans(s, 'BBCA')).toHaveLength(1);
    s.pragma('user_version = 99');
    s.close();

    s = openBacktestDb(file);
    expect(s.pragma('user_version', { simple: true })).toBe(BACKTEST_SCHEMA);
    expect(signalSpans(s, 'BBCA')).toEqual([]);
    expect(getProgress(s, 'BBCA')).toBeNull();
    s.close();

    writeFileSync(file, 'not a database');
    s = openBacktestDb(file);
    expect(s.pragma('user_version', { simple: true })).toBe(BACKTEST_SCHEMA);
    expect(signalSpans(s, 'BBCA')).toEqual([]);
    save(s, 'BBCA', [sig()]);
    expect(signalSpans(s, 'BBCA')).toHaveLength(1);
    s.close();
  });
});

it('a current file keeps its signals across a reopen, and a stale file loses its -wal and -shm companions', () => {
  inTempDir(dir => {
    const file = join(dir, 'backtest.sqlite');
    let s = openBacktestDb(file);
    save(s, 'BBCA', [sig()]);
    s.close();
    s = openBacktestDb(file);
    expect(signalSpans(s, 'BBCA')).toHaveLength(1);
    expect(getProgress(s, 'BBCA')?.throughDate).toBe(20240131);
    s.close();

    // A stale file with a live WAL: hold a connection open so -wal and -shm exist while the version is changed.
    const raw = new Database(file);
    raw.pragma('user_version = 99');
    expect(existsSync(`${file}-wal`)).toBe(true);
    expect(existsSync(`${file}-shm`)).toBe(true);
    raw.close();
    writeFileSync(`${file}-wal`, 'leftover');
    writeFileSync(`${file}-shm`, 'leftover');
    s = openBacktestDb(file);
    expect(signalSpans(s, 'BBCA')).toEqual([]);
    s.close();
  });
});

it('saveStock inserts, updates, drops and records progress in one transaction', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [
    sig({ signalDate: 20240101 }),
    sig({ name: 'head_shoulders', bias: 'bearish', signalDate: 20240105, outcome: pendingOutcome() }),
  ], { lastFullFetch: '2024-01-31' });
  const open = openSignals(s, 'BBCA');
  expect(open).toHaveLength(1);
  expect(open[0]).toMatchObject({
    name: 'head_shoulders', bias: 'bearish', status: 'breakout', kind: 'classic', signalDate: 20240105, startDate: 20231201, endDate: 20231220,
    score: 0.5, avgValue20: 2e9, targetRatio: 1.1, invalidationRatio: 0.95,
  });
  expect(typeof open[0].id).toBe('number');
  expect(getProgress(s, 'BBCA')).toEqual({ code: 'BBCA', version: 'v1', throughDate: 20240131, lastFullFetch: '2024-01-31' });

  save(s, 'BBCA', [], { measured: [{ id: open[0].id, outcome: finalOutcome({ ret20: -0.03, race: 'invalidated', raceBars: 4 }) }], throughDate: 20240229 });
  expect(openSignals(s, 'BBCA')).toEqual([]);
  expect(getProgress(s, 'BBCA')).toEqual({ code: 'BBCA', version: 'v1', throughDate: 20240229, lastFullFetch: null });
  const stored = s.prepare('SELECT entry_date AS e, ret20, race, race_bars AS rb, race_full AS full, final FROM signals WHERE name = ?').get('head_shoulders');
  expect(stored).toEqual({ e: 20240102, ret20: -0.03, race: 'invalidated', rb: 4, full: 1, final: 1 });
  expect(s.prepare('SELECT race_full FROM signals WHERE name = ?').pluck().get('double_bottom')).toBe(1);

  // A drop removes exactly that signal.
  const first = s.prepare('SELECT rowid AS id FROM signals WHERE name = ?').get('double_bottom') as { id: number };
  save(s, 'BBCA', [], { dropped: [first.id], throughDate: 20240301 });
  expect(s.prepare('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 1 });

  // A failing insert rolls back everything, including the progress row and earlier inserts in the same call.
  expect(() => save(s, 'BBCA', [sig({ name: 'flag' }), sig({ name: null as never })], { throughDate: 20240401, dropped: [open[0].id] })).toThrow();
  expect(s.prepare('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 1 });
  expect(s.prepare('SELECT name FROM signals').get()).toEqual({ name: 'head_shoulders' });
  expect(getProgress(s, 'BBCA')?.throughDate).toBe(20240301);
  s.close();
});

it('reset deletes the stock\'s signals and no other stock\'s', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [sig({ signalDate: 20240101 }), sig({ signalDate: 20240102 }), sig({ signalDate: 20240103 })]);
  save(s, 'TLKM', [sig({ signalDate: 20240104 }), sig({ signalDate: 20240105 })]);
  save(s, 'BBCA', [sig({ name: 'flag', signalDate: 20240110 })], { reset: true });
  const count = (code: string) => (s.prepare('SELECT COUNT(*) AS n FROM signals WHERE code = ?').get(code) as { n: number }).n;
  expect(count('BBCA')).toBe(1);
  expect(signalSpans(s, 'BBCA').map(x => x.name)).toEqual(['flag']);
  expect(count('TLKM')).toBe(2);
  s.close();
});

it('signalSpans lists classic and divergence spans only', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [
    sig({ name: 'double_bottom', startDate: 20231201, endDate: 20231220 }),
    sig({ kind: 'candle', name: 'hammer', startDate: 20231228, endDate: 20231228 }),
    sig({ kind: 'divergence', name: 'rsi_bull', status: 'confirmed', startDate: 20231210, endDate: 20231225 }),
  ]);
  expect(signalSpans(s, 'BBCA')).toEqual([
    { name: 'double_bottom', status: 'breakout', startDate: 20231201, endDate: 20231220 },
    { name: 'rsi_bull', status: 'confirmed', startDate: 20231210, endDate: 20231225 },
  ]);
  expect(signalSpans(s, 'TLKM')).toEqual([]);
  s.close();
});

it('selectStatInputs applies kind, horizon, period, bias, traded value, score and codes', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [
    sig({ name: 'base' }),
    sig({ name: 'candle', kind: 'candle' }),
    sig({ name: 'old', signalDate: 20200101 }),
    sig({ name: 'bear', bias: 'bearish' }),
    sig({ name: 'thin', avgValue20: 1e8 }),
    sig({ name: 'weak', score: 0.1 }),
    sig({ name: 'unmeasured', outcome: { ...finalOutcome(), ret20: null, xs20: null, race: null, raceBars: null, final: false } }),
  ]);
  save(s, 'TLKM', [sig({ name: 'other_stock' })]);
  const names = (q: StatQuery) => selectStatInputs(s, q).map(r => r.name).sort();
  const all = ['base', 'bear', 'old', 'other_stock', 'thin', 'unmeasured', 'weak'];

  expect(names(query())).toEqual(all);
  expect(names(query({ kind: 'candle' }))).toEqual(['candle']);
  expect(names(query({ from: 20230101 }))).toEqual(all.filter(n => n !== 'old'));
  expect(names(query({ bias: 'bearish' }))).toEqual(['bear']);
  expect(names(query({ bias: 'bullish' }))).toEqual(all.filter(n => n !== 'bear'));
  expect(names(query({ minAvgValue: 1e9 }))).toEqual(all.filter(n => n !== 'thin'));
  expect(names(query({ minScore: 0.3 }))).toEqual(all.filter(n => n !== 'weak'));
  expect(names(query({ codes: ['TLKM'] }))).toEqual(['other_stock']);
  expect(names(query({ codes: [] }))).toEqual([]);

  // The horizon picks the columns; a signal not measured yet is returned with a null ret.
  const base20 = selectStatInputs(s, query()).find(r => r.name === 'base');
  expect(base20).toEqual({ name: 'base', status: 'breakout', bias: 'bullish', ret: 0.04, xs: 0.02, race: 'target' });
  expect(selectStatInputs(s, query({ horizon: 5 })).find(r => r.name === 'base')).toMatchObject({ ret: 0.01, xs: 0.005 });
  expect(selectStatInputs(s, query({ horizon: 10 })).find(r => r.name === 'base')).toMatchObject({ ret: 0.02, xs: 0.01 });
  expect(selectStatInputs(s, query()).find(r => r.name === 'unmeasured')).toMatchObject({ ret: null, xs: null, race: null });
  s.close();
});

it('a race decided before its 60-bar window is whole reaches the stats as no race and the occurrence list as its stored race', () => {
  const s = openBacktestDb(':memory:');
  const early = finalOutcome({ race: 'target', raceBars: 3, raceFull: false, final: false });
  save(s, 'BBCA', [sig({ signalDate: 20240201, outcome: early }), sig({ signalDate: 20240101 })]);
  expect(s.prepare('SELECT race_full FROM signals ORDER BY signal_date').pluck().all()).toEqual([1, 0]);
  expect(selectStatInputs(s, query()).map(r => r.race).sort()).toEqual([null, 'target']);
  expect(selectOccurrences(s, query(), { name: 'double_bottom', status: 'breakout', bias: 'bullish' }, 10).rows.map(r => [r.signalDate, r.outcome])).toEqual([
    [20240201, 'target'], [20240101, 'target'],
  ]);
  // Once the window is whole, the update marks it and the stats count the race.
  const [open] = openSignals(s, 'BBCA');
  save(s, 'BBCA', [], { measured: [{ id: open.id, outcome: finalOutcome({ raceBars: 3 }) }] });
  expect(selectStatInputs(s, query()).map(r => r.race)).toEqual(['target', 'target']);
  s.close();
});

it('other version: a stock whose progress row has another version is not counted', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [sig({ signalDate: 20240110 })]);
  save(s, 'TLKM', [sig({ signalDate: 20240220 })], { version: 'v0', throughDate: 20240229 });
  expect(selectStatInputs(s, query())).toHaveLength(1);
  expect(selectOccurrences(s, query(), { name: 'double_bottom', status: 'breakout', bias: 'bullish' }, 10)).toMatchObject({
    total: 1, rows: [{ code: 'BBCA', signalDate: 20240110 }],
  });
  expect(storeCoverage(s, 'v1')).toEqual({ built: 1, through: 20240131 });
  expect(storeCoverage(s, 'v0')).toEqual({ built: 1, through: 20240229 });
  expect(storeCoverage(s, 'v2')).toEqual({ built: 0, through: null });
  s.close();
});

it('storeCoverage reads the progress rows only: through is the newest replayed day, signals or not', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', []);
  save(s, 'TLKM', [sig({ signalDate: 20240105 })], { throughDate: 20240301 });
  expect(storeCoverage(s, 'v1')).toEqual({ built: 2, through: 20240301 });
  // The signals are not read: a progress row alone is coverage.
  s.prepare('DELETE FROM signals').run();
  expect(storeCoverage(s, 'v1')).toEqual({ built: 2, through: 20240301 });
  s.close();
});

it('selectOccurrences: newest first, capped, with the total and each outcome label', () => {
  const s = openBacktestDb(':memory:');
  const group = { name: 'double_bottom', status: 'breakout', bias: 'bullish' } as const;
  save(s, 'BBCA', [
    sig({ signalDate: 20240301, outcome: pendingOutcome() }),                                                  // pending
    sig({ signalDate: 20240201, outcome: finalOutcome({ race: 'target' }) }),                                  // target
    sig({ signalDate: 20240101, outcome: finalOutcome({ ret20: null, xs20: null, race: null, raceBars: null, final: false }) }), // open
    sig({ signalDate: 20231201, targetRatio: null, invalidationRatio: null, outcome: finalOutcome({ race: null, raceBars: null }) }), // none
    sig({ name: 'flag', signalDate: 20240401 }),                                                               // another group
  ]);
  save(s, 'TLKM', [sig({ signalDate: 20240301 })]);

  const two = selectOccurrences(s, query(), group, 2);
  expect(two.total).toBe(5);
  expect(two.rows.map(r => [r.code, r.signalDate])).toEqual([['BBCA', 20240301], ['TLKM', 20240301]]);
  expect(two.rows[0]).toEqual({ code: 'BBCA', signalDate: 20240301, startDate: 20231201, endDate: 20231220, score: 0.5, ret: null, excess: null, outcome: 'pending' });
  expect(two.rows[1]).toMatchObject({ ret: 0.04, excess: 0.02, outcome: 'target' });

  const rest = selectOccurrences(s, query(), group, 10);
  expect(rest.total).toBe(5);
  expect(rest.rows.map(r => [r.signalDate, r.outcome])).toEqual([
    [20240301, 'pending'], [20240301, 'target'], [20240201, 'target'], [20240101, 'open'], [20231201, 'none'],
  ]);

  // The query narrows the list and the total; the horizon picks the return.
  expect(selectOccurrences(s, query({ from: 20240201, codes: ['BBCA'] }), group, 10).total).toBe(2);
  expect(selectOccurrences(s, query({ horizon: 5 }), group, 10).rows[2]).toMatchObject({ ret: 0.01, excess: 0.005 });
  expect(selectOccurrences(s, query(), { ...group, bias: 'bearish' }, 10)).toEqual({ total: 0, rows: [] });
  s.close();
});

it('a neutral group with levels and no race is none, not open', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [sig({ name: 'doji', kind: 'candle', bias: 'neutral', outcome: finalOutcome({ race: null, raceBars: null }) })]);
  const r = selectOccurrences(s, query({ kind: 'candle' }), { name: 'doji', status: 'breakout', bias: 'neutral' }, 10);
  expect(r.rows.map(x => x.outcome)).toEqual(['none']);
  s.close();
});

const signalQuery = (over: Partial<SignalQuery> = {}): SignalQuery => ({ version: 'v1', kind: 'classic', from: 0, bias: 'all', minAvgValue: 0, minScore: 0, codes: null, ...over });

it('allProgress lists every progress row', () => {
  const s = openBacktestDb(':memory:');
  expect(allProgress(s)).toEqual([]);
  save(s, 'AAAA', [sig()]);
  save(s, 'BBBB', [], { lastFullFetch: '2024-01-31' });
  expect(allProgress(s).map(p => p.code).sort()).toEqual(['AAAA', 'BBBB']);
  expect(allProgress(s).find(p => p.code === 'BBBB')).toEqual(getProgress(s, 'BBBB'));
  s.close();
});

it('storeChanges counts the writes made on the connection', () => {
  const s = openBacktestDb(':memory:');
  expect(storeChanges(s)).toBe(0);
  save(s, 'AAAA', [sig()]);
  expect(storeChanges(s)).toBe(2);   // one signal and its progress row
  save(s, 'BBBB', []);
  expect(storeChanges(s)).toBe(3);
  s.close();
});

it('builtCodes lists the stocks built under the version, ascending', () => {
  const s = openBacktestDb(':memory:');
  expect(builtCodes(s, 'v1')).toEqual([]);
  save(s, 'TLKM', [sig()]);
  save(s, 'BBCA', []);                              // built, without a signal
  save(s, 'ASII', [sig()], { version: 'v0' });
  expect(builtCodes(s, 'v1')).toEqual(['BBCA', 'TLKM']);
  expect(builtCodes(s, 'v0')).toEqual(['ASII']);
  s.close();
});

it('selectStockSignals gives the signals of one stock under the query, oldest first, with their levels', () => {
  const s = openBacktestDb(':memory:');
  save(s, 'BBCA', [
    sig({ signalDate: 20240301, score: 0.9, avgValue20: 5e9, targetRatio: null, invalidationRatio: null }),
    sig({ signalDate: 20240101 }),
    sig({ signalDate: 20240201, name: 'head_shoulders', bias: 'bearish', status: 'confirmed', startDate: 20240110, endDate: 20240130 }),
    sig({ signalDate: 20240215, kind: 'candle', name: 'hammer' }),
  ]);
  save(s, 'TLKM', [sig({ signalDate: 20240105 })]);
  save(s, 'ASII', [sig()], { version: 'v0' });
  const dates = (q: Partial<SignalQuery>, code = 'BBCA', g?: Parameters<typeof selectStockSignals>[3]) => selectStockSignals(s, signalQuery(q), code, g).map(x => x.signalDate);

  expect(selectStockSignals(s, signalQuery(), 'BBCA')).toEqual([
    { name: 'double_bottom', status: 'breakout', bias: 'bullish', signalDate: 20240101, startDate: 20231201, endDate: 20231220, score: 0.5, targetRatio: 1.1, invalidationRatio: 0.95 },
    { name: 'head_shoulders', status: 'confirmed', bias: 'bearish', signalDate: 20240201, startDate: 20240110, endDate: 20240130, score: 0.5, targetRatio: 1.1, invalidationRatio: 0.95 },
    { name: 'double_bottom', status: 'breakout', bias: 'bullish', signalDate: 20240301, startDate: 20231201, endDate: 20231220, score: 0.9, targetRatio: null, invalidationRatio: null },
  ]);
  expect(dates({ kind: 'candle' })).toEqual([20240215]);
  expect(dates({ from: 20240201 })).toEqual([20240201, 20240301]);
  expect(dates({ bias: 'bearish' })).toEqual([20240201]);
  expect(dates({ minAvgValue: 3e9 })).toEqual([20240301]);
  expect(dates({ minScore: 0.6 })).toEqual([20240301]);
  expect(dates({ codes: ['TLKM'] })).toEqual([]);                     // the query's codes still apply
  expect(dates({ codes: ['BBCA', 'TLKM'] })).toHaveLength(3);
  expect(dates({}, 'BBCA', { name: 'double_bottom', status: 'breakout', bias: 'bullish' })).toEqual([20240101, 20240301]);
  expect(dates({}, 'BBCA', { name: 'double_bottom', status: 'confirmed', bias: 'bullish' })).toEqual([]);
  expect(dates({}, 'TLKM')).toEqual([20240105]);
  expect(dates({}, 'ASII')).toEqual([]);                              // built under another version
  expect(dates({}, 'NOPE')).toEqual([]);
  s.close();
});
