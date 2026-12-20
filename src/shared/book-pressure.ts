// What an order book says about the two sides: its pressure (−100 sellers to +100 buyers), its walls, and the pressure of a
// chart's bars from the minutes the app stored. Pure: used by main, the window and the setup check.
import { dayOf, wallSeconds } from './bar-time';

type Level = { price: number; lot: number };
export type BookSides = { bids: readonly Level[]; offers: readonly Level[] };

/**
 * One minute's average pressure: `t` its WIB minute key, `s` how many seconds of it a book was seen. `micro`: the minute's
 * average microprice premium, basis points over the mid; `ofi`: its passive order-flow imbalance, the net lots of all its changes added up. A field is
 * left out when the minute had no sample of it (an older row, or a book whose best level held no lots).
 */
export type BookMinute = { t: number; p: number; s: number; micro?: number; ofi?: number };
/** A stock's pressure now, averaged over the last minute (null: no book any more), and the minutes that changed with it. */
export type BookReading = { code: string; pressure: number | null; minutes: BookMinute[] };
/** What the window holds of a stock. `pressure`: null once no book stands; the minutes seen stay for the charts. */
export type BookEntry = { pressure: number | null; minutes: readonly BookMinute[] };

/** What a chart knows of its stock's order book. */
export type ChartBook =
  | { state: 'notIdx' }
  | {
    state: 'ok';
    /** How long a bar of the chart lasts; null on a daily or weekly chart, which has no minutes. */
    barSec: number | null;
    /** Oldest first. */
    minutes: readonly BookMinute[];
    /** Whether some of the minutes came from the Arthara add-on, which the pane credits. */
    arthara: boolean;
    /** The book now; absent while none streams. */
    live?: BookSides;
    /** A crypto coin's book: its lots are whole coins and its money dollars. */
    crypto?: true;
  };

const WIB_OFFSET_MS = 7 * 3600_000;
const TOP_LEVELS = 3;
/** With fewer levels than this, what is usual cannot be told. */
const WALL_MIN_LEVELS = 5;
export const WALLS_PER_SIDE = 3;

const bestFirst = (levels: readonly Level[], dir: 1 | -1): Level[] => [...levels].sort((a, b) => dir * (a.price - b.price));
const sides = (b: BookSides): { bids: Level[]; offers: Level[] } => ({ bids: bestFirst(b.bids, -1), offers: bestFirst(b.offers, 1) });

/** −100 (only sellers) to 100 (only buyers), each level's lots counted 1, 1/2, 1/3… from the best price outwards; null without lots. */
export function bookPressure(b: BookSides): number | null {
  const weigh = (ls: readonly Level[]): number => ls.reduce((sum, l, i) => sum + l.lot / (i + 1), 0);
  const s = sides(b);
  const bid = weigh(s.bids), offer = weigh(s.offers);
  return bid + offer > 0 ? (100 * (bid - offer)) / (bid + offer) : null;
}

/** The bid part of the lots on the three best levels of each side, 0 to 1; null without lots. */
export function top3BidShare(b: BookSides): number | null {
  const sum = (ls: readonly Level[]): number => ls.slice(0, TOP_LEVELS).reduce((a, l) => a + l.lot, 0);
  const s = sides(b);
  const bid = sum(s.bids), offer = sum(s.offers);
  return bid + offer > 0 ? bid / (bid + offer) : null;
}

/** The mid of the best bid and best offer, or null when a side is missing or the mid is not finite. */
function midOf(b: BookSides): number | null {
  const s = sides(b);
  const bid = s.bids[0], offer = s.offers[0];
  if (bid === undefined || offer === undefined) return null;
  const mid = (bid.price + offer.price) / 2;
  return Number.isFinite(mid) ? mid : null;
}

/**
 * Best-level cross-weighted midpoint: the bid counted by the offer's lots and the offer by the bid's lots, so the side holding
 * more lots at the touch pulls the price towards the other side. Null unless both best levels hold lots.
 */
export function microprice(b: BookSides): number | null {
  const s = sides(b);
  const bid = s.bids[0], offer = s.offers[0];
  if (bid === undefined || offer === undefined || !(bid.lot > 0) || !(offer.lot > 0)) return null;
  return (bid.price * offer.lot + offer.price * bid.lot) / (bid.lot + offer.lot);
}

/** The microprice's premium over the mid, in basis points: 10_000 · (microprice − mid) / mid. */
export function micropriceBps(b: BookSides): number | null {
  const micro = microprice(b);
  const mid = midOf(b);
  if (micro === null || mid === null || mid === 0) return null;
  return (10_000 * (micro - mid)) / mid;
}

/**
 * Passive order-flow imbalance, net lots, inside a band anchored at `cur`'s best bid and best offer: bid levels at or above
 * `bestBid · (1 − bandBps/10⁴)` and offer levels at or below `bestOffer · (1 + bandBps/10⁴)` count, so the band follows the
 * tick size (a one-rupiah IDX tick at 145 is 69 bps) rather than the mid. The bid lots added less the offer lots added since
 * `prev`. Null when either book lacks a side or a best level is not finite.
 * `windowed`: the books are only the top levels of deeper ones (a crypto exchange's), so a price that just came into view is not
 * an order just added: prices beyond the last one either book shows are left out.
 */
