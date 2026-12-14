import type { Bar } from '../../src/engine';
import { upsertBars } from '../../src/main/db/bars';
import type { Db } from '../../src/main/db/open';
import { recordFullFetch } from '../../src/main/db/sync-state';
import { ensureIndexTicker, upsertSymbols } from '../../src/main/db/tickers';
import { INDEX_CODE } from '../../src/shared/data-types';

/**
 * `synth` of these anchors gives 102 bars, a `double_bottom` from idx 60 (2020-03-26) to idx 99 (2020-05-20) and a
 * `regular_bullish_rsi` ending at idx 91. The last bar is 2020-05-22.
 */
export const REG_BULL_ANCHORS = [100, 130, 100, 112, 99, 115];

/**
 * Stores `series` as fully fetched common stocks (adjusted close = close) plus a flat `JKSE.INDX` on the union of their
 * dates, so every code is scannable. All symbols go in one `upsertSymbols`, so Plan 2's deactivation guard never fires.
 */
export function seedTickers(db: Db, series: Record<string, Bar[]>, atIso = '2026-10-12T11:00:00.000Z'): void {
  upsertSymbols(db, Object.keys(series).map(code => ({ code, name: `${code} Tbk`, type: 'Common Stock', isin: null })), atIso);
  ensureIndexTicker(db, atIso);
  const dates = new Set<number>();
  for (const [code, bars] of Object.entries(series)) {
    upsertBars(db, bars.map(b => ({ code, date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false })));
    recordFullFetch(db, code, { firstDate: bars[0]?.t ?? null, lastDate: bars.at(-1)?.t ?? null, atIso });
    for (const b of bars) dates.add(b.t);
  }
  const index = [...dates].sort((a, b) => a - b);
  upsertBars(db, index.map(date => ({
    code: INDEX_CODE, date, open: 7000, high: 7010, low: 6990, close: 7000, adjClose: 7000, volume: 0, suspect: false,
  })));
  recordFullFetch(db, INDEX_CODE, { firstDate: index[0] ?? null, lastDate: index.at(-1) ?? null, atIso });
}
