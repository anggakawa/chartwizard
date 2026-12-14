import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb } from '../../../src/main/db/open';
import type { Db } from '../../../src/main/db/open';
import { getSetting } from '../../../src/main/db/settings';
import { createLicenseStore } from '../../../src/main/license/store';
import { KEYS } from '../../../src/main/settings-keys';
import { fakeSafe } from '../../helpers/fake-safe';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

/** Another PC or Windows profile: it cannot decrypt what `fakeSafe` encrypted. */
const otherSafe = { ...fakeSafe, decryptString: (): string => { throw new Error('cannot decrypt'); } };
const noEncryption = { ...fakeSafe, isEncryptionAvailable: () => false };

it('stores, replaces and deletes the token', () => {
  const s = createLicenseStore(db, fakeSafe);
  expect(s.token()).toBeNull();
  s.setToken('A');
  expect(createLicenseStore(db, fakeSafe).token()).toBe('A');
  s.setToken(null);
  expect(s.token()).toBeNull();
});

it('makes the device id on first use and keeps it across stores on the same database', () => {
  const id = createLicenseStore(db, fakeSafe).deviceId();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(createLicenseStore(db, fakeSafe).deviceId()).toBe(id);
});

it('stores the device id encrypted, never in plain text', () => {
  const id = createLicenseStore(db, fakeSafe).deviceId();
  const stored = getSetting(db, KEYS.licenseDeviceId)!;
  expect(stored).not.toContain(id);
  expect(stored).toBe(fakeSafe.encryptString(id).toString('base64'));
});

it('a database restored under another safe (another PC or profile) gets a new device id, stored for that safe', () => {
  const id = createLicenseStore(db, fakeSafe).deviceId();
  const fresh = createLicenseStore(db, otherSafe).deviceId();
  expect(fresh).toMatch(/^[0-9a-f-]{36}$/);
  expect(fresh).not.toBe(id);
  expect(getSetting(db, KEYS.licenseDeviceId)).toBe(otherSafe.encryptString(fresh).toString('base64'));
});

it("caches the device id for the store's lifetime", () => {
  const s = createLicenseStore(db, fakeSafe);
  const id = s.deviceId();
  db.prepare('DELETE FROM settings WHERE key = ?').run(KEYS.licenseDeviceId);
  expect(s.deviceId()).toBe(id);
});

it('without encryption it stores the device id in plain text and reads a plain one back', () => {
  const id = createLicenseStore(db, noEncryption).deviceId();
  expect(getSetting(db, KEYS.licenseDeviceId)).toBe('plain:' + id);
  expect(createLicenseStore(db, noEncryption).deviceId()).toBe(id);
});

it('stores the licence key encrypted, reads it back, and deletes it for null', () => {
  const s = createLicenseStore(db, fakeSafe);
  expect(s.key()).toBeNull();
  s.setKey('IDXC-7KQ2-M9XA-4TRB-H3WD');
  const stored = getSetting(db, KEYS.licenseKey)!;
  expect(stored).not.toContain('7KQ2');
  expect(stored).toBe(fakeSafe.encryptString('IDXC-7KQ2-M9XA-4TRB-H3WD').toString('base64'));
  expect(createLicenseStore(db, fakeSafe).key()).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
  s.setKey(null);
  expect(getSetting(db, KEYS.licenseKey)).toBeNull();
  expect(s.key()).toBeNull();
});

it('reads a key stored under another safe (another PC or profile) as null', () => {
  createLicenseStore(db, fakeSafe).setKey('IDXC-7KQ2-M9XA-4TRB-H3WD');
  expect(createLicenseStore(db, otherSafe).key()).toBeNull();
});

it('without encryption it stores the key in plain text and reads a plain one back', () => {
  createLicenseStore(db, noEncryption).setKey('IDXC-7KQ2-M9XA-4TRB-H3WD');
  expect(getSetting(db, KEYS.licenseKey)).toBe('plain:IDXC-7KQ2-M9XA-4TRB-H3WD');
  expect(createLicenseStore(db, noEncryption).key()).toBe('IDXC-7KQ2-M9XA-4TRB-H3WD');
});

it('setLastSeen keeps the maximum while resetLastSeen sets the value as given', () => {
  const s = createLicenseStore(db, fakeSafe);
  expect(s.lastSeen()).toBe(0);
  s.setLastSeen(100);
  s.setLastSeen(50);
  expect(s.lastSeen()).toBe(100);
  s.resetLastSeen(40);
  expect(s.lastSeen()).toBe(40);
});
