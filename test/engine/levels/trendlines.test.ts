import { expect, it } from 'vitest';
import { aggregate } from '../../../src/engine/aggregate';
import { DEFAULTS, type EngineConfig } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import { trendlineDetector } from '../../../src/engine/levels/trendlines';
import { uniquePivots } from '../../../src/engine/pivots/zigzag';
import type { Bar, PatternHit } from '../../../src/shared/types';
import { run } from '../../helpers/detect';
import { readFixture, toBars } from '../../helpers/fixtures';
import { appendBars, synth } from '../../helpers/synth';

it('ascending channel lows form exactly one up trendline', () => {
  const hits = run(trendlineDetector, synth([80, 100, 92, 104, 96, 108, 100, 115]));    // n = 84
  expect(hits.map(h => h.name)).toEqual(['trendline_up']);
  expect(hits[0]).toMatchObject({ kind: 'level', bias: 'bullish', status: 'confirmed', startIdx: 28, endIdx: 68 });
  expect(hits[0].points.map(p => p.idx)).toEqual([28, 48, 68]);
  expect(hits[0].lines![0]).toMatchObject({ from: { idx: 28, price: 91.5 }, role: 'trendline' });
  expect(hits[0].lines![0].to.idx).toBe(83);
  expect(hits[0].lines![0].to.price).toBeCloseTo(102.5, 9);
});
it('a close below the up trendline is a bearish breakout', () => {
  const up = run(trendlineDetector, synth([80, 100, 92, 104, 96, 108, 100, 104, 90])).find(h => h.name === 'trendline_up');
  expect(up).toMatchObject({ status: 'breakout', bias: 'bearish', startIdx: 28, endIdx: 76 });
});
it('a line crossed by a close between its anchors is rejected', () => {
  const ups = run(trendlineDetector, synth([80, 100, 90, 104, 86, 108, 94, 115])).filter(h => h.name === 'trendline_up');
  expect(ups.some(h => h.points.some(p => p.idx === 30) && h.points.some(p => p.idx === 98))).toBe(false);
});

const detectWith = (bars: Bar[], cfg: Partial<EngineConfig>) => trendlineDetector.detect(bars, buildContext(bars, cfg));
const touches = (hits: PatternHit[]) => hits.map(h => h.points.map(p => p.idx));

it('descending channel highs mirror it: a down trendline, bullish once a close breaks above it', () => {
  // highs 108.5 @28, 104.5 @48, 100.5 @68; the opening bar's high 121.5 @0 also anchors a weaker line to 68
  const [down] = run(trendlineDetector, synth([120, 100, 108, 96, 104, 92, 100, 85]));    // n = 84
  expect(down).toMatchObject({ name: 'trendline_down', bias: 'bearish', status: 'confirmed', startIdx: 28, endIdx: 68 });
  expect(down.points.map(p => p.idx)).toEqual([28, 48, 68]);
  expect(down.lines![0]).toMatchObject({ from: { idx: 28, price: 108.5 }, to: { idx: 83 }, role: 'trendline' });
  expect(down.lines![0].to.price).toBeCloseTo(97.5, 9);
  expect(down.score).toBeCloseTo(3 * 0.5 ** (15 / 120) / 4, 12);            // 3 touches × recency of the last touch
  const broken = run(trendlineDetector, synth([120, 100, 108, 96, 104, 92, 100, 96, 110])).find(h => h.name === 'trendline_down');
  expect(broken).toMatchObject({ status: 'breakout', bias: 'bullish', startIdx: 28, endIdx: 76 });
});
it('a down line crossed by a close between its anchors is rejected', () => {
  const downs = run(trendlineDetector, synth([120, 100, 110, 96, 114, 92, 106, 85])).filter(h => h.name === 'trendline_down');
  expect(downs.some(h => h.points.some(p => p.idx === 30) && h.points.some(p => p.idx === 98))).toBe(false);
  expect(downs.length).toBeGreaterThan(0);
});
it('a flat range has no trendline: an up line needs a higher second low, a down line a lower second high', () => {
  expect(run(trendlineDetector, synth([80, 100, 90, 100, 90, 100, 95]))).toEqual([]);     // highs 100.5, lows 89.5
});
it('a candidate pivot anchors no line', () => {
  expect(run(trendlineDetector, synth([80, 100, 92, 104, 96]))).toEqual([]);             // the low 95.5 @48 is the last bar
});
it('only the last maxPivots pivots of each type are searched', () => {
  const hits = detectWith(synth([80, 100, 92, 104, 96, 108, 100, 115]), { trendline: { ...DEFAULTS.trendline, maxPivots: 2 } });
  expect(hits.map(h => [h.name, h.startIdx, h.points.map(p => p.idx)])).toEqual([['trendline_up', 48, [48, 68]]]);
});

