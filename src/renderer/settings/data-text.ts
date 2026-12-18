// The wording of Settings → Providers and Data that the vendor text files do not already hold.
import type { ArtharaAccount } from '../../shared/arthara';
import type { FundamentalsView } from '../../shared/fundamentals';
import { STORED_TFS, type StoredTf, type StoreSource } from '../../shared/intraday';
import type { Ask, Planned } from './planned';

const count = (n: number): string => n.toLocaleString('en-US');

/** 'Planned: about 15,456 requests a month, 43,570 still to read once.'; 'Nothing planned.' with neither. */
export function plannedText(p: Planned): string {
  if (p.monthly === 0 && p.once === 0) return 'Nothing planned.';
  if (p.monthly === 0) return `Planned: ${count(p.once)} requests still to read once.`;
  return `Planned: about ${count(p.monthly)} requests a month${p.once > 0 ? `, ${count(p.once)} still to read once` : ''}.`;
}

const RUNS_STOP = 'runs stop at the reserve and go on after the reset.';

/** What follows `plannedText` when it is more than what is left above the reserve (`left`; null: the account was not read). */
export function overBudgetNote(p: Planned, left: number | null): string {
  if (p.monthly === 0 && p.once === 0) return '';
  if (left === null) return ' The plan was not read yet.';
  if (p.monthly + p.once <= left) return '';
  return ` That is more than the ${count(left)} left above the reserve: ${RUNS_STOP}`;
}

export const noKeyText = (provider: string): string => `Add the ${provider} key under Providers.`;

/** The EODHD row while another provider supplies prices: the app keeps and shows the token of the price provider only. */
export const EODHD_TOKEN_NOTE = 'Pick EODHD under Prices to add its token.';

export const NO_KEY_NEEDED = 'No key needed.';

export const COST_DIALOG_TITLE = 'This costs more than is left';
export const COST_DIALOG_AGREE = 'Save anyway';

/** What the dialog says before a costly change is saved: the cost when it is known, what is left, and what the runs do about it. */
export function costDialogParagraphs(a: Ask, providerName: string): string[] {
  if (a.quota === 'financials') return financialsDialogParagraphs(a, providerName);
  const cost = a.after === null
    ? `What this costs is not known until it is saved; it will show in Planned under ${providerName}.`
    : `With this, ${providerName} is asked for about ${count(a.after.monthly)} requests a month`
      + `${a.after.once > 0 ? `, and ${count(a.after.once)} more to read once` : ''}.`;
  const left = a.left === null
    ? `The plan was not read yet, so what is left is not known. ${count(a.reserve)} requests are kept in reserve.`
    : `${count(a.left)} requests are left this cycle above the reserve of ${count(a.reserve)}.`;
  return [cost, left, 'Runs stop at the reserve and go on after the quota resets.'];
}

/** The dialog of a change charged to the Financials quota: the figures are Financials requests, not Market ones. */
function financialsDialogParagraphs(a: Ask, providerName: string): string[] {
  const cost = a.after === null
    ? `What this costs is not known until it is saved; it will show under ${providerName} in Providers.`
    : `${providerName}'s Financials quota is asked for about ${count(a.after.monthly)} requests a month`
      + `${a.after.once > 0 ? `, and ${count(a.after.once)} more at the next sync` : ''}.`;
  const left = a.left === null
    ? `The plan was not read yet, so how many Financials requests are left is not known. ${count(a.reserve)} are kept in reserve.`
    : `${count(a.left)} Financials requests are left above the reserve of ${count(a.reserve)}.`;
  return [cost, left, 'Runs stop at the reserve and go on after the quota resets.'];
}

/**
 * Where sectors come from while fundamentals come from Arthara: its IDX-IC classification, which the fundamentals run reads (as
 * Arthara's collector does) when it is missing or 7 days old, within the Market reserve: a page of tickers and the sector names.
 */
export const FUNDAMENTALS_SECTORS_NOTE =
  "Sectors come from Arthara's IDX-IC classification, which is read with the fundamentals when it is missing or a week old (about 2"
  + " Market requests); until it is read the price provider's sectors are kept.";

/** 'about 602 Financials requests a month' */
export const fundamentalsCostText = (v: Pick<FundamentalsView, 'monthly'>): string => `about ${count(v.monthly)} Financials requests a month`;

