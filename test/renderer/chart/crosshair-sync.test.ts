import { expect, it } from 'vitest';
import { weekKey } from '../../../src/engine/aggregate';
import {
  DEFAULT_SYNC_OPTIONS, createCrosshairBus, createRangeBus, crosshairDate, parseSyncOptions, syncedIndex, timeWindowToLogical,
  visibleTimeWindow,
} from '../../../src/renderer/chart/crosshair-sync';

const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });
const daily = [20261019, 20261020, 20261021, 20261022, 20261023, 20261026].map(bar);   // Mon 19 Oct to Mon 26 Oct
const gappy = [20261019, 20261020, 20261021, 20261023].map(bar);                         // suspended on the 22nd
const weekly = [20261013, 20261019, 20261026].map(bar);                                  // the week of the 12th starts on Tue 13

it('weekKey is the Monday of the ISO week', () => {
  expect([weekKey(20261014), weekKey(20261012), weekKey(20261025)]).toEqual([20261012, 20261012, 20261019]);
});

it('syncedIndex finds the bar of the same day on a daily chart, or none', () => {
  expect(syncedIndex(daily, 'D', 20261021)).toBe(2);
  expect(syncedIndex(gappy, 'D', 20261022)).toBeNull();      // no fallback to the 21st's price
  expect(syncedIndex(daily, 'D', 20261016)).toBeNull();      // before the first bar
  expect(syncedIndex(daily, 'D', 20261027)).toBeNull();      // after the last bar
  expect(syncedIndex([], 'D', 20261021)).toBeNull();
});

it('syncedIndex finds the bar of the same week on a weekly chart', () => {
  expect(syncedIndex(weekly, 'W', 20261021)).toBe(1);
  expect(syncedIndex(weekly, 'W', 20261014)).toBe(0);
  expect(syncedIndex(weekly, 'W', 20261012)).toBe(0);        // the week's bar starts after the date, in the same week
  expect(syncedIndex(weekly, 'W', 20261009)).toBeNull();
  expect(syncedIndex(weekly, 'W', 20261102)).toBeNull();
});

it('a weekly date lands on that day of a daily chart', () => {
  expect(syncedIndex(daily, 'D', weekly[1].t)).toBe(0);
});

it('crosshairDate is the bar date under the crosshair, or null off the bars', () => {
  expect(crosshairDate(daily, 1)).toBe(20261020);
  expect([crosshairDate(daily, null), crosshairDate(daily, -1), crosshairDate(daily, 6), crosshairDate([], 0)]).toEqual([null, null, null, null]);
});

it('the bus delivers to other panes only, until unsubscribed', () => {
  const bus = createCrosshairBus();
  const got: [number, number | null][] = [];
  const off1 = bus.subscribe(1, d => got.push([1, d]));
  bus.subscribe(0, d => got.push([0, d]));
  bus.publish(0, 20261021);
  bus.publish(1, null);
  off1();
  bus.publish(0, 20261022);
  expect(got).toEqual([[1, 20261021], [0, null]]);
});

const M = [202611091545, 202611100900, 202611101140, 202611101145, 202611101330].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
const D = [20261106, 20261109, 20261110].map(t => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }));
it('matches across day and minute keys', () => {
  expect(syncedIndex(M, '5m', 202611101147)).toBe(3);
  expect(syncedIndex(M, '5m', 202611101200)).toBe(3);
  expect(syncedIndex(M, '5m', 202611100850)).toBeNull();
  expect(syncedIndex(M, '5m', 20261110)).toBe(4);
  expect(syncedIndex(M, '5m', 20261107)).toBeNull();
  expect(syncedIndex(D, 'D', 202611101147)).toBe(2);
  expect(syncedIndex(D, 'W', 202611101147)).toBe(syncedIndex(D, 'W', 20261110));
});

it('sync options parse safely and RangeBus maps date windows across panes with different histories', () => {
  expect(parseSyncOptions(null)).toEqual(DEFAULT_SYNC_OPTIONS);
  expect(parseSyncOptions('bad')).toEqual(DEFAULT_SYNC_OPTIONS);
  expect(parseSyncOptions(JSON.stringify({ crosshair: false, range: true, symbol: true }))).toEqual({
    crosshair: false, range: true, symbol: true, timeframe: false,
  });

  const bus = createRangeBus();
  const seen: number[] = [];
  bus.subscribe(1, w => seen.push(w.fromT));
  const win = visibleTimeWindow(daily, { from: 1, to: 8 })!;
  expect(win).toEqual({ fromT: 20261020, toT: 20261026, rightPad: 3, span: 7 });
  bus.publish(0, win);
  bus.publish(1, win); // never echoed to sender
  expect(seen).toEqual([20261020]);

  // On gappy (4 bars: 19, 20, 21, 23), 20261020 is idx 1 and lastAtOrBefore(20261026) is idx 3 (+ rightPad 3 = 6)
  expect(timeWindowToLogical(gappy, win)).toEqual({ from: 1, to: 6 });
});