// Lows 91.5 @28, 98.5 @43, 107.5 @60 and 114.5 @75 against the line 91.5 + 0.5 · (x − 28) through 28 and 60:
// closes 99 @43 and 115 @75 lie exactly on it, and the lows @43 and @75 exactly 0.5 below it.
const ON_LINE = synth([80, 100, 92, 103, 99, 112, 108, 119, 115, 127]);
// The line through 28 and 75 has the same four touches but ranks after it (found later), so `to.price` tells them apart.
it('a close exactly on the line neither crosses it between the anchors nor breaks it after them', () => {
  const hits = run(trendlineDetector, ON_LINE);
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ name: 'trendline_up', status: 'confirmed', startIdx: 28, endIdx: 75 });
  expect(touches(hits)).toEqual([[28, 43, 60, 75]]);     // the parallel line through 43 and 75 is a subset, so it is skipped
  expect(hits[0].lines![0].to).toEqual({ idx: 87, price: 121 });         // 91.5 + 0.5 · 59: the line through 28 and 60
});
it('a close exactly on a down line neither crosses nor breaks it', () => {
  // ON_LINE mirrored about 100: highs 108.5 @28, 101.5 @43, 92.5 @60, 85.5 @75 on 108.5 − 0.5 · (x − 28)
  const [down] = run(trendlineDetector, synth([120, 100, 108, 97, 101, 88, 92, 81, 85, 73]));
  expect(down).toMatchObject({ name: 'trendline_down', status: 'confirmed', startIdx: 28, endIdx: 75 });
  expect(down.points.map(p => p.idx)).toEqual([28, 43, 60, 75]);
  expect(down.lines![0].to).toEqual({ idx: 87, price: 79 });
});
it('a pivot exactly the touch tolerance from the line touches it', () => {
  const hits = detectWith(ON_LINE, { trendline: { ...DEFAULTS.trendline, touchTolAtr: 0.25 } });     // tol = 0.25 × 2 = 0.5
  expect(touches(hits)).toEqual([[28, 43, 60, 75]]);
  expect(hits[0].lines![0].to).toEqual({ idx: 87, price: 121 });
});
it('a pivot on the breakout bar is not a touch of the broken line', () => {
  // The line through the lows 64.5 @16 and 65.5 @31 breaks at 39 (close 66 < 66.03), whose low 65.5 lies within 0.6
  // of it. Counted, it would give that line the touches of the line through 16 and 39 and, found first, replace it.
  const ups = run(trendlineDetector, synth([81, 65, 73, 66, 70, 66, 81])).filter(h => h.name === 'trendline_up');
  expect(ups).toHaveLength(1);
  expect(ups[0]).toMatchObject({ status: 'confirmed', startIdx: 16, endIdx: 39 });
  expect(ups[0].points.map(p => p.idx)).toEqual([16, 31, 39]);
  expect(ups[0].lines![0].to.price).toBeCloseTo(64.5 + 38 / 23, 9);
});
it('the touch tolerance is the ATR at the second anchor, so a first anchor inside the warm-up still anchors a line', () => {
  // highs 110.5 @6 (ATR still NaN) and 108.5 @16 (ATR 2)
  expect(run(trendlineDetector, synth([104, 110, 104, 108, 103]))).toMatchObject([{ name: 'trendline_down', status: 'confirmed', startIdx: 6, endIdx: 16 }]);
});
it('pivots inside the ATR warm-up have no touch tolerance, so they anchor no line', () => {
  // highs 130 @2 and 125 @8, lows 70 @5 and 75 @11, all confirmed on bars 14–17 once ATR exists
  const bars = appendBars([], [[100, 102, 98, 101], [101, 108, 100, 107], [107, 130, 106, 112], [112, 113, 100, 101],
    [101, 102, 92, 93], [93, 94, 70, 85], [85, 95, 84, 94], [94, 104, 93, 103], [103, 125, 102, 106], [106, 107, 96, 97],
    [97, 98, 88, 89], [89, 90, 75, 86], [86, 95, 85, 94], [94, 100, 90, 95], [95, 96, 88, 90], [90, 110, 89, 108],
    [108, 109, 90, 92], [92, 106, 91, 105]]);
  const ctx = buildContext(bars);
  expect(uniquePivots(ctx.pivots, true).map(p => [p.type, p.idx])).toEqual([['H', 2], ['L', 5], ['H', 8], ['L', 11]]);
  expect(ctx.atr[13]).toBeNaN();
  expect(trendlineDetector.detect(bars, ctx)).toEqual([]);
});
// Lows 89.5 @30, 97.5 @60, 99.5 @90: the lines 30–90 and 60–90 have two touches each and the same last touch;
// the line 30–60 (broken at 86) has two touches and the earlier last touch 60.
const THREE = synth([80, 100, 90, 109, 98, 114, 100, 110]);
it('equal strengths rank by the earlier anchor; at most two lines per direction', () => {
  expect(touches(run(trendlineDetector, THREE))).toEqual([[30, 90], [60, 90]]);
});
it('equal strengths rank by the later last touch first', () => {
  // with no decay every strength is the touch count, so all three lines tie on strength
  expect(touches(detectWith(THREE, { sr: { ...DEFAULTS.sr, halfLifeBars: Infinity } }))).toEqual([[30, 90], [60, 90]]);
});
it('a recent two-touch line outranks an older three-touch line', () => {
  // 2 × 0.5^(26 / 120) ≈ 1.72 for lows 104 and 142 against 3 × 0.5^(100 / 120) ≈ 1.68 for lows 28, 48, 68
  const AB = synth([80, 100, 92, 104, 96, 108, 100, 112, 88, 110, 94, 120]), isUp = (h: PatternHit) => h.name === 'trendline_up';
  const ups = run(trendlineDetector, AB).filter(isUp);
  expect(touches(ups)).toEqual([[104, 142], [28, 48, 68]]);
  expect(ups[1]).toMatchObject({ status: 'breakout', bias: 'bearish', endIdx: 89 });
  // the recency weight follows sr.halfLifeBars: with no decay the strength is the touch count
  expect(touches(detectWith(AB, { sr: { ...DEFAULTS.sr, halfLifeBars: Infinity } }).filter(isUp))).toEqual([[28, 48, 68], [104, 142]]);
});
it('a well-touched recent line scores 1', () => {
  // six lows on 91.5 + 0.2 · (x − 28): strength 6 × 0.5^(13 / 120) ≈ 5.6 > 4
  const [up] = run(trendlineDetector, synth([80, 100, 92, 104, 96, 108, 100, 112, 104, 116, 108, 120, 112, 125]));
  expect(up.points).toHaveLength(6);
  expect(up.score).toBe(1);
});

