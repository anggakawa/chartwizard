import { noticeText } from '../shared/data-notice';
import type { Banner } from '../shared/ipc';
import type { SyncRunRow } from './db/sync-runs';
import type { LicenseStatus } from '../shared/license';
import type { AddonState } from '../shared/arthara-addon';
import { fromYmd, wibDate } from './sync/dates';

/** The one place this text lives; the controller uses it for the `no_token` sync outcome message too. */
export const noTokenText = (providerName: string): string => `Add your ${providerName} API token in Settings to download data.`;
const authText = (providerName: string, needsToken: boolean): string => needsToken
  ? `${providerName} rejected the API token, or your plan does not include this endpoint. Update the token in Settings.`
  : `${providerName} refused the requests. Try Sync now again later, or switch the data provider in Settings.`;

/**
 * The banner for the app's current state: a data notice not agreed to outranks a missing token, which outranks the last run's
 * 401/403, which outranks a network error, and a Pro plan in its grace period shows only when none of those does,
 * and an Arthara data plan in grace or expired shows only when none of those does either.
 * `providerName`, `needsToken` and `noticeAccepted` (absent: agreed) describe the active provider; one that needs no token always has one.
 */
export function bannerFor(i: {
  providerName: string; needsToken: boolean; hasToken: boolean; noticeAccepted?: boolean; lastRun: SyncRunRow | null; latestDate: number | null; license: LicenseStatus;
  /** The Arthara add-on's state; null or absent when it is off or not looked at. */
  addon?: AddonState | null;
}): Banner | null {
  if (i.noticeAccepted === false) return { kind: 'notice', text: noticeText(i.providerName) };
  if (!i.hasToken) return { kind: 'no_token', text: noTokenText(i.providerName) };
  switch (i.lastRun?.status) {
    case 'auth_error':
      return { kind: 'auth', text: authText(i.providerName, i.needsToken) };
    case 'network_error':
      return { kind: 'offline', text: i.latestDate === null ? 'Offline — no data stored yet.' : `Offline — data up to ${fromYmd(i.latestDate)}.` };
    default:
      if (i.license.state === 'grace' && i.license.paidUntil !== null) {
        return { kind: 'grace', text: `Your Pro plan ended on ${fromYmd(wibDate(new Date(i.license.paidUntil * 1000)))}. Renew to keep it.` };
      }
      if (i.addon === 'grace') return { kind: 'addon', text: 'Your Arthara data plan is unpaid — renew to keep it' };
      if (i.addon === 'expired') return { kind: 'addon', text: 'Your Arthara data plan has ended' };
      return null;
  }
}
