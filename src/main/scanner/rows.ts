// Worker-side scanner row assembly: computes liquidity stats, reads cached patterns, and summarizes recent adjusted daily
// trends off the Electron main process, yielding cooperatively between chunks so interactive chart requests preempt it.
import type { ScannerRow, ScannerTf } from '../../shared/ipc';
import { marketOf, type Market } from '../../shared/markets';
import { AUTO_TRENDLINE_LOOKBACK, summarizeTrend, type ScannerTrend } from '../../shared/trend';
import { latestDate, liquidityStats20, recentAdjustedBars } from '../db/bars';
import { liveInfo } from '../db/live';
import type { Db } from '../db/open';
import { listPatterns } from '../db/patterns';
import { lastRun } from '../db/sync-runs';

const TREND_HISTORY_BARS = AUTO_TRENDLINE_LOOKBACK + 20;
const YIELD_BUDGET_MS = 12;

type TrendEntry = { trend: ScannerTrend | null; lastClose: number | null };

export type ScannerCache = {
  liquidity: Map<Market, { key: string; traded: Map<string, number>; ratios: Map<string, number>; trends: Map<string, TrendEntry> }>;
};

export function createScannerCache(): ScannerCache {
  return { liquidity: new Map() };
}

function liquidityKey(db: Db, market: Market): string {
  const run = lastRun(db);
  const live = liveInfo(db);
  return `${latestDate(db, market) ?? 'none'}:${run?.id ?? 0}:${run?.finished ?? 'running'}:${live?.asOf ?? 0}:${live?.count ?? 0}`;
}

const yieldTick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * Assembles every ScannerRow for `(tf, market, engineVersion)` inside the interactive worker.
 * Caches per-market liquidity maps and computed trend summaries across calls until a sync/live update moves the key,
 * and yields cooperatively every ~12 ms so interactive chart scans never stall behind a cold Scanner build.
 */
export async function scannerRowsAsync(
  db: Db, tf: ScannerTf, market: Market, engineVersion: string, cache: ScannerCache = createScannerCache(),
): Promise<ScannerRow[]> {
  const hits = listPatterns(db, tf, engineVersion).filter(p => marketOf(p.code) === market);
  if (hits.length === 0) return [];

  const names = new Map(
    (db.prepare('SELECT code, name FROM tickers WHERE market = ?').all(market) as { code: string; name: string }[]).map(t => [t.code, t.name]),
  );
  const key = liquidityKey(db, market);
  let maps = cache.liquidity.get(market);
  if (maps?.key !== key) {
    const { avgValue, volumeRatio } = liquidityStats20(db, undefined, market);
    maps = { key, traded: avgValue, ratios: volumeRatio, trends: new Map() };
    cache.liquidity.set(market, maps);
  }

  const missing: string[] = [];
  const seen = new Set<string>();
  for (const p of hits) {
    if (maps.trends.has(p.code) || seen.has(p.code)) continue;
    seen.add(p.code);
    missing.push(p.code);
  }

  if (missing.length > 0) {
    // Process in chunks so the worker event loop stays responsive to incoming chart requests.
    const CHUNK = 64;
    let sliceStart = performance.now();
    for (let i = 0; i < missing.length; i += CHUNK) {
      if (i > 0 && performance.now() - sliceStart >= YIELD_BUDGET_MS) {
        await yieldTick();
        sliceStart = performance.now();
      }
      const batch = missing.slice(i, i + CHUNK);
      const barsByCode = recentAdjustedBars(db, batch, TREND_HISTORY_BARS);
      for (const code of batch) {
        const bars = barsByCode.get(code);
        const lastClose = bars && bars.length > 0 ? bars[bars.length - 1].c : null;
        maps.trends.set(code, { trend: bars ? summarizeTrend(bars) : null, lastClose });
      }
    }
  }

  const { traded, ratios, trends } = maps;
  return hits.map(p => {
    const t = trends.get(p.code);
    return {
      code: p.code, name: names.get(p.code) ?? p.code, tf, startDate: p.startDate, endDate: p.endDate,
      avgValue20: traded.get(p.code) ?? 0, volRatio20: ratios.get(p.code) ?? null, hit: p.hit,
      trend: t?.trend ?? null, lastClose: t?.lastClose ?? null,
    };
  });
}
