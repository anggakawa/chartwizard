// The one setting auto-update keeps: whether the background checks are on.
import type { Db } from '../db/open';
import { getSetting, setSetting } from '../db/settings';
import { KEYS } from '../settings-keys';

/** On unless the stored value is exactly 'off', so a missing or hand-edited row never silently turns updates off. */
export function readAutoUpdate(db: Db): boolean {
  return getSetting(db, KEYS.autoUpdate) !== 'off';
}

export function writeAutoUpdate(db: Db, on: boolean): void {
  setSetting(db, KEYS.autoUpdate, on ? 'on' : 'off');
}
