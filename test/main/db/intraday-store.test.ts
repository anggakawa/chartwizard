import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  allSeries, getStoreStamp, INTRADAY_STORE_MIGRATIONS, markSeries, openIntradayStoreDb, readStoredBars, replaceSeries, seriesInfo,
  setStoreStamp, storeSummary, upsertBars,
} from '../../../src/main/db/intraday-store';
import type { Db } from '../../../src/main/db/open';
import type { Bar } from '../../../src/shared/types';

const bar = (t: number, c = 100): Bar => ({ t, o: c, h: c + 1, l: c - 1, c, v: 1000 });

let store: Db;
beforeEach(() => {
  store = openIntradayStoreDb(':memory:');
});

describe('intraday.sqlite', () => {
  it('upsertBars stores bars and keeps first_t/last_t', () => {
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900), bar(202612180905, 101)]);
    expect(readStoredBars(store, 'BBCA', '5m')).toEqual([bar(202612180900), bar(202612180905, 101)]);
    expect(seriesInfo(store, 'BBCA', '5m')).toEqual({
      code: 'BBCA', tf: '5m', source: 'arthara', firstT: 202612180900, lastT: 202612180905, complete: false, toppedUpAt: null,
    });
  });

  it('upsertBars replaces a bar at the same time', () => {
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900, 100)]);
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900, 101)]);
    const bars = readStoredBars(store, 'BBCA', '5m');
    expect(bars).toHaveLength(1);
    expect(bars[0].c).toBe(101);
  });

  it('upsertBars refuses a second source for a series', () => {
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900)]);
    expect(() => upsertBars(store, 'BBCA', '5m', 'yahoo', [bar(202612180905)])).toThrow(/source/i);
    expect(seriesInfo(store, 'BBCA', '5m')?.source).toBe('arthara');
    expect(readStoredBars(store, 'BBCA', '5m')).toEqual([bar(202612180900)]);
  });

  it('upsertBars with no bars records the series without writing any', () => {
    upsertBars(store, 'TLKM', '5m', 'arthara', []);
    expect(seriesInfo(store, 'TLKM', '5m')).toEqual({
      code: 'TLKM', tf: '5m', source: 'arthara', firstT: null, lastT: null, complete: false, toppedUpAt: null,
    });
    expect(readStoredBars(store, 'TLKM', '5m')).toEqual([]);
  });

  it('replaceSeries removes bars and the series row', () => {
    upsertBars(store, 'BBCA', '5m', 'yahoo', [bar(202612180900), bar(202612180905)]);
    upsertBars(store, 'BBCA', '1h', 'yahoo', [bar(202612180900)]);
    replaceSeries(store, 'BBCA', '5m', 'arthara');
    expect(readStoredBars(store, 'BBCA', '5m')).toEqual([]);
    expect(seriesInfo(store, 'BBCA', '5m')).toBeNull();
    expect(readStoredBars(store, 'BBCA', '1h')).toEqual([bar(202612180900)]);
  });

  it('readStoredBars honours from/to inclusively', () => {
    const bars = [bar(202612180900), bar(202612180905), bar(202612180910), bar(202612180915)];
    upsertBars(store, 'BBCA', '5m', 'arthara', bars);
    expect(readStoredBars(store, 'BBCA', '5m', { from: 202612180905, to: 202612180910 })).toEqual([bars[1], bars[2]]);
    expect(readStoredBars(store, 'BBCA', '5m', { from: 202612180910 })).toEqual([bars[2], bars[3]]);
    expect(readStoredBars(store, 'BBCA', '5m', { to: 202612180905 })).toEqual([bars[0], bars[1]]);
    expect(readStoredBars(store, 'BBCA', '5m')).toEqual(bars);
    expect(readStoredBars(store, 'BBCA', '1h')).toEqual([]);
  });

  it('storeSummary counts codes, the first day and series per source', () => {
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900)]);
    upsertBars(store, 'BBCA', '1h', 'arthara', [bar(202612170900)]);
    upsertBars(store, 'TLKM', '5m', 'yahoo', [bar(202612180900)]);
    expect(storeSummary(store)).toEqual({ stocks: 2, firstDay: 20261217, firstDays: { '5m': 20261218, '1h': 20261217 }, sources: { arthara: 2, yahoo: 1 } });
    expect(storeSummary(openIntradayStoreDb(':memory:'))).toEqual({ stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null }, sources: { arthara: 0, yahoo: 0 } });
  });

  it('storeSummary gives the median first day per timeframe', () => {
    upsertBars(store, 'BBCA', '1h', 'arthara', [bar(201401020900)]);
    upsertBars(store, 'TLKM', '1h', 'arthara', [bar(201401020900)]);
    upsertBars(store, 'ASII', '1h', 'arthara', [bar(200902020900)]);
    expect(storeSummary(store).firstDays).toEqual({ '5m': null, '1h': 20140102 });
  });

  it('migrations set user_version to INTRADAY_STORE_MIGRATIONS.length', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-intraday-store-'));
    try {
      const db = openIntradayStoreDb(join(dir, 'intraday.sqlite'));
      expect(db.pragma('user_version', { simple: true })).toBe(INTRADAY_STORE_MIGRATIONS.length);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allSeries lists every stored series', () => {
    upsertBars(store, 'TLKM', '5m', 'yahoo', [bar(202612180900)]);
    upsertBars(store, 'BBCA', '1h', 'arthara', [bar(202612180900)]);
    expect(allSeries(store)).toEqual([
      { code: 'BBCA', tf: '1h', source: 'arthara', firstT: 202612180900, lastT: 202612180900, complete: false, toppedUpAt: null },
      { code: 'TLKM', tf: '5m', source: 'yahoo', firstT: 202612180900, lastT: 202612180900, complete: false, toppedUpAt: null },
    ]);
  });

  it('markSeries updates an existing series and ignores a missing one', () => {
    upsertBars(store, 'BBCA', '5m', 'arthara', [bar(202612180900)]);
    markSeries(store, 'BBCA', '5m', { complete: true });
    expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({ complete: true, toppedUpAt: null });
    markSeries(store, 'BBCA', '5m', { toppedUpAt: 202612181700 });
    expect(seriesInfo(store, 'BBCA', '5m')).toMatchObject({ complete: true, toppedUpAt: 202612181700 });
    markSeries(store, 'TLKM', '5m', { complete: true, toppedUpAt: 202612181700 });
    expect(seriesInfo(store, 'TLKM', '5m')).toBeNull();
  });

  it('keeps stamps', () => {
    expect(getStoreStamp(store, 'lastRun')).toBeNull();
    setStoreStamp(store, 'lastRun', '{"ended":"done"}');
    expect(getStoreStamp(store, 'lastRun')).toBe('{"ended":"done"}');
    setStoreStamp(store, 'lastRun', '{"ended":"stopped"}');
    expect(getStoreStamp(store, 'lastRun')).toBe('{"ended":"stopped"}');
  });
});
