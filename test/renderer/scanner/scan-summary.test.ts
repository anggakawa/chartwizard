import { describe, expect, it } from 'vitest';
import { SCAN_ABORTED, SCAN_NOTHING, SCAN_SYNC_TITLE } from '../../../src/renderer/copy';
import { fmtRp } from '../../../src/renderer/format';
import { scanControls, scanOutcomeMessage, scanSummary } from '../../../src/renderer/scanner/scan-summary';
import type { IntradayScanInfo, IntradayScanOutcome } from '../../../src/shared/ipc';

// `at` is 12:05 WIB on 2026-11-10; NOW is later that day
const AT = Date.parse('2026-11-10T05:05:00Z') / 1000, NOW = new Date('2026-11-10T07:00:00Z');
const info = (o: Partial<IntradayScanInfo> = {}): IntradayScanInfo =>
  ({ at: AT, minAvgValue: 5e9, total: 187, scanned: 185, failed: 2, ended: 'done', current: true, ...o });
const RP5 = fmtRp(5e9), RP1 = fmtRp(1e9);

it('says there is no scan yet, with the floor a scan would use', () => {
  expect(scanSummary('1h', null, 5e9, NOW)).toBe(`No 1h scan yet. One runs after each sync, or press Scan 1h for stocks trading ${RP5} a day and up.`);
  expect(scanSummary('4h', null, 0, NOW)).toBe(`No 4h scan yet. One runs after each sync, or press Scan 4h for stocks trading ${RP1} a day and up.`);
});
it('describes a finished scan', () => {
  expect(scanSummary('1h', info(), 5e9, NOW)).toBe(`Scanned 12:05 WIB · 187 stocks at ${RP5} a day and up · 2 failed`);
  expect(scanSummary('1h', info({ scanned: 187, failed: 0 }), 5e9, NOW)).toBe(`Scanned 12:05 WIB · 187 stocks at ${RP5} a day and up`);
});
it('describes a scan that stopped or was cut off', () => {
  expect(scanSummary('1h', info({ ended: 'stopped', scanned: 148, failed: 2 }), 5e9, NOW)).toBe(`Scan stopped at 150 of 187 stocks · 12:05 WIB · ${RP5} a day and up`);
  expect(scanSummary('1h', info({ ended: 'aborted', scanned: 145, failed: 5 }), 5e9, NOW)).toBe(`Yahoo Finance stopped answering at 150 of 187 stocks · 12:05 WIB · ${RP5} a day and up`);
});
it('dates a scan from an earlier WIB day', () => {
  expect(scanSummary('1h', info({ failed: 0, scanned: 187 }), 5e9, new Date('2026-11-11T02:00:00Z'))).toBe(`Scanned 2026-11-10 12:05 WIB · 187 stocks at ${RP5} a day and up`);
});
it('asks for a new scan after the pattern settings changed, and notes a box below the scanned floor', () => {
  expect(scanSummary('4h', info({ current: false }), 5e9, NOW)).toBe('The last 4h scan was made with other pattern settings or an older app version. Scan again.');
  expect(scanSummary('1h', info({ failed: 0, scanned: 187 }), 2e9, NOW)).toBe(`Scanned 12:05 WIB · 187 stocks at ${RP5} a day and up · Stocks under ${RP5} are not scanned yet`);
  expect(scanSummary('1h', info({ failed: 0, scanned: 187 }), 8e9, NOW)).toBe(`Scanned 12:05 WIB · 187 stocks at ${RP5} a day and up`);
});
it('notes a box below the scanned floor on a stopped or aborted scan too', () => {
  const note = ` · Stocks under ${RP5} are not scanned yet`;
  expect(scanSummary('1h', info({ ended: 'stopped', scanned: 148 }), 2e9, NOW)).toBe(`Scan stopped at 150 of 187 stocks · 12:05 WIB · ${RP5} a day and up${note}`);
  expect(scanSummary('1h', info({ ended: 'aborted', scanned: 145, failed: 5 }), 2e9, NOW)).toBe(`Yahoo Finance stopped answering at 150 of 187 stocks · 12:05 WIB · ${RP5} a day and up${note}`);
});
describe('scanControls', () => {
  const idle = { running: false, tf: null, done: 0, total: 0 } as const;
  const run = (tf: '1h' | '4h') => ({ running: true, tf, done: 12, total: 187 });

  const STOP = { label: 'Stop', disabled: false };

  it('offers Scan when idle, disabled while a sync runs, the box is invalid or the scan is starting', () => {
    expect(scanControls('1h', idle, false, true, false, false)).toEqual({ scan: { label: 'Scan 1h', disabled: false, title: undefined }, stop: null, progress: null });
    expect(scanControls('4h', idle, true, true, false, false)).toEqual({ scan: { label: 'Scan 4h', disabled: true, title: SCAN_SYNC_TITLE }, stop: null, progress: null });
    expect(scanControls('1h', idle, false, false, false, false)?.scan).toEqual({ label: 'Scan 1h', disabled: true, title: undefined });
    expect(scanControls('1h', idle, false, true, true, false)?.scan).toEqual({ label: 'Scan 1h', disabled: true, title: undefined });
  });
  it('puts Stop in the place of Scan while a scan of this timeframe runs', () => {
    expect(scanControls('1h', run('1h'), false, true, true, false)).toEqual({ scan: null, stop: STOP, progress: 'Scanning 12 of 187' });
  });
  it('names a scan of the other timeframe, with Scan disabled and Stop beside it', () => {
    expect(scanControls('1h', run('4h'), false, true, false, false)).toEqual({
      scan: { label: 'Scan 1h', disabled: true, title: 'A scan is already running.' }, stop: STOP, progress: 'Scanning 4h: 12 of 187',
    });
  });
  it('on 1D and 1W shows a running scan and Stop, never Scan, and nothing when idle', () => {
    for (const tf of ['D', 'W'] as const) {
      expect(scanControls(tf, run('1h'), false, true, false, false)).toEqual({ scan: null, stop: STOP, progress: 'Scanning 1h: 12 of 187' });
      expect(scanControls(tf, run('4h'), true, false, false, true)).toEqual({
        scan: null, stop: { label: 'Stopping…', disabled: true }, progress: 'Scanning 4h: 12 of 187',
      });
      expect(scanControls(tf, idle, false, true, false, false)).toBeNull();
      expect(scanControls(tf, idle, false, true, false, true)).toBeNull();
    }
  });
  it('reads Stopping… and is disabled once Stop is pressed, until the scan ends', () => {
    expect(scanControls('1h', run('1h'), false, true, false, true)?.stop).toEqual({ label: 'Stopping…', disabled: true });
    expect(scanControls('1h', run('4h'), false, true, false, true)?.stop).toEqual({ label: 'Stopping…', disabled: true });
    expect(scanControls('1h', run('1h'), false, true, false, false)?.stop).toEqual(STOP);
    // the flag means nothing once no scan runs
    expect(scanControls('1h', idle, false, true, false, true)).toEqual(scanControls('1h', idle, false, true, false, false));
  });
});

