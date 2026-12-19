// Multi-addon signed entitlement rules (v2) shared by the platform server, main process and renderer.
// Pure module (no Node/Electron imports). All timestamps are Unix seconds.
import { CHECK_EVERY, CLOCK_SLACK, MAX_DEVICES, OFFLINE_GRACE, PAID_GRACE, RENEW_WINDOW, type LicenseClaims } from './license';

export type AddonEntitlementStatus = 'active' | 'trial' | 'grace' | 'expired' | 'revoked';

export type AddonEntitlementClaim = {
  plan: string;
  status: AddonEntitlementStatus;
  paidUntil: number;
  /** Offline grace ceiling: min(checkedAt + CHECK_EVERY + OFFLINE_GRACE, paidUntil + PAID_GRACE). */
  validUntil: number;
  /** Optional policy scopes, e.g. ['stream', 'brokers', 'orderflow'] or ['mcp:disabled']. */
  scopes?: string[];
};

/**
 * Signed v2 entitlement token claims.
 * Uses opaque `sub` (immutable UUIDv7 user_id) instead of raw email to enforce UU PDP data minimization.
 */
export type EntitlementClaimsV2 = {
  v: 2;
  sub: string;
  deviceId: string;
  maxDevices: number;
  checkedAt: number;
  entitlements: Record<string, AddonEntitlementClaim>;
  kid: string;
};

export type EntitlementEvalState = 'none' | 'invalid' | 'clock' | 'active' | 'trial' | 'grace' | 'expired' | 'revoked';

/** Well-known first-party entitlement IDs. */
export const ENTITLEMENT_IDS = {
  legacyPro: 'legacy_pro',
  proResearch: 'pro_research',
  artharaLive: 'arthara_live',
  cloudAlerts: 'cloud_alerts',
  proPack: 'pro_pack',
} as const;

export function entitlementValidUntil(checkedAt: number, paidUntil: number): number {
  return Math.min(checkedAt + CHECK_EVERY + OFFLINE_GRACE, paidUntil + PAID_GRACE);
}

/** Evaluates a single entitlement inside verified v2 claims against device binding, clock rollback and grace windows. */
export function evaluateEntitlement(t: {
  claims: EntitlementClaimsV2 | null;
  entitlementId: string;
  deviceId: string;
  now: number;
  lastSeen: number;
}): EntitlementEvalState {
  const { claims, entitlementId, deviceId, now, lastSeen } = t;
  if (claims === null) return 'none';
  if (claims.deviceId !== deviceId) return 'invalid';
  if (now < Math.max(lastSeen, claims.checkedAt) - CLOCK_SLACK) return 'clock';
  const ent = claims.entitlements[entitlementId];
  if (!ent) return 'none';
  if (ent.status === 'revoked') return 'revoked';
  if (now > ent.validUntil) return 'expired';
  if (ent.status === 'trial' && now <= ent.paidUntil) return 'trial';
  return now <= ent.paidUntil ? 'active' : 'grace';
}

export function isEntitlementActive(s: EntitlementEvalState): boolean {
  return s === 'active' || s === 'trial' || s === 'grace';
}

export function entitlementHasScope(claims: EntitlementClaimsV2 | null, entitlementId: string, scope: string): boolean {
  if (claims === null) return false;
  const scopes = claims.entitlements[entitlementId]?.scopes;
  return Array.isArray(scopes) && scopes.includes(scope);
}

/** Whether the client should refresh its v2 entitlement token from the platform server. */
export function entitlementCheckDue(claims: EntitlementClaimsV2, now: number, lastSeen: number): boolean {
  if (now < Math.max(lastSeen, claims.checkedAt) - CLOCK_SLACK) return true;
  if (now >= claims.checkedAt + CHECK_EVERY) return true;
  for (const ent of Object.values(claims.entitlements)) {
    if (ent.status !== 'revoked' && ent.paidUntil > 0 && now >= ent.paidUntil - RENEW_WINDOW && now <= ent.validUntil) {
      return true;
    }
  }
  return false;
}

/** Converts a verified legacy v1 Pro licence claim into an equivalent v2 claim structure during transition. */
export function mapLegacyV1ToV2(v1: LicenseClaims): EntitlementClaimsV2 {
  return {
    v: 2,
    sub: `legacy:${v1.email}`,
    deviceId: v1.deviceId,
    maxDevices: MAX_DEVICES,
    checkedAt: v1.checkedAt,
    kid: v1.kid,
    entitlements: {
      [ENTITLEMENT_IDS.legacyPro]: {
        plan: v1.plan,
        status: 'active',
        paidUntil: v1.paidUntil,
        validUntil: v1.validUntil,
      },
    },
  };
}

/** Renderer/CLI summary of the signed-in Chartwizard account. */
export type AccountView = {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  deviceId: string;
  entitlements: Record<string, { state: EntitlementEvalState; plan: string; paidUntil: number; validUntil: number; scopes: string[] }>;
};

export type DeviceCodeStart = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
};

export type DeviceCodePollResult =
  | { status: 'pending' }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'approved'; refreshToken: string; accessToken: string; entitlementToken: string; email: string; userId: string };

/** Managed payment checkout & status view returned by `/v1/payments/create` and `/v1/payments/:orderId`. */
export type PaymentOrderView = {
  orderId: string;
  provider: string;
  paymentId: string | null;
  entitlementId: string;
  plan: 'monthly' | 'yearly';
  amount: number;
  currency: string;
  paymentMethod: string;
  status: 'pending' | 'completed' | 'failed' | 'expired';
  paymentLinkUrl: string | null;
  paymentCode: string | null;
  expiresAt: string | null;
  paidAt: number | null;
};
