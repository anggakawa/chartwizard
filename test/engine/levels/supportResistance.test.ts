import { expect, it } from 'vitest';
import { aggregate } from '../../../src/engine/aggregate';
import { DEFAULTS } from '../../../src/engine/config';
import { buildContext } from '../../../src/engine/context';
import { srDetector } from '../../../src/engine/levels/supportResistance';
import type { Bar, PatternHit } from '../../../src/shared/types';
import { run } from '../../helpers/detect';
import { readFixture, toBars } from '../../helpers/fixtures';
import { appendBars, synth } from '../../helpers/synth';

it('a rectangle range gives one resistance and one support', () => {
  const hits = run(srDetector, synth([80, 100, 90, 100, 90, 100, 90, 95]));      // last close 95, n = 76
  expect(hits.map(h => [h.name, h.bias, h.status, h.startIdx, h.endIdx])).toEqual([
    ['resistance', 'bearish', 'confirmed', 20, 60], ['support', 'bullish', 'confirmed', 30, 70]]);
  expect(hits[0].points.map(p => p.idx)).toEqual([20, 40, 60]);
  expect(hits[0].lines).toEqual([{ from: { idx: 20, price: 100.5 }, to: { idx: 75, price: 100.5 }, role: 'level' }]);
  expect(hits[0].score).toBeCloseTo(0.615, 2);      // Σ 0.5^((75 − idx) / 120) / 4
  expect(hits[1].score).toBeCloseTo(0.652, 2);
});
it('a close through a level after its last touch is a breakout', () => {
  const hits = run(srDetector, synth([80, 100, 90, 100, 90, 100, 90, 110]));
  expect(hits.find(h => h.endIdx === 81)).toMatchObject({ name: 'support', bias: 'bullish', status: 'breakout', startIdx: 20 });
  expect(hits.find(h => h.startIdx === 30)).toMatchObject({ name: 'support', status: 'confirmed', endIdx: 70 });
});
it('keeps at most three levels on each side', () => {
  const hits = run(srDetector, synth([80, 100, 95, 105, 100, 110, 105, 115, 110, 120, 115, 125, 120, 130, 60]));
  expect(hits.filter(h => h.name === 'resistance')).toHaveLength(3);
  expect(hits.filter(h => h.name === 'support')).toHaveLength(0);
});
it('highs 2 points apart (more than the 0.5 ATR tolerance of 1) stay two separate resistances', () => {
  const res = run(srDetector, synth([80, 100, 90, 102, 95])).filter(h => h.name === 'resistance');   // highs 100.5 @20, 102.5 @42
  expect(res.map(h => [h.lines![0].from.price, h.points.map(p => p.idx)])).toEqual([[102.5, [42]], [100.5, [20]]]);
});

/** recencyWeight with the default half-life of 120 bars. */
const w = (idx: number, last: number) => 0.5 ** ((last - idx) / 120);
const noDecay = { sr: { ...DEFAULTS.sr, halfLifeBars: Infinity } };   // every weight 1: densities are touch counts
const levels = (hits: PatternHit[]) => hits.map(h => [h.name, h.lines![0].from.price, h.points.map(p => p.idx)]);

