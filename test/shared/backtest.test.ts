import { expect, it } from 'vitest';
import { DEFAULT_BACKTEST_FILTER, parseBacktestFilter, parseBacktestGroup, recordKey } from '../../src/shared/backtest';

it('parseBacktestFilter keeps a valid filter and only its keys', () => {
  expect(parseBacktestFilter({ ...DEFAULT_BACKTEST_FILTER, extra: 1 })).toEqual(DEFAULT_BACKTEST_FILTER);
  expect(parseBacktestFilter({ ...DEFAULT_BACKTEST_FILTER, kind: 'candle', horizon: 5, period: '3y', bias: 'bearish', minAvgValue: 5e9, minScore: 0.5, sector: 'Energy' }))
    .toEqual({ kind: 'candle', horizon: 5, period: '3y', bias: 'bearish', minAvgValue: 5e9, minScore: 0.5, sector: 'Energy' });
});
it.each([
  null, 'x', {}, { ...DEFAULT_BACKTEST_FILTER, kind: 'level' }, { ...DEFAULT_BACKTEST_FILTER, horizon: 7 },
  { ...DEFAULT_BACKTEST_FILTER, period: '2y' }, { ...DEFAULT_BACKTEST_FILTER, bias: 'neutral' },
  { ...DEFAULT_BACKTEST_FILTER, minAvgValue: -1 }, { ...DEFAULT_BACKTEST_FILTER, minAvgValue: NaN },
  { ...DEFAULT_BACKTEST_FILTER, minScore: 1.5 }, { ...DEFAULT_BACKTEST_FILTER, sector: 5 }, { ...DEFAULT_BACKTEST_FILTER, sector: 'x'.repeat(201) },
])('parseBacktestFilter refuses %j', v => { expect(parseBacktestFilter(v)).toBeNull(); });
it('parseBacktestGroup needs a known pattern name, a signal status and a bias', () => {
  expect(parseBacktestGroup({ name: 'bull_flag', status: 'breakout', bias: 'bullish', x: 1 })).toEqual({ name: 'bull_flag', status: 'breakout', bias: 'bullish' });
  for (const v of [{ name: 'nope', status: 'breakout', bias: 'bullish' }, { name: 'support', status: 'breakout', bias: 'bullish' },
    { name: 'bull_flag', status: 'forming', bias: 'bullish' }, { name: 'bull_flag', status: 'breakout', bias: 'up' }, null]) expect(parseBacktestGroup(v)).toBeNull();
});
it('recordKey joins name, status and bias', () => { expect(recordKey('bull_flag', 'breakout', 'bullish')).toBe('bull_flag|breakout|bullish'); });
