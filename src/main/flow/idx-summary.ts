// idx.co.id's daily stock summary, the source of foreign flow: one GET a trading day, as Chartwizard, with no cookie, no
// referer, no challenge handling and no retry. `parseSummary` is pure; `createIdxSummary` adds the request and never throws.
import { FLOW_TIMEOUT_MS } from '../../shared/foreign-flow';
import type { FlowDayResult, FlowRow, FlowSource } from '../../shared/foreign-flow';
import type { FetchFn } from '../providers/types';

export const IDX_SUMMARY_URL = 'https://www.idx.co.id/primary/TradingSummary/GetStockSummary';

export const flowUserAgent = (appVersion: string): string => `Chartwizard/${appVersion}`;

const REFUSED = new Set([403, 429, 503]);

const ymd = (date: number): string => {
  const s = String(date);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/**
 * The rows of one day's response; a stock that did not trade, or has no usable figures, has no flow and is dropped. `data: []`
 * is empty; rows of which none carries `Volume`, `Value`, `ForeignBuy` and `ForeignSell` as numbers mean the response shape
 * changed, which is a failure (not an empty day that is never asked for again).
 */
export function parseSummary(body: string, date: number): FlowDayResult {
  let json: unknown;
  try { json = JSON.parse(body); } catch { return { kind: 'failed', message: 'the response is not JSON' }; }
  const data = (json as { data?: unknown } | null)?.data;
  if (typeof json !== 'object' || json === null || !Array.isArray(data)) return { kind: 'failed', message: 'the response has no data array' };
  const day = ymd(date), byCode = new Map<string, FlowRow>();
  let carried = false;
  for (const raw of data) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (typeof r.Date !== 'string' || r.Date.slice(0, 10) !== day)
      return { kind: 'failed', message: `a row is dated ${String(r.Date)}, not ${day}` };
    const volume = num(r.Volume), value = num(r.Value), buy = num(r.ForeignBuy), sell = num(r.ForeignSell);
    if (!Number.isNaN(volume) && !Number.isNaN(value) && !Number.isNaN(buy) && !Number.isNaN(sell)) carried = true;
    if (typeof r.StockCode !== 'string' || r.StockCode === '' || !(volume > 0) || !(value > 0) || !(buy >= 0) || !(sell >= 0)) continue;
    byCode.delete(r.StockCode);                                     // the later row wins, and keeps its place
    byCode.set(r.StockCode, { code: r.StockCode, buy, sell, avgPrice: value / volume });
  }
  if (data.length > 0 && !carried) return { kind: 'failed', message: 'no row has the expected fields' };
  return byCode.size === 0 ? { kind: 'empty' } : { kind: 'rows', rows: [...byCode.values()] };
}

export function createIdxSummary(o: { fetch: FetchFn; userAgent: string }): FlowSource {
  return {
    async day(date) {
      try {
        const res = await o.fetch(`${IDX_SUMMARY_URL}?date=${date}&start=0&length=9999`, {
          headers: { 'User-Agent': o.userAgent, Accept: 'application/json' },
          signal: AbortSignal.timeout(FLOW_TIMEOUT_MS),
        });
        if (REFUSED.has(res.status)) return { kind: 'refused', status: res.status };
        if (!res.ok) return { kind: 'failed', message: `HTTP ${res.status}` };
        return parseSummary(await res.text(), date);
      } catch (e) {
        return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
