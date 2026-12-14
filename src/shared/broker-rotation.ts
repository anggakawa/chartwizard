// Broker rotation: what a broker is leaving, what it is entering, and which of the stocks it enters are still held back,
// read from the stored Arthara broker rows of the last sessions. Everything here is pure: the caller hands in the rows and
// each stock's price state. Returns, conviction and footprint are fractions (0.05 is 5%); money is whole rupiah.
//
// A net is zero-sum: summed over every broker of a stock it is 0, so one broker's net buying is another's net selling and
// never new money. A broker code pools many clients, not one owner.

export const ROTATION = {
  /** The window a broker is judged on, and the sessions before it that make the baseline. */
  recentSessions: 5,
  baseSessions: 15,
  /** The sessions a broker's daily nets are set against the stock's daily moves. */
  timingSessions: 10,
  /** A stock trading less than this over the recent window is left out. */
  minTurnover: 2e9,
  /** The recent net, either way, a stock needs to be listed for a broker. */
  minNet: 1e9,
  /** Another broker counts as buying alongside above this recent net. */
  cobuyerNet: 5e8,
  /** A day's return from which the stock's best day counts as a surge. */
  surge: 0.03,
  /** Conviction from which a broker's trading is one-way. */
  oneWay: 0.5,
  volumeDemand: 1.2,
  volumeQuiet: 0.7,
  volumeEuphoria: 5,
  /** Other brokers buying alongside that tier A asks for. */
  tierCobuyers: 3,
  /** Buyers and sellers named as a stock's other side. */
  sides: 3,
  /** A broker's largest buys and sells across all stocks. */
  topMoves: 8,
} as const;

/** The stored sessions the analysis reads, each oldest first. `base` is empty and `timing` short while history is thin. */
export type RotationWindows = { recent: number[]; base: number[]; timing: number[] };

/** `sessions` are the dates with broker rows for the whole market, in any order. */
export function rotationWindows(sessions: readonly number[]): RotationWindows {
  const s = [...new Set(sessions)].sort((a, b) => a - b);
  const { recentSessions: r, baseSessions: b, timingSessions: t } = ROTATION;
  return { recent: s.slice(-r), base: s.slice(-(r + b), -r), timing: s.slice(-t) };
}

/** One broker's trading in one stock on one day; a broker's local and foreign desks may come as separate rows. */
export type FlowRow = { code: string; date: number; broker: string; buyVal: number; sellVal: number };

/** A broker in a stock: its buys and sells of the recent and base windows, and its net on each timing session. */
export type BrokerFlow = { broker: string; buy5: number; sell5: number; buy15: number; sell15: number; daily: number[] };

/** A stock's brokers and the value it traded in each window (every broker's buys, which equal every broker's sells). */
export type StockFlows = { code: string; turnover5: number; turnover15: number; brokers: Map<string, BrokerFlow> };

export const net5 = (f: BrokerFlow): number => f.buy5 - f.sell5;
export const net15 = (f: BrokerFlow): number => f.buy15 - f.sell15;

/** Sums `rows` into each stock's brokers. Rows outside the three windows are ignored. */
export function aggregateFlows(rows: Iterable<FlowRow>, w: RotationWindows): Map<string, StockFlows> {
  const recent = new Set(w.recent), base = new Set(w.base);
  const timingAt = new Map(w.timing.map((d, i) => [d, i]));
  const out = new Map<string, StockFlows>();
  for (const r of rows) {
    const in5 = recent.has(r.date), in15 = base.has(r.date), at = timingAt.get(r.date);
    if (!in5 && !in15 && at === undefined) continue;
    let st = out.get(r.code);
    if (!st) out.set(r.code, (st = { code: r.code, turnover5: 0, turnover15: 0, brokers: new Map() }));
    let f = st.brokers.get(r.broker);
    if (!f) st.brokers.set(r.broker, (f = { broker: r.broker, buy5: 0, sell5: 0, buy15: 0, sell15: 0, daily: w.timing.map(() => 0) }));
    if (in5) { f.buy5 += r.buyVal; f.sell5 += r.sellVal; st.turnover5 += r.buyVal; }
    if (in15) { f.buy15 += r.buyVal; f.sell15 += r.sellVal; st.turnover15 += r.buyVal; }
    if (at !== undefined) f.daily[at] += r.buyVal - r.sellVal;
  }
  return out;
}

