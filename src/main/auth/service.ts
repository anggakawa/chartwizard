// Main-process Account & Multi-Addon Entitlement Service.
// Manages Email OTP sign-in, headless RFC 8628 device sign-in, cached short-lived access tokens,
// offline-grace Ed25519 v2 entitlement verification, and UU PDP account actions. Imports no `electron`.
import {
  entitlementHasScope,
  evaluateEntitlement,
  isEntitlementActive,
  type AccountView,
  type DeviceCodePollResult,
  type DeviceCodeStart,
  type EntitlementClaimsV2,
  type PaymentOrderView,
} from '../../shared/entitlements';
import { verifyEntitlementToken } from '../addons/signature';
import type { TrustedKeys } from '../license/token';
import type { Log } from '../log';
import type { AccountClient, OtpStartReply, PaymentMethods } from './client';
import type { AccountStore } from './store';

const ACCESS_REFRESH_MARGIN_SEC = 60;
const ACCESS_FALLBACK_TTL_SEC = 14 * 60;

export interface AccountService {
  view(): AccountView;
  isSignedIn(): boolean;
  isEntitled(entitlementId: string): boolean;
  hasScope(entitlementId: string, scope: string): boolean;
  getAccessToken(): Promise<string | null>;
  startOtp(email: string): Promise<OtpStartReply>;
  verifyOtp(challengeId: string, code: string): Promise<{ ok: true; account: AccountView } | { ok: false; error: string }>;
  startDeviceLogin(): Promise<DeviceCodeStart>;
  pollDeviceLogin(deviceCode: string): Promise<{ status: DeviceCodePollResult['status']; account?: AccountView }>;
  refresh(): Promise<{ ok: boolean; account: AccountView; error?: string }>;
  signOut(): AccountView;
  exportData(): Promise<Record<string, unknown>>;
  /** Step one of an email change: a code goes to the new address. */
  startEmailChange(email: string): Promise<OtpStartReply>;
  /** Step two: the code from the new address applies the change. */
  confirmEmailChange(challengeId: string, code: string): Promise<{ ok: true; account: AccountView } | { ok: false; error: string }>;
  deleteAccount(): Promise<AccountView>;
  createPayment(req: { entitlementId: string; plan: 'monthly' | 'yearly'; paymentMethod?: string }): Promise<PaymentOrderView>;
  getPaymentStatus(orderId: string): Promise<PaymentOrderView>;
  /** Which payment methods the server takes; needs no sign-in. */
  paymentMethods(): Promise<PaymentMethods>;
}

export type AccountServiceDeps = {
  store: AccountStore;
  client: AccountClient;
  trustedKeys: TrustedKeys;
  deviceName: string;
  platform: string;
  now: () => Date;
  /** Optional fallback bearer token (e.g. legacy v1 licence token) when not signed into a v2 account. */
  fallbackBearer?: () => string | null;
  onChange?: () => void;
  log: Log;
};

