// Foreign flow: the shares foreign investors bought and sold of each IDX stock on a day, from idx.co.id's stock summary.

/** One stock's day: foreign buy and sell volume in shares, and the day's `Value / Volume` price. */
export type FlowRow = { code: string; buy: number; sell: number; avgPrice: number };

/** `refused` is the site turning the request away (403, 429, 503); `failed` is anything else that went wrong. */
export type FlowDayResult =
  | { kind: 'rows'; rows: FlowRow[] }
  | { kind: 'empty' }
  | { kind: 'refused'; status: number }
  | { kind: 'failed'; message: string };

/** The flow of one trading date, as a `YYYYMMDD` number. */
export type FlowSource = { day(date: number): Promise<FlowDayResult> };

/** Estimated net rupiah of one stock's day. */
export const estNet = (r: { buy: number; sell: number; avgPrice: number }): number => (r.buy - r.sell) * r.avgPrice;

/** Trading days a first backfill reaches back. */
export const FLOW_BACKFILL_DAYS = 60;
/** Most days one sync run requests. */
export const FLOW_MAX_PER_RUN = 15;
/** Pause between two requests, in milliseconds. */
export const FLOW_PAUSE_MS = 3000;
/** Calendar days before today's WIB date within which an empty answer is taken as not published yet: such a day is not stored, so a later run asks again. */
export const FLOW_EMPTY_DAYS = 7;
/** Timeout of one request, in milliseconds. */
export const FLOW_TIMEOUT_MS = 30000;

export type FlowOutcome = 'ok' | 'refused' | 'failed' | 'idle';
/** `at`: Unix seconds. `stored`: days stored by that step. `message`: what Settings shows after "Last attempt". */
export type FlowAttempt = { at: number; outcome: FlowOutcome; stored: number; message: string };
/** `wanted`: final index dates from the start date on; `stored`: how many of them have a flow day; `through`: the newest `ok` day. */
export type FlowView = { enabled: boolean; stored: number; wanted: number; through: number | null; lastAttempt: FlowAttempt | null };

/** One chart point: the bar's `t`, the net rupiah of the stock over it, and whether any day of it is an idx.co.id estimate (`est`) rather than Arthara's exact figure. */
export type FlowPoint = { t: number; net: number; est: boolean };
/** What a chart payload carries for the foreign-flow indicator. */
export type ChartFlow = { state: 'ok'; points: FlowPoint[] } | { state: 'off' | 'notIdx' | 'intraday' };
