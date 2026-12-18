import { describe, expect, it } from 'vitest';
import { aggregateBars, completedBars, fromStore, storedBaseOf } from '../../../src/main/intraday/bars';
import type { IntradayTf, StoredTf } from '../../../src/shared/intraday';
import type { Bar } from '../../../src/shared/types';

const bar = (t: number, o: number, h: number, l: number, c: number, v: number): Bar => ({ t, o, h, l, c, v });

const FIFTEEN = [
  bar(202612180900, 100, 102, 99, 101, 10),
  bar(202612180905, 101, 105, 100, 104, 20),
  bar(202612180910, 104, 104, 98, 99, 30),
];

const HOURLY = [
  bar(202611160900, 100, 110, 95, 105, 1000), bar(202611161000, 105, 120, 100, 118, 2000),
  bar(202611161100, 118, 119, 90, 92, 3000), bar(202611161330, 92, 99, 91, 98, 4000),
  bar(202611161400, 98, 101, 97, 100, 500), bar(202611170900, 100, 103, 99, 102, 700),
];

describe('storedBaseOf', () => {
  it('maps every timeframe', () => {
    const table: [IntradayTf, StoredTf | null][] = [
      ['1m', null], ['5m', '5m'], ['15m', '5m'], ['30m', '5m'], ['1h', '1h'], ['4h', '1h'],
    ];
    for (const [tf, base] of table) expect(storedBaseOf(tf)).toBe(base);
  });
});

describe('aggregateBars', () => {
  it('builds 15m from 5m', () => {
    expect(aggregateBars(FIFTEEN, '15m')).toEqual([bar(202612180900, 100, 105, 98, 99, 60)]);
  });

  it('builds 4h from 1h on the 09:00 and 13:00 grid', () => {
    expect(aggregateBars(HOURLY, '4h')).toEqual([
      bar(202611160900, 100, 120, 90, 92, 6000),
      bar(202611161300, 92, 101, 91, 100, 4500),
      bar(202611170900, 100, 103, 99, 102, 700),
    ]);
  });

  it('sorts unsorted input without changing it', () => {
    const unsorted = [FIFTEEN[2], FIFTEEN[0], FIFTEEN[1]];
    expect(aggregateBars(unsorted, '15m')).toEqual([bar(202612180900, 100, 105, 98, 99, 60)]);
    expect(unsorted).toEqual([FIFTEEN[2], FIFTEEN[0], FIFTEEN[1]]);
  });

  it('returns ascending copies for a stored timeframe without bucketing', () => {
    const stored = [HOURLY[1], HOURLY[0]];
    const out = aggregateBars(stored, '1h');
    expect(out).toEqual([HOURLY[0], HOURLY[1]]);
    expect(out).not.toBe(stored);
    expect(out[0]).not.toBe(stored[1]);
  });
});

describe('completedBars', () => {
  it('drops the forming bar', () => {
    const bars = [bar(202612180900, 100, 102, 99, 101, 10), bar(202612180905, 101, 105, 100, 104, 20)];
    const now = new Date('2026-12-18T02:07:00Z'); // 09:07 WIB
    expect(completedBars(bars, '5m', now)).toEqual([bars[0]]);
  });
});

describe('fromStore', () => {
  it('copies stored bars when the timeframe is stored', () => {
    const out = fromStore(FIFTEEN, '5m');
    expect(out).toEqual(FIFTEEN);
    expect(out).not.toBe(FIFTEEN);
    expect(out[0]).not.toBe(FIFTEEN[0]);
  });

  it('aggregates from the stored base for a larger timeframe', () => {
    expect(fromStore(FIFTEEN, '15m')).toEqual([bar(202612180900, 100, 105, 98, 99, 60)]);
    expect(fromStore(HOURLY, '4h')).toEqual(aggregateBars(HOURLY, '4h'));
  });

  it('returns nothing for 1m', () => {
    expect(fromStore(FIFTEEN, '1m')).toEqual([]);
  });
});
