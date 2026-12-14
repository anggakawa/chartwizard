// Which extra-data source is active, and Invezgo's key, the agreement to its notice and its collection settings: rows of the
// market database's `settings` table (spec §4.4).
import {
  INVEZGO_DEFAULTS, INVEZGO_HISTORIES, INVEZGO_MAX_RESERVE, isExtraSource, isInvezgoMode, type ExtraSource, type InvezgoHistory,
  type InvezgoSettings,
} from '../../shared/invezgo';
import { INVEZGO_NOTICE_VERSION } from '../../shared/data-notice';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import { loadSecret, saveSecret, type SafeStorageLike } from '../secrets';
import { KEYS } from '../settings-keys';

const isHistory = (v: unknown): v is InvezgoHistory => (INVEZGO_HISTORIES as readonly unknown[]).includes(v);
const isReserve = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= INVEZGO_MAX_RESERVE;

/** A stored whole number; NaN when it is missing or not one. */
const stored = (db: Db, key: string): number => {
  const s = getSetting(db, key);
  return s !== null && /^\d+$/.test(s) ? Number(s) : NaN;
};

/** The source that collects broker summary and exact foreign flow. Missing or not valid reads as `arthara`, which every install before this choice is. */
export function readExtraSource(db: Db): ExtraSource {
  const v = getSetting(db, KEYS.extraSource);
  return isExtraSource(v) ? v : 'arthara';
}

/** Throws `Error` with a sentence for the user on a value that is not a source. Nothing stored by either source is touched. */
export function writeExtraSource(db: Db, source: unknown): ExtraSource {
  if (!isExtraSource(source)) throw new Error('The extra data source is Arthara or Invezgo.');
  setSetting(db, KEYS.extraSource, source);
  return source;
}

/** Stores the key (trimmed) and the agreement to the current notice together. Throws on an empty key or one holding whitespace or a control character inside. */
export function saveInvezgoKey(db: Db, safe: SafeStorageLike, key: string): void {
  const k = key.trim();
  if (/[\s\u0000-\u001f\u007f]/.test(k)) throw new Error('The API key holds a space or a control character.');
  db.transaction(() => {
    saveSecret(db, safe, KEYS.invezgoKey, k, 'API key');
    setSetting(db, KEYS.invezgoNotice, INVEZGO_NOTICE_VERSION);
  })();
}

/** Removes the key. The agreement, the settings and everything stored stay. */
export function clearInvezgoKey(db: Db): void {
  deleteSetting(db, KEYS.invezgoKey);
}

export function loadInvezgoKey(db: Db, safe: SafeStorageLike): string | null {
  return loadSecret(db, safe, KEYS.invezgoKey);
}

export function isInvezgoNoticeAccepted(db: Db): boolean {
  return getSetting(db, KEYS.invezgoNotice) === INVEZGO_NOTICE_VERSION;
}

/** The key when one is stored and the current notice is agreed; null otherwise. No Invezgo call is made without it. */
export function invezgoReadyKey(db: Db, safe: SafeStorageLike): string | null {
  return isInvezgoNoticeAccepted(db) ? loadInvezgoKey(db, safe) : null;
}

/** A stored value that is missing or not valid reads as its default. */
export function readInvezgoSettings(db: Db): InvezgoSettings {
  const mode = getSetting(db, KEYS.invezgoMode);
  const history = stored(db, KEYS.invezgoHistory);
  const reserve = stored(db, KEYS.invezgoReserve);
  return {
    mode: isInvezgoMode(mode) ? mode : INVEZGO_DEFAULTS.mode,
    history: isHistory(history) ? history : INVEZGO_DEFAULTS.history,
    reserve: isReserve(reserve) ? reserve : INVEZGO_DEFAULTS.reserve,
  };
}

/** Validates and stores the given fields; throws `Error` with a sentence for the user on an invalid one. Returns the settings after the write. */
export function writeInvezgoSettings(db: Db, patch: Partial<InvezgoSettings>): InvezgoSettings {
  if (patch.mode !== undefined && !isInvezgoMode(patch.mode)) throw new Error('That is not an Invezgo collection mode.');
  if (patch.history !== undefined && !isHistory(patch.history)) throw new Error(`History is ${INVEZGO_HISTORIES.join(', ')} sessions.`);
  if (patch.reserve !== undefined && !isReserve(patch.reserve)) {
    throw new Error(`The reserve is a whole number of requests from 0 to ${INVEZGO_MAX_RESERVE}.`);
  }
  db.transaction(() => {
    if (patch.mode !== undefined) setSetting(db, KEYS.invezgoMode, patch.mode);
    if (patch.history !== undefined) setSetting(db, KEYS.invezgoHistory, String(patch.history));
    if (patch.reserve !== undefined) setSetting(db, KEYS.invezgoReserve, String(patch.reserve));
  })();
  return readInvezgoSettings(db);
}
