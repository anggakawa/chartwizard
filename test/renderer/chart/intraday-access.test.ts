import { expect, it } from 'vitest';
import { intradayAccess } from '../../../src/renderer/chart/intraday-access';

const base = { pro: false, canIntraday: false, noticeAccepted: false, addonIntraday: false };

it('without Pro the intraday buttons are locked, and with Pro on a provider without intraday they are off', () => {
  expect(intradayAccess(base)).toEqual({ locked: true, off: false, on: false });
  expect(intradayAccess({ ...base, pro: true })).toEqual({ locked: false, off: true, on: false });
  expect(intradayAccess({ ...base, pro: true, canIntraday: true })).toEqual({ locked: false, off: false, on: false });   // notice not accepted
  expect(intradayAccess({ ...base, pro: true, canIntraday: true, noticeAccepted: true })).toEqual({ locked: false, off: false, on: true });
});

it('the add-on opens intraday without Pro, without an intraday provider and without the Yahoo notice', () => {
  expect(intradayAccess({ ...base, addonIntraday: true })).toEqual({ locked: false, off: false, on: true });
});

it('crypto needs neither Pro nor an intraday provider, only crypto coming from the exchanges', () => {
  const crypto = { ...base, market: 'CC' as const };
  expect(intradayAccess({ ...crypto, cryptoLive: false })).toEqual({ locked: false, off: true, on: false });
  expect(intradayAccess({ ...crypto, cryptoLive: true })).toEqual({ locked: false, off: false, on: true });
  expect(intradayAccess(crypto)).toEqual({ locked: false, off: true, on: false });
  expect(intradayAccess({ ...crypto, cryptoLive: true, addonIntraday: true })).toEqual({ locked: false, off: false, on: true });
});