describe('scanOutcomeMessage', () => {
  const out = (o: Partial<IntradayScanOutcome>): IntradayScanOutcome => ({ ended: 'done', scanned: 185, failed: 2, total: 187, ...o });

  it('reports a scan cut off by Yahoo, and one that fetched no stock', () => {
    expect(scanOutcomeMessage(out({ ended: 'aborted', scanned: 0, failed: 5 }))).toBe(SCAN_ABORTED);
    expect(scanOutcomeMessage(out({ ended: 'aborted', scanned: 40, failed: 5 }))).toBe(SCAN_ABORTED);
    expect(scanOutcomeMessage(out({ ended: 'done', scanned: 0, failed: 3, total: 3 }))).toBe(SCAN_NOTHING);
    expect(scanOutcomeMessage(out({ ended: 'stopped', scanned: 0, failed: 2 }))).toBe(SCAN_NOTHING);
  });
  it('says nothing about any other ending', () => {
    expect(scanOutcomeMessage(out({}))).toBeNull();
    expect(scanOutcomeMessage(out({ ended: 'stopped', scanned: 10, failed: 0 }))).toBeNull();
    expect(scanOutcomeMessage(out({ ended: 'stopped', scanned: 0, failed: 0 }))).toBeNull();
    expect(scanOutcomeMessage(out({ ended: 'done', scanned: 0, failed: 0, total: 0 }))).toBeNull();
  });
});

it('compares WIB days, not UTC days', () => {
  // 23:30 WIB on 2026-11-10 is 16:30Z; 00:30 WIB on 11-11 is 17:30Z the same UTC day
  const at = Date.parse('2026-11-10T16:30:00Z') / 1000;
  expect(scanSummary('1h', info({ at, failed: 0, scanned: 187 }), 5e9, new Date('2026-11-10T17:30:00Z'))).toBe(`Scanned 2026-11-10 23:30 WIB · 187 stocks at ${RP5} a day and up`);
});
