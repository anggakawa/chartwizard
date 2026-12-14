import { describe, expect, it } from 'vitest';
import {
  INVEZGO_MODE_LABEL, SOURCE_LABEL, invezgoAccountText, invezgoEstimateText, invezgoHistoryLabel, invezgoLastRunText,
  invezgoStoredText,
} from '../../../src/renderer/settings/invezgo-text';
import type { InvezgoAccount, InvezgoSettings } from '../../../src/shared/invezgo';

const account: InvezgoAccount = { plan: 'ADVANCE', limit: 50000, remaining: 49895, blocked: false, resetsAt: '2026-12-20T08:07:18.798Z' };
const settings: InvezgoSettings = { mode: 'daily', history: 20, reserve: 2000 };

describe('the Invezgo wording', () => {
  it('labels the sources and the modes', () => {
    expect(SOURCE_LABEL).toEqual({ arthara: 'Arthara', invezgo: 'Invezgo', artharaAddon: 'Arthara live (add-on)' });
    expect(INVEZGO_MODE_LABEL).toEqual({ off: 'Off', daily: 'Daily, whole market' });
  });

  it('shows the plan, the quota left and the reset date as Invezgo wrote it', () => {
    expect(invezgoAccountText(null)).toBe('Plan not read yet.');
    expect(invezgoAccountText(account)).toBe('ADVANCE · 49,895 of 50,000 requests left · resets 20 Dec');
    // 00:30 WIB with a literal Z: converting it as UTC would say the day before or after.
    expect(invezgoAccountText({ ...account, resetsAt: '2026-12-01T00:30:00.000Z' })).toContain('resets 1 Dec');
    expect(invezgoAccountText({ ...account, blocked: true })).toMatch(/blocked by Invezgo$/);
  });

  it('says what collecting costs', () => {
    expect(invezgoEstimateText('daily', { monthly: 3990, perSession: 190 })).toBe('about 3,990 requests a month (190 a session)');
    expect(invezgoEstimateText('off', { monthly: 3990, perSession: 190 })).toBe('no requests');
    expect(invezgoHistoryLabel(480, 91200)).toBe('480 sessions, about 91,200 requests to fill');
  });

  it('says what is stored and what is still to read', () => {
    expect(invezgoStoredText({ sessions: 0, through: null, missing: 0 })).toBe('Nothing collected yet.');
    expect(invezgoStoredText({ sessions: 0, through: null, missing: 20 })).toBe('Nothing collected yet. 20 sessions of the history still to read.');
    expect(invezgoStoredText({ sessions: 1, through: 20261119, missing: 1 }))
      .toBe('Invezgo stored 1 session through 2026-11-19. 1 session of the history still to read.');
    expect(invezgoStoredText({ sessions: 20, through: 20261119, missing: 0 })).toBe('Invezgo stored 20 sessions through 2026-11-19.');
  });

  it('shows the last run with one full stop', () => {
    expect(invezgoLastRunText(null)).toBe('No run yet.');
    const a = { at: 1, calls: 571, sessions: 3, missing: 0, notReady: null, ended: 'done' as const, message: '3 sessions, 571 calls' };
    expect(invezgoLastRunText(a)).toBe('Last run: 3 sessions, 571 calls.');
    expect(invezgoLastRunText({ ...a, message: 'key revoked.' })).toBe('Last run: key revoked.');
  });
});