it('negative control: a steady trend confirms no pivot, so it has no level', () => {
  // its only pivot is the candidate high on the last bar
  expect(run(srDetector, synth([80, 120]))).toEqual([]);
});
it('pivots exactly the 0.5 ATR tolerance from the densest one join its level, at their weighted mean', () => {
  // highs 100.5 @20, 102.5 @42 and 101.5 @61: 101.5 is within 1 of both, so it is the densest; n − 1 = 67
  const hits = run(srDetector, synth([80, 100, 90, 102, 92, 101, 95]));
  expect(levels(hits).map(([name, , idx]) => [name, idx])).toEqual([['resistance', [20, 42, 61]], ['support', [52]], ['support', [30]]]);
  const W = w(20, 67) + w(42, 67) + w(61, 67);
  expect(hits[0].lines![0].from.price).toBeCloseTo((100.5 * w(20, 67) + 102.5 * w(42, 67) + 101.5 * w(61, 67)) / W, 12);
  expect(hits[0].score).toBeCloseTo(W / 4, 12);
});
it('equal densities go to the later pivot', () => {
  // With no decay, highs 101.5 and 102.5 both reach 3 pivots (100.5 … 103.5 lie 1 apart), so the more recent of
  // the two is the centre. The lows lie 6–8 apart; their equal singleton levels also rank by recency.
  const A = synth([80, 100, 90, 102, 84, 103, 78, 101, 70, 95]), B = synth([80, 100, 90, 101, 84, 103, 78, 102, 70, 95]);
  const a = srDetector.detect(A, buildContext(A, noDecay));
  expect(levels(a)).toEqual([['resistance', 101.5, [20, 42, 127]], ['resistance', 103.5, [79]],
    ['support', 69.5, [158]], ['support', 77.5, [104]], ['support', 83.5, [60]]]);      // 89.5 @30 is the fourth support
  const b = srDetector.detect(B, buildContext(B, noDecay));
  expect(levels(b).slice(0, 2)).toEqual([['resistance', 102.5, [41, 77, 126]], ['resistance', 100.5, [20]]]);
});
it('keeps the three strongest levels, strongest first', () => {
  // each level pairs a high with the next low 1 below it; the most recent three are the strongest
  const res = run(srDetector, synth([80, 100, 95, 105, 100, 110, 105, 115, 110, 120, 115, 125, 120, 130, 60]));
  expect(res.map(h => h.points.map(p => p.idx))).toEqual([[80, 100], [65, 85], [50, 70]]);
  expect(res[0].score).toBeGreaterThan(res[1].score);
  expect(res[1].score).toBeGreaterThan(res[2].score);
});
it('a level exactly at the last close is a support, and a close that only reaches it does not cross it', () => {
  // highs 100.5 @20 and @40, lows 89.5 @30 and @50; the appended last bar closes exactly on one level
  const up = run(srDetector, appendBars(synth([80, 100, 90, 100, 90, 95]), [[95, 101, 95, 100.5]]));
  expect(up.find(h => h.startIdx === 20)).toMatchObject({ name: 'support', bias: 'bullish', status: 'confirmed', endIdx: 40 });
  const down = run(srDetector, appendBars(synth([120, 90, 100, 90, 100, 95]), [[95, 95, 89, 89.5]]));
  expect(down.find(h => h.startIdx === 30)).toMatchObject({ name: 'support', bias: 'bullish', status: 'confirmed', endIdx: 50 });
});
it('a close leaving a level from exactly on it crosses it', () => {
  const up = run(srDetector, appendBars(synth([80, 100, 90, 100, 90, 95]), [[95, 101, 95, 100.5], [100.5, 102, 100, 101.5]]));
  expect(up.find(h => h.startIdx === 20)).toMatchObject({ name: 'support', bias: 'bullish', status: 'breakout', endIdx: 57 });
  const down = run(srDetector, appendBars(synth([120, 90, 100, 90, 100, 95]), [[95, 95, 89, 89.5], [89.5, 90, 88, 88.5]]));
  expect(down.find(h => h.startIdx === 30)).toMatchObject({ name: 'resistance', bias: 'bearish', status: 'breakout', endIdx: 67 });
});
it('the tolerance is half the ATR of the last bar', () => {
  // a wide last bar (true range 30) lifts ATR from 2 to 4, so the highs 100.5 @20 and 102.5 @42 now share a level
  const res = run(srDetector, appendBars(synth([80, 100, 90, 102, 95]), [[95, 110, 80, 95]])).filter(h => h.name === 'resistance');
  expect(res.map(h => h.points.map(p => p.idx))).toEqual([[20, 42]]);
});
/** `count` bars falling one step each from `o`, with body 1 and range 2 like synth. */
const falling = (o: number, count: number) => Array.from({ length: count }, (_, k): [number, number, number, number] => [o - k, o - k + 0.5, o - k - 1.5, o - k - 1]);
it('a close crossing a level on its last touch bar is not a breakout: only closes after the last touch count', () => {
  // bar 60 closes at 100.9, above the level ≈ 100.76 of the highs 100.5 @20, 100.5 @40 and 101.2 @61; the touch bar 61
  // closes back below it at 99.8 and every later close stays below
  const trap = appendBars(synth([80, 100, 90, 100, 90, 98]), [[98, 99.5, 97.5, 99], [99, 101, 98.5, 100.9], [100.9, 101.2, 99.5, 99.8], ...falling(99.8, 5)]);
  const [res] = run(srDetector, trap);
  expect(res).toMatchObject({ name: 'resistance', bias: 'bearish', status: 'confirmed', startIdx: 20, endIdx: 61 });
  expect(trap[60].c).toBeGreaterThan(res.lines![0].from.price);
});
it('the breakout is the last crossing after the last touch', () => {
  // 100.5 (touched at 20, 40, 60) is crossed upward at 81, then downward at 100
  const twice = run(srDetector, synth([80, 100, 90, 100, 90, 100, 90, 110, 95]));
  expect(twice.find(h => h.startIdx === 20)).toMatchObject({ name: 'resistance', bias: 'bearish', status: 'breakout', endIdx: 100 });
  // closes cross 100.5 between its touches at 20 and 80 (the peak 110 at 50), never after
  const between = run(srDetector, synth([80, 100, 90, 110, 90, 100, 95]));
  expect(between.find(h => h.startIdx === 20)).toMatchObject({ name: 'resistance', bias: 'bearish', status: 'confirmed', endIdx: 80 });
});
it('a heavily touched level scores 1', () => {
  // six tops at 100.5 sum to Σ 0.5^((125 − idx) / 120) ≈ 4.45 > 4
  const [res] = run(srDetector, synth([80, 100, 90, 100, 90, 100, 90, 100, 90, 100, 90, 100, 95]));
  expect(res.points).toHaveLength(6);
  expect(res.score).toBe(1);
});

