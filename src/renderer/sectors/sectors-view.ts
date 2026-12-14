// The Sectors tab's wording and empty states, apart from React so they can be tested. Pure.
import type { AppStatus } from '../../shared/ipc';
import type { SectorLevel, SectorPayload, SectorSource } from '../../shared/sectors';

export const LEVEL_LABEL: Record<SectorLevel, string> = { sector: 'Sector', subsector: 'Subsector', industry: 'Industry' };

/**
 * What the tab's request follows besides the sync: an Arthara run, which may have stored a new IDX-IC classification seconds after the
 * sync that started it ended. Main's cache follows the classification stamp, so asking again costs nothing when nothing changed.
 */
export function sectorsVersion(status: Pick<AppStatus, 'arthara'> | null): string {
  return String(status?.arthara.lastAttempt?.at ?? 0);
}

/** Which classification grouped the stocks, for the "How to read this" note. */
export function sourceNote(source: SectorSource, providerName: string | null): string {
  return source === 'idx-ic' ? 'Sectors are IDX-IC from Arthara.' : `Sectors come from ${providerName ?? 'the data provider'}.`;
}

/**
 * What the tab shows instead of its tables: `Loading…`, `sync` (no data yet), `provider` (grouped by a provider that has no sectors
 * and no IDX-IC stored), another sentence, or null to show the tables. With IDX-IC the provider's lack of sectors does not matter.
 */
export function sectorsEmpty(o: {
  payload: SectorPayload | null; loadError: string | null; providerHasSectors: boolean; screenerHasSector: boolean;
}): string | null {
  const { payload } = o;
  if (payload === null) return o.loadError === null ? 'Loading…' : null;
  if (payload.latestDate === null) return 'sync';
  const provider = payload.source === 'provider';
  if (provider && !o.providerHasSectors) return 'provider';
  const snapshot = payload.snapshot;
  if (provider && (snapshot === null || snapshot.count === 0)) {
    return `Sector data arrives with the next sync.${snapshot?.error ? ` Last attempt failed: ${snapshot.error}` : ''}`;
  }
  if (payload.sectors.length > 0) return null;
  // Company data without sectors is another provider's, until the next sync replaces it.
  return o.screenerHasSector || !provider
    ? 'No sector has stocks above this liquidity threshold. Lower it to include more.'
    : 'No stock has a sector yet. Sector data arrives with the next sync.';
}
