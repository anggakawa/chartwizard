// The intraday timeframes and Yahoo's limits for each: the bar length and how many calendar days back it serves.

export type IntradayTf = '1m' | '5m' | '15m' | '30m' | '1h' | '4h';

export const INTRADAY: Record<IntradayTf, { seconds: number; days: number }> = {
  '1m': { seconds: 60, days: 7 },
  '5m': { seconds: 300, days: 59 },
  '15m': { seconds: 900, days: 59 },
  '30m': { seconds: 1800, days: 59 },
  '1h': { seconds: 3600, days: 729 },
  '4h': { seconds: 14400, days: 729 },
};

export const INTRADAY_TFS: readonly IntradayTf[] = ['1m', '5m', '15m', '30m', '1h', '4h'];

export function isIntradayTf(tf: unknown): tf is IntradayTf {
  return typeof tf === 'string' && Object.hasOwn(INTRADAY, tf);
}

/** Where chart loads take intraday bars from: Yahoo (the price provider's own), or the Arthara add-on. */
export type IntradaySource = 'yahoo' | 'artharaAddon';

export const INTRADAY_SOURCES: readonly IntradaySource[] = ['yahoo', 'artharaAddon'];

export const isIntradaySource = (v: unknown): v is IntradaySource => v === 'yahoo' || v === 'artharaAddon';

/** The intraday timeframes the Scanner lists hits for. */
export type ScanIntradayTf = Extract<IntradayTf, '1h' | '4h'>;

export const SCAN_INTRADAY_TFS: readonly ScanIntradayTf[] = ['1h', '4h'];

export function isScanIntradayTf(tf: unknown): tf is ScanIntradayTf {
  return typeof tf === 'string' && Object.hasOwn(INTRADAY, tf) && (SCAN_INTRADAY_TFS as readonly string[]).includes(tf);
}

/** The timeframes the intraday store keeps; 15m and 30m are built from 5m, and 4h from 1h, when read. */
export type StoredTf = Extract<IntradayTf, '5m' | '1h'>;

export const STORED_TFS: readonly StoredTf[] = ['5m', '1h'];

/** Where a stored series came from. A series never mixes sources. */
export type StoreSource = 'arthara' | 'yahoo';

// The intraday scan's shared vocabulary: the core and the Pro Research engine both refuse a scan with these texts.

/** The lowest 20-day average traded value a stock needs to be scanned, whatever the request asks for (Rp1B). */
export const INTRADAY_SCAN_MIN_VALUE = 1_000_000_000;
/** The traded-value floor a scan starts with, in rupiah (Rp5B): each stock costs a Yahoo Finance request, so it scans fewer. */
export const INTRADAY_SCAN_DEFAULT_VALUE = 5_000_000_000;
/** The refusal of a scan asked for while another runs. */
export const SCAN_RUNNING = 'A scan is already running.';
/** The refusal of a scan whose universe has no stock above the traded-value floor. */
export const SCAN_NO_STOCKS = 'No stocks pass the traded-value floor. Sync daily data first, or lower the floor.';
/** The refusal of intraday charts and scans from a provider that serves no intraday bars. */
export const NEEDS_YAHOO = 'Intraday charts need the Yahoo Finance provider';
