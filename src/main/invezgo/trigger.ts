// When the controller's 10-minute check starts an Invezgo run (spec §4.6, "When it runs"). Invezgo has no free "what is the newest
// session" call, so the rule is made of what is stored and how the last run ended.
import { INVEZGO_RETRY_MINUTES, type InvezgoAttempt, type InvezgoMode } from '../../shared/invezgo';
import { wibDate } from '../sync/dates';

/**
 * Whether the check starts a run now, at any hour: Invezgo is the active source with a ready key (`ready`), the mode is `daily`, no
 * extra-data run is in flight, a session of the window is not done (`missing`, today's not counted before 18:30 WIB), and neither of
 * these holds it back:
 *  - the last run ended `failed`, `stopped` or `reserve` on today's WIB date;
 *  - the last run found a session not ready less than 30 minutes ago and it is the only one missing.
 * `clearedAt`: Unix seconds of the last change of the source, the key, the mode, the history or the reserve; a run from before it
 * holds nothing back. A run that ended `cap` or `done` with sessions missing is followed by the next check, so history fills.
 */
export function shouldStartInvezgo(i: {
  now: Date; ready: boolean; mode: InvezgoMode; running: boolean; missing: readonly number[]; last: InvezgoAttempt | null;
  clearedAt: number | null;
}): boolean {
  if (!i.ready || i.mode !== 'daily' || i.running || i.missing.length === 0) return false;
  const last = i.last;
  if (last === null || (i.clearedAt !== null && last.at <= i.clearedAt)) return true;
  const held = last.ended === 'failed' || last.ended === 'stopped' || last.ended === 'reserve';
  if (held && wibDate(new Date(last.at * 1000)) === wibDate(i.now)) return false;
  const waiting = i.now.getTime() / 1000 - last.at < INVEZGO_RETRY_MINUTES * 60;
  return !(waiting && last.notReady !== null && i.missing.length === 1 && i.missing[0] === last.notReady);
}
