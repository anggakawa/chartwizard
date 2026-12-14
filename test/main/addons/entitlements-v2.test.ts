import { describe, expect, it } from 'vitest';
import { signEntitlementToken, verifyEntitlementToken } from '../../../src/main/addons/signature';
import { generateSigningKey, signToken } from '../../../src/main/license/token';
import {
  ENTITLEMENT_IDS,
  entitlementHasScope,
  entitlementValidUntil,
  evaluateEntitlement,
  isEntitlementActive,
  type EntitlementClaimsV2,
} from '../../../src/shared/entitlements';
import { DAY, validUntilFor, type LicenseClaims } from '../../../src/shared/license';

describe('Multi-addon Entitlements v2 (Ed25519) & legacy v1 fallback', () => {
  const key = generateSigningKey();
  const trusted = { [key.kid]: key.publicKeyPem };
  const signer = { kid: key.kid, privateKeyPem: key.privateKeyPem };
  const NOW = 1_780_000_000;

  it('signs, verifies and evaluates per-addon entitlements, grace windows, clock rollback and scopes', () => {
    const claims: EntitlementClaimsV2 = {
      v: 2,
      sub: '01955555-aaaa-7bbb-8ccc-1234567890ab',
      deviceId: 'dev-1',
      maxDevices: 2,
      checkedAt: NOW,
      kid: key.kid,
      entitlements: {
        [ENTITLEMENT_IDS.artharaLive]: {
          plan: 'monthly',
          status: 'active',
          paidUntil: NOW + 10 * DAY,
          validUntil: entitlementValidUntil(NOW, NOW + 10 * DAY),
          scopes: ['stream', 'brokers', 'mcp:disabled'],
        },
        [ENTITLEMENT_IDS.cloudAlerts]: {
          plan: 'trial',
          status: 'trial',
          paidUntil: NOW + 7 * DAY,
          validUntil: entitlementValidUntil(NOW, NOW + 7 * DAY),
        },
        [ENTITLEMENT_IDS.proPack]: {
          plan: 'yearly',
          status: 'revoked',
          paidUntil: NOW + 300 * DAY,
          validUntil: entitlementValidUntil(NOW, NOW + 300 * DAY),
        },
      },
    };

    const token = signEntitlementToken(claims, signer);
    const verified = verifyEntitlementToken(token, trusted);
    expect(verified).toEqual(claims);
    expect(entitlementHasScope(verified, ENTITLEMENT_IDS.artharaLive, 'mcp:disabled')).toBe(true);

    // Active, trial, revoked, missing
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.artharaLive, deviceId: 'dev-1', now: NOW + DAY, lastSeen: NOW })).toBe('active');
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.cloudAlerts, deviceId: 'dev-1', now: NOW + DAY, lastSeen: NOW })).toBe('trial');
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.proPack, deviceId: 'dev-1', now: NOW + DAY, lastSeen: NOW })).toBe('revoked');
    expect(evaluateEntitlement({ claims: verified, entitlementId: 'unknown_addon', deviceId: 'dev-1', now: NOW + DAY, lastSeen: NOW })).toBe('none');

    // Grace period after paidUntil, then expired after validUntil
    const inGrace = evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.artharaLive, deviceId: 'dev-1', now: NOW + 12 * DAY, lastSeen: NOW });
    expect(inGrace).toBe('grace');
    expect(isEntitlementActive(inGrace)).toBe(true);

    const expired = evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.artharaLive, deviceId: 'dev-1', now: NOW + 20 * DAY, lastSeen: NOW });
    expect(expired).toBe('expired');
    expect(isEntitlementActive(expired)).toBe(false);

    // Wrong device & clock rollback detection
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.artharaLive, deviceId: 'other-pc', now: NOW, lastSeen: NOW })).toBe('invalid');
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.artharaLive, deviceId: 'dev-1', now: NOW - 3 * DAY, lastSeen: NOW })).toBe('clock');
  });

  it('transparently verifies legacy v1 Pro tokens and maps them to legacy_pro entitlement', () => {
    const v1: LicenseClaims = {
      v: 1,
      email: 'trader@example.com',
      deviceId: 'dev-legacy',
      plan: 'yearly',
      paidUntil: NOW + 365 * DAY,
      checkedAt: NOW,
      validUntil: validUntilFor(NOW, NOW + 365 * DAY),
      kid: key.kid,
    };
    const token = signToken(v1, signer);
    const verified = verifyEntitlementToken(token, trusted);
    expect(verified).not.toBeNull();
    expect(verified!.v).toBe(2);
    expect(evaluateEntitlement({ claims: verified, entitlementId: ENTITLEMENT_IDS.legacyPro, deviceId: 'dev-legacy', now: NOW + DAY, lastSeen: NOW })).toBe('active');
  });
});
