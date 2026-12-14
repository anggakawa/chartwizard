import { describe, expect, it } from 'vitest';
import type { DayRow } from '../../../src/main/screener/metrics';
import {
  computeSectors, lookbackReturns, memberWeights, normaliseSector, quadrantOf, RRG_PARAMS, rrgTail, sectorIndex, weekEnds, type MemberInput,
} from '../../../src/main/sectors/rotation';
import { weekdays } from '../../helpers/synth';

const DATES2 = [20260105, 20260106];

/** A member on `dates` (DATES2 by default) whose adjusted and raw closes are `closes`, one bar per date. */
function m(code: string, cap: number, closes: number[] = [], dates = DATES2, sector = 'Energy'): MemberInput {
  const bars: DayRow[] = closes.map((c, i) => ({ date: dates[i], high: c, low: c, close: c, adjClose: c, volume: 1e6 }));
  return { code, sector, marketCap: cap, bars };
}

describe('sector index', () => {
  it('weights members by the square root of market cap', () => {
    expect(memberWeights([m('A', 100), m('B', 400)]).map(w => w.weight)).toEqual([1 / 3, 2 / 3]);
    expect(memberWeights([m('A', 100), m('B', 400)]).map(w => w.code)).toEqual(['A', 'B']);
  });

  it('chains the weighted daily return', () => {
    // A +10%, B +1% on day 1 → (10·0.10 + 20·0.01) / 30 = 4%
    const levels = sectorIndex([m('A', 100, [100, 110]), m('B', 400, [100, 101])], DATES2);
    expect(levels[0]).toBe(100);
    expect(levels[1]).toBeCloseTo(104, 10);
  });

  it('skips a move beyond ±35% and a member with no bar on either date', () => {
    // B jumps +40% and C has no bar on DATES2[0]: only A's +2% counts
    const c = { ...m('C', 100, [100, 150]), bars: m('C', 100, [100, 150]).bars.slice(1) };
    expect(sectorIndex([m('A', 100, [100, 102]), m('B', 100, [100, 140]), c], DATES2)[1]).toBeCloseTo(102, 10);
  });

  it('matches bars to dates by date, not by position', () => {
    const dates = weekdays(20260105, 3);
    // A has no bar on the middle date: it counts on neither day, B carries both
    const a: MemberInput = { ...m('A', 100), bars: [{ date: dates[0], high: 1, low: 1, close: 100, adjClose: 100, volume: 1 }, { date: dates[2], high: 1, low: 1, close: 200, adjClose: 200, volume: 1 }] };
    const levels = sectorIndex([a, m('B', 100, [100, 101, 102.01], dates)], dates);
    expect(levels[1]).toBeCloseTo(101, 10);
    expect(levels[2]).toBeCloseTo(102.01, 10);
  });

  it('a day with no counting member keeps the level', () => {
    expect(sectorIndex([m('A', 100, [100, 140])], DATES2)).toEqual([100, 100]);
  });

  it('ignores a zero close', () => {
    expect(sectorIndex([m('A', 100, [0, 100])], DATES2)).toEqual([100, 100]);
  });

  it('folds Financials into Financial Services', () => {
    expect(normaliseSector('Financials')).toBe('Financial Services');
    expect(normaliseSector('Energy')).toBe('Energy');
  });

  it('returns over each lookback, null past the history', () => {
    const levels = Array.from({ length: 300 }, (_, i) => (i === 299 ? 110 : 100));
    const r = lookbackReturns(levels);
    for (const k of ['d1', 'w1', 'm1', 'm3', 'm6', 'y1'] as const) expect(r[k]).toBeCloseTo(10, 10);
    expect(lookbackReturns(levels.slice(-30))).toMatchObject({ m3: null, m6: null, y1: null });
    expect(lookbackReturns(levels.slice(-30)).m1).toBeCloseTo(10, 10);
  });
});

/** `k` points growing (or shrinking) by `step` a point from `from`. */
const drift = (from: number, k: number, step: number): number[] => Array.from({ length: k }, (_, i) => from * (1 + step) ** (i + 1));
const flat = (k: number, v = 1): number[] => Array(k).fill(v);

describe('RRG', () => {
  it('weekEnds picks the last date of each ISO week, across a holiday and a year boundary', () => {
    const d = [20251229, 20251230, 20260102, 20261005, 20261006, 20261007, 20261008, 20261012, 20261016, 20261019, 20261020];
    expect(weekEnds(d).map(i => d[i])).toEqual([20260102, 20261008, 20261016, 20261020]);
  });

  it('a sector that moves with IHSG sits at (100, 100)', () => {
    const tail = rrgTail(flat(80), weekdays(20200102, 80), RRG_PARAMS.D);
    expect(tail).toHaveLength(10);
    expect(tail.at(-1)!.date).toBe(weekdays(20200102, 80)[79]);
    for (const p of tail) {
      expect(p.ratio).toBeCloseTo(100, 10);
      expect(p.momentum).toBeCloseTo(100, 10);
    }
  });

  const rising = drift(1, 60, 0.01), falling = drift(1, 60, -0.01);
  it.each([
    ['leading', [...flat(80), ...drift(1, 8, 0.01)]],
    ['weakening', [...rising, ...flat(15, rising.at(-1))]],
    ['lagging', [...flat(80), ...drift(1, 8, -0.01)]],
    ['improving', [...falling, ...flat(15, falling.at(-1))]],
  ])('%s by construction', (q, rs) => {
    expect(quadrantOf(rrgTail(rs, weekdays(20200102, rs.length), RRG_PARAMS.D).at(-1)!)).toBe(q);
  });

  it('quadrant boundaries sit at 100', () => {
    expect(quadrantOf({ date: 1, ratio: 100, momentum: 100 })).toBe('leading');
    expect(quadrantOf({ date: 1, ratio: 100, momentum: 99.9 })).toBe('weakening');
    expect(quadrantOf({ date: 1, ratio: 99.9, momentum: 99.9 })).toBe('lagging');
    expect(quadrantOf({ date: 1, ratio: 99.9, momentum: 100 })).toBe('improving');
  });

  it('a short series gives a shorter tail, then none', () => {
    expect(rrgTail(flat(62), weekdays(20200102, 62), RRG_PARAMS.D)).toHaveLength(3);
    expect(rrgTail(flat(59), weekdays(20200102, 59), RRG_PARAMS.D)).toEqual([]);
  });

  it('uses the spec parameters', () => {
    expect(RRG_PARAMS).toEqual({ D: { n: 50, m: 10, tail: 10 }, W: { n: 13, m: 4, tail: 8 } });
  });
});

