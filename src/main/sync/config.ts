/** An adjusted close that moves by more than this fraction in one bar, with no corp action, marks the bar suspect. */
export const SUSPECT_MOVE = 0.5;

/** WIB hour from which the day's bar counts as final (the IDX session has closed). */
export const CLOSE_HOUR_WIB = 17;

/** First date (`yyyymmdd`) of every full history fetch. */
export const BACKFILL_FROM = 20150101;

/** Per-ticker history requests in flight at once. */
export const CONCURRENCY = 4;

/** The overlap bar's `adj_close / close` may differ from the stored one by this fraction before a dividend or split is assumed. */
export const ADJ_FACTOR_TOLERANCE = 1e-5;

/** At most this many missing trading dates take the bulk path (300 calls a date); more, and every ticker fetches its own history. */
export const GAP_BULK_MAX = 10;

/**
 * A stock that trades every session. When the new `JKSE.INDX` rows skip a weekday, one history request for it tells a holiday
 * from a session the index history lacks.
 */
export const CALENDAR_PROBE_CODE = 'BBCA';

/** Symbols per EODHD `real-time` request (EODHD recommends at most 15 to 20); each symbol costs one call. */
export const LIVE_BATCH = 20;

/** WIB hour from which a Sync now may store live bars (the IDX session opens at 09:00). */
export const LIVE_OPEN_HOUR_WIB = 9;

/** A US or crypto symbol list is refreshed when the stored one is at least this many days old. */
export const MARKET_SYMBOLS_DAYS = 7;

/**
 * A stock whose newest stored bar is more than this many days old, and whose fetch then fails per item (an empty history, a 404),
 * has stopped trading (delisted or suspended): it is marked dormant instead of failing every run.
 */
export const DORMANT_AFTER_DAYS = 30;

/** A dormant stock is left alone for this many days after its last check, unless a traded bulk row wakes it first. */
export const DORMANT_RECHECK_DAYS = 30;
