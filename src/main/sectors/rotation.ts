// Sector rotation: each sector's index from its members' daily bars, its returns, and its Relative Rotation Graph tail
// against IHSG. Pure. Members are weighted by the square root of market cap, so one giant (BREN in Utilities) leads its
// sector without being all of it.
import {
  MIN_MEMBERS, quadrantOf, type Quadrant, type Returns, type RrgPoint, type RrgTf, type SectorComputation, type SectorMember, type SectorRow,
} from '../../shared/sectors';
import { LOOKBACK, type DayRow } from '../screener/metrics';

/** A daily move beyond this is treated as bad data and the member sits that day out. */
export const MAX_DAILY_MOVE = 0.35;

/** A member: its non-suspect bars, oldest first. */
export type MemberInput = { code: string; sector: string; marketCap: number; bars: DayRow[] };

/** EODHD files a stray row under `Financials`; it belongs with `Financial Services`. */
export const normaliseSector = (s: string): string => (s === 'Financials' ? 'Financial Services' : s);

/** Each member's share of the index, `sqrt(marketCap)` over the sector's total, in input order. */
export function memberWeights(members: readonly MemberInput[]): SectorMember[] {
  const total = members.reduce((s, x) => s + Math.sqrt(x.marketCap), 0);
  return members.map(x => ({ code: x.code, weight: total > 0 ? Math.sqrt(x.marketCap) / total : 0 }));
}

/**
 * The sector's level on each of `dates`, starting at 100. A day's return is the weighted mean of the members that have
 * positive closes on both that date and the one before and moved no more than `MAX_DAILY_MOVE`; with none, the level holds.
 */
export function sectorIndex(members: readonly MemberInput[], dates: readonly number[]): number[] {
  return sectorSeries(members, dates).levels;
}

/**
 * `sectorIndex`'s levels, and `start`: the index of the date the sector's history begins (the day before the first return
 * any member counts on), or null when no member ever counts. Levels before `start` are a flat 100 that never traded.
 */
export function sectorSeries(members: readonly MemberInput[], dates: readonly number[]): { levels: number[]; start: number | null } {
  const closes = members.map(x => new Map(x.bars.map(b => [b.date, b.adjClose])));
  const weights = members.map(x => Math.sqrt(x.marketCap));
  let start: number | null = null;
  const levels: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    if (i === 0) {
      levels.push(100);
      continue;
    }
    let sumW = 0, sumR = 0;
    for (let k = 0; k < members.length; k++) {
      const before = closes[k].get(dates[i - 1]), now = closes[k].get(dates[i]);
      if (before === undefined || now === undefined || !(before > 0) || !(now > 0)) continue;
      const r = now / before - 1;
      if (Math.abs(r) > MAX_DAILY_MOVE) continue;
      sumW += weights[k];
      sumR += weights[k] * r;
    }
    if (sumW > 0 && start === null) start = i - 1;
    levels.push(levels[i - 1] * (1 + (sumW > 0 ? sumR / sumW : 0)));
  }
  return { levels, start };
}

/** The return over each of the Screener's lookbacks, in percent; null when the series is too short or a level is not positive. */
export function lookbackReturns(levels: readonly number[]): Returns {
  const last = levels.length - 1;
  const ret = (n: number): number | null => {
    const then = levels[last - n], now = levels[last];
    return last - n >= 0 && then > 0 && now > 0 ? (now / then - 1) * 100 : null;
  };
  return { d1: ret(LOOKBACK.d1), w1: ret(LOOKBACK.w1), m1: ret(LOOKBACK.m1), m3: ret(LOOKBACK.m3), m6: ret(LOOKBACK.m6), y1: ret(LOOKBACK.y1) };
}

/**
 * RS-Ratio is RS over its `n`-point simple average and RS-Momentum is RS-Ratio over its value `m` points earlier, both
 * times 100; `tail` is how many of the latest points the graph shows. Weekly points are each ISO week's last index date.
 */
