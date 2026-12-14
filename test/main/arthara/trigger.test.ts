import { expect, it } from 'vitest';
import { shouldAskEvening } from '../../../src/main/arthara/trigger';

type Input = Parameters<typeof shouldAskEvening>[0];

/** The Date of a WIB wall time `YYYY-MM-DD HH:MM`. */
const wib = (s: string): Date => new Date(`${s.replace(' ', 'T')}:00+07:00`);

const base: Input = { now: wib('2026-11-16 17:00'), sweeping: true, running: false, lastAsOf: 20261113, doneFor: null };

it('asks on a weekday evening while today is not collected', () => {
  expect(shouldAskEvening({ now: wib('2026-11-16 17:00'), sweeping: true, running: false, lastAsOf: 20261113, doneFor: null })).toBe(true);
  expect(shouldAskEvening({ ...base, now: wib('2026-11-20 23:59') })).toBe(true);
  expect(shouldAskEvening({ ...base, lastAsOf: null })).toBe(true);
  expect(shouldAskEvening({ ...base, doneFor: 20261113 })).toBe(true);
});
it.each<[string, Partial<Input>]>([
  ['before 17:00 WIB', { now: wib('2026-11-16 16:59') }],
  ['on a Saturday', { now: wib('2026-11-14 18:00') }],
  ['on a Sunday', { now: wib('2026-11-15 18:00') }],
  ['with nothing sweeping', { sweeping: false }],
  ['while a run is in flight', { running: true }],
  ['once today was collected', { lastAsOf: 20261116 }],
  ['once asking is over for today', { doneFor: 20261116 }],
])('does not ask %s', (_name, over) => {
  expect(shouldAskEvening({ ...base, ...over })).toBe(false);
});
it('uses the WIB date, not the UTC one', () => {
  // 00:30 WIB on Tue 17 Nov is 17:30 UTC on Mon 16 Nov: before 17:00 WIB of the 17th, so no ask
  expect(shouldAskEvening({ ...base, now: new Date('2026-11-16T17:30:00Z'), lastAsOf: 20261116 })).toBe(false);
  // 17:30 WIB on Mon 16 Nov is 10:30 UTC: today is the 16th, whose as-of is not collected yet
  expect(shouldAskEvening({ ...base, now: new Date('2026-11-16T10:30:00Z'), lastAsOf: 20261113 })).toBe(true);
});
