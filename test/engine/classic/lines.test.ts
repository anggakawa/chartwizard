import { expect, it } from 'vitest';
import { linesDetector } from '../../../src/engine/classic/lines';
import { fitLine, lineAt } from '../../../src/engine/util/geometry';
import { buildContext } from '../../../src/engine/context';
import { DEFAULTS, type EngineConfig } from '../../../src/engine/config';
import type { Bar } from '../../../src/shared/types';
import { run } from '../../helpers/detect';
import { barsFromCloses, osc, synth } from '../../helpers/synth';

const CASES: [string, number[], object][] = [
  ['ascending_triangle', [80, 100, 84, 100, 90, 100, 94, 110], { bias: 'bullish', startIdx: 20, endIdx: 85 }],
  ['descending_triangle', [120, 100, 116, 100, 110, 100, 106, 90], { bias: 'bearish', startIdx: 20, endIdx: 85 }],
  ['symmetric_triangle', [70, 100, 80, 94, 84, 91, 86, 99], { bias: 'bullish', startIdx: 30, endIdx: 90 }],
  ['rectangle', [80, 100, 90, 100, 90, 100, 90, 110], { bias: 'bullish', startIdx: 20, endIdx: 81 }],
  ['ascending_channel', [80, 100, 92, 104, 96, 108, 100, 115], { bias: 'bullish', startIdx: 20, endIdx: 81 }],
  ['descending_channel', [120, 100, 108, 96, 104, 92, 100, 85], { bias: 'bearish', startIdx: 20, endIdx: 81 }],
  ['rising_wedge', [80, 100, 84, 106, 97, 109, 104, 108, 89], { bias: 'bearish', startIdx: 20, endIdx: 90 }],
  ['falling_wedge', [120, 100, 116, 94, 103, 91, 96, 92, 111], { bias: 'bullish', startIdx: 20, endIdx: 90 }],
];
for (const [name, anchors, expected] of CASES) {
  it(`${name} is the only line pattern found and breaks out`, () => {
    const hits = run(linesDetector, synth(anchors));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'classic', name, status: 'breakout', ...expected });
  });
}
it('ascending triangle projects its height and is invalidated below its lower line', () => {
  const [h] = run(linesDetector, synth([80, 100, 84, 100, 90, 100, 94, 110]));
  expect(h.target).toBeCloseTo(121.35, 1);           // upper(85) + (upper − lower at idx 20) ≈ 100.5 + 20.85
  expect(h.invalidation).toBeCloseTo(93.42, 1);      // lower line at the last pivot (idx 78)
  expect(h.points).toHaveLength(6);
  expect(h.lines!.map(l => l.role)).toEqual(['upper', 'lower']);
  expect(h.score).toBeCloseTo(0.765, 2);
});
it('ascending triangle closing below its rising lower line but above the invalidation stays confirmed', () => {
  // closes 95–96 from idx 85 sit under L(j) (≈ 95.08 at 85, rising) but above invalidation L(78) ≈ 93.42
  expect(run(linesDetector, synth([80, 100, 84, 100, 90, 100, 94, 98, 95, ...osc(95, 6)])).filter(h => h.name === 'ascending_triangle'))
    .toMatchObject([{ status: 'confirmed', startIdx: 20, endIdx: 78 }]);
});
it('rectangle ending on a candidate pivot is forming', () => {
  const hits = run(linesDetector, synth([80, 100, 90, 100, 90, 100, 90, 93]));
  expect(hits).toMatchObject([{ name: 'rectangle', bias: 'neutral', status: 'forming', endIdx: 70 }]);
  expect(hits[0].target).toBeUndefined();
});
it('a broadening (diverging) structure is not reported', () => {
  expect(run(linesDetector, synth([80, 100, 90, 104, 86, 108, 82, 95]))).toEqual([]);
});
it('a close above the upper line rejects the pattern even when it is within the touch tolerance', () => {
  // the highs' line passes 0.55 under the middle high (idx 38), so that bar's close (the high − 0.5) sits 0.05 above
  // U(38): inside the 0.6 touch tolerance but not inside the lines, which every close must be (spec §5.3)
  const bars = synth([80, 99, 92, 104, 95, 108, 100, 115]);
  const over = bars[38].c - lineAt(fitLine([{ idx: 19, price: 99.5 }, { idx: 38, price: 104.5 }, { idx: 60, price: 108.5 }]), 38);
  expect(over).toBeGreaterThan(0);
  expect(over).toBeLessThanOrEqual(0.3 * 2);
  expect(run(linesDetector, bars)).toEqual([]);
});
it('a pivot bar closing exactly at its high stays inside a line through two highs, whatever the fit rounds to', () => {
  // L H L H L: the highs' line runs through (30, 100.51) and (50, 100.56), slope 0.0025, and bar 30 closes at its high;
  // the fit puts the line 1.4e-14 under that close, float noise and not a close above the line
  const bars = synth([110, 90, 100, 90, 100, 90, 106]).map((b, i) => (i === 30 ? { ...b, h: 100.51, c: 100.51 } : i === 50 ? { ...b, h: 100.56 } : b));
  expect(bars[30].c).toBeGreaterThan(lineAt(fitLine([{ idx: 30, price: 100.51 }, { idx: 50, price: 100.56 }]), 30));
  expect(run(linesDetector, bars)).toMatchObject([{ name: 'rectangle', status: 'breakout', startIdx: 20, endIdx: 71 }]);
});
it('ascending triangle fails on a close below its invalidation', () => {
  expect(run(linesDetector, synth([80, 100, 84, 100, 90, 100, 94, 98, 90])))
    .toMatchObject([{ name: 'ascending_triangle', status: 'failed', startIdx: 20, endIdx: 87 }]);   // close 93 < 93.42
});
it('rectangle breaking down takes a bearish bias, projects below and is invalidated at its upper line', () => {
  expect(run(linesDetector, synth([80, 100, 90, 100, 90, 100, 90, 100, 80]))).toMatchObject([{
    name: 'rectangle', bias: 'bearish', status: 'breakout', startIdx: 20, endIdx: 91, target: 78.5, invalidation: 100.5 }]);
});

