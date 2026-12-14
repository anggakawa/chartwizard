import { describe, expect, it } from 'vitest';
import { ADDON_INTRADAY_MAX_PAGES, addonIntraday, aggregateTo4h } from '../../../src/main/arthara-addon/intraday';
import { RelayError, type RelayClient } from '../../../src/main/arthara-addon/relay-client';
import { bucketMinuteKey } from '../../../src/shared/live-feed';
import type { Bar } from '../../../src/shared/types';

/** 08:00 UTC on Tue 17 Nov 2026 is 15:00 WIB. */
const NOW = new Date('2026-11-17T08:00:00Z');

type Call = { path: string; query: Record<string, string> };
type Answer = { status: number; body: unknown };

const unused = (): Promise<never> => Promise.reject(new Error('unused'));

function fakeRelay(answer: (c: Call, n: number) => Answer) {
  const calls: Call[] = [];
  const relay: RelayClient = {
    link: unused,
    status: unused,
    get: async (path, query) => { calls.push({ path, query }); return answer({ path, query }, calls.length); },
  };
  return { relay, calls };
}

const row = (iso: string, o: number, h: number, l: number, c: number, volume: number) => ({ ts: iso, open: o, high: h, low: l, close: c, volume });
const page = (rows: unknown[], next: string | null) => ({ status: 200, body: { data: rows, meta: { next_cursor: next } } });

/** The 1h bars of one WIB session (09:00 to 14:00 WIB, as UTC opens 02:00 to 07:00) and the next morning's first. */
const HOURLY = [
  row('2026-11-16T02:00:00Z', 100, 110, 95, 105, 1000), row('2026-11-16T03:00:00Z', 105, 120, 100, 118, 2000),
  row('2026-11-16T04:00:00Z', 118, 119, 90, 92, 3000), row('2026-11-16T06:30:00Z', 92, 99, 91, 98, 4000),
  row('2026-11-16T07:00:00Z', 98, 101, 97, 100, 500), row('2026-11-17T02:00:00Z', 100, 103, 99, 102, 700),
];

