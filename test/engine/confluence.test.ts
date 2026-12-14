import { expect, it } from 'vitest';
import { doubleDetector } from '../../src/engine/classic/double';
import { applyConfluence, isReversal } from '../../src/engine/confluence';
import { buildContext } from '../../src/engine/context';
import { divergenceDetector } from '../../src/engine/divergence/divergence';
import type { PatternHit } from '../../src/shared/types';
import { synth } from '../helpers/synth';

const bars = synth([100, 130, 100, 112, 99, 115]), ctx = buildContext(bars);     // n = 102, ATR 2 from idx 14
const hit = (o: Partial<PatternHit> & Pick<PatternHit, 'kind' | 'name' | 'bias'>): PatternHit =>
  ({ status: 'confirmed', startIdx: 0, endIdx: 0, points: [], score: 0.5, ...o });
const pts = (...idx: number[]) => idx.map(i => ({ idx: i, price: 100, role: 'p' }));
const DIV = hit({ kind: 'divergence', name: 'regular_bullish_rsi', bias: 'bullish', startIdx: 60, endIdx: 91, points: pts(60, 85) });
const DB = hit({ kind: 'classic', name: 'double_bottom', bias: 'bullish', startIdx: 60, endIdx: 99, points: pts(60, 72, 85) });
const conf = (...hs: PatternHit[]) => applyConfluence(hs, bars, ctx)[0].confluence;
/** A support level at `price` touched at `touches`, drawn from the first touch to the last bar. */
const sup = (price: number, touches: number[]): PatternHit => hit({
  kind: 'level', name: 'support', bias: 'bullish', startIdx: touches[0], endIdx: 85, points: pts(...touches),
  lines: [{ from: { idx: touches[0], price }, to: { idx: 101, price }, role: 'level' }],
});

it('double bottom + divergence at the second bottom raises the score by 0.15', () => {
  const base = [...doubleDetector.detect(bars, ctx), ...divergenceDetector.detect(bars, ctx)];
  const before = base.find(h => h.name === 'double_bottom')!;
  const after = applyConfluence(base, bars, ctx).find(h => h.name === 'double_bottom')!;
  expect(after.confluence).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  expect(after.score).toBeCloseTo(before.score + 0.15, 12);
  expect(before.confluence).toBeUndefined();
});
it('opposite bias or more than 3 bars apart does not link', () => {
  expect(conf(DB, { ...DIV, bias: 'bearish' })).toBeUndefined();
  expect(conf(DB, { ...DIV, startIdx: 10, endIdx: 45, points: pts(10, 40) })).toBeUndefined();
});
it('a reversal candle on a divergence pivot confirms the divergence; a doji does not', () => {
  const hammer = hit({ kind: 'candle', name: 'hammer', bias: 'bullish', startIdx: 86, endIdx: 86, points: pts(86) });
  expect(conf(DIV, hammer)).toEqual([{ name: 'hammer', kind: 'candle' }]);
  expect(conf(DIV, { ...hammer, name: 'doji', bias: 'neutral' })).toBeUndefined();
});
it('a hidden divergence is a continuation: it neither confirms a reversal nor takes a reversal candle', () => {
  const hidden = { ...DIV, name: 'hidden_bullish_rsi' };                                // p2 at DB's second bottom, idx 85
  expect(conf(DB, hidden)).toBeUndefined();
  expect(conf(DB, DIV)).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  expect(conf(hidden, hit({ kind: 'candle', name: 'hammer', bias: 'bullish', startIdx: 86, endIdx: 86, points: pts(86) }))).toBeUndefined();
});
it('a trendline breakout in the divergence direction is confirmed, an unbroken line is not', () => {
  const tl = hit({ kind: 'level', name: 'trendline_down', bias: 'bullish', status: 'breakout', startIdx: 40, endIdx: 88, points: pts(40, 72) });
  expect(conf(tl, DIV)).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  expect(conf({ ...tl, status: 'confirmed' }, DIV)).toBeUndefined();
});
it('a reversal at an older support level within 0.5 ATR is confirmed by the level', () => {
  expect(conf(DB, sup(99, [20, 85]))).toEqual([{ name: 'support', kind: 'level' }]);   // |98.5 − 99| ≤ 1, touch 20 < 60 − 3
  expect(conf(DB, sup(102, [20, 85]))).toBeUndefined();
});
it('a level built only from the pattern\'s own pivots does not confirm it', () => expect(conf(DB, sup(99, [60, 85]))).toBeUndefined());
it('scores cap at 1', () => expect(applyConfluence([{ ...DB, score: 0.95 }, DIV], bars, ctx)[0].score).toBe(1));
it('isReversal', () => {
  expect(isReversal(DIV)).toBe(true);
  expect(isReversal({ ...DIV, name: 'hidden_bullish_rsi' })).toBe(false);
  expect(isReversal(hit({ kind: 'classic', name: 'ascending_triangle', bias: 'bullish' }))).toBe(false);
  expect(isReversal(hit({ kind: 'candle', name: 'bullish_marubozu', bias: 'bullish' }))).toBe(false);
});

