import { expect, it } from 'vitest';
import { flagsDetector } from '../../../src/engine/classic/flags';
import { run } from '../../helpers/detect';
import { synth } from '../../helpers/synth';

const poleVol = Object.fromEntries(Array.from({ length: 16 }, (_, k) => [18 + k, 2000]));   // bars 18..33 = the pole
const FLAG = [70, 88, 103, 100, 102, 99, 101, 98, 112];
it('bull flag breaks out of its falling channel', () => {
  const hits = run(flagsDetector, synth(FLAG, { volAt: poleVol }));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ kind: 'classic', name: 'bull_flag', bias: 'bullish', status: 'breakout', startIdx: 18, endIdx: 49, invalidation: 95 }); // 103.5 − 0.5 · 17
  expect(hits[0].target).toBeCloseTo(117.3, 6);      // upper(49) = 100.3, plus pole 103.5 − 86.5
  expect(hits[0].score).toBeCloseTo(0.588, 3);       // 0.5 · 1 + 0.3 · (1 − 0.353 / 0.5)
  expect(hits[0].points).toEqual([{ idx: 18, price: 86.5, role: 'pole_start' }, { idx: 33, price: 103.5, role: 'pole_end' }]);
});
it('bull pennant', () => {
  expect(run(flagsDetector, synth([70, 88, 103, 98, 102, 99, 101, 100, 112], { volAt: poleVol })))
    .toMatchObject([{ name: 'bull_pennant', status: 'breakout', startIdx: 18, endIdx: 50 }]);
});
it('bear flag mirrors it', () => {
  const [h] = run(flagsDetector, synth([130, 112, 97, 100, 98, 101, 99, 102, 88], { volAt: poleVol }));
  expect(h).toMatchObject({ name: 'bear_flag', bias: 'bearish', status: 'breakout', startIdx: 18, endIdx: 49, invalidation: 105 });  // 96.5 + 0.5 · 17
  expect(h.target).toBeCloseTo(82.7, 6);
});
it('flag still inside its channel is confirmed', () => {
  expect(run(flagsDetector, synth([70, 88, 103, 100, 102, 99, 101, 98, 99], { volAt: poleVol })))
    .toMatchObject([{ name: 'bull_flag', status: 'confirmed', endIdx: 47 }]);
});
it('a confirmed flag whose low passes half the pole is failed, not dropped', () => {
  // the flag's own lower lows (97.5 at 46, 96.5 at 47) stay valid; the low 94.5 at idx 49 is below 95
  expect(run(flagsDetector, synth([70, 88, 103, 100, 102, 99, 101, 98, 90], { volAt: poleVol })))
    .toMatchObject([{ name: 'bull_flag', status: 'failed', endIdx: 49, invalidation: 95 }]);
});
it('retracing more than half the pole, or flag volume not below pole volume, is not a flag', () => {
  expect(run(flagsDetector, synth([70, 88, 103, 95, 98, 94, 112], { volAt: poleVol }))).toEqual([]);
  expect(run(flagsDetector, synth(FLAG))).toEqual([]);
});
/** Bars `from`…`to` carry the pole's heavier volume (2000 against 1000 elsewhere). */
const heavy = (from: number, to: number) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, k) => [from + k, 2000]));
it('a pullback past half the pole is not a flag, though its lines and volume would make one', () => {
  // without the retrace rule this reports a bull_flag breakout at 50; the low 94.5 at idx 47 passes the invalidation 95
  expect(run(flagsDetector, synth([70, 88, 103, 97, 100, 95, 98, 93, 97, 91, 106], { volAt: poleVol }))).toEqual([]);
  expect(run(flagsDetector, synth([130, 112, 97, 103, 100, 105, 102, 107, 103, 109, 94], { volAt: poleVol }))).toEqual([]);
});
it('the pole starts at the earliest of tied lowest lows', () => {
  // a V-shaped pole base: bars 22 (89 → 88) and 23 (88 → 89) both have the low 87.5; pole 16, invalidation 95.5
  const [h] = run(flagsDetector, synth([110, 88, 103, 100, 102, 99, 101, 98, 112], { volAt: heavy(22, 37) }));
  expect(h).toMatchObject({ name: 'bull_flag', status: 'breakout', startIdx: 22, endIdx: 53, invalidation: 95.5 });
  expect(h.points[0]).toEqual({ idx: 22, price: 87.5, role: 'pole_start' });
});
it('a flag low exactly at the invalidation is not a failure: that needs a low strictly beyond it', () => {
  // pole 103.5 − 91.5 = 12, so the invalidation 97.5 is exactly the flag's lowest low (bars 42 and 43)
  const hits = run(flagsDetector, synth([110, 92, 103, 100, 102, 99, 101, 98, 112], { volAt: heavy(18, 29) }));
  expect(hits).toMatchObject([{ name: 'bull_flag', status: 'breakout', startIdx: 18, endIdx: 45, invalidation: 97.5 }]);
  expect(hits[0].score).toBeCloseTo(0.5, 6);         // fit 1; shape 1 − 0.5 / 0.5 = 0
});
it('a close exactly on the upper line is not a breakout', () => {
  // the first lines (highs 103.5 at 33 and 101.5 at 41) put U(43) at 101, exactly bar 43's close
  expect(run(flagsDetector, synth([70, 103, 100, 101, 99, 101, 100, 101, 111], { volAt: poleVol })))
    .toMatchObject([{ name: 'bull_flag', status: 'breakout', startIdx: 18, endIdx: 44 }]);
});
it('a flag may last flag.maxBars bars: the breakout right after the longest flag counts', () => {
  // the flag is bars 34…53 (20 bars) and bar 54 = t + maxBars + 1 closes above U(54) = 99.3
  const [h] = run(flagsDetector, synth([70, 88, 103, 100, 102, 99, 101, 98, 100, 97, 106], { volAt: poleVol }));
  expect(h).toMatchObject({ name: 'bull_flag', status: 'breakout', startIdx: 18, endIdx: 54 });
  expect(h.target).toBeCloseTo(116.3, 6);
});
it('bear pennant mirrors the bull pennant', () => {
  expect(run(flagsDetector, synth([130, 112, 97, 102, 98, 101, 99, 100, 88], { volAt: poleVol })))
    .toMatchObject([{ name: 'bear_pennant', bias: 'bearish', status: 'breakout', startIdx: 18, endIdx: 50 }]);
});
it('line roles are geometric in both directions: upper through the swing highs, lower through the swing lows', () => {
  const close = (price: number) => expect.closeTo(price, 6);
  // bull: the highs' line starts at the pole end (33, 103.5) and falls 0.2 a bar; the lows' line starts at the
  // first swing low (36, 99.5)
  expect(run(flagsDetector, synth(FLAG, { volAt: poleVol }))[0].lines).toEqual([
    { from: { idx: 33, price: close(103.5) }, to: { idx: 49, price: close(100.3) }, role: 'upper' },
    { from: { idx: 36, price: close(99.5) }, to: { idx: 49, price: close(96.9) }, role: 'lower' },
  ]);
  // bear: the lows' line starts at the pole end (33, 96.5) and is still `lower`; the highs' line starts at the
  // first swing high (36, 100.5) and is still `upper`
  expect(run(flagsDetector, synth([130, 112, 97, 100, 98, 101, 99, 102, 88], { volAt: poleVol }))[0].lines).toEqual([
    { from: { idx: 36, price: close(100.5) }, to: { idx: 49, price: close(103.1) }, role: 'upper' },
    { from: { idx: 33, price: close(96.5) }, to: { idx: 49, price: close(99.7) }, role: 'lower' },
  ]);
});
