// HTTP client for Chartwizard Platform Auth, Device Flow, Session Refresh, UU PDP Account APIs, and Add-on Catalog.
// Pure fetch-based client (imports no `electron`).
import type { DeviceCodePollResult, DeviceCodeStart, PaymentOrderView } from '../../shared/entitlements';
import type { FetchFn } from '../providers/types';

export type OtpStartReply = { ok: true; challengeId: string; expiresAt: number } | { ok: false; error: string };
export type OtpVerifyReply =
  | { ok: true; userId: string; email: string; refreshToken: string; accessToken: string; entitlementToken: string }
  | { ok: false; error: string; devices?: { deviceId: string; name: string; lastSeen: number }[] };
export type RefreshReply =
  | { ok: true; userId: string; accessToken: string; entitlementToken: string }
  | { ok: false; error: string };

export interface AccountClient {
  startOtp(email: string): Promise<OtpStartReply>;
  verifyOtp(req: { challengeId: string; code: string; deviceId: string; deviceName: string; platform: string }): Promise<OtpVerifyReply>;
  startDeviceAuth(req: { deviceId: string; deviceName: string }): Promise<DeviceCodeStart>;
  pollDeviceAuth(deviceCode: string): Promise<DeviceCodePollResult>;
  refresh(req: { refreshToken: string; deviceId: string }): Promise<RefreshReply>;
  exportAccount(accessToken: string): Promise<Record<string, unknown>>;
  /** Mails a code to the new address; `confirmEmailChange` applies it. The server only takes an address its holder proves. */
  startEmailChange(accessToken: string, email: string): Promise<OtpStartReply>;
  confirmEmailChange(accessToken: string, challengeId: string, code: string): Promise<{ ok: true; email: string } | { ok: false; error: string }>;
  recordConsent(accessToken: string, req: { consentType: string; policyVersion: string; granted: boolean }): Promise<void>;
  deleteAccount(accessToken: string): Promise<boolean>;
  createPayment(accessToken: string, req: { entitlementId: string; plan: 'monthly' | 'yearly'; paymentMethod?: string }): Promise<PaymentOrderView>;
  getPaymentStatus(accessToken: string, orderId: string): Promise<PaymentOrderView>;
  /** Which payment methods the server takes. Needs no sign-in; anything but a plain "on" reads as off. */
  paymentMethods(): Promise<PaymentMethods>;
}

export type PaymentMethods = { qris: boolean };

