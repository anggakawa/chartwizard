// The company snapshot (market cap, EPS, dividend yield, sector) behind the screener's fundamental columns. It is fetched at
// most once per WIB day per market, after a sync, and never fails the sync: a plan without the endpoint just leaves those columns empty.
import { getSnapshotInfo, replaceSnapshot, setSnapshotInfo, type SnapshotMarket } from '../db/companies';
import type { Db } from '../db/open';
import { addRunCalls } from '../db/sync-runs';
import type { Log } from '../log';
import type { DataProvider } from '../providers/types';
import { wibDate } from './dates';

export type SnapshotDeps = { db: Db; provider: DataProvider; now: () => Date; log: Log; /** The sync run to charge the calls to; 0 for none. */ runId: number };

/**
 * Fetches and stores the snapshot of `market` unless today's attempt for that market was made already (successful or not, so a
 * plan that refuses the endpoint costs one request a day). A failed fetch keeps the previous rows and records its message.
 * Never throws.
 */
export async function refreshSnapshot(d: SnapshotDeps, market: SnapshotMarket = 'IDX'): Promise<'fetched' | 'skipped' | 'failed'> {
  const { db, provider, log } = d;
  if (provider.companySnapshot === undefined) return 'skipped';
  const today = wibDate(d.now());
  const before = getSnapshotInfo(db, market);
  if (before?.date === today) return 'skipped';
  const callsBefore = provider.callsUsed;
  let outcome: 'fetched' | 'failed';
  try {
    const rows = await provider.companySnapshot(market);
    if (rows.length === 0) throw new Error(`the screener returned no ${market} stocks`);
    replaceSnapshot(db, rows, market);
    setSnapshotInfo(db, { date: today, count: rows.length, error: null }, market);
    log.info(`company snapshot: ${rows.length} ${market} stocks`);
    outcome = 'fetched';
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.warn(`company snapshot failed (${market}): ${message}`);
    try {
      setSnapshotInfo(db, { date: today, count: before?.count ?? 0, error: message }, market);
    } catch {
      // The run outcome stands; the next sync tries again.
    }
    outcome = 'failed';
  }
  const calls = provider.callsUsed - callsBefore;
  if (d.runId > 0 && calls > 0) {
    try {
      addRunCalls(db, d.runId, calls);
    } catch (e) {
      log.warn('could not record the snapshot calls', e);
    }
  }
  return outcome;
}
