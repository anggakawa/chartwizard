import { expect, it } from 'vitest';
import { INTRADAY, INTRADAY_TFS, SCAN_INTRADAY_TFS, isIntradayTf, isScanIntradayTf } from '../../src/shared/intraday';

it('lists the timeframes with Yahoo\'s limits', () => {
  expect(INTRADAY_TFS).toEqual(['1m', '5m', '15m', '30m', '1h', '4h']);
  expect(INTRADAY).toEqual({ '1m': { seconds: 60, days: 7 }, '5m': { seconds: 300, days: 59 }, '15m': { seconds: 900, days: 59 },
    '30m': { seconds: 1800, days: 59 }, '1h': { seconds: 3600, days: 729 }, '4h': { seconds: 14400, days: 729 } });
  expect([isIntradayTf('15m'), isIntradayTf('D'), isIntradayTf('2m'), isIntradayTf(15), isIntradayTf('toString')]).toEqual([true, false, false, false, false]);
});

it('names the timeframes the Scanner scans', () => {
  expect(SCAN_INTRADAY_TFS).toEqual(['1h', '4h']);
  expect(['1h', '4h', '15m', 'D', 4, 'toString'].map(isScanIntradayTf)).toEqual([true, true, false, false, false, false]);
});
