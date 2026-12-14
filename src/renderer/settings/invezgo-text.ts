// The wording of Settings → Extra data → Invezgo: every label, line and number format the section shows.
import { EXTRA_SOURCE_NAMES, type ExtraSource, type InvezgoAccount, type InvezgoAttempt, type InvezgoHistory, type InvezgoMode, type InvezgoView } from '../../shared/invezgo';
import { ymdToIso } from '../format';

export const SOURCE_LABEL: Record<ExtraSource, string> = EXTRA_SOURCE_NAMES;

/** Under the source choice: what a switch does and does not do. */
export const SOURCE_NOTE = 'Broker summary and exact foreign flow come from one service at a time. Switching keeps everything either one stored.';

export const INVEZGO_MODE_LABEL: Record<InvezgoMode, string> = { off: 'Off', daily: 'Daily, whole market' };

const count = (n: number): string => n.toLocaleString('en-US');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '20 Dec' from Invezgo's `expire`, which is WIB wall-clock with a literal `Z`: its date is read as written, never converted. */
function dayMonth(expire: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(expire);
  return m === null ? expire : `${Number(m[2])} ${MONTHS[Number(m[1]) - 1] ?? m[1]}`;
}

/** 'ADVANCE · 49,895 of 50,000 requests left · resets 20 Dec'; 'Plan not read yet.' for null; a blocked account says so. */
export function invezgoAccountText(a: InvezgoAccount | null): string {
  if (a === null) return 'Plan not read yet.';
  const blocked = a.blocked ? ' · blocked by Invezgo' : '';
  return `${a.plan} · ${count(a.remaining)} of ${count(a.limit)} requests left · resets ${dayMonth(a.resetsAt)}${blocked}`;
}

/** 'about 3,990 requests a month (190 a session)'; 'no requests' in mode off. */
export function invezgoEstimateText(mode: InvezgoMode, v: Pick<InvezgoView, 'monthly' | 'perSession'>): string {
  return mode === 'off' ? 'no requests' : `about ${count(v.monthly)} requests a month (${count(v.perSession)} a session)`;
}

/** '60 sessions, about 11,400 requests to fill' */
export function invezgoHistoryLabel(h: InvezgoHistory, cost: number): string {
  return `${h} sessions, about ${count(cost)} requests to fill`;
}

/** 'Invezgo stored 20 sessions through 2026-11-19. 3 sessions of the history still to read.'; 'Nothing collected yet.' with none. */
export function invezgoStoredText(s: InvezgoView['stored']): string {
  const missing = s.missing > 0 ? ` ${count(s.missing)} ${s.missing === 1 ? 'session' : 'sessions'} of the history still to read.` : '';
  if (s.sessions === 0) return `Nothing collected yet.${missing}`;
  const through = s.through === null ? '' : ` through ${ymdToIso(s.through)}`;
  return `Invezgo stored ${count(s.sessions)} ${s.sessions === 1 ? 'session' : 'sessions'}${through}.${missing}`;
}

/** 'Last run: 3 sessions, 571 calls.'; 'No run yet.' for null. One full stop at the end, never two. */
export function invezgoLastRunText(a: InvezgoAttempt | null): string {
  return a === null ? 'No run yet.' : `Last run: ${a.message.replace(/\.+$/, '')}.`;
}