/** Net over gross: 1 is only buying, -1 only selling, near 0 is churn. Null when the broker did not trade. */
export function conviction(buy: number, sell: number): number | null {
  return buy + sell > 0 ? (buy - sell) / (buy + sell) : null;
}

/** The share of the stock's turnover a net took. Null when the stock did not trade. */
export function footprint(net: number, turnover: number): number | null {
  return turnover > 0 ? net / turnover : null;
}

/**
 * The recent net less the base window's net scaled to the recent window's length: above 0 the broker is buying faster than
 * its baseline. Null without a base window.
 */
export function delta(recentNet: number, baseNet: number, recentSessions: number, baseSessions: number): number | null {
  return baseSessions > 0 && recentSessions > 0 ? recentNet - (baseNet * recentSessions) / baseSessions : null;
}

/** A stock's price state at the last session. A field is null when the history is too short for it. */
export type StockState = {
  close: number;
  r1: number | null; r5: number | null; r20: number | null;
  rsi14: number | null;
  /** Where the close sits between the 52-week low (0) and high (1). */
  pos52: number | null;
  /** The last session's volume over the mean of the 20 before it, and the same one session earlier. */
  volRatio: number | null; volRatioPrev: number | null;
  /** The close over its moving average, less 1. */
  vs20: number | null; vs50: number | null; vs200: number | null;
  /** The 20-day average as a traded price. */
  ma20: number | null;
  /** The stock's return on each timing session, oldest first. */
  returns: number[];
};

/**
 * `bottom`, `basing` and `held` are the held-back states: the price has not moved although a broker is buying. `extended`
 * has already run and is never called held back. Null is neither, or a stock without the history to tell.
 */
export type HeldStatus = 'bottom' | 'basing' | 'held' | 'extended';
export const isHeldBack = (s: HeldStatus | null): s is 'bottom' | 'basing' | 'held' => s === 'bottom' || s === 'basing' || s === 'held';

export function heldStatus(s: StockState): HeldStatus | null {
  if (s.r5 === null || s.r20 === null || s.rsi14 === null || s.pos52 === null || s.vs50 === null) return null;
  if (s.r20 > 0.15 || s.pos52 > 0.7) return 'extended';
  if (!(s.r20 <= 0.05 && s.rsi14 <= 50 && s.vs50 < 0 && s.pos52 <= 0.5 && s.r5 <= 0.1)) return null;
  if (s.pos52 <= 0.2 && s.rsi14 < 35) return 'bottom';
  return s.rsi14 >= 35 ? 'basing' : 'held';
}

/** `rising` is demand that grew on the day; `present` is demand; `euphoric` is too late to chase. */
export type VolumeState = 'quiet' | 'normal' | 'present' | 'rising' | 'euphoric';

export function volumeState(ratio: number | null, prev: number | null): VolumeState | null {
  if (ratio === null) return null;
  if (ratio > ROTATION.volumeEuphoria) return 'euphoric';
  if (ratio >= ROTATION.volumeDemand) return prev !== null && ratio > prev ? 'rising' : 'present';
  return ratio < ROTATION.volumeQuiet ? 'quiet' : 'normal';
}

/** The index of the largest value; the earliest of equals. */
function maxAt(xs: readonly number[]): number {
  let at = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[at]) at = i;
  return at;
}

/**
 * A buyer against the stock's best day of the timing window: `early` bought most of its position before that day, `chasing`
 * on or after it, `noSurge` when the best day stayed under ROTATION.surge. `buyAt` and `surgeAt` index the timing sessions.
 */
export type EntryTiming = { label: 'early' | 'chasing' | 'noSurge'; buyAt: number; buyNet: number; surgeAt: number; surge: number };

export function entryTiming(daily: readonly number[], returns: readonly number[]): EntryTiming {
  const surgeAt = maxAt(returns), buyAt = maxAt(daily);
  const base = { buyAt, buyNet: daily[buyAt], surgeAt, surge: returns[surgeAt] };
  if (returns[surgeAt] < ROTATION.surge) return { label: 'noSurge', ...base };
  let before = 0, after = 0;
  daily.forEach((v, i) => { if (v > 0) { if (i < surgeAt) before += v; else after += v; } });
  return { label: before > after ? 'early' : 'chasing', ...base };
}

/** A seller: `distribution` sold mostly on days the stock rose, `weakness` on days it did not. `sellAt` is its largest sale. */
export type ExitTiming = { label: 'distribution' | 'weakness'; sellAt: number; sellNet: number; surgeAt: number; surge: number };

