// The wording of Settings → Arthara: every label, line and number format the section shows.
import type { ArtharaAccount, ArtharaAttempt, ArtharaMode, ArtharaView, BrokerHistory } from '../../shared/arthara';
import type { SectorMinValue } from '../../shared/sectors';
import { ymdToIso } from '../format';

export const MODE_LABEL: Record<ArtharaMode, string> = {
  off: 'Off', open: 'Open stock only', weekly: 'Weekly', liquidDaily: 'Liquid daily, rest weekly', daily: 'Daily',
};

export const HISTORY_LABEL: Record<BrokerHistory, string> = { 60: '60 sessions', 250: '1 year', 750: '3 years' };

/** The note under the Foreign flow row: what each sweep mode leaves current in the Screener. */
export const FLOW_MODE_NOTE = "Daily keeps the Screener's foreign columns current without idx.co.id; Liquid daily does so for liquid stocks"
  + ' only. Weekly fills history and corrects estimates: keep the idx.co.id switch on for the days in between.';

/** The choices of "Liquid means": the day's traded value a stock must reach. */
export const LIQUID_LABEL: Record<SectorMinValue, string> = { 5e8: 'Rp 500M a day', 1e9: 'Rp 1B a day', 5e9: 'Rp 5B a day' };

const count = (n: number): string => n.toLocaleString('en-US');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WIB_OFFSET_MS = 7 * 3600_000;

/** The WIB (UTC+7) date of an RFC 3339 instant, as day and short month: `16 Dec`. */
function wibDayMonth(rfc3339: string): string {
  const d = new Date(new Date(rfc3339).getTime() + WIB_OFFSET_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** 'about 3,217 calls a month'; 'no calls in a sync' for 0. */
export function estimateText(calls: number): string {
  return calls === 0 ? 'no calls in a sync' : `about ${count(calls)} calls a month`;
}

/** 'Investor (1 month) · Market 7,412 of 7,500 left · resets 16 Dec'; 'Plan not read yet.' for null. */
export function accountText(a: ArtharaAccount | null): string {
  if (a === null) return 'Plan not read yet.';
  return `${a.plan} · Market ${count(a.market.remaining)} of ${count(a.market.limit)} left · resets ${wibDayMonth(a.resetsAt)}`;
}

/** '359 of 843 stocks' */
export function liquidText(liquid: number, universe: number): string {
  return `${count(liquid)} of ${count(universe)} stocks`;
}

/** 'Brokers: 843 stocks, 359 through 2026-11-13. History: 212 stocks to go.'; 'Nothing collected yet.' with no stock. */
export function coverageText(b: ArtharaView['brokers']): string {
  if (b.stocks === 0) return 'Nothing collected yet.';
  const through = b.through === null ? '' : ` through ${ymdToIso(b.through)}`;
  const history = b.historyLeft > 0 ? ` History: ${count(b.historyLeft)} stocks to go.` : '';
  return `Brokers: ${count(b.stocks)} stocks, ${count(b.current)}${through}.${history}`;
}

/** 'Flow: 843 stocks, 359 through 2026-11-13.'; '' when no stock has flow coverage. */
export function flowCoverageText(f: ArtharaView['flow']): string {
  if (f.stocks === 0) return '';
  const through = f.through === null ? '' : ` through ${ymdToIso(f.through)}`;
  return `Flow: ${count(f.stocks)} stocks, ${count(f.current)}${through}.`;
}

/** When the IDX-IC classification the Sectors tab groups by was last read. */
export function classificationText(at: number | null): string {
  return at === null ? 'Sectors: IDX-IC not read yet; it is read on the next run.' : `Sectors: IDX-IC, refreshed ${ymdToIso(at)}.`;
}

/** 'Last run: brokers 359 stocks, 402 calls.'; 'No run yet.' for null. One full stop at the end, never two. */
export function lastRunText(a: ArtharaAttempt | null): string {
  if (a === null) return 'No run yet.';
  return `Last run: ${a.message.replace(/\.+$/, '')}.`;
}
