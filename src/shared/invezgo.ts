// Invezgo as the other source of broker summary and exact foreign flow (docs/superpowers/specs/2026-11-18-invezgo-source-design.md).
import { ADDON_ATTRIBUTION } from './arthara-addon';
import type { ArtharaEnd, ArtharaProgress } from './arthara';

/** Which service collects broker summary and exact foreign flow. One is active at a time; both write the same tables. */
export const EXTRA_SOURCES = ['arthara', 'invezgo', 'artharaAddon'] as const;
export type ExtraSource = (typeof EXTRA_SOURCES)[number];
export const isExtraSource = (v: unknown): v is ExtraSource => (EXTRA_SOURCES as readonly unknown[]).includes(v);
export const EXTRA_SOURCE_NAMES: Record<ExtraSource, string> = { arthara: 'Arthara', invezgo: 'Invezgo', artharaAddon: 'Arthara live (add-on)' };

/** The credit a footnote carries when the source's data is Arthara's, by either path; empty for Invezgo's. */
export const extraSourceCredit = (source: ExtraSource | undefined): string => (source === 'arthara' || source === 'artharaAddon' ? ADDON_ATTRIBUTION : '');

/**
 * Whether the foreign rows of every broker, added up per stock, are the exchange's foreign flow, so a finished session also fills
 * `flow_exact`. Measured on 2026-11-20 for the session 2026-11-19: equal for all 691 stocks (spec Appendix B, V3).
 */
export const INVEZGO_FILLS_FLOW = true;

export const INVEZGO_MODES = ['off', 'daily'] as const;
export type InvezgoMode = (typeof INVEZGO_MODES)[number];
export const isInvezgoMode = (v: unknown): v is InvezgoMode => (INVEZGO_MODES as readonly unknown[]).includes(v);

/** The newest sessions a run keeps stored. Every plan reads two years back. */
export const INVEZGO_HISTORIES = [20, 60, 250, 480] as const;
export type InvezgoHistory = (typeof INVEZGO_HISTORIES)[number];

export type InvezgoSettings = { mode: InvezgoMode; history: InvezgoHistory; reserve: number };
export const INVEZGO_DEFAULTS: InvezgoSettings = { mode: 'off', history: 20, reserve: 2000 };
/** The largest reserve Settings accepts, in requests. */
export const INVEZGO_MAX_RESERVE = 50000;

export const INVEZGO_MAX_CALLS_PER_RUN = 2000;
/** Failed calls in a row that end a run. */
export const INVEZGO_MAX_FAILS = 5;
/** A session whose first parts of a run, this many, all come back empty is not published yet. */
export const INVEZGO_NOT_READY_PARTS = 5;
/** Days the stored broker list is trusted for. */
export const INVEZGO_BROKERS_DAYS = 30;
/** Minutes after WIB midnight from which today's session is asked for: Invezgo publishes at 18:00. */
export const INVEZGO_PUBLISH_MINUTES = 18 * 60 + 30;
/** Minutes the 10-minute check waits before asking again for a session that was not ready. */
export const INVEZGO_RETRY_MINUTES = 30;
/** What a session costs with an unknown broker count: two reads for each of 95 brokers. */
export const INVEZGO_DEFAULT_BROKERS = 95;

/** The environment variable the sync CLI reads the key from, and the worker's environment never carries. */
export const INVEZGO_KEY_ENV = 'INVEZGO_API_KEY';
/** The `stamps` keys in `arthara.sqlite`: the newest run's attempt, and the WIB date the broker list was last read. */
export const INVEZGO_ATTEMPT_STAMP = 'invezgoLastAttempt';
export const INVEZGO_BROKERS_STAMP = 'invezgoBrokersAt';

/** `resetsAt`: the `expire` string as Invezgo sent it, WIB wall-clock with a literal `Z`; never converted. */
export type InvezgoAccount = { plan: string; limit: number; remaining: number; blocked: boolean; resetsAt: string };

export type InvezgoEnd = ArtharaEnd;
/**
 * `at`: Unix seconds. `sessions`: sessions finished. `missing`: sessions of the window still not done. `notReady`: a session that
 * answered empty (not published yet), null when none did.
 */
export type InvezgoAttempt = {
  at: number; calls: number; sessions: number; missing: number; notReady: number | null; ended: InvezgoEnd; message: string;
};
export type InvezgoProgress = ArtharaProgress;

/** `account`: null until `/usage/api` was read in this app session. `perSession`: requests one session costs. */
export type InvezgoView = {
  hasKey: boolean; keyMask: string | null; noticeAccepted: boolean;
  settings: InvezgoSettings;
  brokers: number; perSession: number;
  /** Requests a month of daily sessions costs, and what filling each history costs once. */
  monthly: number; historyCost: Record<InvezgoHistory, number>;
  /** Sessions Invezgo stored, the newest of them, and the sessions of the window still missing. */
  stored: { sessions: number; through: number | null; missing: number };
  account: InvezgoAccount | null;
  lastAttempt: InvezgoAttempt | null;
};
