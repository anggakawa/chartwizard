import { describe, expect, it } from 'vitest';
import { shouldStartInvezgo } from '../../../src/main/invezgo/trigger';
import type { InvezgoAttempt, InvezgoEnd } from '../../../src/shared/invezgo';

const NOW = new Date('2026-11-16T13:00:00Z'); // 20:00 WIB
const secs = (d: Date): number => Math.floor(d.getTime() / 1000);
const minutesAgo = (m: number): number => secs(NOW) - m * 60;
const attempt = (ended: InvezgoEnd, at: number, notReady: number | null = null): InvezgoAttempt =>
  ({ at, calls: 0, sessions: 0, missing: 1, notReady, ended, message: '' });
const base = { now: NOW, ready: true, mode: 'daily' as const, running: false, missing: [20261116], last: null, clearedAt: null };

describe('shouldStartInvezgo', () => {
  it('starts when a session is missing and nothing holds it back', () => {
    expect(shouldStartInvezgo(base)).toBe(true);
  });

  it.each([
    ['Invezgo is not the active source or has no ready key', { ready: false }],
    ['the mode is off', { mode: 'off' as const }],
    ['a run is in flight', { running: true }],
    ['no session is missing', { missing: [] }],
  ])('does not start when %s', (_why, patch) => {
    expect(shouldStartInvezgo({ ...base, ...patch })).toBe(false);
  });

  it.each(['failed', 'stopped', 'reserve'] as const)('is held back for the day by a run that ended %s today', (ended) => {
    expect(shouldStartInvezgo({ ...base, last: attempt(ended, minutesAgo(120)) })).toBe(false);
  });

  it('is not held back by such a run of yesterday', () => {
    expect(shouldStartInvezgo({ ...base, last: attempt('failed', minutesAgo(24 * 60)) })).toBe(true);
  });

  it.each(['cap', 'done'] as const)('follows a run that ended %s with sessions still missing', (ended) => {
    expect(shouldStartInvezgo({ ...base, last: attempt(ended, minutesAgo(1)), missing: [20261112, 20261113] })).toBe(true);
  });

  it('waits 30 minutes before asking again for the one session that was not ready', () => {
    const last = attempt('done', minutesAgo(29), 20261116);
    expect(shouldStartInvezgo({ ...base, last })).toBe(false);
    expect(shouldStartInvezgo({ ...base, last: attempt('done', minutesAgo(30), 20261116) })).toBe(true);
  });

  it('does not wait when another session is missing too', () => {
    expect(shouldStartInvezgo({ ...base, last: attempt('done', minutesAgo(5), 20261116), missing: [20261113, 20261116] })).toBe(true);
  });

  it('is released by a change of the source, the key or the settings after the run', () => {
    const last = attempt('stopped', minutesAgo(10));
    expect(shouldStartInvezgo({ ...base, last, clearedAt: minutesAgo(5) })).toBe(true);
    expect(shouldStartInvezgo({ ...base, last, clearedAt: minutesAgo(15) })).toBe(false);
  });
});