describe('addonIntraday', () => {
  it('pages until next_cursor is null, sending the cursor and the interval', async () => {
    const { relay, calls } = fakeRelay((_c, n) => (n === 1 ? page(HOURLY.slice(0, 3), 'c2') : n === 2 ? page(HOURLY.slice(3, 5), 'c3') : page(HOURLY.slice(5), null)));
    const r = await addonIntraday(relay, 'BBCA', '15m', () => NOW);
    expect(calls).toHaveLength(3);
    expect(calls.map(c => c.query.cursor)).toEqual([undefined, 'c2', 'c3']);
    expect(calls[0]).toEqual({ path: '/v1/prices/intraday', query: expect.objectContaining({ ticker: 'BBCA', interval: '15m', limit: '5000' }) });
    expect(r.bars).toHaveLength(6);
    // The open in UTC becomes the minute key on the WIB wall clock: 02:00 UTC is 09:00 WIB.
    expect(r.bars[0]).toEqual({ t: 202611160900, o: 100, h: 110, l: 95, c: 105, v: 1000 });
    expect(r.bars.at(-1)!.t).toBe(202611170900);
    expect(r.asOf).toBeNull();
  });

  it('stops when meta.next_cursor is absent, and asks for the timeframe\'s days', async () => {
    const { relay, calls } = fakeRelay(() => ({ status: 200, body: { data: HOURLY, meta: {} } }));
    await addonIntraday(relay, 'BBCA', '5m', () => NOW);
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toMatchObject({ from: '2026-09-19', to: '2026-11-17', interval: '5m' });   // 59 days back, in WIB dates
  });

  it('stops at the page cap when the cursor never ends', async () => {
    const { relay, calls } = fakeRelay((_c, n) => page([row(`2026-11-16T02:${String(n % 60).padStart(2, '0')}:00Z`, 1, 2, 1, 2, 3)], `c${n}`));
    const r = await addonIntraday(relay, 'BBCA', '5m', () => NOW);
    expect(ADDON_INTRADAY_MAX_PAGES).toBe(50);
    expect(calls).toHaveLength(ADDON_INTRADAY_MAX_PAGES);
    expect(r.bars.length).toBeGreaterThan(0);
  });

  it('keeps the later of two rows for one minute and sorts oldest first', async () => {
    const { relay } = fakeRelay(() => page([HOURLY[1], HOURLY[0], row('2026-11-16T02:00:00Z', 1, 2, 1, 2, 9)], null));
    const r = await addonIntraday(relay, 'BBCA', '1h', () => NOW);
    expect(r.bars.map(b => [b.t, b.v])).toEqual([[202611160900, 9], [202611161000, 2000]]);
  });

  it('skips rows with no price or time, and reads opened_at and Unix seconds as well as ts', async () => {
    const { relay } = fakeRelay(() => page([
      { opened_at: '2026-11-16T02:00:00Z', ticker: 'BBCA', open: 8975, high: 9025, low: 8950, close: 9000, volume: 6140300, currency: 'IDR' },
      { ts: 'nope', open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { ts: '2026-11-16T02:00:00Z', open: null, high: 1, low: 1, close: 1, volume: 1 },
      { ts: Date.UTC(2026, 10, 16, 3) / 1000, open: 1, high: 2, low: 1, close: 2, volume: 5 },
    ], null));
    expect((await addonIntraday(relay, 'BBCA', '1h', () => NOW)).bars).toEqual([
      { t: 202611160900, o: 8975, h: 9025, l: 8950, c: 9000, v: 6140300 },
      { t: 202611161000, o: 1, h: 2, l: 1, c: 2, v: 5 },
    ]);
  });

  it('rejects the IDX composite index before calling the relay', async () => {
    const { relay, calls } = fakeRelay(() => page([], null));
    await expect(addonIntraday(relay, 'JKSE.INDX', '15m', () => NOW)).rejects.toThrow('Arthara live (add-on) intraday bars cover IDX stocks only');
    expect(calls).toHaveLength(0);
  });

  it('rejects 1m before calling the relay because Arthara REST history starts at 5m', async () => {
    const { relay, calls } = fakeRelay(() => page([], null));
    await expect(addonIntraday(relay, 'BBCA', '1m', () => NOW)).rejects.toThrow('Arthara live (add-on) intraday history starts at 5m');
    expect(calls).toHaveLength(0);
  });

  it('rejects with the RelayError the relay raised', async () => {
    const relay: RelayClient = { link: unused, status: unused, get: () => Promise.reject(new RelayError('network_error')) };
    await expect(addonIntraday(relay, 'BBCA', '1h', () => NOW)).rejects.toMatchObject({ name: 'RelayError', code: 'network_error' });
  });

  it('rejects a refusal as a RelayError carrying its status and error code', async () => {
    const { relay } = fakeRelay(() => ({ status: 402, body: { error: { code: 'plan_upgrade_required', message: 'x' } } }));
    await expect(addonIntraday(relay, 'BBCA', '1h', () => NOW)).rejects.toMatchObject({ name: 'RelayError', code: 'plan_upgrade_required', status: 402 });
  });

  it('rejects a body of an unexpected shape as a RelayError', async () => {
    const { relay } = fakeRelay(() => ({ status: 200, body: { nope: true } }));
    await expect(addonIntraday(relay, 'BBCA', '1h', () => NOW)).rejects.toMatchObject({ name: 'RelayError', code: 'format' });
  });

  it('4h is built from 1h, asking the relay for 1h over the 4h days', async () => {
    const { relay, calls } = fakeRelay(() => page(HOURLY, null));
    const r = await addonIntraday(relay, 'BBCA', '4h', () => NOW);
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toMatchObject({ interval: '1h', from: '2024-11-18' });         // 729 days back
    const hourly = (await addonIntraday(fakeRelay(() => page(HOURLY, null)).relay, 'BBCA', '1h', () => NOW)).bars;
    expect(r.bars).toEqual(aggregateTo4h(hourly));
  });
});

describe('aggregateTo4h', () => {
  const hourly: Bar[] = [
    { t: 202611160900, o: 100, h: 110, l: 95, c: 105, v: 1000 }, { t: 202611161000, o: 105, h: 120, l: 100, c: 118, v: 2000 },
    { t: 202611161100, o: 118, h: 119, l: 90, c: 92, v: 3000 }, { t: 202611161330, o: 92, h: 99, l: 91, c: 98, v: 4000 },
    { t: 202611161400, o: 98, h: 101, l: 97, c: 100, v: 500 }, { t: 202611170900, o: 100, h: 103, l: 99, c: 102, v: 700 },
  ];
  it('groups by the 4h grid the live bars use (09:00 and 13:00 WIB)', () => {
    const starts = [...new Set(hourly.map(b => bucketMinuteKey(b.t, '4h')))];
    expect(aggregateTo4h(hourly).map(b => b.t)).toEqual(starts);
    expect(aggregateTo4h(hourly)).toEqual([
      { t: 202611160900, o: 100, h: 120, l: 90, c: 92, v: 6000 },
      { t: 202611161300, o: 92, h: 101, l: 91, c: 100, v: 4500 },
      { t: 202611170900, o: 100, h: 103, l: 99, c: 102, v: 700 },
    ]);
  });
});
