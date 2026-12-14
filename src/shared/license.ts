// Pro licence rules shared by the licence server, the app's main process and the renderer. No imports: the renderer bundles this file.
// All times are Unix seconds.

export type Plan = 'monthly' | 'yearly' | 'developer';

/** What the server signs into a licence token. `paidUntil` is the end of the paid period; `validUntil` is how long the token works without another check. */
export type LicenseClaims = { v: 1; email: string; deviceId: string; plan: Plan; paidUntil: number; checkedAt: number; validUntil: number; kid: string };

/** `none`: no token. `invalid`: bad signature or another device's token. `clock`: the clock was set back. `grace`: past the paid date but still allowed. */
export type LicenseState = 'none' | 'invalid' | 'clock' | 'active' | 'grace' | 'expired';

export type DeviceInfo = { deviceId: string; name: string; lastSeen: number };

export type LicenseError = 'key_not_found' | 'order_not_found' | 'revoked' | 'device_limit' | 'swap_limit' | 'unknown_device' | 'rate_limited' | 'bad_request' | 'developer_closed' | 'network_error' | 'bad_token';
/** The errors the licence server itself returns; the other two arise on the device. */
export type ServerError = Exclude<LicenseError, 'network_error' | 'bad_token'>;

export type ActivateRequest = { key: string; deviceId: string; deviceName: string };
export type ReleaseRequest = ActivateRequest & { releaseDeviceId: string };
export type CheckRequest = { email: string; deviceId: string };
/** Activates with the email and order ID on the payment platform's receipt, for a buyer who has no licence key. */
export type ClaimRequest = { email: string; orderId: string; deviceId: string; deviceName: string };
/** Activates the free developer plan: no order, no key, just an email to hang the licence on. */
export type DeveloperRequest = { email: string; deviceId: string; deviceName: string };
/** `key` comes only with a claim: the licence key, for the app to keep and show as after activating with it. */
export type TokenResponse = { token: string; key?: string } | { error: ServerError; devices?: DeviceInfo[]; retryAt?: number };

/** What the renderer sees of the licence. `key` is the licence key this PC activated with, shown so it can be copied to a second PC. */
export type LicenseView = { state: LicenseState; email: string | null; plan: Plan | null; paidUntil: number | null; validUntil: number | null; deviceId: string; key: string | null };
export type LicenseResult =
  | { ok: true; license: LicenseView }
  | { ok: false; error: LicenseError; devices?: DeviceInfo[]; retryAt?: number; license: LicenseView };
export type LicenseStatus = { state: LicenseState; paidUntil: number | null };
/** The pages the app opens in a browser: the two paid plans and the support link. The developer plan is free and has no page. */
export type LicenseLink = 'monthly' | 'yearly' | 'support';

export const DAY = 86_400;
/** A developer licence runs three months: long enough to build against, short enough that a quiet revival gets revisited. `npm run admin -- extend <email> <days>` or another grant adds more. */
export const PLAN_DAYS: Record<Plan, number> = { monthly: 30, yearly: 365, developer: 90 };
/** How often the app asks the server to refresh the token. */
export const CHECK_EVERY = 30 * DAY;
/** How long a token works past a check interval without reaching the server. */
export const OFFLINE_GRACE = 7 * DAY;
/** How long Pro keeps working after the paid period ends. */
export const PAID_GRACE = 7 * DAY;
/** How long before the paid date the app starts checking for a renewal. */
export const RENEW_WINDOW = 3 * DAY;
/** How far behind the last seen time the clock may be before it counts as set back. */
export const CLOCK_SLACK = DAY;
export const MAX_DEVICES = 2;
/** Devices a customer may release per `RELEASE_WINDOW`. */
export const MAX_RELEASES = 3;
export const RELEASE_WINDOW = 30 * DAY;

/** When a token minted at `checkedAt` stops working: a check interval plus offline grace, but never past the paid date plus its grace. */
export function validUntilFor(checkedAt: number, paidUntil: number): number {
  return Math.min(checkedAt + CHECK_EVERY + OFFLINE_GRACE, paidUntil + PAID_GRACE);
}

/** The licence state at `now`. `lastSeen` is the newest time the app has seen, to catch a clock set back. */
export function licenseState(t: { token: LicenseClaims | 'none' | 'invalid'; deviceId: string; now: number; lastSeen: number }): LicenseState {
  const { token, deviceId, now, lastSeen } = t;
  if (token === 'none' || token === 'invalid') return token;
  if (token.deviceId !== deviceId) return 'invalid';
  if (now < lastSeen - CLOCK_SLACK) return 'clock';
  if (now > token.validUntil) return 'expired';
  return now <= token.paidUntil ? 'active' : 'grace';
}

export function isProState(s: LicenseState): boolean {
  return s === 'active' || s === 'grace';
}

/** Whether the app should ask the server for a fresh token: the check interval is up, the renewal window has begun, or the clock looks wrong. */
export function checkDue(c: LicenseClaims, state: LicenseState, now: number): boolean {
  return state === 'clock' || now >= c.checkedAt + CHECK_EVERY || now >= c.paidUntil - RENEW_WINDOW;
}

export function normalizeEmail(s: string): string {
  return s.trim().toLowerCase();
}

/**
 * An order ID as the user pasted it from a payment receipt, without the whitespace and zero-width characters copying brings
 * along: Lynk.id's receipt wraps the 32-character ID over two lines. Case and every other character are kept, since the ID must
 * match exactly.
 */
export function normalizeOrderId(s: string): string {
  return s.replace(/[\s​-‍﻿]/g, '');
}

/** The characters of a licence key: Crockford's base32, without I, L, O and U, which are easy to misread. */
export const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (an alphabet, not a key)
const KEY_PREFIX = 'IDXC';

/**
 * A licence key as the user typed or pasted it, in the canonical form `IDXC-XXXX-XXXX-XXXX-XXXX`: case, spaces, dashes and the
 * `IDXC` prefix do not matter, and O reads as 0, I and L as 1. Null unless exactly 16 alphabet characters remain.
 */
export function normalizeKey(s: string): string | null {
  // Whitespace, every Unicode dash (a non-breaking hyphen or en dash from an email client) and zero-width characters are all noise.
  let body = s.replace(/[\s\p{Pd}​-‍﻿]/gu, '').toUpperCase();
  // The prefix goes before I becomes 1, so its I is not read as part of the key.
  if (body.startsWith(KEY_PREFIX)) body = body.slice(KEY_PREFIX.length);
  body = body.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (body.length !== 16 || [...body].some((c) => !KEY_ALPHABET.includes(c))) return null;
  return [KEY_PREFIX, ...(body.match(/.{4}/g) ?? [])].join('-');
}
