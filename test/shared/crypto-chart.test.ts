import { describe, expect, it } from 'vitest';
import { applyCryptoQuote } from '../../src/shared/crypto-chart';
import type { ChartOrderflow, OfBar } from '../../src/shared/orderflow';
import type { ChartPayload } from '../../src/shared/ipc';
import type { LiveTickerQuote } from '../../src/shared/live-feed';
import type { Bar } from '../../src/shared/types';

const bar = (t: number, over: Partial<Bar> = {}): Bar => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10, ...over });
const liveBar = (t: number, over: Partial<Bar & { buy?: number; sell?: number }> = {}) =>
  ({ t, o: 100, h: 102, l: 98, c: 101, v: 20, ...over });

function makePayload(over: Partial<ChartPayload> = {}): ChartPayload {
  return {
    code: 'BTC-USD.CC',
    name: 'Bitcoin',
    tf: '5m',
    adjusted: true,
    rsiPeriod: 14,
    bars: [bar(202612201000)],
    hits: [],
    detectorErrors: [],
    live: null,
    notice: null,
    flow: { state: 'off' },
    orderflow: { state: 'off', fetching: false },
    ...over,
  };
}

function makeQuote(over: Partial<LiveTickerQuote> = {}): LiveTickerQuote {
  return {
    code: 'BTC-USD',
    date: 20261220,
    asOf: Date.UTC(2026, 11, 20, 4, 15, 0) / 1000,
    lastPrice: 101,
    open: 100,
    high: 102,
    low: 99,
    volumeShares: 20,
    hasSessionVolume: true,
    prevClose: null,
    changePct: null,
    lastSide: null,
    minutes: [],
    source: 'binance',
    bars: {},
    ...over,
  };
}

