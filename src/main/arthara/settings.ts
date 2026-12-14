// The Arthara key, the agreement to its notice and the collection settings: rows of the market database's `settings` table.
import { ARTHARA_DEFAULTS, ARTHARA_MAX_RESERVE, isArtharaMode, BROKER_HISTORIES, type ArtharaSettings, type BrokerHistory } from '../../shared/arthara';
import { ARTHARA_NOTICE_VERSION } from '../../shared/data-notice';
import { isSectorMinValue } from '../../shared/sectors';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import { loadSecret, saveSecret, type SafeStorageLike } from '../secrets';
import { KEYS } from '../settings-keys';

const isHistory = (v: unknown): v is BrokerHistory => (BROKER_HISTORIES as readonly unknown[]).includes(v);
const isReserve = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= ARTHARA_MAX_RESERVE;

/** A stored decimal string as a number; NaN when it is missing or not a plain decimal. */
const stored = (db: Db, key: string): number => {
  const s = getSetting(db, key);
  return s !== null && /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
};

/** Stores the key (trimmed) and the agreement to the current notice together. Throws on an empty key or one holding whitespace or a control character inside. */
export function saveArtharaKey(db: Db, safe: SafeStorageLike, key: string): void {
  const k = key.trim();
  if (/[\s\u0000-\u001f\u007f]/.test(k)) throw new Error('The API key holds a space or a control character.');
  db.transaction(() => {
    saveSecret(db, safe, KEYS.artharaKey, k, 'API key');
    setSetting(db, KEYS.artharaNotice, ARTHARA_NOTICE_VERSION);
  })();
}

/** Removes the key. The agreement, the settings and everything in arthara.sqlite stay. */
export function clearArtharaKey(db: Db): void {
  deleteSetting(db, KEYS.artharaKey);
}

export function loadArtharaKey(db: Db, safe: SafeStorageLike): string | null {
  return loadSecret(db, safe, KEYS.artharaKey);
}

export function isArtharaNoticeAccepted(db: Db): boolean {
  return getSetting(db, KEYS.artharaNotice) === ARTHARA_NOTICE_VERSION;
}

/** The key when one is stored and the current notice is agreed; null otherwise. No Arthara call is made without it. */
export function artharaReadyKey(db: Db, safe: SafeStorageLike): string | null {
  return isArtharaNoticeAccepted(db) ? loadArtharaKey(db, safe) : null;
}

/** A stored value that is missing or not valid reads as its default. */
export function readArtharaSettings(db: Db): ArtharaSettings {
  const mode = getSetting(db, KEYS.artharaBrokersMode);
  const flowMode = getSetting(db, KEYS.artharaFlowMode);
  const liquidMin = stored(db, KEYS.artharaLiquidMin);
  const history = stored(db, KEYS.artharaBrokersHistory);
  const reserve = stored(db, KEYS.artharaReserve);
  return {
    brokersMode: isArtharaMode(mode) ? mode : ARTHARA_DEFAULTS.brokersMode,
    flowMode: isArtharaMode(flowMode) ? flowMode : ARTHARA_DEFAULTS.flowMode,
    liquidMin: isSectorMinValue(liquidMin) ? liquidMin : ARTHARA_DEFAULTS.liquidMin,
    history: isHistory(history) ? history : ARTHARA_DEFAULTS.history,
    reserve: isReserve(reserve) ? reserve : ARTHARA_DEFAULTS.reserve,
  };
}

/** Validates and stores the given fields; throws `Error` with a sentence for the user on an invalid one. Returns the settings after the write. */
export function writeArtharaSettings(db: Db, patch: Partial<ArtharaSettings>): ArtharaSettings {
  if (patch.brokersMode !== undefined && !isArtharaMode(patch.brokersMode)) throw new Error('That is not a broker summary mode.');
  if (patch.flowMode !== undefined && !isArtharaMode(patch.flowMode)) throw new Error('That is not a foreign flow mode.');
  if (patch.liquidMin !== undefined && !isSectorMinValue(patch.liquidMin)) throw new Error('That is not a liquidity threshold.');
  if (patch.history !== undefined && !isHistory(patch.history)) throw new Error('Broker history is 60, 250 or 750 sessions.');
  if (patch.reserve !== undefined && !isReserve(patch.reserve)) {
    throw new Error(`The reserve is a whole number of requests from 0 to ${ARTHARA_MAX_RESERVE}.`);
  }
  db.transaction(() => {
    if (patch.brokersMode !== undefined) setSetting(db, KEYS.artharaBrokersMode, patch.brokersMode);
    if (patch.flowMode !== undefined) setSetting(db, KEYS.artharaFlowMode, patch.flowMode);
    if (patch.liquidMin !== undefined) setSetting(db, KEYS.artharaLiquidMin, String(patch.liquidMin));
    if (patch.history !== undefined) setSetting(db, KEYS.artharaBrokersHistory, String(patch.history));
    if (patch.reserve !== undefined) setSetting(db, KEYS.artharaReserve, String(patch.reserve));
  })();
  return readArtharaSettings(db);
}
