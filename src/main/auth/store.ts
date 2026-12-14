// Persistent storage for the v2 Chartwizard Account (encrypted refresh token, signed v2 entitlement token, display email).
// Reuses the canonical deviceId & lastSeen clock-guard from LicenseStore. Imports no `electron`.
import { randomUUID } from 'node:crypto';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import { loadSecret, PLAINTEXT_PREFIX, saveSecret, type SafeStorageLike } from '../secrets';
import { KEYS } from '../settings-keys';

export type AccountStore = {
  deviceId(): string;
  lastSeen(): number;
  setLastSeen(unixSec: number): void;
  resetLastSeen(unixSec: number): void;
  refreshToken(): string | null;
  setRefreshToken(token: string | null): void;
  entitlementToken(): string | null;
  setEntitlementToken(token: string | null): void;
  email(): string | null;
  setEmail(email: string | null): void;
  clear(): void;
};

export function createAccountStore(db: Db, safe: SafeStorageLike): AccountStore {
  let cachedDeviceId: string | null = null;

  function deviceId(): string {
    if (cachedDeviceId !== null) return cachedDeviceId;
    const stored = loadSecret(db, safe, KEYS.licenseDeviceId);
    if (stored !== null && stored.trim() !== '') {
      cachedDeviceId = stored;
      return stored;
    }
    const fresh = randomUUID();
    try {
      saveSecret(db, safe, KEYS.licenseDeviceId, fresh, 'device ID');
    } catch {
      // No keyring and no plaintext store enabled: keep an id anyway, in the format
      // `loadSecret` can still read back.
      setSetting(db, KEYS.licenseDeviceId, PLAINTEXT_PREFIX + fresh);
    }
    cachedDeviceId = fresh;
    return fresh;
  }

  function lastSeen(): number {
    const raw = getSetting(db, KEYS.licenseLastSeen);
    const n = raw === null ? 0 : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  return {
    deviceId,
    lastSeen,
    setLastSeen(unixSec) {
      if (unixSec > lastSeen()) setSetting(db, KEYS.licenseLastSeen, String(unixSec));
    },
    resetLastSeen(unixSec) {
      setSetting(db, KEYS.licenseLastSeen, String(unixSec));
    },
    refreshToken() {
      return loadSecret(db, safe, KEYS.accountRefreshToken);
    },
    setRefreshToken(token) {
      if (token === null) deleteSetting(db, KEYS.accountRefreshToken);
      else saveSecret(db, safe, KEYS.accountRefreshToken, token, 'refresh token');
    },
    entitlementToken() {
      return getSetting(db, KEYS.accountEntitlementToken);
    },
    setEntitlementToken(token) {
      if (token === null) deleteSetting(db, KEYS.accountEntitlementToken);
      else setSetting(db, KEYS.accountEntitlementToken, token);
    },
    email() {
      return getSetting(db, KEYS.accountEmail);
    },
    setEmail(email) {
      if (email === null) deleteSetting(db, KEYS.accountEmail);
      else setSetting(db, KEYS.accountEmail, email);
    },
    clear() {
      deleteSetting(db, KEYS.accountRefreshToken);
      deleteSetting(db, KEYS.accountEntitlementToken);
      deleteSetting(db, KEYS.accountEmail);
    },
  };
}
