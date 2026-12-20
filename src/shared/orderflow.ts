// Order flow from Invezgo (docs/superpowers/specs/2026-11-20-invezgo-orderflow-design.md): how urgently and at what price a stock
// traded. Collected a stock-session at a time and kept, because Invezgo serves it for three to four months only.
import type { InvezgoEnd } from './invezgo';

export const ORDERFLOW_MODES = ['off', 'daily'] as const;
export type OrderflowMode = (typeof ORDERFLOW_MODES)[number];
export const isOrderflowMode = (v: unknown): v is OrderflowMode => (ORDERFLOW_MODES as readonly unknown[]).includes(v);

/** How many of the most traded stocks are collected beside the watchlist. */
export const ORDERFLOW_LIQUID_COUNTS = [0, 50, 150, 300] as const;
export type OrderflowLiquidCount = (typeof ORDERFLOW_LIQUID_COUNTS)[number];

export type OrderflowSettings = { mode: OrderflowMode; liquidCount: OrderflowLiquidCount };
export const ORDERFLOW_DEFAULTS: OrderflowSettings = { mode: 'off', liquidCount: 150 };
/** The mode a source that is picked while order flow is off turns it on with. */
export const ORDERFLOW_ON_MODE: OrderflowMode = 'daily';

/** Who collects order flow: Invezgo, or the Arthara add-on's stream. */
export const ORDERFLOW_SOURCES = ['invezgo', 'artharaAddon'] as const;
export type OrderflowSource = (typeof ORDERFLOW_SOURCES)[number];
export const isOrderflowSource = (v: unknown): v is OrderflowSource => (ORDERFLOW_SOURCES as readonly unknown[]).includes(v);

/** The time table's interval, in minutes. */
export const OF_INTERVAL_MINUTES = 5;
/** Requests a stock-session costs: the time table, the price table and the largest trades. */
export const OF_CALLS = 3;
/** The large-trade size: the larger of this many rupiah and this share of the stock's 20-day average traded value. */
export const OF_LARGE_MIN_VALUE = 200_000_000;
export const OF_LARGE_SHARE = 0.0005;
/**
 * The most trades one read returns: a stock-session with more large trades than this is cut. It is the ceiling of what a
 * stock-session keeps: only page 1 is read, so a stock-session always costs the same requests. Invezgo's own cap on `limit`
 * (1,000 until 2026-11-21, 500 since): the client never asks for more, and asks for less when Invezgo says its cap fell.
 */
export const OF_MAX_TRADES = 500;
/** A history session whose first stocks, this many, all answer "gone" is below what Invezgo still serves. */
export const OF_GONE_TO_FLOOR = 3;
export const OF_MAX_CALLS_PER_RUN = 2000;
export const OF_MAX_FAILS = 5;
/** Sessions on demand brings in for a stock outside the collection, and the sessions of levels a chart is given. */
export const OF_ON_DEMAND_SESSIONS = 20;
export const OF_LEVEL_SESSIONS = 20;
/** Under this 20-day average traded value, in rupiah, delta is easy to paint. */
export const OF_THIN_VALUE = 5_000_000_000;
/** Minutes before on demand tries a stock again after it failed. */
export const OF_RETRY_MINUTES = 10;

/**
 * Shares the two tables may hold above the stock's regular-board volume before the negotiated board is read: the tables count
 * negotiated trades (and a few odd lots) and call them bought at the offer, which the regular-board bar does not.
 */
export const OF_OFF_BOARD_SHARES = 1000;

/** The `of_stamps` keys: the newest run's attempt, and the newest session Invezgo no longer serves. */
export const OF_ATTEMPT_STAMP = 'lastAttempt';
export const OF_FLOOR_STAMP = 'floor';

/** One interval of the time table. `minute`: minutes after WIB midnight of its start. Volumes are shares. */
export type OfTime = { minute: number; buyVol: number; sellVol: number };
/** One price of the price table: shares bought at the offer and sold at the bid there, and how many trades each was. */
export type OfPrice = { price: number; buyVol: number; sellVol: number; buyFreq: number; sellFreq: number };
/** `side`: 1 bought at the offer, -1 sold at the bid, 0 unknown. `second`: seconds after WIB midnight. `volume`: shares. */
export type LargeTrade = {
  second: number; price: number; volume: number; side: 1 | -1 | 0;
  buyer: string; seller: string; buyerForeign: boolean; sellerForeign: boolean; buyOrder: number; sellOrder: number;
};

