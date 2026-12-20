import { describe, expect, it } from 'vitest';
import type { ChartPayload } from '../../src/shared/ipc';
import { applyLiveQuoteToPayload, bucketMinuteKey, isSessionQuote, wibDayKey, type LiveTickerQuote } from '../../src/shared/live-feed';

function makePayload(overrides: Partial<ChartPayload>): ChartPayload {
  return {
    code: 'BBCA',
    name: 'Bank Central Asia',
    tf: 'D',
    adjusted: true,
    rsiPeriod: 14,
    bars: [
      { t: 20261202, o: 9900, h: 10050, l: 9850, c: 10000, v: 50_000_000 },
    ],
    hits: [],
    detectorErrors: [],
    live: null,
    notice: null,
    flow: { state: 'off' },
    orderflow: { state: 'off', fetching: false },
    ...overrides,
  };
}

function makeQuote(overrides: Partial<LiveTickerQuote> = {}): LiveTickerQuote {
  return {
    code: 'BBCA',
    date: 20261203,
    asOf: Math.floor(Date.UTC(2026, 11, 3, 3, 12, 0) / 1000), // 10:12 WIB
    lastPrice: 10150,
    open: 10025,
    high: 10200,
    low: 10000,
    volumeShares: 12_500_000,
    hasSessionVolume: true,
    prevClose: 10000,
    changePct: 1.5,
    lastSide: 'BUY',
    minutes: [],
    ...overrides,
  };
}