describe('computeSectors', () => {
  const dates = weekdays(20200102, 80);
  const index = { dates, closes: flat(80, 7000) };
  const walk = (k: number) => Array.from({ length: 80 }, (_, i) => 1000 + k * i);

  it('marks sectors under 3 members tooFew, with no RRG, and sorts by name', () => {
    const members = [
      m('A', 1e12, walk(1), dates), m('B', 1e12, walk(2), dates), m('C', 4e12, walk(3), dates),
      m('X', 1e12, walk(1), dates, 'Basic Materials'), m('Y', 1e12, walk(2), dates, 'Basic Materials'),
    ];
    const r = computeSectors(members, index);
    expect(r.sectors.map(s => s.sector)).toEqual(['Basic Materials', 'Energy']);
    expect(r.sectors[0]).toMatchObject({ tooFew: true, rrg: { D: [], W: [] }, quadrant: { D: null, W: null } });
    expect(r.sectors[1].tooFew).toBe(false);
    expect(r.sectors[1].rrg.D).toHaveLength(10);
    expect(r.sectors[1].quadrant.D).not.toBeNull();
    expect(r.sectors[1].members.map(x => x.code)).toEqual(['A', 'B', 'C']);
    expect(r.sectors[1].members.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1, 10);
    expect(r.index.d1).toBeCloseTo(0, 10);
  });

  it('folds Financials into Financial Services', () => {
    const members = ['P', 'Q', 'R'].map((c, i) => m(c, 1e12, walk(i + 1), dates, i === 0 ? 'Financials' : 'Financial Services'));
    expect(computeSectors(members, index).sectors.map(s => [s.sector, s.members.length])).toEqual([['Financial Services', 3]]);
  });

  it('leaves no non-finite number anywhere', () => {
    const d30 = dates.slice(-30), idx30 = { dates: d30, closes: flat(30, 7000) };
    const zero = m('Z', 1e12, walk(1).slice(-30).map((c, i) => (i === 10 ? 0 : c)), d30);
    const gap = { ...m('G', 1e12, walk(2).slice(-30), d30) };
    gap.bars = gap.bars.filter((_, i) => i !== 5);
    const r = computeSectors([zero, gap, m('H', 1e12, walk(3).slice(-30), d30)], idx30);
    const numbers: number[] = [];
    const walkAll = (v: unknown): void => {
      if (typeof v === 'number') numbers.push(v);
      else if (Array.isArray(v)) v.forEach(walkAll);
      else if (v !== null && typeof v === 'object') Object.values(v).forEach(walkAll);
    };
    walkAll(r);
    expect(numbers.length).toBeGreaterThan(0);
    expect(numbers.every(Number.isFinite)).toBe(true);
    expect(r.sectors[0].returns.m3).toBeNull();
    expect(r.sectors[0].rrg.D).toEqual([]);
  });
});

describe('a sector younger than the IHSG window', () => {
  it('has no returns or RRG points from before its members traded', () => {
    const dates = weekdays(20250101, 270);
    const short = (code: string) => m(code, 1e12, Array.from({ length: 30 }, (_, i) => 1000 * 1.01 ** i), dates.slice(-30));
    const r = computeSectors([short('A'), short('B'), short('C')], { dates, closes: flat(270, 7000) });
    const s = r.sectors[0];
    expect(s.returns.m1).toBeCloseTo((1.01 ** 21 - 1) * 100, 6);
    expect(s.returns).toMatchObject({ m3: null, m6: null, y1: null });
    expect(s.rrg).toEqual({ D: [], W: [] });
    expect(s.quadrant).toEqual({ D: null, W: null });
  });

  it('starts the tail at the first traded date when the history allows one', () => {
    const dates = weekdays(20250101, 270);
    const young = (code: string) => m(code, 1e12, Array.from({ length: 65 }, (_, i) => 1000 + i), dates.slice(-65));
    const s = computeSectors([young('A'), young('B'), young('C')], { dates, closes: flat(270, 7000) }).sectors[0];
    // 65 traded dates: the first Daily point is the 60th, so the tail has 6 points (not 10 from the flat pre-history)
    expect(s.rrg.D).toHaveLength(6);
    expect(s.rrg.D[0].date).toBe(dates[270 - 65 + 59]);
  });

  it('has nothing when no member ever counts', () => {
    const dates = weekdays(20250101, 30);
    const s = computeSectors([m('A', 1e12, [100], dates), m('B', 1e12, [100], dates), m('C', 1e12, [100], dates)], { dates, closes: flat(30, 7000) }).sectors[0];
    expect(s.returns).toEqual({ d1: null, w1: null, m1: null, m3: null, m6: null, y1: null });
    expect(s.rrg).toEqual({ D: [], W: [] });
  });
});