/**
 * `ok`: read from Invezgo. `none`: the stock did not trade, a true zero. `refused`: Invezgo refused it, a gap. `snapshot`: the
 * closing done table from Arthara's stream; `partial`: what the stream caught while a chart was open. Invezgo upgrades the last two to `ok`.
 */
export type OfState = 'ok' | 'none' | 'refused' | 'snapshot' | 'partial';

export type OrderflowPart = 'newest' | 'history';
/**
 * `at`: Unix seconds. `stored`: stock-sessions stored. `missing`: stocks of the newest session still not stored. `oldest`: the
 * oldest session the run stored something of, null when it stored nothing. `notReady`: the newest session, when Invezgo answered
 * empty for stocks that traded it (not published yet); null otherwise.
 */
export type OrderflowAttempt = {
  at: number; part: OrderflowPart; calls: number; stored: number; missing: number; oldest: number | null; notReady: number | null;
  ended: InvezgoEnd; message: string;
};
/** Stocks in a row, known to have traded, that answer empty before the newest session counts as not published. */
export const OF_NOT_READY_STOCKS = 2;
export type OrderflowProgress = { calls: number; done: number; total: number };

/** What Settings shows. `historyLeft`: stock-sessions of history still to read above the floor. */
export type OrderflowView = {
  settings: OrderflowSettings;
  /** Who collects it while the mode is not `off`. */
  source: OrderflowSource;
  /** The collection: its size, and how many of it are on the watchlist. */
  collection: number; watchlist: number;
  /** Every active IDX stock: what the Arthara add-on's closing snapshot collects. */
  universe: number;
  /** Requests a month of daily sessions costs, and what the history still to read costs. */
  monthly: number; historyLeft: number; historyCost: number;
  stored: { stockSessions: number; stocks: number; first: number | null; through: number | null };
  floor: number | null;
  lastAttempt: OrderflowAttempt | null;
};

/** A bar's volume bought at the offer and sold at the bid, in shares. `t`: the bar's time, as the chart's bars carry it. */
export type OfBar = { t: number; buy: number; sell: number; /** Set on an intraday bar whose session is not `ok`: the stream did not catch all of it. */ partial?: true };
/** One row a price: `[price, bought at the offer, sold at the bid]`, shares. */
export type OfLevelRow = [price: number, buy: number, sell: number];
/**
 * A stored session's volume per price, from every trade (`all`) and from its large trades (`large`). `factor`: the session's
 * adjustment (adjusted close over close), which an adjusted chart multiplies prices by.
 */
export type OfLevelSession = { date: number; factor: number; all: OfLevelRow[]; large: OfLevelRow[] };
/** A large trade as the chart marks it. `t`: the time of the bar it falls in. `lots`: volume in lots. */
export type OfChartTrade = {
  t: number; date: number; second: number; price: number; lots: number; side: 1 | -1;
  buyer: string; seller: string; buyerForeign: boolean; sellerForeign: boolean;
};
/**
 * Order flow for a chart's stock. `off`: order flow is off. `notIdx`: not an IDX stock. `none`: nothing stored for it.
 * `ok`: `bars` holds the chart's bars that have order flow (a bar that is absent is a gap); `total`: the session volume of each
 * bar's sessions, for the share the two sides cover; `levels`: the newest stored sessions, newest last; `trades`: the large trades
 * of the sessions an intraday chart covers, or, on a daily chart, none; `daily`: per session, the count and net lots of its large
 * trades. `minLots`: the largest "smallest size" of the sessions shown, in lots; `cut`: some session's trades were cut at `OF_MAX_TRADES`.
 * `fetching`: on demand is bringing this stock's sessions in.
 */
export type ChartOrderflow =
  | { state: 'off' | 'notIdx'; fetching: false }
  /** Crypto: the exchange does not say which side started its trades, or could not be read this time. */
  | { state: 'noCryptoSides' | 'cryptoFailed'; fetching: false }
  | { state: 'none'; fetching: boolean }
  | {
    state: 'ok'; fetching: boolean; thin: boolean;
    /** Some drawn session came from Arthara's stream (stored, or today live): the panes credit "Data: Arthara". */
    arthara: boolean;
    bars: OfBar[]; levels: OfLevelSession[]; trades: OfChartTrade[];
    daily: { t: number; count: number; netLots: number }[];
    minLots: number | null; cut: boolean;
    /** A crypto coin's, from Binance: `bars` only, in dollars rather than shares. */
    crypto?: true;
  };
