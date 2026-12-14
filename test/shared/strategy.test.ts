import { expect, it } from 'vitest';
import { DEFAULT_BACKTEST_FILTER } from '../../src/shared/backtest';
import { DEFAULT_EXIT_RULES, DEFAULT_STRATEGY_REQUEST, EXIT_REASONS, parseExitRules, parseStrategyRequest } from '../../src/shared/strategy';

const ok = (exit: unknown) => parseExitRules(exit);

it('the default request parses to itself', () => {
  expect(parseStrategyRequest(DEFAULT_STRATEGY_REQUEST)).toEqual(DEFAULT_STRATEGY_REQUEST);
  expect(DEFAULT_EXIT_RULES).toEqual({ stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0 });
  expect(DEFAULT_STRATEGY_REQUEST.filter).not.toHaveProperty('horizon');
});
it('keeps only its own keys and drops a horizon', () => {
  const r = parseStrategyRequest({ filter: { ...DEFAULT_BACKTEST_FILTER, extra: 1 }, exit: { ...DEFAULT_EXIT_RULES, extra: 1 }, extra: 1 });
  expect(r).toEqual(DEFAULT_STRATEGY_REQUEST);
  const exit = parseExitRules({ ...DEFAULT_EXIT_RULES, stop: { type: 'percent', pct: 0.05, extra: 1 }, target: { type: 'pattern', pct: 0.1 } });
  expect(exit).toEqual({ ...DEFAULT_EXIT_RULES, stop: { type: 'percent', pct: 0.05 }, target: { type: 'pattern' } });
});
it('accepts every rule shape at its bounds', () => {
  for (const pct of [0.001, 0.5]) {
    expect(ok({ ...DEFAULT_EXIT_RULES, stop: { type: 'percent', pct }, target: { type: 'percent', pct }, trailPct: pct })).not.toBeNull();
  }
  expect(ok({ ...DEFAULT_EXIT_RULES, stop: { type: 'invalidation' }, target: { type: 'pattern' } })).not.toBeNull();
  expect(ok({ ...DEFAULT_EXIT_RULES, maxHold: 1 })).not.toBeNull();
  expect(ok({ ...DEFAULT_EXIT_RULES, maxHold: 250, costPct: 0.05 })).not.toBeNull();
});
it.each([
  { stop: { type: 'percent', pct: 0.0009 } }, { stop: { type: 'percent', pct: 0.51 } }, { stop: { type: 'percent' } },
  { stop: { type: 'pattern' } }, { stop: 'none' }, { target: { type: 'invalidation' } }, { target: { type: 'percent', pct: NaN } },
  { trailPct: 0 }, { trailPct: 0.6 }, { trailPct: '0.1' }, { maxHold: 0 }, { maxHold: 251 }, { maxHold: 2.5 }, { maxHold: null },
  { costPct: -0.001 }, { costPct: 0.051 }, { costPct: null },
])('refuses %j', over => { expect(ok({ ...DEFAULT_EXIT_RULES, ...over })).toBeNull(); });
it('refuses a bad filter, a missing part and a non-object', () => {
  expect(parseStrategyRequest({ filter: { ...DEFAULT_BACKTEST_FILTER, kind: 'level' }, exit: DEFAULT_EXIT_RULES })).toBeNull();
  expect(parseStrategyRequest({ filter: DEFAULT_BACKTEST_FILTER })).toBeNull();
  expect(parseStrategyRequest({ exit: DEFAULT_EXIT_RULES })).toBeNull();
  expect(parseStrategyRequest(null)).toBeNull();
  expect(parseExitRules([])).toBeNull();
});
it('the exit reasons are in the order the table shows them', () => {
  expect(EXIT_REASONS).toEqual(['stop', 'target', 'trail', 'time']);
});