export function createAccountService(d: AccountServiceDeps): AccountService {
  const nowSec = () => Math.floor(d.now().getTime() / 1000);
  let cachedAccessToken: string | null = null;
  let cachedAccessExp = 0;

  function readClaims(): EntitlementClaimsV2 | null {
    const raw = d.store.entitlementToken();
    if (!raw) return null;
    const claims = verifyEntitlementToken(raw, d.trustedKeys);
    if (claims === null || claims.deviceId !== d.store.deviceId()) {
      d.log.warn('Deleted an invalid or foreign-device entitlement token');
      d.store.setEntitlementToken(null);
      return null;
    }
    return claims;
  }

  function view(): AccountView {
    const claims = readClaims();
    const now = nowSec();
    const lastSeen = Math.max(d.store.lastSeen(), claims?.checkedAt ?? 0);
    const entitlements: AccountView['entitlements'] = {};
    if (claims !== null) {
      for (const [id, ent] of Object.entries(claims.entitlements)) {
        entitlements[id] = {
          state: evaluateEntitlement({ claims, entitlementId: id, deviceId: d.store.deviceId(), now, lastSeen }),
          plan: ent.plan,
          paidUntil: ent.paidUntil,
          validUntil: ent.validUntil,
          scopes: ent.scopes ?? [],
        };
      }
    }
    const signedIn = claims !== null || d.store.refreshToken() !== null;
    return {
      signedIn,
      userId: claims?.sub ?? null,
      email: d.store.email(),
      deviceId: d.store.deviceId(),
      entitlements,
    };
  }

  function storeSession(s: { email: string; refreshToken: string; accessToken: string; entitlementToken: string }): void {
    const claims = verifyEntitlementToken(s.entitlementToken, d.trustedKeys);
    if (claims === null || claims.deviceId !== d.store.deviceId()) {
      throw new Error('Server returned an entitlement token that failed verification');
    }
    d.store.setRefreshToken(s.refreshToken);
    d.store.setEntitlementToken(s.entitlementToken);
    d.store.setEmail(s.email);
    d.store.resetLastSeen(claims.checkedAt);
    cachedAccessToken = s.accessToken;
    cachedAccessExp = nowSec() + ACCESS_FALLBACK_TTL_SEC;
    d.onChange?.();
  }

  async function refresh(): Promise<{ ok: boolean; account: AccountView; error?: string }> {
    const rt = d.store.refreshToken();
    if (!rt) return { ok: false, account: view(), error: 'not_signed_in' };
    const reply = await d.client.refresh({ refreshToken: rt, deviceId: d.store.deviceId() });
    if (!reply.ok) {
      if (reply.error === 'unauthorized' || reply.error === 'revoked') {
        cachedAccessToken = null;
        cachedAccessExp = 0;
        d.store.clear();
        d.onChange?.();
      }
      return { ok: false, account: view(), error: reply.error };
    }
    const claims = verifyEntitlementToken(reply.entitlementToken, d.trustedKeys);
    if (claims === null || claims.deviceId !== d.store.deviceId()) {
      return { ok: false, account: view(), error: 'bad_token' };
    }
    d.store.setEntitlementToken(reply.entitlementToken);
    d.store.resetLastSeen(claims.checkedAt);
    cachedAccessToken = reply.accessToken;
    cachedAccessExp = nowSec() + ACCESS_FALLBACK_TTL_SEC;
    d.onChange?.();
    return { ok: true, account: view() };
  }

  async function getAccessToken(): Promise<string | null> {
    const now = nowSec();
    if (cachedAccessToken && now < cachedAccessExp - ACCESS_REFRESH_MARGIN_SEC) {
      return cachedAccessToken;
    }
    if (d.store.refreshToken() !== null) {
      const r = await refresh();
      if (r.ok && cachedAccessToken) return cachedAccessToken;
    }
    return d.fallbackBearer?.() ?? null;
  }

  return {
    view,
    isSignedIn: () => d.store.refreshToken() !== null || readClaims() !== null,

    isEntitled(entitlementId) {
      const claims = readClaims();
      if (claims === null) return false;
      const now = nowSec();
      const state = evaluateEntitlement({
        claims,
        entitlementId,
        deviceId: d.store.deviceId(),
        now,
        lastSeen: Math.max(d.store.lastSeen(), claims.checkedAt),
      });
      return isEntitlementActive(state);
    },

    hasScope(entitlementId, scope) {
      return entitlementHasScope(readClaims(), entitlementId, scope);
    },

    getAccessToken,

    startOtp(email) {
      return d.client.startOtp(email.trim());
    },

    async verifyOtp(challengeId, code) {
      const r = await d.client.verifyOtp({
        challengeId,
        code: code.trim(),
        deviceId: d.store.deviceId(),
        deviceName: d.deviceName,
        platform: d.platform,
      });
      if (!r.ok) return { ok: false, error: r.error };
      try {
        storeSession(r);
      } catch {
        return { ok: false, error: 'bad_token' };
      }
      return { ok: true, account: view() };
    },

    startDeviceLogin() {
      return d.client.startDeviceAuth({ deviceId: d.store.deviceId(), deviceName: d.deviceName });
    },

    async pollDeviceLogin(deviceCode) {
      const res = await d.client.pollDeviceAuth(deviceCode);
      if (res.status === 'approved') {
        storeSession(res);
        return { status: 'approved', account: view() };
      }
      return { status: res.status };
    },

    refresh,

    signOut() {
      cachedAccessToken = null;
      cachedAccessExp = 0;
      d.store.clear();
      d.onChange?.();
      return view();
    },

    async exportData() {
      const token = await getAccessToken();
      if (!token) throw new Error('Sign in to export your account data.');
      return d.client.exportAccount(token);
    },

    async startEmailChange(email) {
      const token = await getAccessToken();
      if (!token) return { ok: false, error: 'not_signed_in' };
      return d.client.startEmailChange(token, email.trim());
    },

    async confirmEmailChange(challengeId, code) {
      const token = await getAccessToken();
      if (!token) return { ok: false, error: 'not_signed_in' };
      const r = await d.client.confirmEmailChange(token, challengeId, code.trim());
      if (!r.ok) return { ok: false, error: r.error };
      d.store.setEmail(r.email);
      d.onChange?.();
      return { ok: true, account: view() };
    },

    async deleteAccount() {
      const token = await getAccessToken();
      if (!token) throw new Error('Sign in to delete your account.');
      const ok = await d.client.deleteAccount(token);
      if (!ok) throw new Error('Account deletion failed on server.');
      cachedAccessToken = null;
      cachedAccessExp = 0;
      d.store.clear();
      d.onChange?.();
      return view();
    },

    async createPayment(req) {
      const token = await getAccessToken();
      if (!token) throw new Error('Sign in to your Chartwizard account before starting a payment.');
      return d.client.createPayment(token, req);
    },

    async getPaymentStatus(orderId) {
      const token = await getAccessToken();
      if (!token) throw new Error('Sign in to your Chartwizard account to check payment status.');
      return d.client.getPaymentStatus(token, orderId);
    },

    paymentMethods() {
      return d.client.paymentMethods();
    },
  };
}
