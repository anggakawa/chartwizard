import { describe, expect, it } from 'vitest';
import { headShouldersDetector } from '../../../src/engine/classic/headShoulders';
import { run } from '../../helpers/detect';
import { buildContext } from '../../../src/engine/context';
import type { EngineConfig } from '../../../src/engine/config';
import type { Bar } from '../../../src/shared/types';
import { barsFromCloses, osc, pathCloses, synth } from '../../helpers/synth';

it('head and shoulders breaks its neckline', () => {
  const hits = run(headShouldersDetector, synth([60, 90, 80, 100, 80, 90, 65], { volAt: { 101: 3000 } }));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ name: 'head_and_shoulders', bias: 'bearish', status: 'breakout', startIdx: 30, endIdx: 101,
    target: 58.5, invalidation: 100.5, score: 1 });
  expect(hits[0].points.map(p => [p.idx, p.role])).toEqual([[30, 'left_shoulder'], [40, 'neck1'], [60, 'head'], [80, 'neck2'], [90, 'right_shoulder']]);
  expect(hits[0].lines).toEqual([{ from: { idx: 40, price: 79.5 }, to: { idx: 101, price: 79.5 }, role: 'neckline' }]);
});
it('inverse head and shoulders', () => {
  expect(run(headShouldersDetector, synth([140, 110, 120, 100, 120, 110, 135], { volAt: { 101: 3000 } }))).toMatchObject([
    { name: 'inverse_head_and_shoulders', bias: 'bullish', status: 'breakout', startIdx: 30, endIdx: 101, target: 141.5, invalidation: 99.5 }]);
});
it('head and shoulders with a candidate right shoulder is forming', () => {
  // at k = 2 the right shoulder (idx 90) confirms only at idx 94 (close < 86.5); at k = 3.5 later still
  expect(run(headShouldersDetector, synth([60, 90, 80, 100, 80, 90, 65]).slice(0, 93)))
    .toMatchObject([{ name: 'head_and_shoulders', status: 'forming', startIdx: 30, endIdx: 90 }]);
});
it('head and shoulders stays confirmed until the neckline or the head breaks', () => {
  const bars = synth([60, 90, 80, 100, 80, 90, 65]);
  expect(run(headShouldersDetector, bars.slice(0, 98))).toMatchObject([{ name: 'head_and_shoulders', status: 'confirmed', endIdx: 90 }]);
});
it('a close above the head fails it', () => {
  expect(run(headShouldersDetector, synth([60, 90, 80, 100, 80, 90, 85, 105]))).toMatchObject([
    { name: 'head_and_shoulders', status: 'failed', endIdx: 111, invalidation: 100.5 }]);
});
it('a sloping neckline breaks at its own price and sets the target from it', () => {
  // neckline through (40, 79.5) and (78, 81.5), a tilt of 1 ATR: 79.5 + (j − 40) / 19, first undercut by a close at
  // j = 94 (close 82 < 82.34; at j = 93 close 83 is still above 82.29)
  const [hit] = run(headShouldersDetector, synth([60, 90, 80, 100, 82, 90, 70]));
  expect(hit).toMatchObject({ name: 'head_and_shoulders', status: 'breakout', endIdx: 94 });
  expect(hit.lines?.[0].to.price).toBeCloseTo(79.5 + 54 / 19, 9);
  expect(hit.target).toBeCloseTo(79.5 + 54 / 19 - (100.5 - (79.5 + 20 / 19)), 9);
});
it('rejects shoulders more than 1 ATR apart', () => expect(run(headShouldersDetector, synth([60, 90, 80, 100, 80, 96, 65]))).toEqual([]));
it('rejects lopsided shoulders (span ratio 3)', () => expect(run(headShouldersDetector, synth([60, 90, 50, 100, 80, 90, 65]))).toEqual([]));
it('the span ratio may be as low as hs.minSpanRatio, and no lower', () => {
  // left span 30 bars (shoulder 30 → head 60); right span 60 (head → shoulder 120), then 62: after the right neckline
  // low at idx 80 the price idles 30 or 32 bars within 1 point (no pivot) before it climbs to the right shoulder
  const idle = (n: number) => barsFromCloses([...pathCloses([60, 90, 80, 100, 80]), ...osc(80, n + 1).slice(1), ...pathCloses([80, 90, 40]).slice(1)]);
  expect(run(headShouldersDetector, idle(30))).toMatchObject([{ name: 'head_and_shoulders', startIdx: 30, points: [{}, {}, {}, {}, { idx: 120 }] }]);
  expect(run(headShouldersDetector, idle(32))).toEqual([]);
});
it('the head must clear the higher shoulder by hs.headMinAtr ATR: exactly 1 ATR counts, less does not', () => {
  expect(run(headShouldersDetector, synth([60, 90, 80, 92, 80, 90, 65])))
    .toMatchObject([{ name: 'head_and_shoulders', points: [{ price: 90.5 }, {}, { price: 92.5 }, {}, { price: 90.5 }] }]);
  expect(run(headShouldersDetector, synth([60, 90, 80, 91, 80, 90, 65]))).toEqual([]);
});