export function exitTiming(daily: readonly number[], returns: readonly number[]): ExitTiming {
  let up = 0, down = 0;
  daily.forEach((v, i) => { if (v < 0) { if (returns[i] > 0) up -= v; else down -= v; } });
  const sellAt = maxAt(daily.map(v => -v)), surgeAt = maxAt(returns);
  return { label: up >= down ? 'distribution' : 'weakness', sellAt, sellNet: daily[sellAt], surgeAt, surge: returns[surgeAt] };
}

/** A held-back stock's rank: A meets all three of other buyers, one-way conviction and volume demand; B two; C the rest. */
export type Tier = 'A' | 'B' | 'C';

const volumeConfirms = (ratio: number | null): boolean => ratio !== null && ratio >= ROTATION.volumeDemand && ratio <= ROTATION.volumeEuphoria;

export function tierOf(cobuyers: number, conv: number | null, volRatio: number | null): Tier {
  const met = Number(cobuyers >= ROTATION.tierCobuyers) + Number(conv !== null && conv >= ROTATION.oneWay) + Number(volumeConfirms(volRatio));
  return met === 3 ? 'A' : met === 2 ? 'B' : 'C';
}

/** A broker and its recent net in a stock, or a stock and a broker's recent net in it. */
export type BrokerNet = { broker: string; net: number };
export type Move = { code: string; net: number };

/** A stock as every broker's report reads it: who is on each side, largest first. `cobuyers` are all above ROTATION.cobuyerNet. */
export type StockView = { flows: StockFlows; state: StockState; buyers: BrokerNet[]; sellers: BrokerNet[]; cobuyers: BrokerNet[] };

/** The stocks worth reading: those with a price state that traded at least ROTATION.minTurnover in the recent window. */
export function stockViews(flows: ReadonlyMap<string, StockFlows>, states: ReadonlyMap<string, StockState>): Map<string, StockView> {
  const out = new Map<string, StockView>();
  for (const [code, f] of flows) {
    const state = states.get(code);
    if (!state || f.turnover5 < ROTATION.minTurnover) continue;
    const nets = [...f.brokers.values()].map(b => ({ broker: b.broker, net: net5(b) })).sort((a, b) => b.net - a.net);
    out.set(code, {
      flows: f, state,
      buyers: nets.filter(n => n.net > 0).slice(0, ROTATION.sides),
      sellers: nets.filter(n => n.net < 0).reverse().slice(0, ROTATION.sides),
      cobuyers: nets.filter(n => n.net > ROTATION.cobuyerNet),
    });
  }
  return out;
}

/** What has to be seen before a held-back stock is more than a broker's buying; each can be checked on a later session. */
export type Trigger =
  | { kind: 'volume' }                           // volume ratio above ROTATION.volumeDemand two sessions running
  | { kind: 'volumeCools' }                      // euphoric volume falls back without the price giving way
  | { kind: 'reclaimMa20'; price: number }
  | { kind: 'sellerStops'; broker: string }      // the largest seller's recent net turns to 0 or above
  | { kind: 'cobuyers'; now: number }
  | { kind: 'conviction'; now: number };

type RowBase = {
  code: string; net5: number; net15: number;
  /** Null without a base window. */
  delta: number | null;
  conviction: number; footprint: number;
  /** The broker's net on each timing session. */
  daily: number[];
};

/** A stock the broker sold into strength. `timing` is null while the timing window is short. */
export type ExitRow = RowBase & { timing: ExitTiming | null };

export type EntryRow = RowBase & {
  /** `new`: the broker was flat or selling over the base window; `adding`: already buying. Null without a base window. */
  tag: 'new' | 'adding' | null;
  status: HeldStatus | null;
  timing: EntryTiming | null;
  /** The other brokers buying alongside, and their recent net together. */
  cobuyers: number; cobuyersNet: number;
  volume: VolumeState | null;
  /** Only a held-back stock has a tier and triggers. */
  tier: Tier | null;
  triggers: Trigger[];
};

export type BrokerReport = {
  broker: string;
  /** Over every stock with rows, listed or not. */
  gross5: number; net5: number;
  /** Most sold first. */
  exits: ExitRow[];
  /** Most bought first. */
  entries: EntryRow[];
  /** The held-back entries by tier, then other buyers, then their net. */
  held: string[];
  /** Brokers among the three largest sellers of at least two held-back entries, most stocks first. */
  overhang: { broker: string; codes: string[] }[];
  /** The broker's largest nets across the read stocks, whatever their trend. */
  topBuys: Move[]; topSells: Move[];
};