const syn1 = toBars(readFixture<{ bars: number[][] }>('talib/SYN1.json').bars);
it.each([['daily', syn1], ['weekly', aggregate(syn1, 'W')]] as [string, Bar[]][])('on synthetic %s bars every trendline keeps its side', (_, bars) => {
  const hits = run(trendlineDetector, bars), n = bars.length;
  for (const name of ['trendline_up', 'trendline_down']) expect(hits.filter(h => h.name === name).length).toBeLessThanOrEqual(2);
  expect(hits.length).toBeGreaterThan(0);
  for (const h of hits) {
    const { from, to } = h.lines![0], y = (x: number) => from.price + (to.price - from.price) * (x - from.idx) / (to.idx - from.idx);
    expect([h.kind, from.idx, to.idx, h.startIdx]).toEqual(['level', h.points[0].idx, n - 1, h.points[0].idx]);
    expect(h.points.length).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(to.price) && h.score > 0 && h.score <= 1).toBe(true);
    for (let k = 1; k < h.points.length; k++) expect(h.points[k].idx).toBeGreaterThan(h.points[k - 1].idx);
    // Deviation 5: no close on the wrong side from the first to the last touch
    for (let x = h.points[0].idx; x <= h.points.at(-1)!.idx; x++)
      expect(h.name === 'trendline_up' ? bars[x].c >= y(x) - 1e-9 : bars[x].c <= y(x) + 1e-9, `${h.name} ${x}`).toBe(true);
    if (h.status === 'breakout') {
      expect(h.endIdx).toBeGreaterThan(h.points.at(-1)!.idx);
      expect(h.name === 'trendline_up' ? bars[h.endIdx].c < y(h.endIdx) : bars[h.endIdx].c > y(h.endIdx)).toBe(true);
    } else expect(h.endIdx).toBe(h.points.at(-1)!.idx);
  }
});
