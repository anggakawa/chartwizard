import type { ProviderId } from '../shared/providers';
import type { Db } from './db/open';
import { deleteSetting, getSetting, setSetting } from './db/settings';
import { tokenKey } from './settings-keys';

/** The part of Electron's `safeStorage` this module uses; the real one satisfies it structurally. */
export type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
};

const MASK = '••••••••';

/**
 * Dev/headless escape hatch. On a Linux box with no Secret Service (a VPS without
 * gnome-keyring, a CI container) `safeStorage` reports encryption unavailable and every
 * secret write throws, so the app loses its session on each restart and regenerates its
 * device id. With IDX_CHART_ALLOW_PLAINTEXT_STORE=1 secrets are stored unencrypted in the
 * local database instead, which keeps a dev session stable. Never enable this in
 * production: anything that can open the database can read the values.
 */
export const PLAINTEXT_PREFIX = 'plain:';

function plaintextStore(): boolean {
  return process.env.IDX_CHART_ALLOW_PLAINTEXT_STORE === '1';
}
/** Per-DB cache mapping settingKey -> { raw ciphertext, decrypted plaintext }, avoiding repeated OS DPAPI/Keychain calls. */
const decryptCache = new WeakMap<Db, Map<string, { raw: string; plain: string }>>();

function cacheFor(db: Db): Map<string, { raw: string; plain: string }> {
  let map = decryptCache.get(db);
  if (!map) {
    map = new Map();
    decryptCache.set(db, map);
  }
  return map;
}

/**
 * Encrypts and stores `value` under `settingKey`, returning the trimmed value that was stored. `what` names it in the errors
 * ("API token", "API key"). The value is read back only by `loadSecret`: no error here, and nothing else in this module,
 * carries its text.
 */
export function saveSecret(db: Db, safe: SafeStorageLike, settingKey: string, value: string, what: string): string {
  const v = value.trim();
  if (v === '') throw new Error(`${what} is empty`);
  if (plaintextStore()) {
    setSetting(db, settingKey, PLAINTEXT_PREFIX + v);
    return v;
  }
  if (!safe.isEncryptionAvailable()) throw new Error(`Secure storage is unavailable, so the ${what.split(' ')[1]} was not saved.`);
  const encoded = safe.encryptString(v).toString('base64');
  setSetting(db, settingKey, encoded);
  return v;
}

/** The decrypted secret under `settingKey`, or null when none is stored or it cannot be decrypted (say, after a Windows profile change). */
export function loadSecret(db: Db, safe: SafeStorageLike, settingKey: string): string | null {
  const stored = getSetting(db, settingKey);
  if (stored === null) return null;
  if (stored.startsWith(PLAINTEXT_PREFIX)) return stored.slice(PLAINTEXT_PREFIX.length);
  const cache = cacheFor(db);
  const hit = cache.get(settingKey);
  if (hit && hit.raw === stored) return hit.plain;
  try {
    const plain = safe.decryptString(Buffer.from(stored, 'base64'));
    cache.set(settingKey, { raw: stored, plain });
    return plain;
  } catch {
    return null;
  }
}

/** Encrypts and stores `provider`'s token, returning the trimmed token that was stored. */
export function saveToken(db: Db, safe: SafeStorageLike, provider: ProviderId, token: string): string {
  return saveSecret(db, safe, tokenKey(provider), token, 'API token');
}

/** `provider`'s decrypted token, or null when none is stored or it cannot be decrypted. */
export function loadToken(db: Db, safe: SafeStorageLike, provider: ProviderId): string | null {
  return loadSecret(db, safe, tokenKey(provider));
}

export function clearToken(db: Db, provider: ProviderId): void {
  deleteSetting(db, tokenKey(provider));
}

/** What the renderer may show of a token: eight bullets and its last four characters, or the bullets alone for a short one. */
export function maskToken(token: string | null): string | null {
  if (token === null) return null;
  return token.length <= 4 ? MASK : MASK + token.slice(-4);
}
