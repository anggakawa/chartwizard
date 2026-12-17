import { expect, it } from 'vitest';
import {
  applyExitPreset, applyFeePreset, DEFAULT_EXIT_DRAFT, DEFAULT_STRATEGY_SORT, EXIT_HINT, EXIT_PRESET_OPTIONS, fmtBars, fmtFactor, leftOutLine,
  PARITY_PRESET_LABEL, parseExitDraft, setFeeSide, sortStrategy, STRATEGY_COLUMNS, STRATEGY_FOOTER, strategyEmpty, strategyFooter,
  toggleExitGuard, TRADE_OUTCOME_LABEL, type ExitDraft,
} from '../../../src/renderer/backtest/strategy-view';
import {
  DEFAULT_EXIT_RULES, EXIT_REASONS, IDX_DEFAULT_EXIT_RULES, parseExitRules, type StrategyResult, type StrategyStat,
} from '../../../src/shared/strategy';

const row = (over: Partial<StrategyStat> = {}): StrategyStat => ({
  name: 'bull_flag', status: 'breakout', bias: 'bullish', trades: 40, winRate: 0.5, avgWin: 0.06, avgLoss: -0.04, profitFactor: 1.5,
  mean: 0.01, median: 0.005, excess: 0.002, avgBars: 8.25, exits: { stop: 0.4, target: 0.3, trail: 0.1, time: 0.2 }, ...over,
});
const emptyResult: StrategyResult = {
  coverage: { built: 1, total: 1, through: 20201027 }, total: null, rows: [], leftOut: { open: 0, pending: 0, skipped: 0, noLevel: 0, dropped: 0 }, sectors: [],
};

