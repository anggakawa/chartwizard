import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb } from '../../../src/main/db/open';
import type { Db } from '../../../src/main/db/open';
import type { Reply } from '../../../src/main/license/client';
import { createLicenseService } from '../../../src/main/license/service';
import { createLicenseStore } from '../../../src/main/license/store';
import { generateSigningKey, signToken } from '../../../src/main/license/token';
import type { LicenseClaims } from '../../../src/shared/license';
import { DAY } from '../../../src/shared/license';
import type { SafeStorageLike } from '../../../src/main/secrets';
import { fakeSafe } from '../../helpers/fake-safe';
import { captureLog } from '../../helpers/log';

const key = generateSigningKey();
const other = generateSigningKey();
const trustedKeys = { [key.kid]: key.publicKeyPem };
const T0 = 1_900_000_000;
/** A licence key as the server writes it. */
const KEY = 'IDXC-7KQ2-M9XA-4TRB-H3WD'; // gitleaks:allow (example key)

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

/** A token signed by `signer` for a device, minted at T0 and paid for 90 days unless overridden. */
const tokenFor = (deviceId: string, over: Partial<LicenseClaims> = {}, signer = key): string => {
  const checkedAt = over.checkedAt ?? T0;
  const paidUntil = over.paidUntil ?? checkedAt + 90 * DAY;
  return signToken({ v: 1, email: 'a@b.c', deviceId, plan: 'monthly', paidUntil, checkedAt, validUntil: Math.min(checkedAt + 37 * DAY, paidUntil + 7 * DAY), kid: signer.kid, ...over }, signer);
};

function setup(safe: SafeStorageLike = fakeSafe) {
  const clock = { sec: T0 };
  const calls: { method: string; req: unknown }[] = [];
  const replies: { next: Reply } = { next: { error: 'network_error' } };
  const answer = (method: string) => async (r: unknown): Promise<Reply> => {
    calls.push({ method, req: r });
    return replies.next;
  };
  const client = { activate: answer('activate'), release: answer('release'), check: answer('check'), claim: answer('claim'), developer: answer('developer') };
  const { log, lines } = captureLog();
  let changes = 0;
  const store = createLicenseStore(db, safe);
  const service = createLicenseService({
    store,
    client,
    trustedKeys,
    now: () => new Date(clock.sec * 1000),
    deviceName: 'MY-PC',
    onChange: () => {
      changes++;
    },
    log,
  });
  return { service, store, clock, calls, replies, lines, changes: () => changes };
}

it('with no token the state is none, Pro is off, and the device id is stable across services', () => {
  const a = setup();
  expect(a.service.view().state).toBe('none');
  expect(a.service.isPro()).toBe(false);
  expect(a.service.view()).toMatchObject({ email: null, plan: null, paidUntil: null, validUntil: null, key: null });
  const b = setup();
  expect(b.service.view().deviceId).toBe(a.service.view().deviceId);
  expect(a.service.view().deviceId).toMatch(/^[0-9a-f-]{36}$/);
});

it('activate normalises the key, sends the device, stores the key, and a valid token turns Pro on', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId) };
  const result = await s.service.activate(' idxc-7kq2-m9xa-4trb-h3wd ');
  expect(s.calls).toEqual([{ method: 'activate', req: { key: KEY, deviceId, deviceName: 'MY-PC' } }]);
  expect(result.ok).toBe(true);
  expect(result.license).toMatchObject({ state: 'active', email: 'a@b.c', plan: 'monthly', paidUntil: T0 + 90 * DAY, validUntil: T0 + 37 * DAY, key: KEY });
  expect(s.store.key()).toBe(KEY);
  expect(s.service.view().key).toBe(KEY);
  expect(s.service.isPro()).toBe(true);
  expect(s.service.status()).toEqual({ state: 'active', paidUntil: T0 + 90 * DAY });
  expect(s.changes()).toBe(1);
});

it('release sends the normalised key and the device to release, and stores the key', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId) };
  const result = await s.service.release('7KQ2M9XA4TRBH3WD', 'old-dev');
  expect(s.calls).toEqual([{ method: 'release', req: { key: KEY, deviceId, deviceName: 'MY-PC', releaseDeviceId: 'old-dev' } }]);
  expect(result.license.key).toBe(KEY);
});

