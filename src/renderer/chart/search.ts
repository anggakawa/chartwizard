// Ticker search for the chart toolbar. Pure: no DOM, no window.idx.
import type { TickerItem } from '../../shared/ipc';
import { bareCode, type Market } from '../../shared/markets';

/** The search list's market buttons: one market, or every market. */
export type MarketFilter = Market | 'ALL';

const MARKET_ORDER: Readonly<Record<Market, number>> = { IDX: 0, US: 1, CC: 2 };

/** What the search list offers before anything is typed, per market, in display order. */
export const POPULAR: Readonly<Record<Market, readonly string[]>> = {
  IDX: ['JKSE.INDX', 'BBCA', 'BBRI', 'BMRI', 'TLKM', 'ASII'],
  US: ['AAPL.US', 'MSFT.US', 'NVDA.US', 'AMZN.US', 'GOOGL.US', 'TSLA.US', 'META.US', 'SPY.US', 'QQQ.US'],
  CC: ['BTC-USD.CC', 'ETH-USD.CC', 'SOL-USD.CC', 'BNB-USD.CC', 'XRP-USD.CC', 'DOGE-USD.CC'],
};

const inFilter = (t: TickerItem, market: MarketFilter): boolean => market === 'ALL' || t.market === market;

/**
 * Tickers matching `query` (trimmed, case-insensitive) in `market`: exact code first, then codes starting with it, then
 * codes or names containing it, at most `limit`. A code matches by its full form or without its `.US`/`.CC` suffix, so
 * `aapl` is an exact match for `AAPL.US`. Each group keeps list order within a market and lists IDX before US before
 * crypto. An empty query matches nothing.
 */
export function searchTickers(list: readonly TickerItem[], query: string, limit = 20, market: MarketFilter = 'ALL'): TickerItem[] {
  const q = query.trim().toUpperCase();
  if (q === '') return [];
  const exact: TickerItem[] = [], prefix: TickerItem[] = [], contains: TickerItem[] = [];
  for (const t of list) {
    if (!inFilter(t, market)) continue;
    // else-if puts each ticker in its best group only, so the groups never repeat one
    if (t.code === q || bareCode(t.code) === q) exact.push(t);
    else if (t.code.startsWith(q)) prefix.push(t);
    else if (t.code.includes(q) || t.name.toUpperCase().includes(q)) contains.push(t);
  }
  // Array.prototype.sort is stable, so list order survives within a market
  const byMarket = (a: TickerItem, b: TickerItem) => MARKET_ORDER[a.market] - MARKET_ORDER[b.market];
  return [...exact.sort(byMarket), ...prefix.sort(byMarket), ...contains.sort(byMarket)].slice(0, limit);
}

/** The `POPULAR` tickers in `market` that `list` has (so with their stored names), IDX then US then crypto. */
export function suggestTickers(list: readonly TickerItem[], market: MarketFilter = 'ALL'): TickerItem[] {
  const byCode = new Map(list.map(t => [t.code, t]));
  const markets = (Object.keys(POPULAR) as Market[]).filter(m => market === 'ALL' || m === market);
  return markets.flatMap(m => POPULAR[m].flatMap(code => byCode.get(code) ?? []));
}
