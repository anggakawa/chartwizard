import type { RawBar, StoredBar } from '../../shared/data-types';
import { BENCHMARK } from '../../shared/markets';
import { SUSPECT_MOVE } from './config';
import { provisionalDate } from './dates';

/** Shared first step of both clean functions: ascending by date, the last row of a duplicated date wins, `close <= 0` dropped. */
export function normalizeRows(rows: readonly RawBar[]): RawBar[] {
  const byDate = new Map<number, RawBar>();
  for (const row of rows) byDate.set(row.date, row);
  return [...byDate.values()].filter((row) => row.close > 0).sort((a, b) => a.date - b.date);
}

/** Stocks: a zero-volume row is a holiday or suspension fill. */
export function cleanStockRows(rows: readonly RawBar[]): RawBar[] {
  return normalizeRows(rows).filter((row) => row.volume !== 0);
}

/**
 * The index reports zero volume before 2019, so only flat holiday copies go: `high == low` and `close` equal to the previous
 * kept close. `prevClose` is the last stored close before `rows` (`null` when there is none).
 */
export function cleanIndexRows(rows: readonly RawBar[], prevClose: number | null): RawBar[] {
  const kept: RawBar[] = [];
  let prevKept = prevClose;
  for (const row of normalizeRows(rows)) {
    if (row.high === row.low && row.close === prevKept) continue;
    kept.push(row);
    prevKept = row.close;
  }
  return kept;
}

/**
 * Keeps every row and flags the doubtful ones: `high < low`, or an adjusted close that moved by more than `SUSPECT_MOVE` from the
 * previous row's with no corp action that day. `rows` must be sorted ascending; `prevAdjClose` is the adjusted close just before them.
 */
export function markSuspect(rows: readonly RawBar[], prevAdjClose: number | null, actionDates: ReadonlySet<number>): StoredBar[] {
  let prev = prevAdjClose;
  return rows.map((row) => {
    const jumped = prev !== null && prev > 0 && Math.abs(row.adjClose / prev - 1) > SUSPECT_MOVE && !actionDates.has(row.date);
    prev = row.adjClose;
    return { ...row, suspect: row.high < row.low || jumped };
  });
}

export type RowKind = 'stock' | 'index';

const BENCHMARK_CODES: ReadonlySet<string> = new Set(Object.values(BENCHMARK));

/** `'index'` for a market benchmark (`JKSE.INDX`, `GSPC.INDX`, `BTC-USD.CC`), whose zero-volume rows are real; `'stock'` for any other code. */
export const rowKind = (code: string): RowKind => (BENCHMARK_CODES.has(code) ? 'index' : 'stock');

export type PrepareOptions = {
  /** The sync clock, handed to `provisional`. */
  now: Date;
  /** The `yyyymmdd` of the day still in progress at `now`, whose row is dropped, or `null` for none. Default: the WIB rule. */
  provisional?: (now: Date) => number | null;
  /** Index only: the last stored close before `rows`, for the flat-holiday-copy rule. Default `null`. */
  prevClose?: number | null;
  /** The last stored adjusted close before `rows`, or `null`. */
  prevAdjClose: number | null;
  /** Dates (`yyyymmdd`) with a split or dividend, which exempt a bar from the suspect move rule. */
  actionDates: ReadonlySet<number>;
};

/** Raw provider rows to rows ready to store: clean, drop the provisional day, mark suspect. */
export function prepareRows(rows: readonly RawBar[], kind: RowKind, opts: PrepareOptions): StoredBar[] {
  const cleaned = kind === 'index' ? cleanIndexRows(rows, opts.prevClose ?? null) : cleanStockRows(rows);
  const today = (opts.provisional ?? provisionalDate)(opts.now);
  return markSuspect(
    cleaned.filter((row) => row.date !== today),
    opts.prevAdjClose,
    opts.actionDates,
  );
}
