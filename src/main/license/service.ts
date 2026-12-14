// The app's view of its Pro licence: works out the state from the stored token, and talks to the licence server to get, refresh or give up a token.
// Times are Unix seconds. Imports no `electron`; the composition root supplies the clock, the device name and the change callback.
import type { DeviceInfo, LicenseClaims, LicenseError, LicenseResult, LicenseState, LicenseStatus, LicenseView, ServerError } from '../../shared/license';
import { checkDue, isProState, licenseState, normalizeKey, normalizeOrderId } from '../../shared/license';
import type { Log } from '../log';
import type { LicenseClient, Reply } from './client';
import type { LicenseStore } from './store';
import type { TrustedKeys } from './token';
import { verifyToken } from './token';

export type LicenseService = {
  /** The licence as the renderer sees it. Deletes a stored token that does not verify or belongs to another device. */
  view(): LicenseView;
  status(): LicenseStatus;
  isPro(): boolean;
  /** Activates this PC with a licence key as the user wrote it. A key that cannot be one is `bad_request`, without asking the server. */
  activate(key: string): Promise<LicenseResult>;
  /**
   * Activates this PC with the email and order ID on the Lynk receipt, for a buyer with no licence key. Stores the key the server
   * returns, so it shows and copies as after `activate`. A blank field is `bad_request`, without asking the server.
   */
  claim(email: string, orderId: string): Promise<LicenseResult>;
  /**
   * Activates the free developer plan for an email: every Pro feature, no payment. The server may have turned the plan off, which
   * answers `developer_closed`; an empty email is `bad_request`, without asking the server.
   */
  activateDeveloper(email: string): Promise<LicenseResult>;
  /** Releases another PC on the licence and activates this one in its place; the key is read as in `activate`. */
  release(key: string, releaseDeviceId: string): Promise<LicenseResult>;
  /** Asks the server for a fresh token. `bad_request` when there is no token to refresh. */
  refresh(): Promise<LicenseResult>;
  signOut(): LicenseView;
  /** Records the time and refreshes the token when a check is due. Never throws. */
  tick(): Promise<void>;
  /**
   * Calls `onChange` for the state changes time alone makes (active to grace at the paid date, grace to expired, a clock set
   * back), and asks the server at once while the clock looks wrong. `index.ts` runs it every hour. Never throws.
   */
  watch(): Promise<void>;
};

export type LicenseServiceDeps = {
  store: LicenseStore;
  client: LicenseClient;
  trustedKeys: TrustedKeys;
  now: () => Date;
  /** What the server shows in a customer's device list, for example the host name. */
  deviceName: string;
  /** Called whenever the stored token is stored, replaced or deleted, and by `watch` when time moved the state. */
  onChange: () => void;
  log: Log;
};

const SERVER_ERRORS: readonly ServerError[] = ['key_not_found', 'order_not_found', 'revoked', 'device_limit', 'swap_limit', 'unknown_device', 'rate_limited', 'bad_request', 'developer_closed'];
const isServerError = (e: string): e is ServerError => (SERVER_ERRORS as readonly string[]).includes(e);

