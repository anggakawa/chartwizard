// Turns the figures Arthara returns into the screener's snapshot rows, and decides which stocks are due a read.

import { FUNDAMENTALS_FIELDS } from '../../shared/fundamentals';
import type { CompanySnapshot } from '../../shared/screener';
import { addDaysYmd } from '../sync/dates';
import type { FundamentalRow } from './client';

const [SHARES, EPS, YIELD_PCT] = FUNDAMENTALS_FIELDS;

/** Code to the `yyyymmdd` it was last read; a skipped code holds the date its skip ends, as a negative number. */
export type ReadStamp = Record<string, number>;

const positive = (n: number | null | undefined): n is number => typeof n === 'number' && n > 0;

/** The currency EPS is stored in: the app has no exchange rate, so an EPS in another currency is left blank. */
const RUPIAH = 'IDR';

/**
 * One snapshot row for each of `codes`, in order; a figure Arthara or the bars lack is null. EPS is kept only in rupiah (or with no
 * currency named): a company that reports in another currency gets a blank EPS. Market cap (shares times the rupiah close) and
 * dividend yield (a percentage) do not depend on the reporting currency. Sector and industry are not Arthara's to give here: they
 * are null, which `mergeSnapshot` reads as "keep the stored ones".
 */
export function toSnapshots(i: {
  codes: readonly string[];
  rows: readonly FundamentalRow[];
  names: ReadonlyMap<string, string>;
  closes: ReadonlyMap<string, number>;
}): CompanySnapshot[] {
  const figures = new Map<string, Map<string, FundamentalRow>>();
  for (const r of i.rows) {
    let own = figures.get(r.code);
    if (!own) figures.set(r.code, (own = new Map()));
    own.set(r.field, r);
  }
  return i.codes.map(code => {
    const own = figures.get(code);
    const epsRow = own?.get(EPS);
    const shares = own?.get(SHARES)?.value, close = i.closes.get(code), pct = own?.get(YIELD_PCT)?.value;
    const eps = epsRow !== undefined && (epsRow.currency === null || epsRow.currency.toUpperCase() === RUPIAH) ? epsRow.value : null;
    return {
      code,
      name: i.names.get(code) ?? '',
      sector: null,
      industry: null,
      marketCap: positive(shares) && positive(close) ? shares * close : null,
      eps: typeof eps === 'number' ? eps : null,
      dividendYield: typeof pct === 'number' ? pct / 100 : null,
    };
  });
}

/**
 * The reads of `codes` that come due from `today` until before `reset` (yyyymmdd): a stock's next read is due `days` after its
 * last read and not before `today` (today when never read; a skipped stock's on the day its skip ends), then every `days` after it.
 * What is due today counts.
 */
export function readsToReset(i: { codes: readonly string[]; read: ReadStamp; today: number; reset: number; days: number }): number {
  let reads = 0;
  for (const code of i.codes) {
    const stamp = i.read[code];
    const next = stamp === undefined ? i.today : stamp < 0 ? -stamp : addDaysYmd(stamp, i.days);
    for (let at = Math.max(i.today, next); at < i.reset; at = addDaysYmd(at, i.days)) reads++;
  }
  return reads;
}

/** `codes` in order, without those read fewer than `days` days before `today` and those whose skip has not ended. */
export function dueCodes(i: { codes: readonly string[]; read: ReadStamp; today: number; days: number }): string[] {
  return i.codes.filter(code => {
    const stamp = i.read[code];
    if (stamp === undefined) return true;
    if (stamp < 0) return -stamp <= i.today;
    return addDaysYmd(stamp, i.days) <= i.today;
  });
}
