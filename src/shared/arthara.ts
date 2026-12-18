import type { SectorMinValue } from './sectors';

/** How much of Arthara's extra data a run collects: nothing, the stock being opened, or a sweep of the market. */
export const ARTHARA_MODES = ['off', 'open', 'weekly', 'liquidDaily', 'daily'] as const;
export type ArtharaMode = (typeof ARTHARA_MODES)[number];

export const isArtharaMode = (v: unknown): v is ArtharaMode => (ARTHARA_MODES as readonly unknown[]).includes(v);

/** `weekly`, `liquidDaily` and `daily`: the modes in which a run collects. */
export const isSweepMode = (m: ArtharaMode): boolean => m === 'weekly' || m === 'liquidDaily' || m === 'daily';

export type ArtharaDataset = 'brokers' | 'flow';

/** The sessions of broker history a stock can be given. */
export const BROKER_HISTORIES = [60, 250, 750] as const;
export type BrokerHistory = (typeof BROKER_HISTORIES)[number];

/** Tickers in one call; never more than the account's `batch_max`. */
export const ARTHARA_BATCH = 3;
/** Tickers in one `/v1/prices/intraday` call: the partner plan takes up to 25, and `limit` counts bars across all of them. */
export const ARTHARA_INTRADAY_BATCH = 25;
/** The `limit` every list call sends. */
export const ARTHARA_PAGE_LIMIT = 5000;
export const ARTHARA_MAX_CALLS_PER_RUN = 600;
/** Requests of the month's Market budget a run leaves unspent. */
export const ARTHARA_DEFAULT_RESERVE = 500;
export const BROKERS_FIRST_SESSIONS = 20;
/** The first session Arthara holds foreign flow for: a stock's first flow fetch asks from here, and Arthara cuts it to the plan's depth. */
export const FLOW_FIRST_FROM = 20171229;
export const BROKERS_OPEN_SESSIONS = 60;
export const WEEKLY_BEHIND_SESSIONS = 5;
export const BROKER_STALE_SESSIONS = 6;
export const ARTHARA_SKIP_DAYS = 30;
export const ARTHARA_MAX_FAILS = 5;
export const HISTORY_PAGE_ROWS = 4000;
export const HISTORY_MIN_SESSIONS = 5;

/** The environment variable the sync CLI reads the key from, and the worker's environment never carries. */
export const ARTHARA_KEY_ENV = 'ARTHARA_API_KEY';

export type ArtharaSettings = {
  brokersMode: ArtharaMode; flowMode: ArtharaMode; liquidMin: SectorMinValue; history: BrokerHistory; reserve: number;
};

export const ARTHARA_DEFAULTS: ArtharaSettings = {
  brokersMode: 'open', flowMode: 'open', liquidMin: 1e9, history: 60, reserve: ARTHARA_DEFAULT_RESERVE,
};

/** The largest reserve Settings accepts, in Market requests. */
export const ARTHARA_MAX_RESERVE = 100000;

export type ArtharaQuota = { limit: number; remaining: number };

/** `resetsAt` is RFC 3339. An account whose quota is one total (`families` is `{}`) reports that total for every family. */
export type ArtharaAccount = {
  plan: string;
  batchMax: number;
  historyYears: number;
  market: ArtharaQuota;
  financials: ArtharaQuota;
  macro: ArtharaQuota;
  resetsAt: string;
};

/** Why a run ended: everything due was done, nothing was due, the reserve or the per-run cap was reached, a `stop` error, or 5 failed calls in a row. */
export type ArtharaEnd = 'done' | 'idle' | 'reserve' | 'cap' | 'stopped' | 'failed';
/**
 * `at`: Unix seconds. `asOf`: the oldest as-of among the datasets the run swept (`seenAsOf`), null when it could not ask or nothing
 * sweeps. `brokers`, `flow`: stocks whose broker summary, foreign flow was brought up to date. `historyLeft`: liquid stocks still short
 * of broker history.
 */
export type ArtharaAttempt = {
  at: number; asOf: number | null; calls: number; brokers: number; flow: number; historyLeft: number; ended: ArtharaEnd; message: string;
};
export type ArtharaProgress = { calls: number; done: number; total: number };
/** The `stamps` key of the newest run's attempt in `arthara.sqlite`. */
export const ARTHARA_ATTEMPT_STAMP = 'lastAttempt';

/** The windows, in sessions, the Brokers panel offers. */
export const BROKER_WINDOWS = [1, 5, 20, 60] as const;
export type BrokerWindow = (typeof BROKER_WINDOWS)[number];

/** Which desks the Brokers panel sums: both, the foreign desk only or the local desk only. */
export const BROKER_DESKS = ['all', 'foreign', 'local'] as const;
export type BrokerDesk = (typeof BROKER_DESKS)[number];

/** How many buyers and how many sellers the Brokers panel lists. */
export const BROKER_TOP = 10;

/** `net`: buy value minus sell value. `avg`: the side's value over its volume (buy for a buyer, sell for a seller), null when that volume is 0. */
export type BrokerSide = { broker: string; name: string; net: number; avg: number | null };

/** `sessions`: how many sessions the window holds, which is fewer than asked when fewer are covered. */
export type BrokerSummary = { through: number; sessions: number; buyers: BrokerSide[]; sellers: BrokerSide[] };

/** `current`: stocks covered through the newest as-of seen. `account`: null until `/v1/usage` was read in this app session. */
export type ArtharaView = {
  hasKey: boolean; keyMask: string | null; noticeAccepted: boolean;
  settings: ArtharaSettings;
  universe: number; liquid: number;
  /** Calls a month each mode would cost with the current universe. */
  estimates: Record<ArtharaMode, number>;
  brokers: { stocks: number; current: number; through: number | null; historyLeft: number };
  /** Stocks with stored exact foreign flow; `current` and `through` are counted as for `brokers`. */
  flow: { stocks: number; current: number; through: number | null };
  account: ArtharaAccount | null;
  lastAttempt: ArtharaAttempt | null;
  /** When the IDX-IC classification was last stored (WIB yyyymmdd); null before the first. */
  classificationAt: number | null;
};

export type BrokerSummaryRequest = { code: string; window: BrokerWindow; desk: BrokerDesk };

/** `notice`: why the stock may be behind, from on demand; null otherwise. */
export type BrokerSummaryPayload =
  | { state: 'ok'; summary: BrokerSummary; notice: string | null }
  | { state: 'noKey' | 'off' | 'notIdx' | 'empty'; notice: string | null };