/**
 * One broker's rotation. `views` are the stocks read (see `stockViews`), `all` every stock with rows (for the broker's
 * totals), `w` the windows the flows were summed over.
 */
export function brokerReport(
  broker: string,
  views: ReadonlyMap<string, StockView>,
  all: ReadonlyMap<string, StockFlows>,
  w: RotationWindows,
  precomputedTotals?: { buy: number; sell: number },
): BrokerReport {
  const exits: ExitRow[] = [], entries: EntryRow[] = [], moves: Move[] = [];
  const timed = w.timing.length >= ROTATION.timingSessions;
  for (const [code, v] of views) {
    const f = v.flows.brokers.get(broker);
    if (!f) continue;
    const n5 = net5(f), n15 = net15(f), s = v.state;
    if (n5 !== 0) moves.push({ code, net: n5 });
    if (Math.abs(n5) < ROTATION.minNet) continue;
    const conv = conviction(f.buy5, f.sell5) ?? 0;
    const base: RowBase = {
      code, net5: n5, net15: n15, delta: delta(n5, n15, w.recent.length, w.base.length),
      conviction: conv, footprint: footprint(n5, v.flows.turnover5) ?? 0, daily: f.daily,
    };
    if (n5 < 0) {
      // Selling into strength, not into a fall: the stock is up over a month or over the week.
      if (!((s.r20 ?? 0) > 0.1 || (s.r5 ?? 0) > 0.05)) continue;
      exits.push({ ...base, timing: timed ? exitTiming(f.daily, s.returns) : null });
      continue;
    }
    const others = v.cobuyers.filter(c => c.broker !== broker);
    const status = heldStatus(s), held = isHeldBack(status);
    const triggers: Trigger[] = [];
    if (held) {
      if (!volumeConfirms(s.volRatio)) triggers.push({ kind: s.volRatio !== null && s.volRatio > ROTATION.volumeEuphoria ? 'volumeCools' : 'volume' });
      if (s.vs20 !== null && s.vs20 < 0 && s.ma20 !== null) triggers.push({ kind: 'reclaimMa20', price: s.ma20 });
      const seller = v.sellers.find(x => x.broker !== broker);
      if (seller) triggers.push({ kind: 'sellerStops', broker: seller.broker });
      if (others.length < ROTATION.tierCobuyers) triggers.push({ kind: 'cobuyers', now: others.length });
      if (conv < ROTATION.oneWay) triggers.push({ kind: 'conviction', now: conv });
    }
    entries.push({
      ...base,
      tag: w.base.length === 0 ? null : n15 <= 0 ? 'new' : 'adding',
      status, timing: timed ? entryTiming(f.daily, s.returns) : null,
      cobuyers: others.length, cobuyersNet: others.reduce((t, c) => t + c.net, 0),
      volume: volumeState(s.volRatio, s.volRatioPrev),
      tier: held ? tierOf(others.length, conv, s.volRatio) : null, triggers,
    });
  }
  exits.sort((a, b) => a.net5 - b.net5);
  entries.sort((a, b) => b.net5 - a.net5);

  const heldRows = entries.filter(e => e.tier !== null)
    .sort((a, b) => (a.tier as Tier).localeCompare(b.tier as Tier) || b.cobuyers - a.cobuyers || b.cobuyersNet - a.cobuyersNet);
  const selling = new Map<string, string[]>();
  for (const e of heldRows) {
    for (const x of (views.get(e.code) as StockView).sellers) {
      if (x.broker === broker) continue;
      const codes = selling.get(x.broker);
      if (codes) codes.push(e.code); else selling.set(x.broker, [e.code]);
    }
  }
  const overhang = [...selling].filter(([, codes]) => codes.length >= 2).map(([b, codes]) => ({ broker: b, codes }))
    .sort((a, b) => b.codes.length - a.codes.length);

  let buy = 0, sell = 0;
  if (precomputedTotals) {
    buy = precomputedTotals.buy;
    sell = precomputedTotals.sell;
  } else {
    for (const st of all.values()) {
      const f = st.brokers.get(broker);
      if (f) { buy += f.buy5; sell += f.sell5; }
    }
  }
  return {
    broker, gross5: buy + sell, net5: buy - sell, exits, entries, held: heldRows.map(e => e.code), overhang,
    topBuys: moves.filter(m => m.net > 0).sort((a, b) => b.net - a.net).slice(0, ROTATION.topMoves),
    topSells: moves.filter(m => m.net < 0).sort((a, b) => a.net - b.net).slice(0, ROTATION.topMoves),
  };
}

