import { expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/engine/config';
import { CANDLE_RULES, type CandleRuleId } from '../../../src/engine/candles/rules';
import { candleAvg } from '../../../src/engine/candles/settings';
import { appendBars, flatBars, trendBars } from '../../helpers/synth';

const rule = (id: CandleRuleId) => CANDLE_RULES.find(r => r.id === id)!;
type Ohlc = [number, number, number, number];
// Each row: [rule, context, crafted candles (o, h, l, c), expected signal on the last candle].
// The TA-Lib rows were verified against TA-Lib 0.4.0. The tweezer rows follow the cm45t3r rules.
const CASES: [CandleRuleId, 'down' | 'up', Ohlc[], 100 | -100][] = [
  ['doji', 'down', [[100, 101, 99, 100.1]], 100],
  ['dragonfly_doji', 'down', [[100, 100.1, 98, 100.05]], 100],
  ['gravestone_doji', 'up', [[100, 102, 99.95, 100.05]], 100],
  ['hammer', 'down', [[99.6, 100.1, 98.5, 100]], 100],
  ['hanging_man', 'up', [[100.2, 100.7, 99, 100.6]], -100],
  ['inverted_hammer', 'down', [[99.5, 100.6, 99.4, 99.8]], 100],
  ['shooting_star', 'up', [[100.2, 101.3, 100.1, 100.5]], -100],
  ['engulfing', 'down', [[99.8, 101.4, 99.7, 101.3]], 100],
  ['engulfing', 'up', [[100.2, 100.3, 98.6, 98.7]], -100],
  ['harami', 'down', [[100, 100.2, 96.8, 97], [97.8, 98.5, 97.7, 98.4]], 100],
  ['harami', 'up', [[100, 103.2, 99.8, 103], [102.4, 102.5, 101.7, 101.8]], -100],
  ['piercing', 'down', [[100, 100.2, 96.8, 97], [96.5, 99.1, 96.4, 99]], 100],
  ['dark_cloud_cover', 'up', [[100, 103.2, 99.8, 103], [103.5, 103.6, 100.9, 101]], -100],
  ['morning_star', 'down', [[100, 100.2, 96.8, 97], [96.6, 96.7, 96.2, 96.4], [96.8, 99.1, 96.7, 99]], 100],
  ['evening_star', 'up', [[100, 103.2, 99.8, 103], [103.4, 103.7, 103.3, 103.6], [103.2, 103.3, 100.9, 101]], -100],
  ['three_white_soldiers', 'down', [[100, 101.6, 99.8, 101.5], [101, 102.9, 100.9, 102.8], [102.3, 104.3, 102.2, 104.2]], 100],
  ['three_black_crows', 'up', [[100.3, 100.4, 98.7, 98.8], [99.5, 99.6, 97.5, 97.6], [98.2, 98.3, 96.2, 96.3]], -100],
  ['marubozu', 'down', [[100, 102.1, 99.9, 102]], 100],
  ['marubozu', 'up', [[100, 100.1, 97.9, 98]], -100],
  ['tweezer_bottom', 'down', [[101, 101.1, 99.4, 99.6], [99.7, 101.2, 99.4, 101]], 100],
  ['tweezer_top', 'up', [[99, 100.6, 98.9, 100.4], [100.3, 100.6, 98.8, 99]], -100],
];
for (const [id, ctx, pat, expected] of CASES) {
  it(`${id} fires on its crafted ${ctx}-trend candle(s) and nowhere earlier`, () => {
    const bars = appendBars(trendBars(ctx), pat), i = bars.length - 1;
    expect(rule(id).signal(bars, i, DEFAULTS)).toBe(expected);
    for (let j = 0; j < i; j++) expect(rule(id).signal(bars, j, DEFAULTS)).toBe(0);
  });
}
it('near misses do not fire', () => {
  expect(rule('doji').signal(appendBars(trendBars('down'), [[100, 101, 99, 100.3]]), 26, DEFAULTS)).toBe(0);       // body 0.3 > 0.2
  expect(rule('engulfing').signal(appendBars(trendBars('down'), [[100, 101.4, 99.7, 101.3]]), 26, DEFAULTS)).toBe(0); // open = prior close
  expect(rule('tweezer_bottom').signal(appendBars(trendBars('down'), [[101, 101.1, 99.4, 99.6], [99.7, 101.2, 99.45, 101]]), 27, DEFAULTS)).toBe(0);
});
it('lookbacks equal TA-Lib 0.4.0 with default settings', () => {
  expect(Object.fromEntries(CANDLE_RULES.map(r => [r.id, r.lookback(DEFAULTS)]))).toEqual({
    doji: 10, dragonfly_doji: 10, gravestone_doji: 10, hammer: 11, inverted_hammer: 11, hanging_man: 11, shooting_star: 11,
    engulfing: 2, harami: 11, piercing: 11, dark_cloud_cover: 11, morning_star: 12, evening_star: 12,
    three_white_soldiers: 12, three_black_crows: 13, marubozu: 10, tweezer_top: 1, tweezer_bottom: 1 });
  const hammer: Ohlc = [99.6, 100.1, 98.5, 100];
  expect(rule('hammer').signal(appendBars(trendBars('down').slice(-10), [hammer]), 10, DEFAULTS)).toBe(0);
  expect(rule('hammer').signal(appendBars(trendBars('down').slice(-11), [hammer]), 11, DEFAULTS)).toBe(100);
});
it('candleAvg averages the prior N bars', () => {
  const b = trendBars('down'), s = DEFAULTS.candleSettings;
  expect(candleAvg(b, s.BodyDoji, 20)).toBeCloseTo(0.2, 12);
  expect(candleAvg(b, s.ShadowShort, 20)).toBeCloseTo(0.5, 12);
  expect(candleAvg(b, s.ShadowLong, 20)).toBe(1);
  expect(Number.isNaN(candleAvg(b, s.BodyLong, 5))).toBe(true);
});
it('flat bars are never marubozu but are four-price doji', () => {
  const flat = flatBars(50, 30);
  for (let i = 10; i < 30; i++) {
    expect(rule('marubozu').signal(flat, i, DEFAULTS)).toBe(0);
    expect(rule('doji').signal(flat, i, DEFAULTS)).toBe(100);
  }
});
