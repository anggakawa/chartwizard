// The arithmetic of order flow, shared by main and the window. Pure.
import {
  OF_INTERVAL_MINUTES, OF_LARGE_MIN_VALUE, OF_LARGE_SHARE, type LargeTrade, type OfLevelRow, type OfLevelSession, type OfPrice, type OfTime,
} from './orderflow';

/** The exchange's price step at `price`: Rp 1 under 200, 2 under 500, 5 under 2,000, 10 under 5,000, 25 from 5,000. */
export function tickSize(price: number): number {
  return price < 200 ? 1 : price < 500 ? 2 : price < 2000 ? 5 : price < 5000 ? 10 : 25;
}

/** The price one step above `price`. */
export const tickUp = (price: number): number => price + tickSize(price);

/**
 * The smallest trade, in shares, that counts as large for a stock: the larger of Rp 200 million and 0.05% of its 20-day average
 * traded value, over the session's unadjusted close, rounded up to a whole lot. Null without a usable close.
 */
export function largeTradeSize(avgValue20: number, close: number): number | null {
  if (!(close > 0)) return null;
  const value = Math.max(OF_LARGE_MIN_VALUE, OF_LARGE_SHARE * (Number.isFinite(avgValue20) ? avgValue20 : 0));
  return Math.ceil(value / close / 100) * 100;
}

/**
 * The two tables without trades that were not on the regular board. Invezgo's time table and price table count negotiated-board
 * trades and give them a side, though a negotiated trade has no aggressor: each of `off` is taken out of its 5-minute interval
 * and of its price, on the side it was given. Nothing goes below zero, and rows left empty are dropped. `removed`: the shares taken
 * out of the price table.
 */
export function withoutOffBoard(
  time: readonly OfTime[], price: readonly OfPrice[], off: readonly LargeTrade[],
): { time: OfTime[]; price: OfPrice[]; removed: number } {
  const t = new Map(time.map((r) => [r.minute, { ...r }]));
  const p = new Map(price.map((r) => [r.price, { ...r }]));
  let removed = 0;
  for (const x of off) {
    if (x.side === 0) continue;
    const minute = Math.floor(x.second / 60 / OF_INTERVAL_MINUTES) * OF_INTERVAL_MINUTES;
    const interval = t.get(minute);
    if (interval) {
      if (x.side === 1) interval.buyVol = Math.max(0, interval.buyVol - x.volume);
      else interval.sellVol = Math.max(0, interval.sellVol - x.volume);
    }
    const row = p.get(x.price);
    if (!row) continue;
    const had = x.side === 1 ? row.buyVol : row.sellVol;
    const take = Math.min(had, x.volume);
    removed += take;
    if (x.side === 1) {
      row.buyVol -= take;
      row.buyFreq = Math.max(0, row.buyFreq - 1);
    } else {
      row.sellVol -= take;
      row.sellFreq = Math.max(0, row.sellFreq - 1);
    }
  }
  return {
    time: [...t.values()].filter((r) => r.buyVol > 0 || r.sellVol > 0),
    price: [...p.values()].filter((r) => r.buyVol > 0 || r.sellVol > 0),
    removed,
  };
}

/** Which rows of a session the levels are made of. */
export type LevelBasis = 'large' | 'all';

/**
 * The sessions a levels window is made of: the newest `n` of `sessions` (newest last), cut short where a session's adjustment
 * differs from the newest one's, so the window never reaches across a corporate action.
 */
export function levelWindow(sessions: readonly OfLevelSession[], n: number): OfLevelSession[] {
  const newest = sessions.at(-1);
  if (newest === undefined) return [];
  const out: OfLevelSession[] = [];
  for (let i = sessions.length - 1; i >= 0 && out.length < n; i--) {
    if (Math.abs(sessions[i].factor - newest.factor) > 1e-9) break;
    out.unshift(sessions[i]);
  }
  return out;
}

/** The window's rows added up by price, lowest price first. `scale` multiplies each session's prices by its adjustment. */
export function mergeLevels(window: readonly OfLevelSession[], basis: LevelBasis, scale: boolean): OfLevelRow[] {
  const by = new Map<number, OfLevelRow>();
  for (const s of window) {
    for (const [price, buy, sell] of s[basis]) {
      const p = scale ? Math.round(price * s.factor * 100) / 100 : price;
      const row = by.get(p);
      if (row) {
        row[1] += buy;
        row[2] += sell;
      } else by.set(p, [p, buy, sell]);
    }
  }
  return [...by.values()].sort((a, b) => a[0] - b[0]);
}

/** A band of three neighbouring price steps, both ends included, and its net volume (bought minus sold; negative for the sellers' zone). */
export type Zone = { low: number; high: number; net: number };

/**
 * The buyers' zone (the three neighbouring price steps with the largest net buying) and the sellers' zone (the largest net
 * selling). A step that did not trade counts as zero. Null for a side whose best band is not on that side of zero. `rows` are
 * unadjusted prices on the exchange's grid; on scaled prices the grid no longer holds, so three neighbouring rows are taken.
 */
export function zones(rows: readonly OfLevelRow[], onGrid = true): { buyers: Zone | null; sellers: Zone | null } {
  let buyers: Zone | null = null, sellers: Zone | null = null;
  const net = new Map(rows.map((r) => [r[0], r[1] - r[2]]));
  const consider = (low: number, high: number, sum: number): void => {
    if (sum > 0 && (buyers === null || sum > buyers.net)) buyers = { low, high, net: sum };
    if (sum < 0 && (sellers === null || sum < sellers.net)) sellers = { low, high, net: sum };
  };
  if (!onGrid) {
    for (let i = 0; i < rows.length; i++) {
      const band = rows.slice(i, i + 3);
      consider(band[0][0], band[band.length - 1][0], band.reduce((s, r) => s + r[1] - r[2], 0));
    }
    return { buyers, sellers };
  }
  // Every band that holds a traded price: it starts at that price, or one or two steps under it.
  const starts = new Set<number>();
  for (const [price] of rows) {
    starts.add(price);
    const one = price - tickSize(price - 1);
    starts.add(one);
    starts.add(one - tickSize(one - 1));
  }
  for (const low of starts) {
    if (low <= 0) continue;
    const mid = tickUp(low), high = tickUp(mid);
    consider(low, high, (net.get(low) ?? 0) + (net.get(mid) ?? 0) + (net.get(high) ?? 0));
  }
  return { buyers, sellers };
}

/** Where `price` is against a zone. */
export function against(price: number, zone: Zone): 'above' | 'inside' | 'below' {
  return price > zone.high ? 'above' : price < zone.low ? 'below' : 'inside';
}