it('claim sends the trimmed email and order ID with the device, stores the key the server returns, and turns Pro on', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId), key: KEY };
  const result = await s.service.claim(' a@b.c ', ' 1e424e8bbc51a33dae6ae2fa76f803f7 ');
  expect(s.calls).toEqual([{ method: 'claim', req: { email: 'a@b.c', orderId: '1e424e8bbc51a33dae6ae2fa76f803f7', deviceId, deviceName: 'MY-PC' } }]);
  expect(result).toMatchObject({ ok: true, license: { state: 'active', key: KEY } });
  expect(s.store.key()).toBe(KEY);
  expect(s.service.isPro()).toBe(true);
});

it('claim sends the order ID without the spaces and line breaks pasted inside it', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId), key: KEY };
  await s.service.claim('a@b.c', '1e424e8bbc51a33dae6ae2f\r\na76f803f7 ');
  expect(s.calls).toMatchObject([{ method: 'claim', req: { orderId: '1e424e8bbc51a33dae6ae2fa76f803f7' } }]);
});

it('claim with a blank email or order ID is bad_request without asking the server', async () => {
  const s = setup();
  expect(await s.service.claim('', 'ref')).toMatchObject({ ok: false, error: 'bad_request' });
  expect(await s.service.claim('a@b.c', '  ')).toMatchObject({ ok: false, error: 'bad_request' });
  expect(s.calls).toEqual([]);
});

it('a failed claim passes order_not_found through and stores nothing', async () => {
  const s = setup();
  s.replies.next = { error: 'order_not_found' };
  expect(await s.service.claim('a@b.c', 'ref')).toMatchObject({ ok: false, error: 'order_not_found', license: { state: 'none', key: null } });
  expect(s.store.key()).toBeNull();
});

it('a claim whose key is missing or unreadable still activates, with no key stored', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId), key: 'garbage' };
  expect(await s.service.claim('a@b.c', 'ref')).toMatchObject({ ok: true, license: { state: 'active', key: null } });
});

it('an unreadable key is bad_request without asking the server', async () => {
  const s = setup();
  expect(await s.service.activate('nope')).toMatchObject({ ok: false, error: 'bad_request', license: { state: 'none', key: null } });
  expect(await s.service.release('IDXC-7KQ2-M9XA-4TRB', 'old-dev')).toMatchObject({ ok: false, error: 'bad_request' });
  expect(s.calls).toEqual([]);
  expect(s.changes()).toBe(0);
});

it('a failed activate does not store the key', async () => {
  const s = setup();
  s.replies.next = { error: 'key_not_found' };
  expect(await s.service.activate(KEY)).toMatchObject({ ok: false, error: 'key_not_found', license: { key: null } });
  expect(s.store.key()).toBeNull();
});

it('a token signed by an untrusted key is bad_token and leaves the state none', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId, {}, other) };
  const result = await s.service.activate(KEY);
  expect(result).toMatchObject({ ok: false, error: 'bad_token' });
  expect(s.service.view().state).toBe('none');
  expect(s.changes()).toBe(0);
});

it('a token for another device is bad_token and keeps the token already stored', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  const stored = s.store.token();
  s.replies.next = { token: tokenFor('someone-else', { checkedAt: T0 + 5 * DAY }) };
  const result = await s.service.refresh();
  expect(result).toMatchObject({ ok: false, error: 'bad_token' });
  expect(s.store.token()).toBe(stored);
  expect(s.changes()).toBe(1);
});

it('passes device_limit devices and swap_limit retryAt through and changes nothing', async () => {
  const s = setup();
  const devices = [{ deviceId: 'd1', name: 'One', lastSeen: 5 }];
  s.replies.next = { error: 'device_limit', devices };
  expect(await s.service.activate(KEY)).toMatchObject({ ok: false, error: 'device_limit', devices });
  s.replies.next = { error: 'swap_limit', retryAt: 123 };
  expect(await s.service.release(KEY, 'd1')).toMatchObject({ ok: false, error: 'swap_limit', retryAt: 123 });
  expect(s.changes()).toBe(0);
});

