// The Sectors tab's data: every liquid, weighable, active stock grouped into its sector's index against IHSG. It reads one
// bounded primary-key range per stock, as the screener does, and runs in the worker.
import { INDEX_CODE } from '../../shared/data-types';
import { DEFAULT_SECTOR_LEVEL, type SectorLevel, type SectorResult, type SectorSource } from '../../shared/sectors';
import { loadClassification, sectorOf } from './classification';
import { listSnapshot } from '../db/companies';
import type { Db } from '../db/open';
import { activeCodes, UNIVERSE_TYPE } from '../db/tickers';
import { codeBarsSql } from '../db/bars';
import { BARS_NEEDED, type DayRow } from '../screener/metrics';
import { ACTIVE_WITHIN_DATES } from '../screener/rows';
import { computeSectors, type MemberInput } from './rotation';

type StoredRow = DayRow & { suspect: number };

const AVG_BARS = 20;

/** 20-day average traded value (raw close * volume), matching `computeMetrics(...).avgValue20` without computing all other screener metrics. */
function avgValue20Of(bars: readonly StoredRow[]): number | null {
  if (bars.length === 0) return null;
  const start = Math.max(0, bars.length - AVG_BARS);
  const count = bars.length - start;
  let sum = 0;
  for (let i = start; i < bars.length; i++) sum += bars[i].close * bars[i].volume;
  return sum / count;
}

/**
 * A stock is a member when it is an active stock that traded in the last `ACTIVE_WITHIN_DATES` index dates, has a group at
 * `level` (`sectorOf`: IDX-IC from `ax` when stored, else the snapshot's sector) and a positive market cap in the snapshot, and its
 * 20-day average traded value (the screener's `avgValue20`) is at least `minValue`. Suspect bars are left out of its index returns.
 * `source` says which classification grouped them.
 */
export function sectorRows(
  db: Db, minValue: number, level: SectorLevel = DEFAULT_SECTOR_LEVEL, ax: Db | null = null,
): SectorResult {
  const classification = loadClassification(ax);
  const source: SectorSource = classification === null ? 'provider' : 'idx-ic';
  const recent = db.prepare(
    codeBarsSql(['date', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume', 'suspect'], { order: 'DESC', limit: true }),
  );
  const index = (recent.all({ code: INDEX_CODE, limit: BARS_NEEDED }) as StoredRow[]).reverse();
  const series = { dates: index.map(r => r.date), closes: index.map(r => r.adjClose) };
  if (index.length === 0) return { ...computeSectors([], series), source };
  const cutoff = index[Math.max(0, index.length - ACTIVE_WITHIN_DATES)].date;
  const snaps = new Map(listSnapshot(db, 'IDX').map(s => [s.code, s]));

  const members: MemberInput[] = [];
  for (const code of activeCodes(db, 'IDX', UNIVERSE_TYPE)) {
    if (code === INDEX_CODE) continue;
    const snap = snaps.get(code);
    const sector = sectorOf(code, level, classification, snap);
    if (!sector || !snap || snap.marketCap === null || !(snap.marketCap > 0)) continue;
    const bars = (recent.all({ code, limit: BARS_NEEDED }) as StoredRow[]).reverse();
    if (bars.length === 0 || bars[bars.length - 1].date < cutoff) continue;
    const value = avgValue20Of(bars);
    if (value === null || value < minValue) continue;
    members.push({ code, sector, marketCap: snap.marketCap, bars: bars.filter(b => b.suspect === 0) });
  }
  return { ...computeSectors(members, series, source === 'provider'), source };
}

const YIELD_BUDGET_MS = 12;

/**
 * Cooperative version of `sectorRows` for the interactive worker: runs synchronously on tiny datasets and yields
 * via `setImmediate` every ~12 ms on full markets so incoming chart requests preempt it.
 */
export function sectorRowsMaybeAsync(
  db: Db, minValue: number, level: SectorLevel = DEFAULT_SECTOR_LEVEL, ax: Db | null = null,
): SectorResult | Promise<SectorResult> {
  const codes = activeCodes(db, 'IDX', UNIVERSE_TYPE);
  if (codes.length <= 32) return sectorRows(db, minValue, level, ax);
  return sectorRowsAsync(db, minValue, level, ax);
}

/** Cooperative async version of `sectorRows` for the interactive worker: yields every ~12 ms so chart scans preempt it. */
export async function sectorRowsAsync(
  db: Db, minValue: number, level: SectorLevel = DEFAULT_SECTOR_LEVEL, ax: Db | null = null,
): Promise<SectorResult> {
  const classification = loadClassification(ax);
  const source: SectorSource = classification === null ? 'provider' : 'idx-ic';
  const recent = db.prepare(
    codeBarsSql(['date', 'high', 'low', 'close', 'adj_close AS adjClose', 'volume', 'suspect'], { order: 'DESC', limit: true }),
  );
  const index = (recent.all({ code: INDEX_CODE, limit: BARS_NEEDED }) as StoredRow[]).reverse();
  const series = { dates: index.map(r => r.date), closes: index.map(r => r.adjClose) };
  if (index.length === 0) return { ...computeSectors([], series), source };
  const cutoff = index[Math.max(0, index.length - ACTIVE_WITHIN_DATES)].date;
  const snaps = new Map(listSnapshot(db, 'IDX').map(s => [s.code, s]));

  const members: MemberInput[] = [];
  const codes = activeCodes(db, 'IDX', UNIVERSE_TYPE);
  let sliceStart = performance.now();
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === INDEX_CODE) continue;
    const snap = snaps.get(code);
    const sector = sectorOf(code, level, classification, snap);
    if (!sector || !snap || snap.marketCap === null || !(snap.marketCap > 0)) continue;
    const bars = (recent.all({ code, limit: BARS_NEEDED }) as StoredRow[]).reverse();
    if (bars.length === 0 || bars[bars.length - 1].date < cutoff) continue;
    const value = avgValue20Of(bars);
    if (value === null || value < minValue) continue;
    members.push({ code, sector, marketCap: snap.marketCap, bars: bars.filter(b => b.suspect === 0) });
    if ((i & 31) === 31 && performance.now() - sliceStart >= YIELD_BUDGET_MS) {
      await new Promise(resolve => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
  await new Promise(resolve => setImmediate(resolve));
  return { ...computeSectors(members, series, source === 'provider'), source };
}
