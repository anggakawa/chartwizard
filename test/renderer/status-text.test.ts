import { expect, it } from 'vitest';
import type { AppStatus } from '../../src/shared/ipc';
import { statusSegments } from '../../src/renderer/status-text';

const S: AppStatus = { provider: 'eodhd', noticeAccepted: true, latestDate: 20261009, live: null, callsToday: 301, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: null, banner: null, addonIntraday: false, addonServes: false, engineVersion: '1.0.0',
  license: { state: 'active', paidUntil: null },
  update: { auto: true, current: '0.3.0', state: { kind: 'idle' } },
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 } };

it('idle: latest stored date and calls used today', () => {
  expect(statusSegments(S)).toEqual(['Data through 2026-10-09', 'API calls today: 301']);
});

it('shows sync and scan progress while they run', () => {
  expect(statusSegments({ ...S, latestDate: null, sync: { running: true, phase: 'backfill', done: 120, total: 950, apiCalls: 120 }, scan: { running: true, done: 300, total: 1900 } }))
    .toEqual(['No data yet', 'Sync (backfill) 120/950', 'Patterns 300/1900', 'API calls today: 301']);
});

it('shows an intraday scan while it runs, after the pattern rescan', () => {
  expect(statusSegments({ ...S, intradayScan: { running: true, tf: '1h', done: 64, total: 187 } }))
    .toEqual(['Data through 2026-10-09', 'Scan 1h 64/187', 'API calls today: 301']);
  expect(statusSegments({ ...S, scan: { running: true, done: 300, total: 1900 }, intradayScan: { running: true, tf: '4h', done: 0, total: 187 } }))
    .toEqual(['Data through 2026-10-09', 'Patterns 300/1900', 'Scan 4h 0/187', 'API calls today: 301']);
  expect(statusSegments({ ...S, intradayScan: { running: false, tf: '1h', done: 187, total: 187 } }))
    .toEqual(['Data through 2026-10-09', 'API calls today: 301']);
});

it('a sync that has not reported a phase yet shows no phase', () => {
  expect(statusSegments({ ...S, sync: { running: true, phase: null, done: 0, total: 0, apiCalls: 0 } }))
    .toEqual(['Data through 2026-10-09', 'Syncing…', 'API calls today: 301']);
});

it('names the delayed quote snapshot and its stock count, so its time is not read as the chart legend’s live candle', () => {
  const asOf = Date.parse('2026-10-12T06:27:00Z') / 1000;
  expect(statusSegments({ ...S, callsToday: 0, live: { date: 20261012, asOf, count: 905 } }))
    .toEqual(['Data through 2026-10-09', 'Delayed quotes 13:27 WIB · 905 stocks', 'API calls today: 0']);
});

it('names the foreign-flow phase in words', () => {
  expect(statusSegments({ ...S, sync: { running: true, phase: 'flow', done: 2, total: 15, apiCalls: 0 } }))
    .toEqual(['Data through 2026-10-09', 'Sync (Foreign flow) 2/15', 'API calls today: 301']);
});

it('shows a running Arthara run, after the backtest and before the intraday scan', () => {
  expect(statusSegments({ ...S, arthara: { running: true, calls: 40, done: 120, total: 281, lastAttempt: null, flowVersion: 0 } })).toContain('Arthara 120/281');
  expect(statusSegments({ ...S, arthara: { running: true, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 } })).toContain('Arthara…');
  expect(statusSegments({
    ...S, backtest: { running: true, done: 1, total: 2 }, intradayScan: { running: true, tf: '1h', done: 1, total: 2 },
    arthara: { running: true, calls: 1, done: 1, total: 3, lastAttempt: null, flowVersion: 0 },
  })).toEqual(['Data through 2026-10-09', 'Backtest 1/2', 'Arthara 1/3', 'Scan 1h 1/2', 'API calls today: 301']);
});

it('shows nothing of Arthara while no run is in flight', () => {
  expect(statusSegments({ ...S, arthara: { running: false, calls: 9, done: 5, total: 5, lastAttempt: null, flowVersion: 0 } }).some(s => s.startsWith('Arthara'))).toBe(false);
});

it('names a running backtest build, after the pattern rescan', () => {
  expect(statusSegments({ ...S, scan: { running: true, done: 300, total: 1900 }, backtest: { running: true, done: 312, total: 918 } }))
    .toEqual(['Data through 2026-10-09', 'Patterns 300/1900', 'Backtest 312/918', 'API calls today: 301']);
  expect(statusSegments(S).some(s => s.startsWith('Backtest'))).toBe(false);
  // A build that has not counted its stocks yet (or has none) shows nothing rather than "Backtest 0/0".
  expect(statusSegments({ ...S, backtest: { running: true, done: 0, total: 0 } }).some(s => s.startsWith('Backtest'))).toBe(false);
  expect(statusSegments({ ...S, backtest: { running: true, done: 0, total: 918 } })).toContain('Backtest 0/918');
});

it('shows a running Invezgo run, in sessions', () => {
  const run = (invezgo: Partial<AppStatus['invezgo']>): AppStatus => ({ ...S, invezgo: { ...S.invezgo, ...invezgo } });
  expect(statusSegments(run({ running: true, done: 3, total: 20 }))).toContain('Invezgo 3/20 sessions');
  expect(statusSegments(run({ running: true, done: 0, total: 19, calls: 1114 }))).toContain('Invezgo 0/19 sessions · 1,114 calls');
  expect(statusSegments(run({ running: true }))).toContain('Invezgo…');
  expect(statusSegments(run({ done: 5, total: 5 })).some(s => s.startsWith('Invezgo'))).toBe(false);
});