const okOrderflow = (bars: OfBar[]): ChartOrderflow => ({
  state: 'ok', fetching: false, thin: false, arthara: false, crypto: true, bars, levels: [], trades: [], daily: [], minLots: null, cut: false,
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('applyCryptoQuote', () => {
  it('returns the same payload without a quote', () => {
    const p = makePayload();
    expect(applyCryptoQuote(p, undefined)).toBe(p);
    expect(applyCryptoQuote(p, null)).toBe(p);
  });

  it('returns the same payload for a non-crypto chart or another coin', () => {
    const idx = makePayload({ code: 'BBCA' });
    expect(applyCryptoQuote(idx, makeQuote())).toBe(idx);
    const us = makePayload({ code: 'AAPL.US' });
    expect(applyCryptoQuote(us, makeQuote())).toBe(us);
    const p = makePayload();
    const other = makeQuote({ code: 'ETH-USD', bars: { '5m': [liveBar(202612201000)] } });
    expect(applyCryptoQuote(p, other)).toBe(p);
  });

  it('returns the same payload when the source is not a crypto exchange', () => {
    const p = makePayload();
    for (const source of [undefined, 'arthara'] as const) {
      const q = makeQuote({ ...(source === undefined ? { source: undefined } : { source }), bars: { '5m': [liveBar(202612201000)] } });
      expect(applyCryptoQuote(p, q)).toBe(p);
    }
  });

  it('returns the same payload when the quote has no bars for the chart timeframe', () => {
    const p5 = makePayload({ tf: '5m' });
    expect(applyCryptoQuote(p5, makeQuote({ bars: { D: [liveBar(20261220)] } }))).toBe(p5);
    expect(applyCryptoQuote(p5, makeQuote({ bars: { '5m': [] } }))).toBe(p5);
    const pD = makePayload({ tf: 'D', bars: [bar(20261219)] });
    expect(applyCryptoQuote(pD, makeQuote({ bars: { '5m': [liveBar(202612201000)] } }))).toBe(pD);
    const pW = makePayload({ tf: 'W', bars: [bar(20261130)] });
    expect(applyCryptoQuote(pW, makeQuote({ bars: {} }))).toBe(pW);
  });

  it('returns the same payload when the chart has no bars', () => {
    const p = makePayload({ bars: [] });
    expect(applyCryptoQuote(p, makeQuote({ bars: { '5m': [liveBar(202612201000)] } }))).toBe(p);
  });

  it('ignores a non-positive quote price and unusable quote bars', () => {
    const p = makePayload();
    expect(applyCryptoQuote(p, makeQuote({ lastPrice: 0, bars: { '5m': [liveBar(202612201000)] } }))).toBe(p);
    const bad = makeQuote({ bars: { '5m': [{ t: 202612201000, o: 0, h: 102, l: 99, c: 101, v: 20 }] } });
    expect(applyCryptoQuote(p, bad)).toBe(p);
  });

  it('never mixes exchanges', () => {
    const p = makePayload({ tf: '5m', venue: 'binance' });
    expect(applyCryptoQuote(p, makeQuote({ source: 'okx', bars: { '5m': [liveBar(202612201000)] } }))).toBe(p);
  });

  it('replaces the chart last bar with the matching quote bar, leaving buy and sell out', () => {
    const older = bar(202612200955);
    const p = makePayload({ venue: 'binance', bars: [older, bar(202612201000)] });
    const q = makeQuote({ bars: { '5m': [liveBar(202612201000, { o: 101, h: 103, l: 100, c: 102.5, v: 30, buy: 25, sell: 5 })] } });
    const next = applyCryptoQuote(p, q);
    expect(next).not.toBe(p);
    expect(next.bars).toEqual([
      older,
      { t: 202612201000, o: 101, h: 103, l: 100, c: 102.5, v: 30 },
    ]);
    expect(next.bars[1]).not.toHaveProperty('buy');
    expect(next.bars[1]).not.toHaveProperty('sell');
    expect(next.live).toEqual({ date: 20261220, asOf: q.asOf, source: 'realtime', venue: 'binance' });
    expect(next.venue).toBe('binance');
  });

  it('ignores earlier bars and appends later bars in order', () => {
    const p = makePayload({
      tf: '5m',
      bars: [bar(202612200955), bar(202612201000)],
    });
    const q = makeQuote({
      bars: {
        '5m': [
          liveBar(202612200955, { c: 90 }),
          liveBar(202612201000, { c: 101 }),
          liveBar(202612201005, { o: 101, h: 102, l: 100.5, c: 101.5, v: 5 }),
          liveBar(202612201010, { o: 101.5, h: 103, l: 101, c: 102.5, v: 8 }),
        ],
      },
    });
    const next = applyCryptoQuote(p, q);
    expect(next.bars.map(b => b.t)).toEqual([202612200955, 202612201000, 202612201005, 202612201010]);
    expect(next.bars[0].c).toBe(100.5);
    expect(next.bars[1]).toEqual({ t: 202612201000, o: 100, h: 102, l: 98, c: 101, v: 20 });
    expect(next.bars[2]).toEqual({ t: 202612201005, o: 101, h: 102, l: 100.5, c: 101.5, v: 5 });
    expect(next.bars[3]).toEqual({ t: 202612201010, o: 101.5, h: 103, l: 101, c: 102.5, v: 8 });
    expect(next.live?.date).toBe(20261220);
  });

  it('appends a 4h bar at 23:00 WIB and one at 03:00 WIB the next day', () => {
    const p = makePayload({ tf: '4h', bars: [bar(202612201900)] });
    const q = makeQuote({
      bars: {
        '4h': [
          liveBar(202612202300, { c: 101 }),
          liveBar(202612210300, { o: 101, h: 104, l: 100, c: 103, v: 40 }),
        ],
      },
    });
    const next = applyCryptoQuote(p, q);
    expect(next.bars.map(b => b.t)).toEqual([202612201900, 202612202300, 202612210300]);
    expect(next.bars[2]).toEqual({ t: 202612210300, o: 101, h: 104, l: 100, c: 103, v: 40 });
    expect(next.live?.date).toBe(20261221);
  });

  it('appends the next UTC day bar and stops at a missing day', () => {
    const p = makePayload({ tf: 'D', bars: [bar(20261219)] });
    const q = makeQuote({ bars: { D: [liveBar(20261220, { o: 101, h: 104, l: 100, c: 103, v: 50 })] } });
    const next = applyCryptoQuote(p, q);
    expect(next.bars).toEqual([
      bar(20261219),
      { t: 20261220, o: 101, h: 104, l: 100, c: 103, v: 50 },
    ]);
    expect(next.live).toEqual({ date: 20261220, asOf: q.asOf, source: 'realtime', venue: 'binance' });

    // Two consecutive new days both append; a day beyond the next one is a hole and stops the walk.
    const multi = applyCryptoQuote(p, makeQuote({ bars: { D: [liveBar(20261220), liveBar(20261221, { c: 105 })] } }));
    expect(multi.bars.map(b => b.t)).toEqual([20261219, 20261220, 20261221]);

    const holeQ = makeQuote({ bars: { D: [liveBar(20261221)] } });
    expect(applyCryptoQuote(p, holeQ)).toBe(p);
    const mixed = applyCryptoQuote(p, makeQuote({ bars: { D: [liveBar(20261219, { c: 104 }), liveBar(20261221, { c: 105 })] } }));
    expect(mixed.bars).toHaveLength(1);
    expect(mixed.bars[0].c).toBe(104);
  });

  it('merges the newest day bar into the current week and appends the next week', () => {
    const week = 20261130; // Monday
    const p = makePayload({
      tf: 'W',
      bars: [bar(week, { o: 100, h: 110, l: 90, c: 105, v: 1000 })],
    });
    const day = liveBar(20261203, { o: 106, h: 112, l: 104, c: 111, v: 200 });
    const q = makeQuote({ bars: { D: [liveBar(20261202, { c: 999 }), day] } });
    const merged = applyCryptoQuote(p, q);
    expect(merged.bars).toEqual([{ t: week, o: 100, h: 112, l: 90, c: 111, v: 1200 }]);
    expect(merged.live).toEqual({ date: week, asOf: q.asOf, source: 'realtime', venue: 'binance' });

    const nextWeek = 20261207;
    const nextQ = makeQuote({ bars: { D: [liveBar(nextWeek, { o: 110, h: 115, l: 108, c: 114, v: 300 })] } });
    const appended = applyCryptoQuote(p, nextQ);
    expect(appended.bars).toEqual([
      { t: week, o: 100, h: 110, l: 90, c: 105, v: 1000 },
      { t: nextWeek, o: 110, h: 115, l: 108, c: 114, v: 300 },
    ]);
    expect(appended.live).toEqual({ date: nextWeek, asOf: nextQ.asOf, source: 'realtime', venue: 'binance' });

    // A gap of more than one week, or an older day, changes nothing.
    const gapQ = makeQuote({ bars: { D: [liveBar(20261214)] } });
    expect(applyCryptoQuote(p, gapQ)).toBe(p);
    const olderQ = makeQuote({ bars: { D: [liveBar(20261127)] } });
    expect(applyCryptoQuote(p, olderQ)).toBe(p);
  });

  it('updates crypto orderflow bars with the quote sides on intraday and daily charts', () => {
    const first = { t: 202612200955, buy: 1, sell: 2 };
    const oldLast = { t: 202612201000, buy: 10, sell: 5 };
    const p = makePayload({
      tf: '5m',
      bars: [bar(202612200955), bar(202612201000)],
      orderflow: okOrderflow([first, oldLast]),
    });
    const q = makeQuote({
      bars: {
        '5m': [
          liveBar(202612201000, { buy: 30, sell: 7 }),
          liveBar(202612201005, { buy: 8, sell: 2 }),
        ],
      },
    });
    const next = applyCryptoQuote(p, q);
    expect(next.orderflow).toEqual(okOrderflow([
      first,
      { t: 202612201000, buy: 30, sell: 7 },
      { t: 202612201005, buy: 8, sell: 2 },
    ]));
    expect(next.orderflow).not.toBe(p.orderflow);
    expect(next.bars.every(b => !('buy' in b) && !('sell' in b))).toBe(true);

    // Without sides, or without crypto orderflow, only the bars change.
    const noSides = applyCryptoQuote(p, makeQuote({ bars: { '5m': [liveBar(202612201005)] } }));
    expect(noSides.orderflow).toBe(p.orderflow);
    const notCrypto = makePayload({
      tf: '5m',
      bars: [bar(202612201000)],
      orderflow: { ...okOrderflow([{ t: 202612201000, buy: 1, sell: 1 }]), crypto: undefined } as ChartOrderflow,
    });
    expect(applyCryptoQuote(notCrypto, q).orderflow).toBe(notCrypto.orderflow);
  });

  it('adds the day sides to a weekly orderflow entry and leaves a missing one alone on a merge', () => {
    const week = 20261130;
    const p = makePayload({
      tf: 'W',
      bars: [bar(week)],
      orderflow: okOrderflow([{ t: week, buy: 10, sell: 20 }]),
    });
    const q = makeQuote({ bars: { D: [liveBar(20261203, { buy: 3, sell: 4 })] } });
    expect(applyCryptoQuote(p, q).orderflow).toEqual(okOrderflow([{ t: week, buy: 13, sell: 24 }]));

    const missing = makePayload({ tf: 'W', bars: [bar(week)], orderflow: okOrderflow([]) });
    const merged = applyCryptoQuote(missing, q);
    expect(merged.bars).toHaveLength(1);
    expect(merged.orderflow).toBe(missing.orderflow);

    // A new week without an entry starts one from that day's sides.
    const nextWeek = 20261207;
    const nextQ = makeQuote({ bars: { D: [liveBar(nextWeek, { buy: 3, sell: 4 })] } });
    expect(applyCryptoQuote(missing, nextQ).orderflow).toEqual(okOrderflow([{ t: nextWeek, buy: 3, sell: 4 }]));
  });

  it('never mutates the payload, its bars or its orderflow', () => {
    const p = deepFreeze(makePayload({
      tf: '5m',
      bars: [bar(202612200955), bar(202612201000)],
      orderflow: okOrderflow([{ t: 202612201000, buy: 10, sell: 5 }]),
    }));
    const q = deepFreeze(makeQuote({
      bars: { '5m': [liveBar(202612201000, { buy: 30, sell: 7 }), liveBar(202612201005, { buy: 8, sell: 2 })] },
    }));
    const before = JSON.stringify(p);
    const next = applyCryptoQuote(p, q);
    expect(next).not.toBe(p);
    expect(JSON.stringify(p)).toBe(before);
  });
});