// Boundaries and mirrors of the rules above.
it('isReversal covers the six classic reversals and the reversal candles, never a level', () => {
  for (const name of ['double_top', 'double_bottom', 'head_and_shoulders', 'inverse_head_and_shoulders', 'rising_wedge', 'falling_wedge'])
    expect(isReversal(hit({ kind: 'classic', name, bias: 'bullish' })), name).toBe(true);
  expect(isReversal(hit({ kind: 'candle', name: 'hammer', bias: 'bullish' }))).toBe(true);
  expect(isReversal(sup(99, [20, 85]))).toBe(false);
});
it('anchors exactly 3 bars apart link, 4 apart do not', () => {
  const at = (i: number) => ({ ...DIV, startIdx: i, endIdx: i, points: pts(i) });      // DB anchors 60, 72, 85, 99
  expect(conf(DB, at(63))).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  expect(conf(DB, at(64))).toBeUndefined();
});
it('a bullish candle that is not a reversal (marubozu) does not confirm a divergence', () => {
  expect(conf(DIV, hit({ kind: 'candle', name: 'bullish_marubozu', bias: 'bullish', startIdx: 86, endIdx: 86, points: pts(86) }))).toBeUndefined();
});
it('only a trendline breakout takes a divergence, not a broken support', () => {
  expect(conf({ ...sup(99, [40, 72]), status: 'breakout', endIdx: 88 }, DIV)).toBeUndefined();
});
it('the level tolerance is inclusive and the level must be touched strictly before startIdx − 3', () => {
  expect(conf(DB, sup(99.5, [20, 85]))).toEqual([{ name: 'support', kind: 'level' }]);     // |98.5 − 99.5| = 1 = 0.5 × ATR 2
  expect(conf(DB, sup(99, [56, 85]))).toEqual([{ name: 'support', kind: 'level' }]);
  expect(conf(DB, sup(99, [57, 85]))).toBeUndefined();
});
it('a bearish reversal takes a resistance at its highest high, not a support', () => {
  const DT = { ...DB, name: 'double_top', bias: 'bearish' as const };                     // highest high over 60–99: 113.5 at 99
  const res = (price: number) => ({ ...sup(price, [20, 85]), name: 'resistance', bias: 'bearish' as const });
  expect(conf(DT, res(113))).toEqual([{ name: 'resistance', kind: 'level' }]);
  expect(conf(DT, sup(113, [20, 85]))).toBeUndefined();
  expect(conf(DB, res(99))).toBeUndefined();
});
it('a hit that is not a reversal takes no level', () => {
  expect(conf({ ...DB, name: 'ascending_triangle' }, sup(99, [20, 85]))).toBeUndefined();
});
it('confirmers with one name and kind count once; distinct ones each add the bonus', () => {
  const [db] = applyConfluence([DB, DIV, { ...DIV, startIdx: 70, endIdx: 99, points: pts(70, 99) }, sup(99, [20, 85])], bars, ctx);
  expect(db.confluence).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }, { name: 'support', kind: 'level' }]);
  expect(db.score).toBeCloseTo(0.8, 12);
});
it('returns new objects in input order and leaves the input untouched', () => {
  const input = [DIV, DB, sup(102, [20, 85])], copy = structuredClone(input), out = applyConfluence(input, bars, ctx);
  expect(input).toEqual(copy);
  expect(out.map(h => h.name)).toEqual(['regular_bullish_rsi', 'double_bottom', 'support']);
  out.forEach((h, i) => expect(h).not.toBe(input[i]));
  expect(out[0]).toEqual(DIV);
  expect(out[2]).toEqual(input[2]);
});