/** `synth(anchors)` with bar `idx` patched: a long wick moves a neckline pivot and no close. */
const withWick = (anchors: number[], idx: number, wick: { h?: number; l?: number }) =>
  synth(anchors).map((b, i) => (i === idx ? { ...b, ...wick } : b));
/** These tests tilt the neckline with a long wick, which hs.maxNeckTiltAtr and hs.wickTolAtr reject, so they run with both rules off. */
const runSteep = (bars: Bar[]) => headShouldersDetector.detect(bars, buildContext(bars, { hs: { maxNeckTiltAtr: 1000, wickTolAtr: 1000 } as EngineConfig['hs'] }));
it('each shoulder must lie beyond the neckline at its own bar: a right shoulder under it is no head and shoulders', () => {
  // A low wick to 50 at idx 40 tilts the neckline through (40, 50) and (65, 84.5) up 1.38 a bar, so at the right
  // shoulder (idx 70, high 90.5) it is already 0.9 above it, and every close after the shoulder is under it.
  expect(runSteep(withWick([60, 90, 80, 95, 85, 90, 70], 40, { l: 50 }))).toEqual([]);
  // With the wick to 60 the neckline rises 0.98 a bar and passes 1.1 under the shoulder: the pattern stands.
  expect(runSteep(withWick([60, 90, 80, 95, 85, 90, 70], 40, { l: 60 })))
    .toMatchObject([{ name: 'head_and_shoulders', startIdx: 30, points: [{}, { price: 60 }, {}, {}, { idx: 70 }] }]);
  // the inverse mirror: a right shoulder low above a steeply falling neckline, so the closes are already above it
  expect(runSteep(withWick([140, 110, 120, 105, 115, 110, 130], 40, { h: 150 }))).toEqual([]);
});
it('a left shoulder under its own neckline is no head and shoulders either', () => {
  // the low wick to 50 at idx 60 tilts the neckline through (35, 84.5) and (60, 50) down 1.38 a bar: 91.4 at the left
  // shoulder (idx 30, high 90.5)
  expect(runSteep(withWick([60, 90, 85, 95, 80, 90, 70], 60, { l: 50 }))).toEqual([]);
});

// Spec §3.4: a prior trend, a level neckline and real pivots (no lone wicks), for both kinds.
const hsCloses = (): number[] => pathCloses([60, 90, 80, 100, 80, 90, 65]);
const flip = (closes: number[]) => closes.map(c => 200 - c);          // a top is an inverse turned upside down
/** `n` flat bars around `p`, then the same shape with its first shoulder at `s`, so the move into it is `s − p`. */
const afterFlat = (p: number, s: number): number[] => [
  ...osc(p, 30), ...(s === p ? [] : pathCloses([p, s]).slice(1)), ...pathCloses([s, s - 10, s + 10, s - 10, s, s - 25]).slice(1),
];

