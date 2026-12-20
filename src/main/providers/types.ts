import type { CryptoVenue } from '../../shared/crypto-live';
import type { CorpAction, RawBar, SymbolInfo } from '../../shared/data-types';
import type { IntradayTf } from '../../shared/intraday';
import type { ForeignMarket } from '../../shared/markets';
import type { CompanySnapshot } from '../../shared/screener';
import type { Bar } from '../../shared/types';

/** `init` carries the method, headers and body of the requests that need them (Yahoo's cookie, crumb and screener). */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** One delayed quote of the day so far: a bare code, the quote time in Unix seconds, and prices that are `NaN` when unusable. */
export type LiveQuote = { code: string; timestamp: number; open: number; high: number; low: number; close: number; volume: number };

/** Intraday bars, oldest first, at traded prices and keyed by minute key; `asOf` is the quote time in Unix seconds, if sent. */
export type IntradayBars = {
  bars: Bar[]; asOf: number | null;
  /** The exchange the bars came from; only the crypto pair has more than one. */
  venue?: CryptoVenue;
  /** The volume each bar's buyers and sellers started, where the exchange reports it, in the bars' own volume unit. */
  flow?: TakerBar[];
};

/** A bar's volume by the side that started the trades. `t`: the bar's key. */
export type TakerBar = { t: number; buy: number; sell: number };

export interface DataProvider {
  readonly id: string;
  /** API calls charged so far (bulk, splits and dividends requests count 100 each). */
  readonly callsUsed: number;
  /** Safe per-ticker history concurrency for this provider (defaults to sync `CONCURRENCY`). */
  readonly concurrency?: number;
  /** Maximum symbols per `liveQuotes` batch for this provider (defaults to `LIVE_BATCH`). */
  readonly liveBatchSize?: number;
  listSymbols(): Promise<SymbolInfo[]>;
  /** Every symbol of a non-IDX market in one call, codes carrying their `.US` / `.CC` suffix; absent when the provider cannot list it. */
  listMarketSymbols?(market: ForeignMarket): Promise<SymbolInfo[]>;
  history(code: string, from?: number): Promise<RawBar[]>;
  /** Every bar of one trading date, or null when the provider has no bulk endpoint. */
  bulkDay(date: number): Promise<RawBar[] | null>;
  /** Splits and dividends that happen on that day. */
  corpActions(date: number): Promise<CorpAction[]>;
  /**
   * Market cap, EPS, dividend yield and sector of every listed stock (`'IDX'`, the default) or of the largest US stocks (`'US'`,
   * codes carrying `.US`); absent when the provider has no such endpoint.
   */
  companySnapshot?(market?: 'IDX' | 'US'): Promise<CompanySnapshot[]>;
  /** Delayed quotes of up to `LIVE_BATCH` codes in one request, one call a code; absent when the provider has no live endpoint. */
  liveQuotes?(codes: readonly string[]): Promise<LiveQuote[]>;
  /** The intraday bars of one bare IDX code over the timeframe's history; only Yahoo has them. */
  intraday?(code: string, tf: IntradayTf): Promise<IntradayBars>;
  /** The newest daily bars' volume by side, oldest first; null when the exchange serving the code does not report it. */
  takerDays?(code: string): Promise<TakerBar[] | null>;
  /** The exchange trading the code now, which its live data is taken from; rejects when none does or none can be read. */
  venueOf?(code: string): Promise<CryptoVenue>;
}

/**
 * `auth`, `network` and `quota` (the daily API limit is used up) end a sync run; `http` and `format` fail only the item being
 * fetched.
 */
export type ProviderErrorKind = 'auth' | 'network' | 'quota' | 'http' | 'format';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;

  constructor(kind: ProviderErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
  }
}

/** True for the error kinds that make every further request pointless, so the run stops. */
export function isAbortError(e: unknown): boolean {
  return e instanceof ProviderError && (e.kind === 'auth' || e.kind === 'network' || e.kind === 'quota');
}