// Rectangle rules (spec §3.5). `band` closes ride between two straight lines: a 20-bar climb to the upper line at
// index 20, then `legs` legs alternating to the lower and upper line, each just long enough for a step of at most 1 per
// bar, so the bars' ranges stay about 2 and ATR stays about 2.
function band(upper: (i: number) => number, lower: (i: number) => number, legs: number): Bar[] {
  const closes = [upper(20) - 20];
  for (let i = 1; i <= 20; i++) closes.push(upper(20) - 20 + i);
  for (let k = 1; k <= legs; k++) {
    const from = closes[closes.length - 1], i0 = closes.length - 1, line = k % 2 === 1 ? lower : upper;
    let n = 1;
    while (n < Math.abs(line(i0 + n) - from)) n++;
    for (let j = 1; j <= n; j++) closes.push(from + ((line(i0 + n) - from) * j) / n);
  }
  return barsFromCloses(closes);
}
const rectanglesOf = (bars: Bar[], cfg?: Partial<EngineConfig>) =>
  linesDetector.detect(bars, buildContext(bars, cfg)).filter(h => h.name === 'rectangle');
const lines = (over: object): Partial<EngineConfig> => ({ lines: { ...DEFAULTS.lines, ...over } });

it('converging flat-ish lines are not a rectangle', () => {
  // upper −0.04 and lower +0.04 ATR/bar (±0.08 per bar at ATR 2): both flat (|s| < 0.1), but d = −0.16 < −f
  const bars = band(i => 120 - 0.08 * i, i => 80 + 0.08 * i, 4);
  expect(rectanglesOf(bars)).toEqual([]);
  expect(rectanglesOf(bars, lines({ rectMaxDriftAtr: 100 }))).toEqual([]);   // the drift rule is not what rejects it
  expect(linesDetector.detect(bars, buildContext(bars))).toEqual([]);          // and no other row claims flat over flat
  // the same band with ±0.005 ATR/bar is parallel within f and is a rectangle
  expect(rectanglesOf(band(i => 120 - 0.01 * i, i => 80 + 0.01 * i, 4)).length).toBeGreaterThan(0);
});
it('a rectangle drifting more than rectMaxDriftAtr over its span is rejected', () => {
  // parallel, flat (|s| < 0.1); five pivots, span 40 bars: 0.06 × 40 = 2.4 = 1.2 ATR against 0.04 × 40 = 1.6 = 0.8 ATR
  const drifting = band(i => 100 + 0.06 * i, i => 90 + 0.06 * i, 4);
  expect(rectanglesOf(drifting)).toEqual([]);
  expect(rectanglesOf(drifting, lines({ rectMaxDriftAtr: 100 }))).toHaveLength(1);   // that rule alone rejects it
  expect(rectanglesOf(band(i => 100 + 0.04 * i, i => 90 + 0.04 * i, 4))).toHaveLength(1);
  expect(rectanglesOf(band(i => 100 - 0.04 * i, i => 90 - 0.04 * i, 4))).toHaveLength(1);
  expect(rectanglesOf(band(i => 100 - 0.06 * i, i => 90 - 0.06 * i, 4))).toEqual([]);   // a falling drift counts too
});
it('a rectangle thinner than rectMinHeightAtr is rejected', () => {
  // pivot scale 1 so a 2-point swing is a pivot: the band is 3 price units (1.5 ATR) tall against 5 (2.5 ATR)
  const cfg: Partial<EngineConfig> = { pivotScales: [1] };
  const thin = band(() => 100, () => 98, 4), tall = band(() => 100, () => 96, 4);
  expect(rectanglesOf(thin, cfg)).toEqual([]);
  expect(rectanglesOf(thin, { ...cfg, ...lines({ rectMinHeightAtr: 0 }) }).length).toBeGreaterThan(0);   // that rule alone rejects it
  expect(rectanglesOf(tall, cfg).length).toBeGreaterThan(0);
});
