import { expect, it } from 'vitest';
import { barLabel, chartTime, dayOf, isMinuteKey, minuteKey, wallSeconds } from '../../src/shared/bar-time';

it('keys a timestamp by the exchange wall clock', () => {
  expect(minuteKey(Date.parse('2026-11-10T04:40:00Z') / 1000, 25200)).toBe(202611101140);
  expect(minuteKey(Date.parse('2026-11-09T17:05:00Z') / 1000, 25200)).toBe(202611100005);   // past midnight WIB
});
it('tells the two keys apart and reads the day of either', () => {
  expect([isMinuteKey(202611101140), isMinuteKey(20261110)]).toEqual([true, false]);
  expect([dayOf(202611101140), dayOf(20261110)]).toEqual([20261110, 20261110]);
});
it('gives the chart a business day for a day key and wall-clock seconds for a minute key', () => {
  expect(chartTime(20261110)).toBe('2026-11-10');
  expect(chartTime(202611101140)).toBe(Date.parse('2026-11-10T11:40:00Z') / 1000);
  expect(wallSeconds(20261110)).toBe(Date.parse('2026-11-10T00:00:00Z') / 1000);
  expect(minuteKey(wallSeconds(202611101140) + 300, 0)).toBe(202611101145);
});
it('labels a bar', () => {
  expect([barLabel(20261110), barLabel(202611101140)]).toEqual(['2026-11-10', '2026-11-10 11:40']);
});