export function createAccountClient(d: { baseUrl: string; fetch: FetchFn; timeoutMs?: number }): AccountClient {
  const base = d.baseUrl.replace(/\/+$/, '');
  const timeoutMs = d.timeoutMs ?? 10_000;

  async function request(method: string, path: string, opts: { body?: unknown; token?: string } = {}): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await d.fetch(`${base}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    let json: unknown = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  }

  return {
    async startOtp(email) {
      try {
        const r = await request('POST', '/v1/auth/otp/start', { body: { email } });
        const b = r.json as { challengeId?: string; expiresAt?: number; error?: string } | null;
        if (r.status === 200 && b?.challengeId && typeof b.expiresAt === 'number') {
          return { ok: true, challengeId: b.challengeId, expiresAt: b.expiresAt };
        }
        return { ok: false, error: b?.error ?? `http_${r.status}` };
      } catch {
        return { ok: false, error: 'network_error' };
      }
    },

    async verifyOtp(req) {
      try {
        const r = await request('POST', '/v1/auth/otp/verify', { body: req });
        const b = r.json as Record<string, unknown> | null;
        if (r.status === 200 && b?.ok === true && typeof b.entitlementToken === 'string') {
          return b as OtpVerifyReply;
        }
        return {
          ok: false,
          error: typeof b?.error === 'string' ? b.error : `http_${r.status}`,
          ...(Array.isArray(b?.devices) ? { devices: b.devices as { deviceId: string; name: string; lastSeen: number }[] } : {}),
        };
      } catch {
        return { ok: false, error: 'network_error' };
      }
    },

    async startDeviceAuth(req) {
      const r = await request('POST', '/v1/auth/device/start', { body: req });
      if (r.status !== 200 || !r.json || typeof r.json !== 'object') {
        throw new Error(`Device sign-in failed (${r.status})`);
      }
      return r.json as DeviceCodeStart;
    },

    async pollDeviceAuth(deviceCode) {
      const r = await request('POST', '/v1/auth/device/poll', { body: { deviceCode } });
      if (r.status !== 200 || !r.json || typeof r.json !== 'object') {
        throw new Error(`Device poll failed (${r.status})`);
      }
      return r.json as DeviceCodePollResult;
    },

    async refresh(req) {
      try {
        const r = await request('POST', '/v1/auth/refresh', { body: req });
        const b = r.json as { ok?: boolean; userId?: string; accessToken?: string; entitlementToken?: string; error?: string } | null;
        if (r.status === 200 && b?.ok && b.userId && b.accessToken && b.entitlementToken) {
          return { ok: true, userId: b.userId, accessToken: b.accessToken, entitlementToken: b.entitlementToken };
        }
        return { ok: false, error: b?.error ?? `http_${r.status}` };
      } catch {
        return { ok: false, error: 'network_error' };
      }
    },

    async exportAccount(accessToken) {
      const r = await request('GET', '/v1/account/export', { token: accessToken });
      if (r.status !== 200 || !r.json || typeof r.json !== 'object') {
        throw new Error(`Account export failed (${r.status})`);
      }
      return r.json as Record<string, unknown>;
    },

    async startEmailChange(accessToken, email) {
      try {
        const r = await request('POST', '/v1/account/email/start', { token: accessToken, body: { email } });
        const b = r.json as { challengeId?: string; expiresAt?: number; error?: string } | null;
        if (r.status === 200 && b?.challengeId && typeof b.expiresAt === 'number') {
          return { ok: true, challengeId: b.challengeId, expiresAt: b.expiresAt };
        }
        return { ok: false, error: b?.error ?? `http_${r.status}` };
      } catch {
        return { ok: false, error: 'network_error' };
      }
    },

    async confirmEmailChange(accessToken, challengeId, code) {
      try {
        const r = await request('PATCH', '/v1/account/email', { token: accessToken, body: { challengeId, code } });
        const b = r.json as { ok?: boolean; email?: string; error?: string } | null;
        if (r.status === 200 && b?.ok && b.email) return { ok: true, email: b.email };
        return { ok: false, error: b?.error ?? `http_${r.status}` };
      } catch {
        return { ok: false, error: 'network_error' };
      }
    },

    async recordConsent(accessToken, req) {
      const r = await request('POST', '/v1/account/consents', { token: accessToken, body: req });
      if (r.status !== 200) throw new Error(`Recording consent failed (${r.status})`);
    },

    async deleteAccount(accessToken) {
      const r = await request('DELETE', '/v1/account', { token: accessToken });
      return r.status === 200;
    },

    async createPayment(accessToken, req) {
      let r: { status: number; json: unknown };
      try {
        r = await request('POST', '/v1/payments/create', { token: accessToken, body: req });
      } catch {
        throw new Error(`Could not reach the payment server at ${base}. Check your connection or start the local server.`);
      }
      const b = r.json as { error?: string } | null;
      if (r.status !== 200 || !r.json || typeof r.json !== 'object' || !('orderId' in r.json)) {
        throw new Error(`Could not create payment (${b?.error ?? r.status}).`);
      }
      return r.json as PaymentOrderView;
    },

    async paymentMethods() {
      try {
        const r = await request('GET', '/v1/payments/methods');
        const b = r.json as { qris?: unknown } | null;
        return { qris: r.status === 200 && b?.qris === true };
      } catch {
        return { qris: false };
      }
    },

    async getPaymentStatus(accessToken, orderId) {
      let r: { status: number; json: unknown };
      try {
        r = await request('GET', `/v1/payments/${encodeURIComponent(orderId)}`, { token: accessToken });
      } catch {
        throw new Error(`Could not reach the payment server at ${base}.`);
      }
      const b = r.json as { error?: string } | null;
      if (r.status !== 200 || !r.json || typeof r.json !== 'object' || !('orderId' in r.json)) {
        throw new Error(`Could not check payment status (${b?.error ?? r.status}).`);
      }
      return r.json as PaymentOrderView;
    },
  };
}
