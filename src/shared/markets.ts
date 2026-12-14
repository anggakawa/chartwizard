// The markets a ticker code can belong to, told apart by suffix. Pure, so the renderer and the stdio bridge can load it.

/** IDX codes are bare (`BBCA`, `JKSE.INDX`); US stocks end in `.US` and crypto pairs in `.CC`; `GSPC.INDX` is the US benchmark index. */
export type Market = 'IDX' | 'US' | 'CC';

/** Every market, in the order the interface lists them. */
export const MARKETS: readonly Market[] = ['IDX', 'US', 'CC'];

/** Whether `v` is a market name; for arguments that arrive untyped over IPC. */
export const isMarket = (v: unknown): v is Market => typeof v === 'string' && (MARKETS as readonly string[]).includes(v);

/** Markets other than IDX; their data is fetched on demand. */
export type ForeignMarket = Exclude<Market, 'IDX'>;

/** The S&P 500 index, the US market's benchmark; the one foreign code without a `.US` suffix. */
const US_INDEX = 'GSPC.INDX';

/** The market a code belongs to, from its suffix. */
export const marketOf = (code: string): Market => (code.endsWith('.US') || code === US_INDEX ? 'US' : code.endsWith('.CC') ? 'CC' : 'IDX');

/** The code without its `.US` or `.CC` suffix; any other code (`JKSE.INDX`, `GSPC.INDX`) is returned as is. */
export const bareCode = (code: string): string => (marketOf(code) === 'IDX' || code === US_INDEX ? code : code.slice(0, code.lastIndexOf('.')));

/** How each market is named in the interface. */
export const MARKET_LABEL: Readonly<Record<Market, string>> = { IDX: 'IDX', US: 'US', CC: 'Crypto' };

/** The index or pair each market's Scanner and Screener compare against. */
export const BENCHMARK: Readonly<Record<Market, string>> = { IDX: 'JKSE.INDX', US: 'GSPC.INDX', CC: 'BTC-USD.CC' };

/** The benchmarks that are indices, cleaned and stored like `JKSE.INDX`; `BTC-USD.CC` is a member of its universe instead. */
export const INDEX_BENCHMARKS: readonly string[] = ['JKSE.INDX', 'GSPC.INDX'];

/** How many of the largest US common stocks the US universe holds, and the fewest a refresh may yield before it is ignored. */
export const US_UNIVERSE_SIZE = 500;
export const US_UNIVERSE_MIN = 400;

/**
 * The fixed crypto universe: the top 20 coins by market cap, quoted in USD, under EODHD's codes. Toncoin and Uniswap carry a
 * number there (`TON11419`, `UNI7083`): EODHD has no `TON-USD.CC` or `UNI-USD.CC`.
 */
export const CRYPTO_UNIVERSE: readonly string[] = [
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'TRX', 'AVAX', 'LINK',
  'DOT', 'TON11419', 'SHIB', 'LTC', 'BCH', 'NEAR', 'UNI7083', 'XLM', 'ATOM', 'ETC',
].map((coin) => `${coin}-USD.CC`);
