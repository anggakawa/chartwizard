import { expect, it } from 'vitest';
import { aggregate, DEFAULTS, scanSeries, type Bar, type PatternHit } from '../../src/engine/index';
import { readFixture, toBars } from '../helpers/fixtures';

// Synthetic history (the TA-Lib fixture, 2018 on), daily and weekly: whatever the detectors find there must keep the
// PatternHit contract and the rules the synthetic fixtures pin one at a time.
const daily = toBars(readFixture<{ bars: number[][] }>('talib/SYN1.json').bars);
const SERIES: [string, Bar[]][] = [['SYN1 D', daily], ['SYN1 W', aggregate(daily, 'W')]];

/** The rules `h` breaks, over a series of `n` bars. */
function violations(h: PatternHit, n: number): string[] {
  const lines = h.lines ?? [];
  const idxs = [h.startIdx, h.endIdx, ...h.points.map(p => p.idx), ...lines.flatMap(l => [l.from.idx, l.to.idx])];
  const prices = [...h.points.map(p => p.price), ...lines.flatMap(l => [l.from.price, l.to.price])];
  const levels = [h.target, h.invalidation].filter(x => x !== undefined);
  const out: string[] = [];
  if (![...idxs, ...prices, ...levels, h.score].every(Number.isFinite)) out.push('a numeric field is not finite');
  if (!idxs.every(i => Number.isInteger(i) && i >= 0 && i < n)) out.push('an idx is outside the bars');
  if (!(h.score >= 0 && h.score <= 1)) out.push(`score ${h.score}`);
  if (h.target !== undefined && !(h.target > 0)) out.push(`target ${h.target}`);
  if (h.name === 'cup_and_handle') {
    const rim = (role: string) => h.points.find(p => p.role === role)!.idx;
    if (!(rim('right_rim') - rim('left_rim') >= DEFAULTS.cup.minBars)) out.push(`rims ${rim('left_rim')}–${rim('right_rim')}`);
  }
  return out;
}

it.each(SERIES)('%s: every hit keeps the PatternHit contract', (_, bars) => {
  const hits = scanSeries(bars);
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.flatMap(h => violations(h, bars.length).map(v => `${h.name} ${h.startIdx}–${h.endIdx}: ${v}`))).toEqual([]);
});
