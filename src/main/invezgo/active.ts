// What the readers ask about the active extra-data source (spec §4.7), so none of them reads one source's settings directly.
import { EXTRA_SOURCE_NAMES, INVEZGO_FILLS_FLOW } from '../../shared/invezgo';
import { artharaReadyKey, readArtharaSettings } from '../arthara/settings';
import type { Db } from '../db/open';
import type { SafeStorageLike } from '../secrets';
import { invezgoReadyKey, readExtraSource, readInvezgoSettings } from './settings';

/** What `activeReadyKey` returns for the add-on, which has no key: never an API key, and never to be sent as one. */
export const ADDON_READY = 'addon';

/** Whether the active source collects exact foreign flow: Arthara unless its flow mode is `off`; Invezgo unless its mode is `off`; the add-on always. */
export function activeCollectsFlow(db: Db): boolean {
  const source = readExtraSource(db);
  if (source === 'artharaAddon') return true;
  return source === 'invezgo' ? INVEZGO_FILLS_FLOW && readInvezgoSettings(db).mode !== 'off' : readArtharaSettings(db).flowMode !== 'off';
}

/** Whether the active source collects broker summary. */
export function activeBrokersOn(db: Db): boolean {
  const source = readExtraSource(db);
  if (source === 'artharaAddon') return true;
  return source === 'invezgo' ? readInvezgoSettings(db).mode !== 'off' : readArtharaSettings(db).brokersMode !== 'off';
}

/**
 * The active source's key when one is stored and its notice is agreed; null otherwise. For the add-on, which has none, the sentinel
 * `ADDON_READY` while `addonServes` is true (`AddonStatus.serves()`, which holds through a relay blip). Callers only compare it with null: it is not a key.
 */
export function activeReadyKey(db: Db, safe: SafeStorageLike, addonServes = false): string | null {
  const source = readExtraSource(db);
  if (source === 'artharaAddon') return addonServes ? ADDON_READY : null;
  return source === 'invezgo' ? invezgoReadyKey(db, safe) : artharaReadyKey(db, safe);
}

/** "Arthara", "Invezgo" or "Arthara live (add-on)": how a message names the active source. */
export function activeSourceName(db: Db): string {
  return EXTRA_SOURCE_NAMES[readExtraSource(db)];
}

/** A value that changes whenever the source or what it collects of foreign flow changes: part of what flow results are cached under. */
export function extraFlowKey(db: Db): string {
  const source = readExtraSource(db);
  return `${source}:${source === 'artharaAddon' ? 'addon' : source === 'invezgo' ? readInvezgoSettings(db).mode : readArtharaSettings(db).flowMode}`;
}