/** 'Read for 843 of 843 stocks. Last run: fundamentals 281 stocks, 94 calls.'; 'Nothing read yet.' with none stored and no run. */
export function fundamentalsStatusText(v: Pick<FundamentalsView, 'stored' | 'lastAttempt'>, total: number): string {
  const read = v.stored === 0 ? 'Nothing read yet.' : `Read for ${count(v.stored)} of ${count(total)} stocks.`;
  if (v.lastAttempt === null) return read;
  return `${read} Last run: ${v.lastAttempt.message.replace(/\.+$/, '')}.`;
}

/**
 * 'Financials 792 of 1,000 left · planned about 602 a month'. `short`: what the rest of the cycle needs (`need`) and what is
 * left above the reserve (`left`), when the one is more than the other; the line then says so.
 */
export function financialsPlannedText(
  p: Planned, account: Pick<ArtharaAccount, 'financials'>, short: { need: number; left: number } | null = null,
): string {
  const { remaining, limit } = account.financials;
  const line = `Financials ${count(remaining)} of ${count(limit)} left · planned about ${count(p.monthly)} a month`;
  if (short === null) return line;
  return `${line}. Until the reset that needs ${count(short.need)}, more than the ${count(short.left)} left above the reserve: ${RUNS_STOP}`;
}

/** The price provider's gaps in fundamentals and sectors, as the Prices row words them. */
export function fundamentalsLackText(name: string, has: { fundamentals: boolean; sectors: boolean }): string {
  const missing = [
    !has.fundamentals && 'market cap, EPS and dividend yield (the Screener leaves them blank)',
    !has.sectors && 'sectors (the Sectors tab stays empty)',
  ].filter(Boolean);
  return missing.length === 0 ? `${name} supplies fundamentals and sectors itself.` : `${name} has no ${missing.join('; no ')}.`;
}

/** The intraday history store's setting row: its label, what the feature does and its notes. */
export const INTRADAY_STORE_LABEL = 'Store intraday history';
export const INTRADAY_STORE_SHORT = '5m and 1h bars of liquid stocks, kept on this PC.';
export const INTRADAY_STORE_DETAIL =
  'Tops them up after each sync. With the Arthara add-on the first fill takes everything Arthara holds (about 16 months of 5m and'
  + ' 13 years of 1h); a sync pauses it and it carries on afterwards.';
export const INTRADAY_STORE_NEEDS_PRO = 'Needs Pro Research';
export const INTRADAY_STORE_UNOPENED = 'The intraday store could not be opened; see the log.';
export const INTRADAY_STORE_STOPPED = (message: string): string => `Last fill stopped: ${message}`;

const STORE_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `20250908` → `'Sep 2025'`. */
export function monthText(day: number): string {
  const year = Math.floor(day / 10000);
  const month = Math.floor((day % 10000) / 100);
  return `${STORE_MONTHS[month - 1]} ${year}`;
}

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** A store's size, 1024-based: `512 KB`, `1.5 MB`, `2.5 GB`. */
export function bytesText(bytes: number): string {
  if (bytes < MB) return `${Math.round(bytes / KB)} KB`;
  if (bytes < GB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / GB).toFixed(1)} GB`;
}

/** '148 stocks · 5m from Sep 2025 · 1h from Jan 2014 · 142 MB · Arthara'; '' with nothing stored. */
export function intradayStoreSummaryText(v: {
  stocks: number; firstDays: Record<StoredTf, number | null>; bytes: number; source: StoreSource | null;
}): string {
  if (v.stocks <= 0) return '';
  const parts = [`${count(v.stocks)} stocks`];
  for (const tf of STORED_TFS) {
    const day = v.firstDays[tf];
    if (day !== null) parts.push(`${tf} from ${monthText(day)}`);
  }
  parts.push(bytesText(v.bytes));
  parts.push(v.source === 'arthara' ? 'Arthara' : 'Yahoo Finance');
  return parts.join(' · ');
}

/** '180 / 296 · ~4 min left'; '180 / 296' with no estimate. */
export function intradayStoreProgressText(done: number, total: number, eta: string): string {
  return `${count(done)} / ${count(total)}${eta === '' ? '' : ` · ${eta}`}`;
}

/**
 * The estimated time left of a running store fill: '' until 3 stocks are done and 10 s have passed, then the remaining time
 * from the pace so far.
 */
export function etaText(done: number, total: number, startedAt: number | null, now: number): string {
  if (done < 3 || startedAt === null) return '';
  const elapsed = now - startedAt;
  if (elapsed < 10_000) return '';
  const remaining = (elapsed / done) * Math.max(0, total - done);
  if (remaining < 60_000) return '<1 min left';
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes < 60) return `~${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `~${hours} h ${minutes % 60} min left`;
}
