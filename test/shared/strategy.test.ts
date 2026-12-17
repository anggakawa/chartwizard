import { expect, it } from 'vitest';
import { DEFAULT_BACKTEST_FILTER } from '../../src/shared/backtest';
import { DEFAULT_EXIT_RULES, DEFAULT_STRATEGY_REQUEST, EXIT_REASONS, IDX_DEFAULT_EXIT_RULES, parseExitRules, parseStrategyRequest } from '../../src/shared/strategy';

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
it('the legacy parser returns the exact legacy shape with no extra keys', () => {
  const legacy = { stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0 };
  const parsed = parseExitRules(legacy)!;
  expect(parsed).toEqual(legacy);
  expect(Object.keys(parsed).sort()).toEqual(['costPct', 'maxHold', 'stop', 'target', 'trailPct']);
  expect('buyCostPct' in parsed).toBe(false);
  expect('sellCostPct' in parsed).toBe(false);
  expect('longOnly' in parsed).toBe(false);
  expect('respectLimits' in parsed).toBe(false);
});
it('the IDX default exit rules are the realistic UI defaults', () => {
  expect(IDX_DEFAULT_EXIT_RULES).toEqual({
    stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0.004,
    buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true,
  });
  expect(parseExitRules(IDX_DEFAULT_EXIT_RULES)).toEqual(IDX_DEFAULT_EXIT_RULES);
});
it('accepts and preserves the optional IDX realism fields', () => {
  const rules = {
    ...DEFAULT_EXIT_RULES, buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: false,
  };
  expect(ok(rules)).toEqual(rules);
  expect(ok({ ...DEFAULT_EXIT_RULES, buyCostPct: 0.05, sellCostPct: 0 })).toEqual({
    ...DEFAULT_EXIT_RULES, buyCostPct: 0.05, sellCostPct: 0,
  });
  expect(ok({ ...DEFAULT_EXIT_RULES, buyCostPct: 0 })).toEqual({ ...DEFAULT_EXIT_RULES, buyCostPct: 0 });
  expect(ok({ ...DEFAULT_EXIT_RULES, sellCostPct: 0.0025, longOnly: false, respectLimits: true })).toEqual({
    ...DEFAULT_EXIT_RULES, sellCostPct: 0.0025, longOnly: false, respectLimits: true,
  });
  const request = { filter: DEFAULT_BACKTEST_FILTER, exit: IDX_DEFAULT_EXIT_RULES };
  expect(parseStrategyRequest(request)).toEqual({ filter: DEFAULT_STRATEGY_REQUEST.filter, exit: IDX_DEFAULT_EXIT_RULES });
});
it.each([
  { buyCostPct: -0.001 }, { buyCostPct: 0.051 }, { buyCostPct: '0.001' }, { buyCostPct: null }, { buyCostPct: NaN },
  { sellCostPct: -0.001 }, { sellCostPct: 0.051 }, { sellCostPct: '0.002' }, { sellCostPct: null }, { sellCostPct: Infinity },
  { longOnly: 'yes' }, { longOnly: 1 }, { longOnly: null },
  { respectLimits: 'true' }, { respectLimits: 0 }, { respectLimits: null },
])('refuses invalid realism option %j', over => { expect(ok({ ...DEFAULT_EXIT_RULES, ...over })).toBeNull(); });