describe.each([['top', 'head_and_shoulders', (c: number[]) => c], ['inverse', 'inverse_head_and_shoulders', flip]] as const)('head and shoulders %s rules', (kind, name, tx) => {
  const top = kind === 'top';
  const find = (bars: Bar[], hs: Partial<EngineConfig['hs']> = {}) =>
    headShouldersDetector.detect(bars, buildContext(bars, { hs: hs as EngineConfig['hs'] })).filter(h => h.name === name);
  const hitsOf = (closes: number[], hs: Partial<EngineConfig['hs']> = {}) => find(barsFromCloses(tx(closes)), hs);
  /** Pushes the wick of each bar in `idxs` 3 ATR (6) further out, keeping its close: up for a high, down for a low. */
  const wicked = (closes: number[], idxs: number[], high: boolean) =>
    barsFromCloses(tx(closes)).map((b, i) => (!idxs.includes(i) ? b : high ? { ...b, h: b.h + 6 } : { ...b, l: b.l - 6 }));

  it('the passing fixture is found', () => {
    expect(hitsOf(hsCloses())).toHaveLength(1);
  });
  it('a pattern with no move before it is rejected, the same one after a move is found', () => {
    const flat = afterFlat(90, 94);                                                    // 30 flat bars, a 2.5 ATR rise, then the shape
    expect(hitsOf(flat)).toEqual([]);
    expect(hitsOf(flat, { priorMoveAtr: 0 })).toHaveLength(1);                         // the prior-trend rule alone rejects it
    expect(hitsOf(hsCloses())).toHaveLength(1);
  });
  it('the move into the first shoulder must be at least 3 ATR: 2.5 is rejected, 3 is found', () => {
    // 84 / 85 flat bars (lowest low 83.5), then a rise to a shoulder whose high is 88.5 (2.5 ATR) or 89.5 (3 ATR)
    expect(hitsOf(afterFlat(84, 88))).toEqual([]);
    expect(hitsOf(afterFlat(84, 88), { priorMoveAtr: 0 })).toHaveLength(1);
    expect(hitsOf(afterFlat(84, 89))).toHaveLength(1);
  });
  it('a first shoulder within 9 bars of the start is rejected without throwing', () => {
    const early = pathCloses([81, 90, 80, 100, 80, 90, 65]);                           // the shoulder at idx 9: too few prior bars
    expect(() => hitsOf(early)).not.toThrow();
    expect(hitsOf(early)).toEqual([]);
    expect(hitsOf(pathCloses([76, 90, 80, 100, 80, 90, 65]))).toHaveLength(1);         // idx 14: ATR exists and the window is enough
  });
  it('a neckline tilting more than 1.5 ATR is rejected: 3.2 is, 2.8 is found', () => {
    // the first neckline low lies `d` under the second (both 79.5 level otherwise); ATR is 2, so 1.5 ATR is 3
    const tilted = (d: number) => hsCloses().map((c, i) => (i === 40 ? c - d : c));
    expect(hitsOf(tilted(3.2))).toEqual([]);
    expect(hitsOf(tilted(3.2), { maxNeckTiltAtr: 100 })).toHaveLength(1);                  // that rule alone rejects it
    expect(hitsOf(tilted(2.8))).toHaveLength(1);
  });
  it('lone-wick pivots are rejected: the head, the shoulders, the neckline lows', () => {
    for (const [what, idxs, high] of [['head', [60], top], ['shoulders', [30, 90], top], ['neck pivots', [40, 80], !top]] as const) {
      const bars = wicked(hsCloses(), [...idxs], high);
      expect(find(bars), what).toEqual([]);
      expect(find(bars, { wickTolAtr: 100 }), `${what} with the rule off`).toHaveLength(1);   // that rule alone rejects it
    }
  });
});
