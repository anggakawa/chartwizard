// When the controller's 10-minute check starts the order-flow runs (spec §4.5, "When it runs").
import { INVEZGO_RETRY_MINUTES } from '../../shared/invezgo';
import type { OrderflowAttempt, OrderflowMode } from '../../shared/orderflow';
import type { OrderflowSource } from './settings';
import { wibDate } from '../sync/dates';

/**
 * Whether the check starts the order-flow runs now: Invezgo is the order-flow source (the add-on collects its own), an Invezgo key is ready, order flow is `daily`, no extra-data run is in
 * flight, and something is still to read: a stock of the newest session, or a stock-session of history above the floor.
 *
 * What holds it back is its own last attempt, when that ended `failed`, `stopped` or `reserve` on today's WIB date:
 *  - one of the `newest` part holds everything back for the day;
 *  - one of the `history` part holds only history back, so the evening's new session is still read.
 * And a newest session that was not published is asked again no sooner than 30 minutes later.
 * `clearedAt`: Unix seconds of the last change of the key or an order-flow setting; an attempt from before it holds nothing back.
 */
export function shouldStartOrderflow(i: {
  now: Date; ready: boolean; mode: OrderflowMode; source: OrderflowSource; running: boolean; missing: { newest: number; history: number; session: number | null };
  last: OrderflowAttempt | null; clearedAt: number | null;
}): boolean {
  if (!i.ready || i.mode !== 'daily' || i.source !== 'invezgo' || i.running) return false;
  if (i.missing.newest === 0 && i.missing.history === 0) return false;
  const last = i.last;
  if (last === null || (i.clearedAt !== null && last.at <= i.clearedAt)) return true;
  const today = wibDate(new Date(last.at * 1000)) === wibDate(i.now);
  const held = today && (last.ended === 'failed' || last.ended === 'stopped' || last.ended === 'reserve');
  if (i.missing.newest > 0) {
    if (held && last.part === 'newest') return false;
    const waiting = i.now.getTime() / 1000 - last.at < INVEZGO_RETRY_MINUTES * 60;
    // Only the unpublished session is left to read: wait before asking for it again.
    return !(waiting && last.notReady !== null && last.notReady === i.missing.session && (i.missing.history === 0 || held));
  }
  return !held;
}
