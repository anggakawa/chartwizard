import { expect, it } from 'vitest';
import { cryptoVersion, refreshVersion, tickDue } from '../../../src/renderer/chart/intraday-tick';

it('ticks while visible inside the session, and once when the session closes whether visible or not', () => {
  // [was open, is open, visible]
  expect(tickDue(true, true, true)).toBe(true);
  expect(tickDue(true, true, false)).toBe(false);
  expect(tickDue(true, false, true)).toBe(true);
  expect(tickDue(true, false, false)).toBe(true);
  expect(tickDue(false, false, true)).toBe(false);
  expect(tickDue(false, false, false)).toBe(false);
  expect(tickDue(false, true, true)).toBe(true);
  expect(tickDue(false, true, false)).toBe(false);
});
it("puts the tick in an intraday pane's version only when intraday can load", () => {
  expect([refreshVersion('15m', 7, true), refreshVersion('15m', 7, false), refreshVersion('D', 7, true)]).toEqual(['|7', '', '']);
});
it('changes a refused intraday pane\'s version when intraday becomes loadable', () => {
  expect(refreshVersion('15m', 0, true)).not.toBe(refreshVersion('15m', 0, false));
});
it('changes an intraday pane\'s version when switching between provider and add-on, and leaves daily unchanged', () => {
  expect(refreshVersion('15m', 0, true, 'addon')).not.toBe(refreshVersion('15m', 0, true, 'provider'));
  expect(refreshVersion('D', 0, true, 'addon')).toBe('');
});
it('versions a crypto pane by the crypto tick on intraday and by the UTC day on D and W, empty while off', () => {
  expect(cryptoVersion('15m', 3, true, 20261220)).toBe('|3');
  expect(cryptoVersion('1h', 3, true, 20261220)).toBe('|3');
  expect(cryptoVersion('D', 3, true, 20261220)).toBe('|20261220');
  expect(cryptoVersion('W', 3, true, 20261220)).toBe('|20261220');
  expect(cryptoVersion('15m', 3, false, 20261220)).toBe('');
  expect(cryptoVersion('D', 3, false, 20261220)).toBe('');
  expect(cryptoVersion('W', 3, false, 20261220)).toBe('');
});
it('changes a crypto pane\'s version when crypto live toggles or the UTC day changes', () => {
  expect(cryptoVersion('D', 0, true, 20261220)).not.toBe(cryptoVersion('D', 0, false, 20261220));
  expect(cryptoVersion('15m', 0, true, 20261220)).not.toBe(cryptoVersion('15m', 0, false, 20261220));
  expect(cryptoVersion('W', 0, true, 20261220)).not.toBe(cryptoVersion('W', 0, true, 20261221));
});
