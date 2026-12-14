// Where the app keeps its licence: the signed token, this device's id, the licence key it activated with, and the newest time it
// has seen (to catch a clock set back).
import { randomUUID } from 'node:crypto';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import { loadSecret, PLAINTEXT_PREFIX, saveSecret, type SafeStorageLike } from '../secrets';
import { KEYS } from '../settings-keys';

export type LicenseStore = {
  token(): string | null;
  /** Stores the token, or deletes it for null. */
  setToken(t: string | null): void;
  /** This device's id; made and stored on the first call, then kept for the store's lifetime. */
  deviceId(): string;
  /** The licence key this PC activated with; null when there is none or it cannot be decrypted here. */
  key(): string | null;
  /** Stores the key, or deletes it for null. */
  setKey(k: string | null): void;
  /** Unix seconds; 0 until something is stored. */
  lastSeen(): number;
  /** Raises the stored time to `s`; an earlier `s` is ignored. */
  setLastSeen(s: number): void;
  /** Sets the stored time as given, even backwards: a fresh server check proves the clock. */
  resetLastSeen(s: number): void;
};

/**
 * The device id and the licence key are stored encrypted with `safe` (Windows DPAPI: per user, per machine), as `secrets.ts`
 * stores API tokens. So a database backup restored on another PC or Windows profile cannot read them: it makes a new id, the
 * copied token, naming the old id, no longer verifies, and the key reads as none. Without encryption (never on Windows) both are
 * stored, and read, as plain text.
 */
export function createLicenseStore(db: Db, safe: SafeStorageLike): LicenseStore {
  let cachedId: string | null = null;

  // Both go through `secrets.ts` so the licence data and the account session use one
  // storage format: encrypted normally, `plain:`-prefixed when the dev plaintext store
  // is enabled. A private copy here used to write values the shared loader could not
  // read, which silently reset the device id on every start.
  const readSecret = (setting: string): string | null => loadSecret(db, safe, setting);

  const writeSecret = (setting: string, value: string): void => {
    try {
      saveSecret(db, safe, setting, value, 'licence value');
    } catch {
      // Licence data must exist even where secure storage does not (a Linux box
      // without a keyring). The prefix keeps it readable by `loadSecret`.
      setSetting(db, setting, PLAINTEXT_PREFIX + value);
    }
  };

  const newId = (): string => {
    const id = randomUUID();
    writeSecret(KEYS.licenseDeviceId, id);
    return id;
  };

  const lastSeen = (): number => {
    const n = Number(getSetting(db, KEYS.licenseLastSeen));
    return Number.isFinite(n) ? n : 0;
  };
  return {
    token: () => getSetting(db, KEYS.licenseToken),
    setToken(t) {
      if (t === null) deleteSetting(db, KEYS.licenseToken);
      else setSetting(db, KEYS.licenseToken, t);
    },
    deviceId() {
      cachedId ??= readSecret(KEYS.licenseDeviceId) ?? newId();
      return cachedId;
    },
    key: () => readSecret(KEYS.licenseKey),
    setKey(k) {
      if (k === null) deleteSetting(db, KEYS.licenseKey);
      else writeSecret(KEYS.licenseKey, k);
    },
    lastSeen,
    setLastSeen(s) {
      if (s > lastSeen()) setSetting(db, KEYS.licenseLastSeen, String(s));
    },
    resetLastSeen(s) {
      setSetting(db, KEYS.licenseLastSeen, String(s));
    },
  };
}
