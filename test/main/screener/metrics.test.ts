import { describe, expect, it } from 'vitest';
import { computeHistory, computeMetrics, metricsBasis, type DayRow, type IndexSeries } from '../../../src/main/screener/metrics';
import { NO_FLOW } from '../../../src/main/screener/flow-metrics';
import { HISTORY_LEN, SERIES_KEYS, type CompanySnapshot } from '../../../src/shared/screener';

/** `n` weekday-ish dates ending 2026-10-19, one per calendar day for simplicity (ymd arithmetic stays valid within a month run). */
function dates(n: number): number[] {
  const out: number[] = [];
  const d = new Date(Date.UTC(2026, 9, 19));
  for (let i = 0; i < n; i++) {
    out.unshift(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

const series = (ds: number[], close: (i: number) => number, over: Partial<DayRow> = {}): DayRow[] =>
  ds.map((date, i) => ({ date, high: close(i) * 1.01, low: close(i) * 0.99, close: close(i), adjClose: close(i), volume: 1000, ...over }));

const SNAP: CompanySnapshot = { code: 'TEST', name: 'Test Tbk', sector: 'Energy', industry: 'Coal', marketCap: 5e12, eps: 50, dividendYield: 0.04 };

describe('computeMetrics', () => {
  const ds = dates(300);
  const index: IndexSeries = { dates: ds, closes: ds.map(() => 7000) };

  it('carries the flow metrics, and nulls without them', () => {
    const bars = series(ds, () => 1000);
    expect(computeMetrics(bars, index, undefined).foreignNet1d).toBeNull();
    expect(computeMetrics(bars, index, undefined, metricsBasis('IDX'), { ...NO_FLOW, foreignNet1d: 5 }).foreignNet1d).toBe(5);
  });

  it('a flat stock on a flat index: zero returns, zero excess, price on its MAs', () => {
    const m = computeMetrics(series(ds, () => 1000), index, SNAP);
    expect(m).toMatchObject({ price: 1000, change1d: 0, change1w: 0, change1y: 0, rs6m: 0, vsMa20: 0, vsMa200: 0, volMa20: 1000, volRatio20: 1, trendPct60: 0, trendR2: 0 });
    expect(m.avgValue20).toBe(1000 * 1000);
  });

  it('trend channel metrics capture 60-day linear trend slope and fit (R²)', () => {
    const up = computeMetrics(series(ds, i => 1000 + i * 4), index, undefined);
    expect(up.trendPct60).toBeGreaterThan(10);
    expect(up.trendR2).toBeCloseTo(1, 5);
    const short = computeMetrics(series(ds.slice(-10), i => 100 + i), index, undefined);
    expect(short.trendPct60).toBeNull();
    expect(short.trendR2).toBeNull();
  });

  it('returns count index dates back, and excess return is over the index', () => {
    const up = series(ds, i => 1000 + i);   // +1 a day
    const idx: IndexSeries = { dates: ds, closes: ds.map((_, i) => 7000 + 7 * i) };
    const m = computeMetrics(up, idx, undefined);
    expect(m.change1d).toBeCloseTo((1299 / 1298 - 1) * 100, 6);
    expect(m.change1m).toBeCloseTo((1299 / 1278 - 1) * 100, 6);
    const idx1m = ((7000 + 7 * 299) / (7000 + 7 * 278) - 1) * 100;
    expect(m.rs1m).toBeCloseTo(m.change1m! - idx1m, 6);
    expect(m.fromHigh52w).toBeCloseTo((1299 / (1299 * 1.01) - 1) * 100, 6);
    expect(m.rsi14).toBe(100);
  });

  it('a stock that did not trade on the latest date has no volume today and no spike ratio, but keeps its returns', () => {
    const m = computeMetrics(series(ds.slice(0, -1), () => 500), index, undefined);
    expect(m).toMatchObject({ volume: 0, volRatio20: null, price: 500, change1w: 0 });
  });

  it('too little history leaves the long lookbacks and averages empty', () => {
    const m = computeMetrics(series(ds.slice(-30), () => 100), index, undefined);
    expect(m).toMatchObject({ change1m: 0, change3m: null, change1y: null, vsMa50: null, vsMa200: null, rs6m: null });
    expect(m.vsMa20).toBe(0);
  });

  it('adjusted closes drive returns, the raw close drives price, P/E and traded value', () => {
    // A 2:1 split 10 days ago: raw closes halve, adjusted closes stay flat at 500.
    const rows = ds.map((date, i) => {
      const raw = i < ds.length - 10 ? 1000 : 500;
      return { date, high: raw, low: raw, close: raw, adjClose: 500, volume: 2000 };
    });
    const m = computeMetrics(rows, index, SNAP);
    expect(m).toMatchObject({ price: 500, change1m: 0, change3m: 0, pe: 10, earningsYield: 10, dividendYield: 4, marketCap: 5e12 });
    expect(m.avgValue20).toBe(((10 * 1000 + 10 * 500) * 2000) / 20);
  });

  it('a loss-making company has no P/E but a negative earnings yield; no snapshot leaves every fundamental empty', () => {
    expect(computeMetrics(series(ds, () => 200), index, { ...SNAP, eps: -20 })).toMatchObject({ pe: null, earningsYield: -10 });
    expect(computeMetrics(series(ds, () => 200), index, undefined))
      .toMatchObject({ marketCap: null, eps: null, pe: null, earningsYield: null, dividendYield: null });
  });

  it('year to date is measured from the last close of the previous year', () => {
    const m = computeMetrics(series(ds, i => (ds[i] < 20260101 ? 800 : 1000)), index, undefined);
    expect(m.changeYtd).toBeCloseTo(25, 6);
  });
});

describe('levels', () => {
  const ds = dates(300);
  const index: IndexSeries = { dates: ds, closes: ds.map(() => 7000) };

  it('SMA levels average the last n closes; volume MAs the last n volumes', () => {
    const m = computeMetrics(series(ds, i => 1000 + i).map((r, i) => ({ ...r, volume: i })), index, undefined);
    expect(m.sma5).toBeCloseTo(1297, 6);
    expect(m.sma200).toBeCloseTo(1199.5, 6);
    expect(m.volMa5).toBeCloseTo(297, 6);
    expect(m.volMa50).toBeCloseTo(274.5, 6);
  });

  it("SMA levels are in today's quoted price after a split", () => {
    // A 2:1 split 10 bars ago: raw 1000 then 500, adjusted flat at 500.
    const rows = ds.map((date, i) => { const raw = i < ds.length - 10 ? 1000 : 500; return { date, high: raw, low: raw, close: raw, adjClose: 500, volume: 1 }; });
    const m = computeMetrics(rows, index, undefined);
    expect(m.price).toBe(500);
    expect(m.sma20).toBeCloseTo(500, 6);
  });

  it('short history leaves the long levels empty', () => {
    const m = computeMetrics(series(ds.slice(-30), () => 100), index, undefined);
    expect(m).toMatchObject({ sma20: 100, sma50: null, sma200: null, volMa50: null });
  });
});

describe('computeHistory', () => {
  const ds = dates(300);
  const index: IndexSeries = { dates: ds, closes: ds.map(() => 7000) };

  it('holds the last 11 bars, oldest first, ending on the metric', () => {
    const s = series(ds, i => 1000 + i);
    const h = computeHistory(s), m = computeMetrics(s, index, undefined);
    for (const k of SERIES_KEYS) expect(h[k]).toHaveLength(HISTORY_LEN);
    expect(h.price).toEqual(Array.from({ length: 11 }, (_, i) => 1289 + i));
    expect(h.sma20.at(-1)).toBeCloseTo(m.sma20!, 6);
    expect(h.rsi14.at(-1)).toBeCloseTo(m.rsi14!, 6);
    expect(h.volMa20.at(-1)).toBeCloseTo(m.volMa20!, 6);
    expect(h.volume.at(-1)).toBe(1000);
  });

  it('a split inside the window leaves price and SMAs continuous (no fake cross)', () => {
    const rows = ds.map((date, i) => { const raw = i < ds.length - 5 ? 1000 : 500; return { date, high: raw, low: raw, close: raw, adjClose: 500, volume: 1 }; });
    const h = computeHistory(rows);
    expect(h.price).toEqual(Array(11).fill(500));
    expect(h.sma5.every(v => v !== null && Math.abs(v - 500) < 1e-9)).toBe(true);
  });

  it('bars too early for a value hold null, and a short series is padded at the front with null', () => {
    const h = computeHistory(series(ds.slice(-25), () => 100));
    expect(h.sma20.slice(0, 5)).toEqual([null, null, null, null, null]);   // the window is bars 14..24; SMA 20 starts at bar 19
    expect(h.sma20.at(-1)).toBe(100);
    expect(computeHistory(series(ds.slice(-3), () => 100)).price).toEqual([...Array(8).fill(null), 100, 100, 100]);
  });
});

describe('crypto', () => {
  const ds = dates(400);
  const index: IndexSeries = { dates: ds, closes: ds.map(() => 70_000) };

  it('traded value is the volume itself, which is already in dollars; stocks still multiply the close by the shares', () => {
    const btc = series(ds, () => 77_775).map((r, i) => ({ ...r, volume: i % 2 === 0 ? 3e10 : 5e10 }));
    const shib = series(ds, () => 0.00001234).map(r => ({ ...r, volume: 2e8 }));
    expect(computeMetrics(btc, index, undefined, metricsBasis('CC')).avgValue20).toBeCloseTo(4e10, 0);
    expect(computeMetrics(shib, index, undefined, metricsBasis('CC')).avgValue20).toBeCloseTo(2e8, 0);
    expect(computeMetrics(btc, index, undefined, metricsBasis('US')).avgValue20).toBeCloseTo(77_775 * 4e10, -6);
    expect(computeMetrics(btc, index, undefined, metricsBasis('IDX')).avgValue20).toBeCloseTo(77_775 * 4e10, -6);
  });

  it('lookbacks count calendar days: 7, 30, 91, 182 and 365 bars; IDX and US keep 5, 21, 63, 126 and 252', () => {
    const up = series(ds, i => 1000 + i);
    const last = 1000 + ds.length - 1;
    const back = (n: number): number => (last / (last - n) - 1) * 100;
    const cc = computeMetrics(up, index, undefined, metricsBasis('CC'));
    expect(cc.change1d).toBeCloseTo(back(1), 6);
    expect(cc.change1w).toBeCloseTo(back(7), 6);
    expect(cc.change1m).toBeCloseTo(back(30), 6);
    expect(cc.change3m).toBeCloseTo(back(91), 6);
    expect(cc.change6m).toBeCloseTo(back(182), 6);
    expect(cc.change1y).toBeCloseTo(back(365), 6);
    expect(cc.rs1m).toBeCloseTo(back(30), 6);                 // the index is flat
    expect(cc.rs1y).toBeCloseTo(back(365), 6);
    for (const market of ['IDX', 'US'] as const) {
      const m = computeMetrics(up, index, undefined, metricsBasis(market));
      expect(m.change1w).toBeCloseTo(back(5), 6);
      expect(m.change1y).toBeCloseTo(back(252), 6);
      expect(m.rs3m).toBeCloseTo(back(63), 6);
    }
    expect(computeMetrics(up, index, undefined)).toEqual(computeMetrics(up, index, undefined, metricsBasis('IDX')));
  });
});
