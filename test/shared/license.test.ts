import { describe, expect, it } from 'vitest';
import { DAY, KEY_ALPHABET, PLAN_DAYS, checkDue, isProState, licenseState, normalizeEmail, normalizeKey, normalizeOrderId, validUntilFor, type LicenseClaims, type LicenseState } from '../../src/shared/license';

const T0 = 1_800_000_000;

describe('PLAN_DAYS', () => {
  it('prices each plan in days, with the developer plan at three months', () => {
    expect(PLAN_DAYS).toEqual({ monthly: 30, yearly: 365, developer: 90 });
  });
});

function claims(over: Partial<LicenseClaims> = {}): LicenseClaims {
  return {
    v: 1, email: 'user@lynk.id', deviceId: 'dev-1', plan: 'monthly', kid: 'k1',
    checkedAt: T0, paidUntil: T0 + 10 * DAY, validUntil: validUntilFor(T0, T0 + 10 * DAY),
    ...over,
  };
}

describe('validUntilFor', () => {
  it('allows a full check interval plus the offline grace when the order is paid far ahead', () => {
    expect(validUntilFor(T0, T0 + 100 * DAY)).toBe(T0 + 37 * DAY);
  });

  it('stops at the paid date plus the paid grace when that comes first', () => {
    expect(validUntilFor(T0, T0 + 10 * DAY)).toBe(T0 + 17 * DAY);
  });
});

describe('licenseState', () => {
  const state = (token: LicenseClaims | 'none' | 'invalid', now: number, deviceId = 'dev-1') =>
    licenseState({ token, deviceId, now, lastSeen: T0 });

  it('passes none and invalid tokens through', () => {
    expect(state('none', T0)).toBe('none');
    expect(state('invalid', T0)).toBe('invalid');
  });

  it('treats a token minted for another device as invalid', () => {
    expect(state(claims({ deviceId: 'dev-2' }), T0)).toBe('invalid');
  });

  it('is active up to and including the paid date', () => {
    expect(state(claims(), T0 + 10 * DAY)).toBe('active');
  });

  it('is in grace after the paid date, up to and including the valid date', () => {
    expect(state(claims(), T0 + 10 * DAY + 1)).toBe('grace');
    expect(state(claims(), T0 + 17 * DAY)).toBe('grace');
  });

  it('is expired after the valid date', () => {
    expect(state(claims(), T0 + 17 * DAY + 1)).toBe('expired');
  });

  it('is expired once the offline window has run out, even if the order is paid ahead', () => {
    const far = claims({ paidUntil: T0 + 100 * DAY, validUntil: validUntilFor(T0, T0 + 100 * DAY) });
    expect(state(far, T0 + 37 * DAY)).toBe('active');
    expect(state(far, T0 + 37 * DAY + 1)).toBe('expired');
  });

  it('allows a clock one day behind the last seen time, but not further', () => {
    expect(state(claims(), T0 - DAY)).toBe('active');
    expect(state(claims(), T0 - DAY - 1)).toBe('clock');
  });
});

describe('isProState', () => {
  it('is true only for active and grace', () => {
    const all: LicenseState[] = ['none', 'invalid', 'clock', 'active', 'grace', 'expired'];
    expect(all.filter(isProState)).toEqual(['active', 'grace']);
  });
});

describe('checkDue', () => {
  const far = claims({ paidUntil: T0 + 100 * DAY });

  it('is due once a check interval has passed', () => {
    expect(checkDue(far, 'active', T0 + 29 * DAY)).toBe(false);
    expect(checkDue(far, 'active', T0 + 30 * DAY)).toBe(true);
  });

  it('is due inside the renewal window before the paid date', () => {
    expect(checkDue(claims(), 'active', T0 + 7 * DAY)).toBe(true);
  });

  it('is always due when the clock looks wrong', () => {
    expect(checkDue(far, 'clock', T0)).toBe(true);
  });
});

it('normalizeEmail trims and lowercases', () => {
  expect(normalizeEmail(' User@Lynk.ID ')).toBe('user@lynk.id');
});

describe('normalizeOrderId', () => {
  const REF = '1e424e8bbc51a33dae6ae2fa76f803f7';

  it('drops the spaces and line breaks a receipt that wraps the ID over two lines brings along', () => {
    for (const input of ['1e424e8bbc51a33dae6ae2f\na76f803f7', '1e424e8bbc51a33dae6ae2f\r\na76f803f7', '1e424e8bbc51a33dae6ae2f a76f803f7', ` ${REF}\t`]) {
      expect(normalizeOrderId(input)).toBe(REF);
    }
  });

  it('drops non-breaking spaces and zero-width characters too', () => {
    expect(normalizeOrderId('1e424e8bbc51\u00a0a33dae6ae2f\u200ba76f803f7\ufeff')).toBe(REF);
  });

  it('keeps the case and every other character, so only the exact ID matches', () => {
    expect(normalizeOrderId(REF.toUpperCase())).toBe(REF.toUpperCase());
    expect(normalizeOrderId('REF-X')).toBe('REF-X');
    expect(normalizeOrderId(' \n ')).toBe('');
  });
});

describe('normalizeKey', () => {
  it('uses the 32-character alphabet without I, L, O and U', () => {
    expect(KEY_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
  });

  it('accepts lower case, spaces, a missing prefix and missing dashes', () => {
    for (const input of [' idxc-7kq2-m9xa-4trb-h3wd ', '7KQ2M9XA4TRBH3WD', 'IDXC 7KQ2 M9XA 4TRB H3WD']) {
      expect(normalizeKey(input)).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
    }
  });

  it('accepts the dashes and invisible characters that pasting from an email or web page brings along', () => {
    // Non-breaking hyphen, en dash and em dash in place of "-".
    expect(normalizeKey('IDXC‑7KQ2–M9XA—4TRB-H3WD')).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
    // Zero-width space, byte order mark and zero-width joiner inside the key, and a non-breaking space around it.
    expect(normalizeKey('IDXC-7KQ2​-M9XA-4T﻿RB-H3‍WD')).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
    expect(normalizeKey(' IDXC-7KQ2-M9XA-4TRB-H3WD ')).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
  });

  it('reads O as 0, and I and L as 1', () => {
    expect(normalizeKey('IDXC-7KQ2-M9XA-4TRB-H3WO')).toBe('IDXC-7KQ2-M9XA-4TRB-H3W0');
    expect(normalizeKey('IDXC-7KQ2-M9XA-4TRB-HIWl')).toBe('IDXC-7KQ2-M9XA-4TRB-H1W1');
  });

  it('is null unless exactly 16 alphabet characters remain', () => {
    expect(normalizeKey('IDXC-7KQ2-M9XA-4TRB')).toBeNull();
    expect(normalizeKey('IDXC-7KQ2-M9XA-4TRB-H3WU')).toBeNull();
    expect(normalizeKey('IDXC-7KQ2-M9XA-4TRB-H3WD-1')).toBeNull();
    expect(normalizeKey('')).toBeNull();
  });
});