export const RRG_PARAMS: Record<RrgTf, { n: number; m: number; tail: number }> = {
  D: { n: 50, m: 10, tail: 10 },
  W: { n: 13, m: 4, tail: 8 },
};

/** The Thursday of `ymd`'s ISO week, as yyyymmdd: every date of one ISO week shares it, across a year boundary too. */
function isoWeekKey(ymd: number): number {
  const d = new Date(Date.UTC(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100));
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** The indices of the last of `dates` (ascending) in each ISO week, ascending; the latest date always ends the last week. */
export function weekEnds(dates: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    if (i === dates.length - 1 || isoWeekKey(dates[i + 1]) !== isoWeekKey(dates[i])) out.push(i);
  }
  return out;
}

/**
 * The latest `p.tail` points of the RRG for the RS series `rs` on `dates`. RS-Ratio exists from point `n − 1` and RS-Momentum
 * from point `n − 1 + m`, so a shorter series gives a shorter tail, or none.
 */
export function rrgTail(rs: readonly number[], dates: readonly number[], p: { n: number; m: number; tail: number }): RrgPoint[] {
  const ratio: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < rs.length; i++) {
    sum += rs[i];
    if (i >= p.n) sum -= rs[i - p.n];
    ratio.push(i >= p.n - 1 && sum > 0 ? (100 * rs[i]) / (sum / p.n) : null);
  }
  const points: RrgPoint[] = [];
  for (let i = p.n - 1 + p.m; i < rs.length; i++) {
    const now = ratio[i], then = ratio[i - p.m];
    if (now === null || then === null || !(then > 0)) continue;
    const momentum = (100 * now) / then;
    if (Number.isFinite(now) && Number.isFinite(momentum)) points.push({ date: dates[i], ratio: now, momentum });
  }
  return points.slice(-p.tail);
}

export { quadrantOf };

/**
 * Every sector with at least one member, by name, against IHSG (`index`: its dates and closes, oldest first). A sector with
 * fewer than `MIN_MEMBERS` members keeps its members and returns but gets no tail. `normalise` folds provider names
 * (`normaliseSector`); IDX-IC names are left as they are.
 */
export function computeSectors(
  members: readonly MemberInput[], index: { dates: number[]; closes: number[] }, normalise = true,
): SectorComputation {
  const bySector = new Map<string, MemberInput[]>();
  for (const x of members) {
    const name = normalise ? normaliseSector(x.sector) : x.sector;
    let list = bySector.get(name);
    if (!list) bySector.set(name, (list = []));
    list.push(x);
  }
  const weeks = weekEnds(index.dates);
  const sectors: SectorRow[] = [...bySector.keys()].sort().map(sector => {
    const list = bySector.get(sector)!;
    const { levels, start } = sectorSeries(list, index.dates);
    const tooFew = list.length < MIN_MEMBERS;
    // Only the dates since the sector began trading count: before that its level is a flat 100 no member made.
    const from = start ?? levels.length;
    const rs = levels.map((v, i) => (index.closes[i] > 0 ? v / index.closes[i] : Number.NaN));
    const tail = (tf: RrgTf): RrgPoint[] => {
      if (tooFew) return [];
      const at = (tf === 'D' ? rs.map((_, i) => i) : weeks).filter(i => i >= from);
      return rrgTail(at.map(i => rs[i]), at.map(i => index.dates[i]), RRG_PARAMS[tf]);
    };
    const rrg = { D: tail('D'), W: tail('W') };
    const last = (tf: RrgTf): Quadrant | null => {
      const p = rrg[tf].at(-1);
      return p ? quadrantOf(p) : null;
    };
    return { sector, members: memberWeights(list), returns: lookbackReturns(levels.slice(from)), rrg, quadrant: { D: last('D'), W: last('W') }, tooFew };
  });
  return { index: lookbackReturns(index.closes), sectors };
}
