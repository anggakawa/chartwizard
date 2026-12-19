import { DATA_NOTICE_VERSION } from '../shared/data-notice';
import { DEFAULT_PROVIDER, isMainProvider, isProviderId, PROVIDERS, type ProviderId } from '../shared/providers';
import type { Db } from './db/open';
import { getSetting, setSetting } from './db/settings';
import { KEYS, noticeKey } from './settings-keys';

/**
 * The provider syncs download from; a missing, hand-edited or no longer known value reads as the default, and so does the crypto
 * pair's provider, which only ever serves CC codes and has its own pick.
 */
export function getActiveProvider(db: Db): ProviderId {
  const stored = getSetting(db, KEYS.provider);
  return isProviderId(stored) && isMainProvider(stored) ? stored : DEFAULT_PROVIDER;
}

export function setActiveProvider(db: Db, id: ProviderId): void {
  setSetting(db, KEYS.provider, id);
}

/** The provider crypto (CC) syncs download from; '' (or an unknown value) means the active provider, the default. */
export function getCryptoProvider(db: Db): ProviderId | '' {
  const stored = getSetting(db, KEYS.cryptoProvider);
  return isProviderId(stored) ? stored : '';
}

export function setCryptoProvider(db: Db, id: ProviderId | ''): void {
  setSetting(db, KEYS.cryptoProvider, id);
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