export function createLicenseService(d: LicenseServiceDeps): LicenseService {
  const nowSec = (): number => Math.floor(d.now().getTime() / 1000);
  let verifiedToken: string | null = null;
  let verifiedClaims: LicenseClaims | null = null;

  function verifyCached(token: string): LicenseClaims | null {
    if (token === verifiedToken) return verifiedClaims;
    const claims = verifyToken(token, d.trustedKeys);
    verifiedToken = token;
    verifiedClaims = claims;
    return claims;
  }

  /** The verified claims and the state they put the licence in. Changes nothing. */
  function evaluate(): { claims: LicenseClaims | null; state: LicenseState } {
    const token = d.store.token();
    if (token === null) return { claims: null, state: 'none' };
    const claims = verifyCached(token);
    // The token's own check time counts too (spec §3.3): a clock behind it was set back.
    const lastSeen = Math.max(d.store.lastSeen(), claims?.checkedAt ?? 0);
    const state = licenseState({ token: claims ?? 'invalid', deviceId: d.store.deviceId(), now: nowSec(), lastSeen });
    return { claims: state === 'invalid' ? null : claims, state };
  }

  /** The state at the last `onChange`, or at construction: what `watch` compares with. */
  let seen = evaluate().state;

  function changed(): void {
    seen = evaluate().state;
    d.onChange();
  }

  /** Deletes the token and the key it was activated with, and notifies when there was a token. */
  function dropToken(): void {
    d.store.setKey(null);
    if (d.store.token() === null) return;
    d.store.setToken(null);
    changed();
  }

  /** `evaluate`, but a token that is not ours to use is deleted. */
  function read(): { claims: LicenseClaims | null; state: LicenseState } {
    const result = evaluate();
    if (result.state === 'invalid') {
      d.log.warn('Deleted a licence token that does not verify for this device');
      dropToken();
    }
    return result;
  }

  function view(): LicenseView {
    const { claims, state } = read();
    return {
      state,
      email: claims?.email ?? null,
      plan: claims?.plan ?? null,
      paidUntil: claims?.paidUntil ?? null,
      validUntil: claims?.validUntil ?? null,
      deviceId: d.store.deviceId(),
      key: d.store.key(),
    };
  }

  function fail(error: LicenseError, extra: { devices?: DeviceInfo[]; retryAt?: number } = {}): LicenseResult {
    const result: LicenseResult = { ok: false, error, license: view() };
    if (extra.devices !== undefined) result.devices = extra.devices;
    if (extra.retryAt !== undefined) result.retryAt = extra.retryAt;
    return result;
  }

  /** Applies the server's reply to the stored licence and says how it went. A token got with `key` stores the key with it. */
  function handle(reply: Reply, key?: string): LicenseResult {
    if ('token' in reply) {
      const claims = verifyToken(reply.token, d.trustedKeys);
      if (claims === null || claims.deviceId !== d.store.deviceId()) {
        d.log.warn('The licence server sent a token this device cannot use');
        return fail('bad_token');
      }
      d.store.setToken(reply.token);
      if (key !== undefined) d.store.setKey(key);
      // A fresh check proves the time, so it may move lastSeen back after a clock that ran ahead.
      d.store.resetLastSeen(claims.checkedAt);
      changed();
      return { ok: true, license: view() };
    }
    if (!isServerError(reply.error)) return fail('network_error');
    if (reply.error === 'revoked' || reply.error === 'unknown_device') dropToken();
    return fail(reply.error, { devices: 'devices' in reply ? reply.devices : undefined, retryAt: 'retryAt' in reply ? reply.retryAt : undefined });
  }

  async function refresh(): Promise<LicenseResult> {
    const { claims } = read();
    if (claims === null) return fail('bad_request');
    return handle(await d.client.check({ email: claims.email, deviceId: d.store.deviceId() }));
  }

  async function tick(): Promise<void> {
    try {
      const now = nowSec();
      d.store.setLastSeen(now);
      const { claims, state } = read();
      if (claims === null || !checkDue(claims, state, now)) return;
      const result = await refresh();
      if (!result.ok) d.log.warn(`Licence check failed: ${result.error}`);
    } catch (e) {
      d.log.warn('Licence tick failed', e);
    }
  }

  return {
    view,
    status() {
      const { claims, state } = read();
      return { state, paidUntil: claims?.paidUntil ?? null };
    },
    isPro: () => isProState(read().state),
    async activate(written) {
      const key = normalizeKey(written);
      if (key === null) return fail('bad_request');
      return handle(await d.client.activate({ key, deviceId: d.store.deviceId(), deviceName: d.deviceName }), key);
    },
    async claim(writtenEmail, writtenOrderId) {
      const email = writtenEmail.trim();
      const orderId = normalizeOrderId(writtenOrderId);
      if (email === '' || orderId === '') return fail('bad_request');
      const reply = await d.client.claim({ email, orderId, deviceId: d.store.deviceId(), deviceName: d.deviceName });
      // The key is only kept when it reads as one: Pro does not depend on it, it is there to copy to a second PC.
      const key = 'token' in reply && typeof reply.key === 'string' ? normalizeKey(reply.key) ?? undefined : undefined;
      return handle(reply, key);
    },
    async activateDeveloper(writtenEmail) {
      const email = writtenEmail.trim();
      if (email === '') return fail('bad_request');
      const reply = await d.client.developer({ email, deviceId: d.store.deviceId(), deviceName: d.deviceName });
      // As in `claim`: the key comes back so it can be copied to a second PC, and is only kept when it reads as one.
      const key = 'token' in reply && typeof reply.key === 'string' ? normalizeKey(reply.key) ?? undefined : undefined;
      return handle(reply, key);
    },
    async release(written, releaseDeviceId) {
      const key = normalizeKey(written);
      if (key === null) return fail('bad_request');
      return handle(await d.client.release({ key, deviceId: d.store.deviceId(), deviceName: d.deviceName, releaseDeviceId }), key);
    },
    refresh,
    signOut() {
      dropToken();
      return view();
    },
    tick,
    async watch() {
      try {
        const { state } = read();
        // An invalid token has just been deleted, which called onChange already.
        if (state !== 'invalid' && state !== seen) changed();
        if (state === 'clock') await tick();
      } catch (e) {
        d.log.warn('Licence watch failed', e);
      }
    },
  };
}