describe('live-feed helpers', () => {
  it('computes WIB day key across UTC midnight boundary', () => {
    // 2026-12-02 17:30 UTC is 2026-12-03 00:30 WIB
    const ms = Date.UTC(2026, 11, 2, 17, 30, 0);
    expect(wibDayKey(ms)).toBe(20261203);
  });

  it('buckets intraday minute keys accurately including IDX 4h anchor', () => {
    expect(bucketMinuteKey(202612031012, '1m')).toBe(202612031012);
    expect(bucketMinuteKey(202612031012, '5m')).toBe(202612031010);
    expect(bucketMinuteKey(202612031012, '15m')).toBe(202612031000);
    expect(bucketMinuteKey(202612031012, '1h')).toBe(202612031000);
    // 4h anchored at 09:00 and 13:00 WIB on IDX
    expect(bucketMinuteKey(202612031012, '4h')).toBe(202612030900);
    expect(bucketMinuteKey(202612031425, '4h')).toBe(202612031300);
  });

  it('appends a new daily live bar when today is not yet in bars', () => {
    const payload = makePayload({ tf: 'D' });
    const next = applyLiveQuoteToPayload(payload, makeQuote());
    expect(next.bars).toHaveLength(2);
    expect(next.bars[1]).toEqual({ t: 20261203, o: 10025, h: 10200, l: 10000, c: 10150, v: 12_500_000 });
    expect(next.live).toEqual({ date: 20261203, asOf: makeQuote().asOf, source: 'realtime' });
  });

  it('marks the live bar as the add-on vendor when the quote came from Arthara', () => {
    const q = makeQuote({ source: 'arthara' });
    expect(applyLiveQuoteToPayload(makePayload({ tf: 'D' }), q).live).toEqual({ date: 20261203, asOf: q.asOf, source: 'realtime', vendor: 'arthara' });
    expect(applyLiveQuoteToPayload(makePayload({ tf: 'W', bars: [{ t: 20261130, o: 1, h: 1, l: 1, c: 1, v: 1 }] }), q).live?.vendor).toBe('arthara');
    const intraday = makePayload({ tf: '5m', bars: [{ t: 202612031005, o: 1, h: 1, l: 1, c: 1, v: 1 }] });
    expect(applyLiveQuoteToPayload(intraday, q).live?.vendor).toBe('arthara');
  });

  it('updates today daily bar in place and preserves earlier open', () => {
    const payload = makePayload({
      tf: 'D',
      bars: [
        { t: 20261202, o: 9900, h: 10050, l: 9850, c: 10000, v: 50_000_000 },
        { t: 20261203, o: 10050, h: 10100, l: 9975, c: 10075, v: 8_000_000 },
      ],
    });
    const next = applyLiveQuoteToPayload(payload, makeQuote({ lastPrice: 10225, high: 10225, low: 10000, volumeShares: 14_000_000 }));
    expect(next.bars).toHaveLength(2);
    expect(next.bars[1]).toEqual({ t: 20261203, o: 10050, h: 10225, l: 9975, c: 10225, v: 14_000_000 });
    expect(next.live?.source).toBe('realtime');
  });

  it('updates weekly bar in place for the current ISO week', () => {
    // 2026-12-03 (Thu) belongs to ISO week starting Monday 2026-11-30
    const payload = makePayload({
      tf: 'W',
      bars: [{ t: 20261130, o: 9800, h: 10100, l: 9750, c: 10000, v: 150_000_000 }],
    });
    const next = applyLiveQuoteToPayload(payload, makeQuote({ lastPrice: 10250, high: 10250 }));
    expect(next.bars).toHaveLength(1);
    expect(next.bars[0]).toEqual({ t: 20261130, o: 9800, h: 10250, l: 9750, c: 10250, v: 150_000_000 });
  });

  it('merges live 1-minute bars into intraday 5m chart and opens a new bucket', () => {
    const payload = makePayload({
      tf: '5m',
      bars: [{ t: 202612031005, o: 10050, h: 10100, l: 10025, c: 10075, v: 500_000 }],
      live: { date: 20261203, asOf: Math.floor(Date.UTC(2026, 11, 3, 3, 7, 0) / 1000) }, // 10:07 WIB
    });
    const quote = makeQuote({
      lastPrice: 10175,
      asOf: Math.floor(Date.UTC(2026, 11, 3, 3, 11, 30) / 1000), // 10:11 WIB
      minutes: [
        { t: 202612031007, o: 10075, h: 10100, l: 10075, c: 10100, v: 100_000 }, // already covered by Yahoo asOf 10:07
        { t: 202612031009, o: 10100, h: 10125, l: 10100, c: 10125, v: 200_000 }, // extends 10:05 bucket
        { t: 202612031011, o: 10150, h: 10175, l: 10125, c: 10175, v: 300_000 }, // opens 10:10 bucket
      ],
    });
    const next = applyLiveQuoteToPayload(payload, quote);
    expect(next.bars).toHaveLength(2);
    expect(next.bars[0]).toEqual({ t: 202612031005, o: 10050, h: 10125, l: 10025, c: 10125, v: 700_000 });
    expect(next.bars[1]).toEqual({ t: 202612031010, o: 10150, h: 10175, l: 10125, c: 10175, v: 300_000 });
    expect(next.live?.source).toBe('realtime');
  });

  it('does not double-count volume when an Arthara stream bar matches the latest Arthara history bar timestamp', () => {
    const payload = makePayload({
      tf: '5m',
      historyVendor: 'arthara',
      bars: [{ t: 202612031005, o: 10050, h: 10100, l: 10025, c: 10075, v: 500_000 }],
      live: null,
    });
    const quote = makeQuote({
      source: 'arthara',
      lastPrice: 10125,
      asOf: Math.floor(Date.UTC(2026, 11, 3, 3, 9, 30) / 1000),
      minutes: [
        { t: 202612031005, o: 10050, h: 10125, l: 10025, c: 10125, v: 650_000 },
      ],
    });
    const next = applyLiveQuoteToPayload(payload, quote);
    expect(next.bars).toEqual([{ t: 202612031005, o: 10050, h: 10125, l: 10025, c: 10125, v: 650_000 }]);
    expect(next.live).toEqual({ date: 20261203, asOf: quote.asOf, source: 'realtime', vendor: 'arthara' });
  });

  it('overlays live Arthara 1m bars onto Yahoo 1m history and bootstraps live-only 1m when history is empty', () => {
    const hybrid = makePayload({
      tf: '1m',
      bars: [{ t: 202612031010, o: 10050, h: 10075, l: 10050, c: 10075, v: 50_000 }],
      live: null,
    });
    const quote = makeQuote({
      source: 'arthara',
      lastPrice: 10125,
      asOf: Math.floor(Date.UTC(2026, 11, 3, 3, 11, 30) / 1000),
      minutes: [
        { t: 202612031010, o: 10050, h: 10100, l: 10050, c: 10100, v: 80_000 },
        { t: 202612031011, o: 10100, h: 10125, l: 10075, c: 10125, v: 40_000 },
      ],
    });
    const next = applyLiveQuoteToPayload(hybrid, quote);
    expect(next.bars).toEqual([
      { t: 202612031010, o: 10050, h: 10100, l: 10050, c: 10100, v: 80_000 },
      { t: 202612031011, o: 10100, h: 10125, l: 10075, c: 10125, v: 40_000 },
    ]);
    expect(next.live).toEqual({ date: 20261203, asOf: quote.asOf, source: 'realtime', vendor: 'arthara' });

    const empty = makePayload({ tf: '1m', bars: [], live: null });
    const boot = applyLiveQuoteToPayload(empty, quote);
    expect(boot.bars).toEqual(next.bars);
    expect(boot.live?.vendor).toBe('arthara');
  });

  it('ignores non-IDX symbols and mismatched codes', () => {
    const us = makePayload({ code: 'AAPL.US' });
    expect(applyLiveQuoteToPayload(us, makeQuote({ code: 'AAPL' }))).toBe(us);
    const other = makePayload({ code: 'BBRI' });
    expect(applyLiveQuoteToPayload(other, makeQuote({ code: 'BBCA' }))).toBe(other);
  });

  it('never marks a completed prior-day bar as live on the next morning before open or during a later day', () => {
    const dec8Final = makePayload({
      code: 'IRSX',
      tf: 'D',
      bars: [{ t: 20261208, o: 244, h: 260, l: 240, c: 258, v: 39_280_000 }],
      live: null,
    });
    const dec8Quote = makeQuote({
      code: 'IRSX',
      source: 'arthara',
      date: 20261208,
      asOf: Math.floor(Date.UTC(2026, 11, 8, 9, 0, 0) / 1000), // 16:00 WIB on Dec 8
      lastPrice: 258,
      open: 244,
      high: 260,
      low: 240,
    });
    // Dec 9 at 08:23 WIB (before IDX open)
    const dec9PreOpen = Date.UTC(2026, 11, 9, 1, 23, 0);
    expect(applyLiveQuoteToPayload(dec8Final, dec8Quote, dec9PreOpen)).toBe(dec8Final);
    // Dec 9 at 10:15 WIB (session open, stock has not traded today yet so replay is still Dec 8)
    const dec9Open = Date.UTC(2026, 11, 9, 3, 15, 0);
    expect(applyLiveQuoteToPayload(dec8Final, dec8Quote, dec9Open)).toBe(dec8Final);
    // Even without nowMs, a quote whose asOf fell on a later WIB day than its session date is ignored
    const forgedAsOf = { ...dec8Quote, asOf: Math.floor(dec9PreOpen / 1000) };
    expect(applyLiveQuoteToPayload(dec8Final, forgedAsOf)).toBe(dec8Final);
    // Pre-open quote stamped with today's date before 09:00 WIB must not fabricate a live candle
    const preOpenQuote = makeQuote({
      code: 'IRSX',
      source: 'arthara',
      date: 20261209,
      asOf: Math.floor(dec9PreOpen / 1000),
      lastPrice: 258,
    });
    expect(applyLiveQuoteToPayload(dec8Final, preOpenQuote, dec9PreOpen)).toBe(dec8Final);
    // Once Dec 9 session is open and a Dec 9 quote arrives, Dec 8 stays final and Dec 9 appends as live
    const dec9Quote = makeQuote({
      code: 'IRSX',
      source: 'arthara',
      date: 20261209,
      asOf: Math.floor(dec9Open / 1000),
      lastPrice: 262,
      open: 260,
      high: 264,
      low: 258,
    });
    const liveDec9 = applyLiveQuoteToPayload(dec8Final, dec9Quote, dec9Open);
    expect(liveDec9.bars).toHaveLength(2);
    expect(liveDec9.bars[0].t).toBe(20261208);
    expect(liveDec9.bars[1]).toMatchObject({ t: 20261209, c: 262 });
    expect(liveDec9.live).toMatchObject({ date: 20261209, source: 'realtime', vendor: 'arthara' });
  });

  it('keeps an already-finalized EOD bar solid after 16:30 WIB close while still allowing un-synced today close', () => {
    const dec8AfterClose = Date.UTC(2026, 11, 8, 10, 30, 0); // 17:30 WIB on Dec 8
    const dec8Quote = makeQuote({
      code: 'IRSX',
      source: 'arthara',
      date: 20261208,
      asOf: Math.floor(Date.UTC(2026, 11, 8, 9, 15, 0) / 1000), // 16:15 WIB on Dec 8
      lastPrice: 258,
    });
    // EOD sync already stored Dec 8 (live === null): do not turn it back into a hollow live bar
    const synced = makePayload({
      code: 'IRSX',
      tf: 'D',
      bars: [{ t: 20261208, o: 244, h: 260, l: 240, c: 258, v: 39_280_000 }],
      live: null,
    });
    expect(applyLiveQuoteToPayload(synced, dec8Quote, dec8AfterClose)).toBe(synced);
    // EOD sync has not run yet (only through Dec 7): still appends today's session bar
    const unsynced = makePayload({
      code: 'IRSX',
      tf: 'D',
      bars: [{ t: 20261207, o: 240, h: 250, l: 238, c: 242, v: 20_000_000 }],
      live: null,
    });
    const overlaid = applyLiveQuoteToPayload(unsynced, dec8Quote, dec8AfterClose);
    expect(overlaid.bars).toHaveLength(2);
    expect(overlaid.bars[1].t).toBe(20261208);
  });

  it('keeps a crypto quote live on its own clock around the clock and across the WIB and UTC days', () => {
    const sun1 = Date.parse('2026-12-20T01:00:00+07:00'); // Sunday 01:00 WIB = Saturday 18:00 UTC
    const q = makeQuote({ code: 'BTC-USD', source: 'binance', date: 20261219, asOf: sun1 / 1000 - 60 });
    expect(isSessionQuote(q, sun1)).toBe(true);
    expect(isSessionQuote({ ...q, asOf: sun1 / 1000 - 120 }, sun1)).toBe(true);
    expect(isSessionQuote({ ...q, asOf: sun1 / 1000 - 121 }, sun1)).toBe(false);
    expect(isSessionQuote({ ...q, asOf: sun1 / 1000 - 121 })).toBe(true);
    // An IDX quote keeps its WIB session: Sunday 01:00 is closed.
    const idx = makeQuote({ date: 20261220, asOf: sun1 / 1000 - 60 });
    expect(isSessionQuote(idx, sun1)).toBe(false);
    const tue = Date.parse('2026-12-15T10:00:00+07:00');
    expect(isSessionQuote(makeQuote({ date: 20261215, asOf: tue / 1000 - 60 }), tue)).toBe(true);
  });
});