it('treats an error outside the server vocabulary (a 500 server_error) as network_error', async () => {
  const s = setup();
  s.replies.next = { error: 'server_error' } as unknown as Reply;
  expect(await s.service.activate(KEY)).toMatchObject({ ok: false, error: 'network_error' });
});

it('refresh without a token is bad_request and makes no call', async () => {
  const s = setup();
  expect(await s.service.refresh()).toMatchObject({ ok: false, error: 'bad_request' });
  expect(s.calls).toEqual([]);
});

it('tick makes no call 29 days after the check and one check call at 30 days', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId) };
  await s.service.activate(KEY);
  s.calls.length = 0;
  s.clock.sec = T0 + 29 * DAY;
  await s.service.tick();
  expect(s.calls).toEqual([]);
  s.clock.sec = T0 + 30 * DAY;
  s.replies.next = { token: tokenFor(deviceId, { checkedAt: T0 + 30 * DAY }) };
  await s.service.tick();
  expect(s.calls).toEqual([{ method: 'check', req: { email: 'a@b.c', deviceId } }]);
  expect(s.changes()).toBe(2);
});

it('tick keeps the token on network_error, so Pro lasts until validUntil', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  s.replies.next = { error: 'network_error' };
  s.clock.sec = T0 + 30 * DAY;
  await s.service.tick();
  expect(s.calls.at(-1)?.method).toBe('check');
  expect(s.service.isPro()).toBe(true);
  s.clock.sec = T0 + 37 * DAY;
  expect(s.service.isPro()).toBe(true);
  s.clock.sec = T0 + 37 * DAY + 1;
  expect(s.service.view().state).toBe('expired');
  expect(s.service.isPro()).toBe(false);
  expect(s.changes()).toBe(1);
});

it('tick logs a failed refresh instead of throwing', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  s.clock.sec = T0 + 31 * DAY;
  s.replies.next = { error: 'network_error' };
  await expect(s.service.tick()).resolves.toBeUndefined();
  expect(s.lines.some((l) => l.startsWith('warn'))).toBe(true);
});

it('a revoked check deletes the token and the key, and the state becomes none', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  s.replies.next = { error: 'revoked' };
  const result = await s.service.refresh();
  expect(result).toMatchObject({ ok: false, error: 'revoked', license: { state: 'none', key: null } });
  expect(s.store.token()).toBeNull();
  expect(s.store.key()).toBeNull();
  expect(s.changes()).toBe(2);
});

it('unknown_device also deletes the token and the key', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  s.replies.next = { error: 'unknown_device' };
  await s.service.refresh();
  expect(s.service.view()).toMatchObject({ state: 'none', key: null });
  expect(s.store.key()).toBeNull();
});

it('other server errors leave the token and the key alone', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  s.replies.next = { error: 'rate_limited' };
  expect(await s.service.refresh()).toMatchObject({ ok: false, error: 'rate_limited', license: { key: KEY } });
  expect(s.service.isPro()).toBe(true);
});

it('signOut deletes the token and the key, and notifies once', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId) };
  await s.service.activate(KEY);
  expect(s.service.signOut()).toMatchObject({ state: 'none', key: null });
  expect(s.store.token()).toBeNull();
  expect(s.store.key()).toBeNull();
  expect(s.changes()).toBe(2);
  s.service.signOut();
  expect(s.changes()).toBe(2);
});

it('a set-back clock is caught from lastSeen and a fresh check recovers it', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId) };
  await s.service.activate(KEY);
  s.clock.sec = T0 + 400 * DAY;
  s.replies.next = { error: 'network_error' };
  await s.service.tick();
  expect(s.store.lastSeen()).toBe(T0 + 400 * DAY);
  s.clock.sec = T0 + 1 * DAY;
  const view = s.service.view();
  expect(view.state).toBe('clock');
  expect(view.email).toBe('a@b.c');
  expect(s.service.isPro()).toBe(false);
  s.replies.next = { token: tokenFor(deviceId, { checkedAt: T0 + DAY }) };
  expect((await s.service.refresh()).ok).toBe(true);
  expect(s.store.lastSeen()).toBe(T0 + DAY);
  expect(s.service.view().state).toBe('active');
});