const syn1 = toBars(readFixture<{ bars: number[][] }>('talib/SYN1.json').bars);
it.each([['daily', syn1], ['weekly', aggregate(syn1, 'W')]] as [string, Bar[]][])('on synthetic %s bars every level is well formed', (_, bars) => {
  const ctx = buildContext(bars), hits = srDetector.detect(bars, ctx), n = bars.length, last = bars[n - 1].c;
  const tol = DEFAULTS.sr.clusterTolAtr * ctx.atr[n - 1];
  expect(hits.filter(h => h.name === 'resistance').length).toBeLessThanOrEqual(3);
  expect(hits.filter(h => h.name === 'support').length).toBeLessThanOrEqual(3);
  expect(hits.length).toBeGreaterThan(0);
  const used = new Set<string>();
  hits.forEach((h, i) => {
    const L = h.lines![0].from.price;
    expect(h.kind).toBe('level');
    expect(h.name).toBe(L > last ? 'resistance' : 'support');
    if (i > 0 && hits[i - 1].name === h.name) expect(h.score).toBeLessThanOrEqual(hits[i - 1].score);
    expect(h.lines).toEqual([{ from: { idx: h.startIdx, price: L }, to: { idx: n - 1, price: L }, role: 'level' }]);
    expect(h.startIdx).toBe(h.points[0].idx);
    expect(h.endIdx).toBeGreaterThanOrEqual(h.points.at(-1)!.idx);
    expect(h.score).toBeGreaterThan(0);
    expect(h.score).toBeLessThanOrEqual(1);
    for (const [k, p] of h.points.entries()) {
      if (k > 0) expect(p.idx).toBeGreaterThan(h.points[k - 1].idx);
      expect(Math.abs(p.price - L)).toBeLessThanOrEqual(2 * tol);           // within tol of the centre, which is within tol of L
      const key = `${p.idx}@${p.price}`;
      expect(used.has(key), `pivot ${key} in two levels`).toBe(false);
      used.add(key);
    }
  });
  const names = hits.map(h => h.name);
  expect(names).toEqual([...names].sort());                                 // resistances first, then supports
});