/** Computes `brokerReport` for every broker in `brokers` using one inverted pass over `all` instead of O(brokers * stocks). */
export function buildBrokerReports(
  brokers: Iterable<string>, views: ReadonlyMap<string, StockView>, all: ReadonlyMap<string, StockFlows>, w: RotationWindows,
): BrokerReport[] {
  const totals = new Map<string, { buy: number; sell: number }>();
  for (const st of all.values()) {
    for (const [b, f] of st.brokers) {
      let t = totals.get(b);
      if (!t) totals.set(b, (t = { buy: 0, sell: 0 }));
      t.buy += f.buy5;
      t.sell += f.sell5;
    }
  }
  const out: BrokerReport[] = [];
  for (const b of brokers) {
    out.push(brokerReport(b, views, all, w, totals.get(b) ?? { buy: 0, sell: 0 }));
  }
  return out;
}

// What crosses the worker and the IPC boundary: plain objects and arrays only.

/** One broker in a stock as the stock's page lists it. */
export type StockBrokerFlow = {
  broker: string; net5: number; net15: number;
  /** Null without a base window. */
  delta: number | null;
  conviction: number; footprint: number;
  /** The broker's net on each timing session. */
  daily: number[];
};

/** How many brokers each side of a stock's page lists. */
export const STOCK_PAGE_BROKERS = 10;

/** A stock in the market list: its price state and who leads each side. */
export type RotationStockRow = {
  code: string; name: string; state: StockState; turnover5: number;
  buyers: BrokerNet[]; sellers: BrokerNet[];
  /** Brokers with a recent net above and below 0. */
  nBuy: number; nSell: number;
};

/** A stock with its largest net buyers and sellers, largest first. */
export type RotationStock = RotationStockRow & { buy: StockBrokerFlow[]; sell: StockBrokerFlow[] };

/**
 * What the worker computes from the stored broker rows and bars. `asOf` is the session most covered stocks reach, null when
 * no stock has broker rows; `skipped` counts the covered stocks that are not read: they stop short of `asOf`, start inside the
 * windows, trade too little or have no bar on `asOf`. `stocks` are most traded first, `reports` largest gross first.
 */
export type BrokerRotationComputation = {
  asOf: number | null; windows: RotationWindows; stocks: RotationStock[]; reports: BrokerReport[]; skipped: number;
};

/** Why there is nothing to show: no ready Arthara key, brokers switched off, or no stored rows yet. */
export type RotationUnavailable = { state: 'noKey' | 'off' | 'empty' };

type RotationBase = { state: 'ok'; asOf: number; windows: RotationWindows };

/** How many of a broker's largest buys and sells the broker list and a stock's page name. */
export const LIST_MOVES = 3;

/** A broker in the broker list. */
export type RotationBrokerRow = {
  broker: string; name: string; gross5: number; net5: number;
  exits: number; entries: number; held: number;
  topBuys: Move[]; topSells: Move[];
};

export type BrokerRotationOverview = RotationUnavailable | (RotationBase & { stocks: RotationStockRow[]; brokers: RotationBrokerRow[]; skipped: number });

/**
 * One stock: who sells and who buys it, and for each of those brokers its largest moves in other stocks (where a seller went,
 * what a buyer let go). `unknown` is a code that is not among the stocks read.
 */
export type RotationStockPayload = RotationUnavailable | { state: 'unknown' } | (RotationBase & {
  stock: RotationStock;
  moves: Record<string, { buys: Move[]; sells: Move[] }>;
  /** Broker code to name, for the brokers listed. */
  names: Record<string, string>;
});

/** One broker's report, with the market row of every stock it names. `unknown` is a broker without rows in the windows. */
export type RotationBrokerPayload = RotationUnavailable | { state: 'unknown' } | (RotationBase & {
  name: string; report: BrokerReport;
  stocks: Record<string, RotationStockRow>;
  /** Broker code to name, for the brokers the report names. */
  names: Record<string, string>;
});

/** A broker code as Arthara writes it. */
export const isBrokerCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z0-9]{2,4}$/.test(v);
