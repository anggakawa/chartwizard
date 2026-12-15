// What an order book says about the two sides: its pressure (−100 sellers to +100 buyers), its walls, and the pressure of a
// chart's bars from the minutes the app stored. Pure: used by main, the window and the setup check.
import { dayOf, wallSeconds } from './bar-time';

type Level = { price: number; lot: number };
export type BookSides = { bids: readonly Level[]; offers: readonly Level[] };

/** One minute's average pressure: `t` its WIB minute key, `s` how many seconds of it a book was seen. */
export type BookMinute = { t: number; p: number; s: number };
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

/**
 * One value a bar: the average pressure of the minutes inside it, each counted by how long it was seen; NaN without any. A minute
 * between two bars (a thin stock has no bar for a minute without a trade) belongs to neither. Both lists run oldest first.
 */
export function barPressure(bars: readonly { t: number }[], minutes: readonly BookMinute[], barSec: number): number[] {
  let i = 0;
  return bars.map((b, n) => {
    const next = bars[n + 1]?.t ?? Infinity;
    const end = wallSeconds(b.t) + barSec;
    let sum = 0, sec = 0;
    while (i < minutes.length && minutes[i].t < b.t) i++;
    for (; i < minutes.length && minutes[i].t < next; i++) {
      const m = minutes[i];
      if (dayOf(m.t) !== dayOf(b.t) || wallSeconds(m.t) >= end) continue;
      sum += m.p * m.s;
      sec += m.s;
    }
    return sec > 0 ? sum / sec : NaN;
  });
}

/** The stored minutes with the window's own over them: of a minute in both, the one that saw more of it. Oldest first. */
export function mergeMinutes(stored: readonly BookMinute[], live: readonly BookMinute[]): readonly BookMinute[] {
  if (live.length === 0) return stored;
  const by = new Map(stored.map(m => [m.t, m]));
  for (const m of live) if (m.s >= (by.get(m.t)?.s ?? 0)) by.set(m.t, m);
  return [...by.values()].sort((a, b) => a.t - b.t);
}