export function bookOfi(prev: BookSides, cur: BookSides, bandBps = 15, windowed = false): number | null {
  if (prev.bids.length === 0 || prev.offers.length === 0 || cur.bids.length === 0 || cur.offers.length === 0) return null;
  const s = sides(cur);
  const bestBid = s.bids[0].price, bestOffer = s.offers[0].price;
  if (!Number.isFinite(bestBid) || !Number.isFinite(bestOffer)) return null;
  const lowest = (ls: readonly Level[]): number => Math.min(...ls.map((l) => l.price));
  const highest = (ls: readonly Level[]): number => Math.max(...ls.map((l) => l.price));
  const bidFloor = Math.max(bestBid * (1 - bandBps / 10_000), ...(windowed ? [lowest(cur.bids), lowest(prev.bids)] : []));
  const offerCap = Math.min(bestOffer * (1 + bandBps / 10_000), ...(windowed ? [highest(cur.offers), highest(prev.offers)] : []));
  const sum = (ls: readonly Level[], keep: (l: Level) => boolean): number => ls.reduce((a, l) => (keep(l) ? a + l.lot : a), 0);
  const dBid = sum(cur.bids, (l) => l.price >= bidFloor) - sum(prev.bids, (l) => l.price >= bidFloor);
  const dAsk = sum(cur.offers, (l) => l.price <= offerCap) - sum(prev.offers, (l) => l.price <= offerCap);
  return dBid - dAsk;
}

/**
 * The average price (VWAP) to trade `notional` rupiah (dollars, for crypto): `buy` walks the offers from the best, `sell` the bids. Each level
 * holds lot·`lotSize` shares worth shares·price (a crypto lot is one coin), and the level where the notional runs out fills in part. Null when that side
 * holds less than `notional`, or `notional` is not positive.
 */
export function priceForNotional(b: BookSides, side: 'buy' | 'sell', notional: number, lotSize = 100): number | null {
  if (!Number.isFinite(notional) || !(notional > 0)) return null;
  const s = sides(b);
  const levels = side === 'buy' ? s.offers : s.bids;
  let left = notional, shares = 0;
  for (const l of levels) {
    if (!(l.lot > 0) || !(l.price > 0)) continue;
    const take = Math.min(left, l.lot * lotSize * l.price);
    shares += take / l.price;
    left -= take;
    if (left <= 0) break;
  }
  // A side that filled the order exactly can leave a rounding crumb behind.
  return left > 1e-6 || shares === 0 ? null : notional / shares;
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The levels holding at least `times` the median lots of the book's other levels, the largest first, three a side at most. */
export function bookWalls(b: BookSides, times: number): { bids: Level[]; offers: Level[] } {
  const held = [...b.bids, ...b.offers].filter(l => l.lot > 0);
  if (held.length < WALL_MIN_LEVELS) return { bids: [], offers: [] };
  const pick = (ls: readonly Level[]): Level[] => ls
    .filter(l => l.lot > 0 && l.lot >= times * median(held.filter(o => o !== l).map(o => o.lot)))
    .sort((x, y) => y.lot - x.lot).slice(0, WALLS_PER_SIDE).map(l => ({ price: l.price, lot: l.lot }));
  return { bids: pick(b.bids), offers: pick(b.offers) };
}

/** IDX's continuous trading by the clock: no auctions, midday break or weekends. Holidays are not modelled; they send no books. */
export function continuousTrading(ms: number): boolean {
  const wib = new Date(ms + WIB_OFFSET_MS);
  const day = wib.getUTCDay();
  if (day === 0 || day === 6) return false;
  const m = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  const friday = day === 5;
  return (m >= 9 * 60 && m < (friday ? 11 * 60 + 30 : 12 * 60)) || (m >= (friday ? 14 * 60 : 13 * 60 + 30) && m < 15 * 60 + 50);
}

/** One number a bar from its book minutes: `barAverage` for what a book is, `barSum` for what flowed into it. */
export type BarFold = (bars: readonly { t: number }[], minutes: readonly BookMinute[], barSec: number, value: (m: BookMinute) => number | undefined) => number[];

/**
 * Folds `value(minute)` over the minutes inside each bar, each counted `weight(minute)` times; `result` gets that sum and the
 * weights', and a bar without any minute is NaN. A minute `value` answers `undefined` for (a minute with no sample of the field)
 * is left out. A minute between two bars (a thin stock has no bar for a minute without a trade) belongs to neither. Both lists
 * run oldest first.
 */
const barFold = (weight: (m: BookMinute) => number, result: (sum: number, weights: number) => number): BarFold => (bars, minutes, barSec, value) => {
  let i = 0;
  return bars.map((b, n) => {
    const next = bars[n + 1]?.t ?? Infinity;
    const end = wallSeconds(b.t) + barSec;
    let sum = 0, weights = 0;
    while (i < minutes.length && minutes[i].t < b.t) i++;
    for (; i < minutes.length && minutes[i].t < next; i++) {
      const m = minutes[i];
      if (dayOf(m.t) !== dayOf(b.t) || wallSeconds(m.t) >= end) continue;
      const v = value(m);
      if (v === undefined || Number.isNaN(v)) continue;
      sum += v * weight(m);
      weights += weight(m);
    }
    return weights > 0 ? result(sum, weights) : NaN;
  });
};

/** The minutes' average, each counted by how long it was seen. */
export const barAverage: BarFold = barFold(m => m.s, (sum, seconds) => sum / seconds);
/** The minutes added up. */
export const barSum: BarFold = barFold(() => 1, sum => sum);

/** The stored minutes with the window's own over them: of a minute in both, the one that saw more of it. Oldest first. */
export function mergeMinutes(stored: readonly BookMinute[], live: readonly BookMinute[]): readonly BookMinute[] {
  if (live.length === 0) return stored;
  const by = new Map(stored.map(m => [m.t, m]));
  for (const m of live) if (m.s >= (by.get(m.t)?.s ?? 0)) by.set(m.t, m);
  return [...by.values()].sort((a, b) => a.t - b.t);
}
