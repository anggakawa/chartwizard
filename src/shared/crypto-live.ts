// What the window and the main process share about crypto's live data: the two exchanges, the texts said when something is missing,
// and the crypto bars' own clock. Pure.
import { wallSeconds } from './bar-time';
import type { IntradayTf } from './intraday';
import { bareCode } from './markets';
import { CRYPTO_PROVIDER, type ProviderId } from './providers';
import type { Bar } from './types';

/** The exchange a coin's data comes from. */
export type CryptoVenue = 'binance' | 'okx';
export const VENUE_NAME: Readonly<Record<CryptoVenue, string>> = { binance: 'Binance', okx: 'OKX' };
export const isCryptoVenue = (v: unknown): v is CryptoVenue => v === 'binance' || v === 'okx';

/** Said where crypto's intraday bars, live prices or order book are asked for while another provider is picked for crypto. */
export const NEEDS_CRYPTO_LIVE = 'Crypto intraday and live data come from Binance + OKX. Choose it in Settings → Data → Crypto.';
/** Said for the same when Binance + OKX is picked and its data notice is not agreed to. */
export const NEEDS_CRYPTO_NOTICE = 'Agree to the Binance + OKX data notice in Settings → Data → Crypto first.';
/** Why a crypto chart has no Delta, and no order-flow levels or big trades. */
export const NO_OKX_DELTA = 'OKX does not report which side started its trades bar by bar, so there is no Delta for this coin.';
export const NO_CRYPTO_LEVELS = 'Binance and OKX do not offer past trades by price, so this is not available for crypto.';

/** The coin of a pair, its unit in an order book: `BTC-USD.CC` → `BTC`. */
export const coinOf = (code: string): string => bareCode(code).split('-')[0];

/** Crypto's live state for the window: which exchange streams each coin, and what is wrong with the coins that have none. Keys are bare codes. */
export type CryptoLiveState = { venues: Readonly<Record<string, CryptoVenue>>; problems: Readonly<Record<string, string>> };

const WIB_S = 7 * 3600;

/** Unix seconds of a WIB minute key. */
export const unixOf = (key: number): number => wallSeconds(key) - WIB_S;

/** The UTC date `yyyymmdd` of a moment: a crypto day bar's key. */
export function utcDay(ms: number): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** The charts' bars an exchange streams: one a UTC day, or one an intraday timeframe. */
export type CryptoBarTf = 'D' | IntradayTf;
/** A bar as the exchange has it now. `buy`, `sell`: the dollars each side started, where the exchange says. */
export type LiveCryptoBar = Bar & { buy?: number; sell?: number };
/** The newest bars a timeframe has streamed, oldest first. */
export type LiveCryptoBars = Partial<Record<CryptoBarTf, readonly LiveCryptoBar[]>>;

/**
 * The crypto source Settings shows, by the same rule as `cryptoSource` in main: the pick if there is one,
 * else Binance + OKX once its notice is agreed to, else EODHD when it is the active price provider. `''` means
 * neither applies (the UI's "Not set up").
 */
export function cryptoSourceShown(
  pick: ProviderId | '',
  acceptedNotices: readonly ProviderId[],
  priceProvider: ProviderId,
): ProviderId | '' {
  if (pick !== '') return pick;
  if (acceptedNotices.includes(CRYPTO_PROVIDER)) return CRYPTO_PROVIDER;
  return priceProvider === 'eodhd' ? 'eodhd' : '';
}
