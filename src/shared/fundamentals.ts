// Fundamentals from Arthara: what a refresh asks of it and what it leaves behind
// (docs/superpowers/specs/2026-11-22-paid-price-providers-design.md).

/** Where fundamentals come from: the price provider's own, or Arthara. */
export const FUNDAMENTALS_SOURCES = ['prices', 'arthara'] as const;
export type FundamentalsSource = (typeof FUNDAMENTALS_SOURCES)[number];

export function isFundamentalsSource(x: unknown): x is FundamentalsSource {
  return typeof x === 'string' && (FUNDAMENTALS_SOURCES as readonly string[]).includes(x);
}

/** The fields asked of Arthara for each stock. */
export const FUNDAMENTALS_FIELDS = ['valuation.shares_outstanding', 'income_statement.eps_ttm', 'dividend.yield_ttm_pct'] as const;

/**
 * A stock's fundamentals are read again after this many days. A refresh of the market is about 281 requests: every 14 days is
 * about 602 a month, within a Financials budget of 1,000 above the reserve of 100, where weekly (about 1,208) is not.
 */
export const FUNDAMENTALS_DAYS = 14;
/** The Financials requests a run must leave untouched. */
export const FUNDAMENTALS_RESERVE = 100;
/** The most requests one run makes. */
export const FUNDAMENTALS_MAX_CALLS = 400;
/** The failed requests in a row after which a run stops. */
export const FUNDAMENTALS_MAX_FAILS = 5;
/** A stock Arthara has no fundamentals for is not asked again for this many days. */
export const FUNDAMENTALS_SKIP_DAYS = 30;

/** The stamp on a stock whose fundamentals were read from Arthara. */
export const FUNDAMENTALS_READ_STAMP = 'fundamentalsRead';
/** The stamp of the newest run that did something: its `FundamentalsAttempt` (an idle run leaves it as it was). */
export const FUNDAMENTALS_ATTEMPT_STAMP = 'fundamentalsLastAttempt';

/** The requests a refresh of `stocks` makes when each carries `batch` of them. */
export function fundamentalsCalls(stocks: number, batch: number): number {
  return Math.ceil(stocks / Math.max(1, batch));
}

/** The requests a month (30 days) of refreshes every `FUNDAMENTALS_DAYS` days makes. */
export function fundamentalsMonthly(stocks: number, batch: number): number {
  return Math.round((fundamentalsCalls(stocks, batch) * 30) / FUNDAMENTALS_DAYS);
}

/** Why a run ended: finished, nothing due, reserve reached, request cap reached, stopped by the user, or failed. */
export type FundamentalsEnd = 'done' | 'idle' | 'reserve' | 'cap' | 'stopped' | 'failed';

/** The newest run's outcome. `at`: Unix seconds. `left`: stocks still due. */
export type FundamentalsAttempt = { at: number; stocks: number; left: number; calls: number; ended: FundamentalsEnd; message: string };

/**
 * What Settings shows of fundamentals. `perRefresh`: the requests of a whole refresh; `dueCalls`: those of the stocks due now, what
 * the next run asks; `toReset`: the requests of every read that comes due from now until the Financials quota resets, what is due
 * now included, null when the reset date is not known; `stored`: stocks of the current universe that hold a read date.
 */
export type FundamentalsView = {
  source: FundamentalsSource; perRefresh: number; dueCalls: number; monthly: number; toReset: number | null; stored: number;
  lastAttempt: FundamentalsAttempt | null;
};
