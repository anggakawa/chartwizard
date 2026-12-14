// The wording of Settings → Order flow: every label, line and number format the group shows.
import type { OrderflowAttempt, OrderflowLiquidCount, OrderflowMode, OrderflowView } from '../../shared/orderflow';
import { ymdToIso } from '../format';

export const ORDERFLOW_MODE_LABEL: Record<OrderflowMode, string> = { off: 'Off', daily: 'Daily' };

export const LIQUID_COUNT_LABEL: Record<OrderflowLiquidCount, string> = {
  0: 'The watchlist only', 50: 'Watchlist and the 50 most traded', 150: 'Watchlist and the 150 most traded', 300: 'Watchlist and the 300 most traded',
};

/** What order flow is, and why collecting matters, under the group's heading. */
export const ORDERFLOW_NOTE = 'How urgently and at what price a stock traded: the Delta pane, Order-flow levels and Big trades on the chart. '
  + 'Invezgo keeps this for three to four months only, so what is not collected in time cannot be downloaded later.';

/** What order flow is when collected by the Arthara add-on: live while open, closing snapshots for every active IDX stock. */
export const ORDERFLOW_ADDON_NOTE = 'How urgently and at what price a stock traded: the Delta pane, Order-flow levels and Big trades on the chart. '
  + 'Collected live while a chart is open and snapshotted for every active IDX stock at the close; missed days cannot be filled later.';

const count = (n: number): string => n.toLocaleString('en-US');
const plural = (n: number, what: string): string => `${count(n)} ${what}${n === 1 ? '' : 's'}`;

/** 'Every active IDX stock (700 stocks) is collected at the close.'; without the count before the first sync. */
export function addonCollectionText(universe: number): string {
  return universe === 0
    ? 'Every active IDX stock is collected at the close.'
    : `Every active IDX stock (${plural(universe, 'stock')}) is collected at the close.`;
}

/** '182 stocks: 32 on the watchlist, 150 most traded'; 'No stocks: add some to the watchlist or collect the most traded.' */
export function collectionText(v: Pick<OrderflowView, 'collection' | 'watchlist'>): string {
  if (v.collection === 0) return 'No stocks: add some to the watchlist, or collect the most traded.';
  return `${plural(v.collection, 'stock')}: ${count(v.watchlist)} on the watchlist, ${count(v.collection - v.watchlist)} most traded`;
}

/** 'about 11,466 requests a month (3 a stock a session)'; 'no requests' in mode off. */
export function orderflowEstimateText(v: Pick<OrderflowView, 'settings' | 'monthly'>): string {
  return v.settings.mode === 'off' ? 'no requests' : `about ${count(v.monthly)} requests a month (3 a stock a session)`;
}

/** What is left of the fill of history, or where it ended. */
export function historyText(v: Pick<OrderflowView, 'historyLeft' | 'historyCost' | 'floor' | 'settings'>): string {
  if (v.historyLeft > 0) {
    return `History still to read: ${plural(v.historyLeft, 'stock-session')}, about ${count(v.historyCost)} requests. It is read newest first, `
      + 'after the daily sessions, and never takes the quota they still need this month.';
  }
  if (v.floor !== null) return `History is read back to where Invezgo still serves it (after ${ymdToIso(v.floor)}).`;
  return v.settings.mode === 'off' ? '' : 'No history left to read.';
}

/** 'Stored: 3,780 stock-sessions of 180 stocks, 2026-10-20 to 2026-11-19.'; 'Nothing collected yet.' with none. */
export function orderflowStoredText(s: OrderflowView['stored']): string {
  if (s.stockSessions === 0 || s.first === null || s.through === null) return 'Nothing collected yet.';
  return `Stored: ${plural(s.stockSessions, 'stock-session')} of ${plural(s.stocks, 'stock')}, ${ymdToIso(s.first)} to ${ymdToIso(s.through)}.`;
}

/** 'Last run: 180 stocks of 2026-11-19, 540 calls.'; 'No run yet.' for null. One full stop at the end, never two. */
export function orderflowLastRunText(a: OrderflowAttempt | null): string {
  return a === null ? 'No run yet.' : `Last run: ${a.message.replace(/\.+$/, '')}.`;
}
