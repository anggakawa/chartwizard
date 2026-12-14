// What Settings shows of Invezgo: the key's mask, the collection settings, what they cost and how much is stored.
import { INVEZGO_DEFAULT_BROKERS, INVEZGO_HISTORIES, type InvezgoAccount, type InvezgoHistory, type InvezgoView } from '../../shared/invezgo';
import type { Db } from '../db/open';
import { maskToken, type SafeStorageLike } from '../secrets';
import { invezgoMissing, lastInvezgoAttempt } from './run';
import { isInvezgoNoticeAccepted, loadInvezgoKey, readInvezgoSettings } from './settings';
import { doneDaysCount, invezgoBrokers } from './store';

/** Trading sessions in a month, for the monthly estimate. */
const SESSIONS_A_MONTH = 21;

export function invezgoView(d: { db: Db; ax: Db; safe: SafeStorageLike; account: InvezgoAccount | null; now: Date }): InvezgoView {
  const { db, ax } = d;
  const key = loadInvezgoKey(db, d.safe);
  const brokers = invezgoBrokers(ax, null).length;
  // Two reads a member: its foreign and its domestic rows. Before the list was read, the exchange's 95 members stand in.
  const perSession = 2 * (brokers || INVEZGO_DEFAULT_BROKERS);
  return {
    hasKey: key !== null,
    keyMask: maskToken(key),
    noticeAccepted: isInvezgoNoticeAccepted(db),
    settings: readInvezgoSettings(db),
    brokers,
    perSession,
    monthly: perSession * SESSIONS_A_MONTH,
    historyCost: Object.fromEntries(INVEZGO_HISTORIES.map((h) => [h, h * perSession])) as Record<InvezgoHistory, number>,
    stored: { ...doneDaysCount(ax), missing: invezgoMissing(db, ax, d.now).length },
    account: d.account,
    lastAttempt: lastInvezgoAttempt(ax),
  };
}
