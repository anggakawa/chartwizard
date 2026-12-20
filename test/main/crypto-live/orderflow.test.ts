import { describe, expect, it } from 'vitest';
import { dayDelta, intradayDelta } from '../../../src/main/crypto-live/orderflow';
import type { TakerDays } from '../../../src/main/crypto-live/taker-days';

const day = (t: number, buy: number, sell: number) => ({ t, buy, sell });
const bars = (...ts: number[]) => ts.map(t => ({ t }));

describe('dayDelta', () => {
  it('leaves out the day still forming and keeps the closed days the chart shows', () => {
    const days: TakerDays = {
      state: 'ok',
      days: [day(20261218, 70, 30), day(20261219, 100, 50), day(20261220, 999, 1)],
    };
    const out = dayDelta(days, 'D', bars(20261218, 20261219, 20261220), 20261220);
    expect(out).toMatchObject({ state: 'ok', crypto: true, fetching: false });
    if (out.state !== 'ok') throw new Error('expected ok');
    expect(out.bars).toEqual([day(20261218, 70, 30), day(20261219, 100, 50)]);
  });

  it('leaves out a week whose first days are missing, and sums the whole weeks', () => {
    const days: TakerDays = {
      state: 'ok',
      days: [
        day(20261216, 10, 1), day(20261220, 20, 2),             // week 20261214 starts mid-week: left out
        day(20261221, 100, 10), day(20261222, 200, 20), day(20261227, 300, 30),   // week 20261221: whole
        day(20261228, 400, 40),                                 // today: still forming
      ],
    };
    const out = dayDelta(days, 'W', bars(20261214, 20261221, 20261228), 20261228);
    expect(out).toMatchObject({ state: 'ok', crypto: true });
    if (out.state !== 'ok') throw new Error('expected ok');
    expect(out.bars).toEqual([day(20261221, 600, 60)]);
  });

  it('says when the exchange reports no sides or could not be read', () => {
    expect(dayDelta({ state: 'none' }, 'D', bars(20261218), 20261220)).toEqual({ state: 'noCryptoSides', fetching: false });
    expect(dayDelta({ state: 'failed' }, 'W', [], 20261220)).toEqual({ state: 'cryptoFailed', fetching: false });
  });
});

describe('intradayDelta', () => {
  it('uses the dollars each bar came with, and distinguishes no sides from an empty list', () => {
    const flow = [day(202612202300, 70, 30)];
    expect(intradayDelta(flow)).toMatchObject({ state: 'ok', crypto: true, bars: flow });
    expect(intradayDelta([])).toMatchObject({ state: 'ok', crypto: true, bars: [] });
    expect(intradayDelta(undefined)).toEqual({ state: 'noCryptoSides', fetching: false });
  });
});
