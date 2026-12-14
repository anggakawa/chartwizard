// What Settings shows of order flow: the collection, what it costs and how much is stored.
import { OF_CALLS, type OrderflowView } from '../../shared/orderflow';
import { storedCount } from '../db/orderflow';
import type { Db } from '../db/open';
import { collection, floorOf, orderflowMissing, snapshotCollection } from './plan';
import { lastOrderflowAttempt } from './run';
import { readOrderflowSettings, readOrderflowSource } from './settings';

/** Trading sessions in a month, for the monthly estimate. */
const SESSIONS_A_MONTH = 21;

export function orderflowView(d: { db: Db; of: Db; now: Date }): OrderflowView {
  const { db, of } = d;
  const c = collection(db);
  const all = snapshotCollection(db);
  const missing = orderflowMissing(db, of, d.now);
  return {
    settings: readOrderflowSettings(db),
    source: readOrderflowSource(db),
    collection: c.codes.length,
    watchlist: c.watchlist,
    universe: all.codes.length,
    monthly: c.codes.length * OF_CALLS * SESSIONS_A_MONTH,
    historyLeft: missing.history,
    historyCost: missing.history * OF_CALLS,
    stored: storedCount(of),
    floor: floorOf(of),
    lastAttempt: lastOrderflowAttempt(of),
  };
}
