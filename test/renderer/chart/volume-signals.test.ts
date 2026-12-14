import { expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import {
  SIGNAL_COLORS, VOLUME_SIGNAL_DEFAULTS, signalMarkers, signalText, unusualVolume, volumeRatios,
} from '../../../src/renderer/chart/volume-signals';
import { randomWalk } from '../../helpers/synth';

const bar = (o: number, h: number, l: number, c: number, v: number): Bar => ({ t: 1, o, h, l, c, v });
/** Twenty quiet days of 100 shares, then `last`. */
const after20 = (last: Bar): Bar[] => [...Array.from({ length: 20 }, () => bar(10, 11, 9, 10, 100)), last];
const kinds = (bars: Bar[]) => unusualVolume(bars).map(s => s.kind);

it('the ratio is volume over the average of the bars before it, the bar itself left out', () => {
  const r = volumeRatios(after20(bar(10, 11, 9, 10, 300)), 20);
  expect(r.slice(0, 20).every(Number.isNaN)).toBe(true);
  expect(r[20]).toBe(3);
  expect(volumeRatios([bar(1, 1, 1, 1, 0), bar(1, 1, 1, 1, 0), bar(1, 1, 1, 1, 50)], 2)[2]).toBeNaN();   // nothing traded before it
});

it('a spike with a small body is absorption; one closing in the top third is a strong close', () => {
  expect(unusualVolume(after20(bar(10, 11, 9, 10.2, 300)))).toEqual([{ idx: 20, kind: 'absorption', ratio: 3 }]);
  expect(kinds(after20(bar(9.1, 11, 9, 10.9, 250)))).toEqual(['strongClose']);       // exactly 2.5×, body 1.8 of 2
  expect(kinds(after20(bar(10.8, 11, 9, 10.7, 400)))).toEqual(['absorption']);       // a doji in the top third reads as absorption
});

it('no signal below the multiple, on a big red body closing low, or on a bar with no range', () => {
  expect(kinds(after20(bar(10, 11, 9, 10, 249)))).toEqual([]);
  expect(kinds(after20(bar(10.9, 11, 9, 9.1, 900)))).toEqual([]);                    // heavy selling, not taken in
  expect(kinds(after20(bar(11, 11, 11, 11, 900)))).toEqual([]);                      // a locked limit move
  expect(unusualVolume(after20(bar(10, 11, 9, 10, 300)), { ...VOLUME_SIGNAL_DEFAULTS, mult: 3.5 })).toEqual([]);
});

it('signals come oldest first, every one at or above the multiple, on real-looking bars', () => {
  const walk = randomWalk(11, 400).map((b, i) => (i % 37 === 0 ? { ...b, v: b.v * 6 } : b));
  const s = unusualVolume(walk);
  expect(s.length).toBeGreaterThan(0);
  expect(s.map(x => x.idx)).toEqual([...s.map(x => x.idx)].sort((a, b) => a - b));
  for (const x of s) expect(x.ratio).toBeGreaterThanOrEqual(VOLUME_SIGNAL_DEFAULTS.mult);
});

it('markers are small dots above the volume bar in the kind colour, and the text names the kind and multiple', () => {
  const signals = [{ idx: 3, kind: 'absorption' as const, ratio: 3.14159 }, { idx: 9, kind: 'strongClose' as const, ratio: 12 }];
  expect(signalMarkers(signals)).toEqual([
    { idx: 3, color: SIGNAL_COLORS.absorption, shape: 'circle', position: 'aboveBar', size: 0.6 },
    { idx: 9, color: SIGNAL_COLORS.strongClose, shape: 'circle', position: 'aboveBar', size: 0.6 },
  ]);
  expect(signals.map(signalText)).toEqual(['Absorption 3.14×', 'Strong close 12.00×']);
});
