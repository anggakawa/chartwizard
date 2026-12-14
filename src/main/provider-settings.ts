import { DATA_NOTICE_VERSION } from '../shared/data-notice';
import { DEFAULT_PROVIDER, isProviderId, PROVIDERS, type ProviderId } from '../shared/providers';
import type { Db } from './db/open';
import { getSetting, setSetting } from './db/settings';
import { KEYS, noticeKey } from './settings-keys';

/** The provider syncs download from; a missing, hand-edited or no longer known value reads as the default. */
export function getActiveProvider(db: Db): ProviderId {
  const stored = getSetting(db, KEYS.provider);
  return isProviderId(stored) ? stored : DEFAULT_PROVIDER;
}

export function setActiveProvider(db: Db, id: ProviderId): void {
  setSetting(db, KEYS.provider, id);
}

/** Whether the user agreed to the current version of `id`'s data notice. */
export function isNoticeAccepted(db: Db, id: ProviderId): boolean {
  return getSetting(db, noticeKey(id)) === DATA_NOTICE_VERSION;
}

export function acceptNotice(db: Db, id: ProviderId): void {
  setSetting(db, noticeKey(id), DATA_NOTICE_VERSION);
}

/** The providers whose current notice the user agreed to, in `PROVIDERS` order. */
export function acceptedNotices(db: Db): ProviderId[] {
  return PROVIDERS.map(p => p.id).filter(id => isNoticeAccepted(db, id));
}
