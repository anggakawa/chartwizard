// Asking Arthara for a dataset's rows and storing what it answers, page by page, with the coverage each page extends (spec §4.4, §4.5).
import { addDaysYmd, wibDate } from '../sync/dates';
import {
  CLASSIFICATION_STAMP, getCoverage, getStamp, listClassification, replaceBrokerNames, replaceClassification, setStamp, storeBrokerPage, storeBrokerRows,
  storeFlowPage, storeFlowRows, type ClassificationRow,
} from '../db/arthara';
import type { ArtharaDataset } from '../../shared/arthara';
import type { Db } from '../db/open';
import type { Log } from '../log';
import { ArtharaError, type ArtharaClient, type ArtharaPage, type BrokerRow, type FlowExactRow } from './client';

export type CollectDeps = { client: ArtharaClient; ax: Db };
/** False ends the collection before the next call. */
export type MayCall = () => boolean;
/** `'cut'`: `mayCall` said no before the last page; what was stored stays, and so does its coverage. */
export type Collected = 'complete' | 'cut';

/** Where a dataset's pages come from and where they go. */
export type Source<T extends { code: string; date: number }> = {
  dataset: ArtharaDataset;
  fetch(q: { codes: readonly string[]; from: number; to: number; cursor?: string }): Promise<ArtharaPage<T>>;
  /** A page's rows with the coverage they extend, in one transaction. */
  storePage(rows: readonly T[], cover: readonly { code: string; first: number; through: number }[], atFloor?: boolean): void;
  /** A page's rows without coverage. */
  storeRows(rows: readonly T[]): void;
  /** Whether the code has coverage of this dataset (a `first`; a row that only holds a skip has none). */
  covered(code: string): boolean;
};

const isCovered = (ax: Db, dataset: ArtharaDataset, code: string): boolean => (getCoverage(ax, dataset, code)?.first ?? null) !== null;

export function brokerSource(d: CollectDeps): Source<BrokerRow> {
  return {
    dataset: 'brokers',
    fetch: (q) => d.client.brokerSummary(q),
    storePage: (rows, cover, atFloor) => storeBrokerPage(d.ax, rows, cover, atFloor),
    storeRows: (rows) => storeBrokerRows(d.ax, rows),
    covered: (code) => isCovered(d.ax, 'brokers', code),
  };
}

export function flowSource(d: CollectDeps): Source<FlowExactRow> {
  return {
    dataset: 'flow',
    fetch: (q) => d.client.foreignFlow(q),
    storePage: (rows, cover, atFloor) => storeFlowPage(d.ax, rows, cover, atFloor),
    storeRows: (rows) => storeFlowRows(d.ax, rows),
    covered: (code) => isCovered(d.ax, 'flow', code),
  };
}

/** The newest date among a page's rows (read before the store drops any); null for a page without rows. */
function newestDate(rows: readonly { date: number }[]): number | null {
  let newest: number | null = null;
  for (const r of rows) if (newest === null || r.date > newest) newest = r.date;
  return newest;
}

/**
 * Forward: asks `codes` from `from` to `to`, page by page, storing each page with its coverage. After a page that is not the last,
 * `through` is the newest date in it; after the last, `to`. A code without coverage gets `first` from the first page's `meta.from`;
 * when that is absent while a code has no coverage yet, it throws a `format` error before anything of the page is stored (`from` is
 * what was asked, not what Arthara holds: a flow first fetch asks from 2017, and coverage would claim years of zeros).
 */
export async function collectForward<T extends { code: string; date: number }>(
  s: Source<T>, codes: readonly string[], from: number, to: number, mayCall: MayCall,
): Promise<Collected> {
  let cursor: string | undefined;
  // A code with coverage keeps its smaller `first`: `storePage` widens, so `first` only lands on a code without one.
  let first: number | null = null;
  for (;;) {
    if (!mayCall()) return 'cut';
    const page: ArtharaPage<T> = await s.fetch({ codes, from, to, ...(cursor === undefined ? {} : { cursor }) });
    if (first === null && page.meta.from === null && !codes.every((code) => s.covered(code))) {
      throw new ArtharaError('format', `Arthara answered ${s.dataset} without the first date it holds`);
    }
    first ??= page.meta.from ?? from;
    const last = page.meta.nextCursor === null;
    // A page is cut at a whole session across every ticker of the batch (measured 2026-11-16: broker-summary-page1-2026-11-11.json).
    const through = last ? to : newestDate(page.rows);
    if (through === null) s.storeRows(page.rows);
    else s.storePage(page.rows, codes.map((code) => ({ code, first: first as number, through })));
    if (last) return 'complete';
    cursor = page.meta.nextCursor as string;
  }
}

/**
 * Backward: asks one code for `[from, to]` (the sessions just before its `first`). Rows are stored page by page; `first` moves to the
 * answer's `meta.from` only after the last page, and `atFloor` is set when that is later than `from`.
 */