it('the default draft opens with IDX-realistic fees, long-only and limit guards', () => {
  expect(DEFAULT_EXIT_DRAFT).toMatchObject({
    preset: 'idx-default', buyCost: '0.15', sellCost: '0.25', longOnly: true, respectLimits: true,
  });
  expect(parseExitDraft(DEFAULT_EXIT_DRAFT)).toEqual({ rules: IDX_DEFAULT_EXIT_RULES, invalid: [] });
  expect(parseExitDraft(DEFAULT_EXIT_DRAFT).rules).toEqual(parseExitRules(IDX_DEFAULT_EXIT_RULES));
});
it('reads percent boxes as fractions and maps buy/sell fees to ExitRules', () => {
  expect(parseExitDraft({
    ...DEFAULT_EXIT_DRAFT, stop: 'percent', stopPct: '5', target: 'percent', targetPct: '12.5', trail: '8', hold: '40',
    buyCost: '0.1', sellCost: '0.2',
  }).rules).toEqual({
    stop: { type: 'percent', pct: 0.05 }, target: { type: 'percent', pct: 0.125 }, trailPct: 0.08, maxHold: 40,
    costPct: 0.003, buyCostPct: 0.001, sellCostPct: 0.002, longOnly: true, respectLimits: true,
  });
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, stop: 'invalidation', target: 'pattern' }).rules).toMatchObject({
    stop: { type: 'invalidation' }, target: { type: 'pattern' },
  });
});
it('parses legacy drafts without buy/sell boxes as the legacy rules shape', () => {
  const legacy = { stop: 'none', stopPct: '5', target: 'none', targetPct: '10', trail: '', hold: '20', cost: '0.4' } as ExitDraft;
  expect(parseExitDraft(legacy)).toEqual({
    rules: { stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0.004 }, invalid: [],
  });
});
it('preset switching fills buy/sell fees, and the parity preset turns fees and IDX guards off', () => {
  const ipot = applyFeePreset(DEFAULT_EXIT_DRAFT, 'ipot');
  expect(ipot).toMatchObject({ preset: 'ipot', buyCost: '0.19', sellCost: '0.29', longOnly: true, respectLimits: true });
  const parity = applyFeePreset(DEFAULT_EXIT_DRAFT, 'zero');
  expect(parity).toMatchObject({ preset: 'zero', buyCost: '0', sellCost: '0', longOnly: false, respectLimits: false });
  expect(parseExitDraft(parity).rules).toEqual({
    stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0,
    buyCostPct: 0, sellCostPct: 0, longOnly: false, respectLimits: false,
  });
  expect(applyExitPreset(DEFAULT_EXIT_DRAFT, 'zero')).toEqual(parity);
  // Switching back from Parity to an IDX broker preset restores IDX guards.
  expect(applyFeePreset(parity, 'idx-default')).toMatchObject({ preset: 'idx-default', buyCost: '0.15', sellCost: '0.25', longOnly: true, respectLimits: true });
  // Toggling a guard while on Parity switches preset to custom so the dropdown stays accurate.
  expect(toggleExitGuard(parity, 'longOnly')).toMatchObject({ preset: 'custom', longOnly: true, respectLimits: false });
  expect(EXIT_PRESET_OPTIONS[0]).toMatchObject({ id: 'idx-default' });
  expect(EXIT_PRESET_OPTIONS).toContainEqual({ id: 'zero', label: PARITY_PRESET_LABEL });
  expect(EXIT_PRESET_OPTIONS.at(-1)).toEqual({ id: 'custom', label: 'Custom' });
});
it('typing buy or sell switches the preset to custom and keeps the other side', () => {
  const custom = setFeeSide(DEFAULT_EXIT_DRAFT, 'buyCost', '0.3');
  expect(custom).toMatchObject({ preset: 'custom', buyCost: '0.3', sellCost: '0.25' });
  expect(setFeeSide(custom, 'sellCost', '0.4')).toMatchObject({ preset: 'custom', buyCost: '0.3', sellCost: '0.4' });
  expect(parseExitDraft(custom).rules).toMatchObject({ buyCostPct: 0.003, sellCostPct: 0.0025, costPct: 0.0055 });
});
it('a box not in use is not read', () => {
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, stopPct: 'abc', targetPct: '' }).rules).toEqual(IDX_DEFAULT_EXIT_RULES);
});
it.each([
  [{ stop: 'percent', stopPct: '' }, ['stopPct']], [{ stop: 'percent', stopPct: '0' }, ['stopPct']], [{ stop: 'percent', stopPct: '60' }, ['stopPct']],
  [{ stop: 'percent', stopPct: 'abc' }, ['stopPct']], [{ target: 'percent', targetPct: '0.05' }, ['targetPct']],
  [{ trail: '51' }, ['trail']], [{ hold: '' }, ['hold']], [{ hold: '0' }, ['hold']], [{ hold: '2.5' }, ['hold']], [{ hold: '251' }, ['hold']],
  [{ buyCost: '6' }, ['buyCost']], [{ sellCost: '-1' }, ['sellCost']], [{ buyCost: 'abc', sellCost: 'x' }, ['buyCost', 'sellCost']],
  [{ trail: 'x', hold: 'y' }, ['trail', 'hold']],
] as const)('%j is invalid at %j', (over, invalid) => {
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, ...over })).toEqual({ rules: null, invalid });
});
it('a half-typed number that parses is accepted', () => { expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, trail: '5.' }).rules?.trailPct).toBe(0.05); });
it('the bounds of every box are accepted, and what it gives passes the request validator', () => {
  for (const d of [
    { ...DEFAULT_EXIT_DRAFT, stop: 'percent', stopPct: '0.1', target: 'percent', targetPct: '50', trail: '0.1', hold: '1', buyCost: '0', sellCost: '0' },
    { ...DEFAULT_EXIT_DRAFT, stop: 'percent', stopPct: '50', target: 'percent', targetPct: '0.1', trail: '50', hold: '250', buyCost: '5', sellCost: '5' },
    { ...DEFAULT_EXIT_DRAFT, buyCost: '', sellCost: '', trail: ' ', hold: ' 20 ' },
  ] as const) {
    const { rules, invalid } = parseExitDraft(d);
    expect(invalid).toEqual([]);
    expect(parseExitRules(rules)).toEqual(rules);
  }
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, buyCost: '', sellCost: '' }).rules).toMatchObject({ buyCostPct: 0, sellCostPct: 0, costPct: 0 });
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, trail: '' }).rules?.trailPct).toBeNull();
});
it('text that only looks like a number to JavaScript is refused', () => {
  for (const hold of ['0x10', '1e2', 'Infinity', '20abc']) expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, hold }).invalid).toEqual(['hold']);
  expect(parseExitDraft({ ...DEFAULT_EXIT_DRAFT, trail: 'NaN' }).invalid).toEqual(['trail']);
});
it('every box has its hint', () => {
  expect(EXIT_HINT).toEqual({
    stopPct: 'Enter a percent from 0.1 to 50', targetPct: 'Enter a percent from 0.1 to 50', trail: 'Enter a percent from 0.1 to 50',
    hold: 'Enter a whole number from 1 to 250', buyCost: 'Enter a percent from 0 to 5', sellCost: 'Enter a percent from 0 to 5',
    cost: 'Enter a percent from 0 to 5',
  });
});
it('leftOutLine names what is left out in a fixed order, and is null when nothing is', () => {
  expect(leftOutLine({ skipped: 1204, noLevel: 310, open: 96, pending: 12, dropped: 3 }))
    .toBe('1,204 skipped (opened past a level) · 310 without the level · 96 still open · 12 awaiting entry · 3 dropped (bad bars)');
  expect(leftOutLine({ skipped: 0, noLevel: 0, open: 96, pending: 0, dropped: 0 })).toBe('96 still open');
  expect(leftOutLine({ skipped: 0, noLevel: 0, open: 0, pending: 0, dropped: 0 })).toBeNull();
  expect(leftOutLine({ skipped: 0, noLevel: 0, open: 0, pending: 0, dropped: 0, shortSkipped: 12, locked: 4 }))
    .toBe('12 short skipped · 4 locked (ARA/ARB or 0-vol)');
  expect(leftOutLine({ skipped: 1, noLevel: 0, open: 0, pending: 0, dropped: 0, shortSkipped: 12, locked: 0 }))
    .toBe('1 skipped (opened past a level) · 12 short skipped');
});
it('strategyEmpty', () => {
  expect(strategyEmpty(null, null)).toBe('Loading…');
  expect(strategyEmpty(null, 'boom')).toBeNull();
  expect(strategyEmpty({ ...emptyResult }, null)).toBe('No trades match the filters and exit rules.');
  expect(strategyEmpty({ ...emptyResult, rows: [row()] }, null)).toBeNull();
});
it('sortStrategy sorts by an exit share and keeps nulls last both ways', () => {
  const rows = [row({ name: 'a', profitFactor: 2 }), row({ name: 'b', profitFactor: null }), row({ name: 'c', profitFactor: 0.5 })];
  expect(sortStrategy(rows, { key: 'profitFactor', dir: 'desc' }).map(r => r.profitFactor)).toEqual([2, 0.5, null]);
  expect(sortStrategy(rows, { key: 'profitFactor', dir: 'asc' }).map(r => r.profitFactor)).toEqual([0.5, 2, null]);
  const byStop = [row({ name: 'a', exits: { stop: 0.2, target: 0, trail: 0, time: 0.8 } }), row({ name: 'b', exits: { stop: 0.7, target: 0, trail: 0, time: 0.3 } })];
  expect(sortStrategy(byStop, { key: 'stop', dir: 'desc' }).map(r => r.name)).toEqual(['b', 'a']);
  expect(sortStrategy(byStop, { key: 'time', dir: 'desc' }).map(r => r.name)).toEqual(['a', 'b']);
  expect(sortStrategy(rows, { key: 'name', dir: 'desc' }).map(r => r.name)).toEqual(['c', 'b', 'a']);
  expect(sortStrategy(rows, { key: 'trades', dir: 'desc' }).map(r => r.name)).toEqual(['a', 'b', 'c']);     // ties keep their order
  expect(rows.map(r => r.name)).toEqual(['a', 'b', 'c']);                                                    // a new array
  expect(DEFAULT_STRATEGY_SORT).toEqual({ key: 'trades', dir: 'desc' });
});
it('formats', () => { expect([fmtFactor(1.5), fmtFactor(null), fmtBars(8.25), fmtBars(null)]).toEqual(['1.50', '—', '8.3', '—']); });
it('the columns are the sixteen of the spec, in order', () => {
  expect(STRATEGY_COLUMNS.map(c => c.label)).toEqual([
    'Pattern', 'Status', 'Bias', 'Trades', 'Win', 'Avg win', 'Avg loss', 'Profit factor', 'Expectancy', 'Median', 'vs IHSG', 'Bars', 'Stop', 'Target', 'Trail', 'Time',
  ]);
  expect(STRATEGY_COLUMNS.map(c => c.key)).toEqual([
    'name', 'status', 'bias', 'trades', 'winRate', 'avgWin', 'avgLoss', 'profitFactor', 'mean', 'median', 'excess', 'avgBars', ...EXIT_REASONS,
  ]);
  expect(STRATEGY_COLUMNS.filter(c => !c.numeric).map(c => c.key)).toEqual(['name', 'status', 'bias']);
  const title = (label: string) => STRATEGY_COLUMNS.find(c => c.label === label)!.title;
  expect(title('Expectancy')).toBe('Average return per trade');
  expect(title('Profit factor')).toBe('Sum of the winning returns over the sum of the losing ones');
  expect(title('Bars')).toBe('Average bars held');
  expect(['Stop', 'Target', 'Trail', 'Time'].map(title)).toEqual([
    'Share of trades that ended by the stop', 'Share of trades that ended by the target', 'Share of trades that ended by the trailing stop',
    'Share of trades that ended by the maximum hold',
  ]);
});
it('the outcome labels', () => {
  expect(TRADE_OUTCOME_LABEL).toEqual({
    stop: 'Stop', target: 'Target', trail: 'Trail', time: 'Time', open: 'Open', pending: 'Pending', skipped: 'Skipped', locked: 'Locked',
  });
});
it('the footer is dynamic and warns about zero fees and IDX shorts', () => {
  const idx = strategyFooter(IDX_DEFAULT_EXIT_RULES);
  expect(idx).toContain('0.15% buy / 0.25% sell');
  expect(idx).toContain('IDX long-only');
  expect(idx).toContain('ARA/ARB');
  expect(idx).not.toContain('Warning');
  expect(STRATEGY_FOOTER).toBe(idx);
  const legacy = strategyFooter(DEFAULT_EXIT_RULES);
  expect(legacy).toContain('Warning: 0%');
  expect(legacy).toContain('IDX shorting is enabled');
  const parity = strategyFooter({
    ...IDX_DEFAULT_EXIT_RULES, costPct: 0, buyCostPct: 0, sellCostPct: 0, longOnly: false, respectLimits: false,
  });
  expect(parity).toContain(`Warning: 0% fees (${PARITY_PRESET_LABEL})`);
  expect(parity).toContain('IDX shorting is enabled');
  expect(parity).toContain('Price-limit guards are off');
  // Custom 0/0 with guards still on should not mislabel itself as Parity.
  const customZero = strategyFooter({ ...IDX_DEFAULT_EXIT_RULES, costPct: 0, buyCostPct: 0, sellCostPct: 0 });
  expect(customZero).toContain('Warning: 0% fees —');
  expect(customZero).not.toContain(PARITY_PRESET_LABEL);
  expect(strategyFooter({ ...IDX_DEFAULT_EXIT_RULES, longOnly: false })).toContain('Warning: IDX shorting is enabled');
  expect(strategyFooter({ ...IDX_DEFAULT_EXIT_RULES, respectLimits: false })).toContain('Price-limit guards are off');
});