it('a stored token that fails verification is reported invalid once and deleted by view(), with its key', () => {
  const s = setup();
  s.store.setToken(tokenFor(s.service.view().deviceId, {}, other));
  s.store.setKey(KEY);
  expect(s.service.view()).toMatchObject({ state: 'invalid', key: null });
  expect(s.store.token()).toBeNull();
  expect(s.store.key()).toBeNull();
  expect(s.changes()).toBe(1);
  expect(s.service.view().state).toBe('none');
  expect(s.changes()).toBe(1);
});

it("lastSeen counts the token's checkedAt, so a clock behind a stored token's check is caught", () => {
  const s = setup();
  s.store.resetLastSeen(T0);
  s.store.setToken(tokenFor(s.service.view().deviceId, { checkedAt: T0 + 10 * DAY }));
  expect(s.service.view().state).toBe('clock');
  expect(s.service.isPro()).toBe(false);
  s.clock.sec = T0 + 9 * DAY;
  expect(s.service.view().state).toBe('active');
});

it('a stored token for another device is deleted too', () => {
  const s = setup();
  s.store.setToken(tokenFor('someone-else'));
  expect(s.service.view().state).toBe('invalid');
  expect(s.store.token()).toBeNull();
});

it('a database restored on another PC or profile gets a new device id, so its copied token reads invalid and is deleted', async () => {
  const s = setup();
  const oldId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(oldId) };
  await s.service.activate(KEY);
  expect(s.service.isPro()).toBe(true);
  const elsewhere = setup({ ...fakeSafe, decryptString: () => { throw new Error('cannot decrypt'); } });
  expect(elsewhere.store.deviceId()).not.toBe(oldId);
  expect(elsewhere.service.view().state).toBe('invalid');
  expect(elsewhere.store.token()).toBeNull();
  expect(elsewhere.changes()).toBe(1);
  expect(elsewhere.service.isPro()).toBe(false);
});

it('watch pushes the status once when crossing paidUntil moves the state to grace, and not again without a change', async () => {
  const s = setup();
  s.replies.next = { token: tokenFor(s.service.view().deviceId, { paidUntil: T0 + 10 * DAY }) };
  await s.service.activate(KEY);
  expect(s.changes()).toBe(1);
  await s.service.watch();
  expect(s.changes()).toBe(1);
  s.clock.sec = T0 + 10 * DAY + 1;
  await s.service.watch();
  expect(s.service.status().state).toBe('grace');
  expect(s.changes()).toBe(2);
  await s.service.watch();
  expect(s.changes()).toBe(2);
  expect(s.calls.map(c => c.method)).toEqual(['activate']);
});

it('watch compares with the state at construction, so a stored licence that expires is pushed', async () => {
  const a = setup();
  a.replies.next = { token: tokenFor(a.service.view().deviceId) };
  await a.service.activate(KEY);
  const b = setup();
  await b.service.watch();
  expect(b.changes()).toBe(0);
  b.clock.sec = T0 + 37 * DAY + 1;
  await b.service.watch();
  expect(b.service.status().state).toBe('expired');
  expect(b.changes()).toBe(1);
});

it('watch in the clock state asks the server, so a corrected clock recovers without waiting for the daily tick', async () => {
  const s = setup();
  const deviceId = s.service.view().deviceId;
  s.replies.next = { token: tokenFor(deviceId) };
  await s.service.activate(KEY);
  s.clock.sec = T0 + 400 * DAY;
  s.replies.next = { error: 'network_error' };
  await s.service.tick();
  s.clock.sec = T0 + DAY;
  s.calls.length = 0;
  s.replies.next = { token: tokenFor(deviceId, { checkedAt: T0 + DAY }) };
  await s.service.watch();
  expect(s.calls).toEqual([{ method: 'check', req: { email: 'a@b.c', deviceId } }]);
  expect(s.service.status().state).toBe('active');
});
