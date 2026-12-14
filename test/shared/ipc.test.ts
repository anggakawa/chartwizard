import { expect, it } from 'vitest';
import { INVOKE_CHANNELS, isChartTf, STATUS_EVENT, TF_LABEL } from '../../src/shared/ipc';

it('every invoke channel is unique and namespaced', () => {
  const ch = Object.values(INVOKE_CHANNELS);
  expect(new Set(ch).size).toBe(ch.length);
  expect(ch.every(c => /^[a-z]+:[a-z-]+$/.test(c))).toBe(true);
  expect(ch).not.toContain(STATUS_EVENT);
});

it('the intraday scan is started and stopped on its own scanner channels', () => {
  expect([INVOKE_CHANNELS.scanIntraday, INVOKE_CHANNELS.stopIntradayScan]).toEqual(['scanner:scan-intraday', 'scanner:stop-intraday']);
});

it('the fundamentals source is set on its own channel', () => {
  expect(INVOKE_CHANNELS.setFundamentalsSource).toBe('fundamentals:set-source');
});

it('labels every chart timeframe and recognises them', () => {
  expect(TF_LABEL).toEqual({ D: '1D', W: '1W', '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h' });
  expect([isChartTf('D'), isChartTf('W'), isChartTf('4h'), isChartTf('M'), isChartTf(null)]).toEqual([true, true, true, false, false]);
});