export async function collectBackward<T extends { code: string; date: number }>(
  s: Source<T>, code: string, from: number, to: number, mayCall: MayCall,
): Promise<Collected> {
  let cursor: string | undefined;
  let answeredFrom: number | null = null;
  for (;;) {
    if (!mayCall()) return 'cut';
    const page = await s.fetch({ codes: [code], from, to, ...(cursor === undefined ? {} : { cursor }) });
    answeredFrom ??= page.meta.from ?? from;
    if (page.meta.nextCursor !== null) {
      s.storeRows(page.rows);
      cursor = page.meta.nextCursor;
      continue;
    }
    // `through: to` never narrows: the code's `through` is past `first`, which is past `to`.
    s.storePage(page.rows, [{ code, first: answeredFrom, through: to }], answeredFrom > from);
    return 'complete';
  }
}

export const CLASSIFICATION_DAYS = 7;
/** Pages of `/v1/tickers` a refresh reads at most; a cursor after the last one aborts the refresh. */
export const CLASSIFICATION_MAX_PAGES = 2;
/** Requests a refresh can spend: its ticker pages and one `/v1/sectors`. */
export const CLASSIFICATION_MAX_CALLS = CLASSIFICATION_MAX_PAGES + 1;

/** Each IDX-IC node's Indonesian name as the stored classification holds it, by node code. */
function storedNames(ax: Db): Map<string, string> {
  const names = new Map<string, string>();
  const keep = (code: string | null, name: string | null): void => { if (code !== null && name !== null) names.set(code, name); };
  for (const r of listClassification(ax)) {
    keep(r.sectorCode, r.sectorId);
    keep(r.subsectorCode, r.subsectorId);
    keep(r.industryCode, r.industryId);
    keep(r.subIndustryCode, r.subIndustryId);
  }
  return names;
}

/**
 * Reads the IDX-IC classification of every ticker when the stamp is absent or 7 days old or more, and replaces the table only when
 * every page arrived: a partial table would leave stocks without a sector until the next refresh. A failed `/v1/sectors` leaves the
 * Indonesian names null and does not block the write. An empty first page keeps the table but sets the stamp. Never throws: a
 * failure is logged and the stamp left, so the next run tries again.
 */
export async function ensureClassification(d: CollectDeps, now: Date, log: Log): Promise<void> {
  try {
    const today = wibDate(now);
    const at = getStamp<number>(d.ax, CLASSIFICATION_STAMP);
    if (at !== null && addDaysYmd(at, CLASSIFICATION_DAYS) > today) return;
    const rows: ClassificationRow[] = [];
    let cursor: string | undefined;
    for (let page = 1; ; page++) {
      const p = await d.client.tickers(cursor === undefined ? {} : { cursor });
      rows.push(...p.rows);
      if (p.meta.nextCursor === null) break;
      if (page >= CLASSIFICATION_MAX_PAGES) {
        log.warn(`Arthara listed more than ${CLASSIFICATION_MAX_PAGES * 1000} tickers; the IDX-IC classification is kept as it was`);
        return;
      }
      cursor = p.meta.nextCursor;
    }
    if (rows.length > 0) {
      let names = new Map<string, string>();
      if (d.client.unmetered === true) {
        // The add-on's plan refuses /v1/sectors: asking would only log a warning each time. The names stored before stay.
        names = storedNames(d.ax);
      } else {
        try {
          names = await d.client.sectorNames();
        } catch (e) {
          log.warn('Could not read the Indonesian IDX-IC names from Arthara', e);
        }
      }
      const id = (code: string | null): string | null => (code === null ? null : names.get(code) ?? null);
      replaceClassification(d.ax, rows.map((r) => ({
        ...r, sectorId: id(r.sectorCode), subsectorId: id(r.subsectorCode), industryId: id(r.industryCode), subIndustryId: id(r.subIndustryCode),
      })));
    } else {
      log.warn('Arthara listed no tickers; the IDX-IC classification is kept as it was');
    }
    setStamp(d.ax, CLASSIFICATION_STAMP, today);
  } catch (e) {
    log.warn('Could not read the IDX-IC classification from Arthara', e);
  }
}

export const BROKER_NAMES_STAMP = 'brokerNamesAt';
export const BROKER_NAMES_DAYS = 30;

/**
 * Reads `/v1/brokers` (1 request) into the `brokers` table when the stamp is absent or older than 30 days. An empty list keeps the
 * names as they were but sets the stamp too, so it is not asked again on every fetch. Never throws: a failure is logged and the stamp
 * left, so the next fetch tries again.
 */
export async function ensureBrokerNames(d: CollectDeps, now: Date, log: Log): Promise<void> {
  try {
    const today = wibDate(now);
    const at = getStamp<number>(d.ax, BROKER_NAMES_STAMP);
    if (at !== null && addDaysYmd(at, BROKER_NAMES_DAYS) >= today) return;
    const names = await d.client.brokerNames();
    if (names.length === 0) log.warn('Arthara listed no brokers; the broker names are kept as they were');
    else replaceBrokerNames(d.ax, names);
    setStamp(d.ax, BROKER_NAMES_STAMP, today);
  } catch (e) {
    log.warn('Could not read the broker names from Arthara', e);
  }
}
