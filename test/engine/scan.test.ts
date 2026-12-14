import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { divergenceDetector } from '../../src/engine/divergence/divergence';
import * as engine from '../../src/engine/index';
import { scanWith } from '../../src/engine/scan';
import { overlapRatio } from '../../src/engine/util/merge';
import type { Bar, PatternHit } from '../../src/shared/types';
import { readFixture, toBars } from '../helpers/fixtures';
import { concatBars, flatBars, osc, randomWalk, synth } from '../helpers/synth';

const { scanSeries, aggregate, PATTERN_NAMES } = engine;
const REG_BULL = synth([100, 130, 100, 112, 99, 115]);              // n = 102
const HS = synth([60, 90, 80, 100, 80, 90, 65]);                    // n = 116
/** startIdx, endIdx, score, target, invalidation (when present) and every point/line idx and price are finite. */
const finite = (h: PatternHit) => [
  h.startIdx, h.endIdx, h.score, h.target ?? 0, h.invalidation ?? 0,
  ...h.points.flatMap(p => [p.idx, p.price]),
  ...(h.lines ?? []).flatMap(l => [l.from.idx, l.from.price, l.to.idx, l.to.price]),
].every(Number.isFinite);
const sane = (h: PatternHit) => finite(h) && h.score >= 0 && h.score <= 1;

it('index exposes the contract', () => {
  expect(engine.ENGINE_VERSION).toBe('1.0.0');
  expect(engine.DEFAULTS.liveBars).toBe(20);
  for (const f of ['buildContext', 'scanSeries', 'aggregate', 'rsi', 'isReversal', 'resolveConfig'] as const) expect(typeof engine[f]).toBe('function');
});
it('the double bottom is confirmed by its divergence and by nothing else', () => {
  const hits = scanSeries(REG_BULL);
  expect(hits.find(h => h.name === 'double_bottom')!.confluence).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  expect(hits.some(h => h.name === 'regular_bullish_rsi')).toBe(true);
});
it('head and shoulders is confirmed by the lower RSI at the head (spec §5.6)', () => {
  // RSI 100 at the left shoulder (idx 30), ≈ 88.1 at the head (idx 60)
  expect(scanSeries(HS).find(h => h.name === 'head_and_shoulders')!.confluence).toContainEqual({ name: 'regular_bearish_rsi', kind: 'divergence' });
});
it('liveWithin keeps hits ending in the last N bars', () => {
  const opts: engine.ScanOptions = { liveWithin: 5 };              // the options type is part of the public API
  const hits = scanSeries(REG_BULL, opts);
  expect(hits.every(h => h.endIdx >= 97)).toBe(true);
  expect(hits.some(h => h.name === 'double_bottom')).toBe(true);           // endIdx 99
  expect(hits.some(h => h.name === 'regular_bullish_rsi')).toBe(false);    // endIdx 91
});
it('kinds restricts the detectors that run', () => {
  const hits = scanSeries(REG_BULL, { kinds: ['divergence'] });
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.every(h => h.kind === 'divergence' && h.confluence === undefined)).toBe(true);
});
it('a throwing detector is reported via onError and skipped', () => {
  const boom = { name: 'boom', kind: 'classic' as const, detect: () => { throw new Error('boom'); } };
  const onError = vi.fn();
  const hits = scanWith([boom, divergenceDetector], REG_BULL, { onError });
  expect(onError).toHaveBeenCalledWith('boom', expect.any(Error));
  expect(hits.some(h => h.kind === 'divergence')).toBe(true);
  expect(() => scanWith([boom], REG_BULL)).toThrow('boom');
});
it('unsorted bars throw even with onError, so callers isolate each ticker', () => {
  expect(() => scanSeries([REG_BULL[1], REG_BULL[0]], { onError: () => {} })).toThrow(/ascending/);
});
it('output is deterministic and sorted by endIdx, startIdx, kind, name', () => {
  const a = scanSeries(REG_BULL);
  expect(scanSeries(REG_BULL)).toEqual(a);
  const str = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const sorted = [...a].sort((x, y) => x.endIdx - y.endIdx || x.startIdx - y.startIdx || str(x.kind, y.kind) || str(x.name, y.name));
  expect(a).toEqual(sorted);
});
it('short series never throw', () => {
  const base = synth([80, 110]);
  for (const n of [0, 1, 2, 14, 15, 30]) expect(scanSeries(base.slice(0, n)).every(finite)).toBe(true);
});
it('flat stretch after a decline keeps every hit finite', () => {
  // ATR decays to ≈ 0.02 over the 60 flat bars but stays positive, so every `a > 0` guard is passed with a tiny ATR
  const hits = scanSeries(concatBars(synth([80, 50]), flatBars(50, 60), synth([50, 51, 50, 51, 50])));
  expect(hits.every(sane)).toBe(true);
});
it('suspect bars keep every hit finite', () => {
  // Bar 20 has an inverted range and a 0.1 body: a doji if the candle detector's `h ≤ l` guard did not skip it.
  const bars = synth([80, 110, 90]).map((b, i) => (i === 20 ? { ...b, o: b.c - 0.1, h: b.l, l: b.h } : i === 35 ? { ...b, c: b.c * 1.6 } : b));
  const hits = scanSeries(bars);
  expect(hits.every(sane)).toBe(true);
  expect(hits.some(h => h.kind === 'candle' && h.points.some(p => p.idx === 20))).toBe(false);
});
it('random walks stay quiet, trendlines keep their side, and no duplicates survive merging', () => {
  for (const seed of [1, 2, 3]) {
    const bars = randomWalk(seed, 1000), hits = scanSeries(bars);
    const count = (k: string) => hits.filter(h => h.kind === k).length;
    expect(count('classic')).toBeLessThanOrEqual(70);
    expect(count('divergence')).toBeLessThanOrEqual(25);
    for (const h of hits.filter(x => x.name.startsWith('trendline_'))) {      // no close on the wrong side from the first to the last touch
      const { from, to } = h.lines![0], y = (x: number) => from.price + (to.price - from.price) * (x - from.idx) / (to.idx - from.idx);
      for (let x = h.points[0].idx; x <= h.points.at(-1)!.idx; x++)
        expect(h.name === 'trendline_up' ? bars[x].c >= y(x) - 1e-9 : bars[x].c <= y(x) + 1e-9, `${h.name} ${x}`).toBe(true);
    }
    for (const a of hits) for (const b of hits)      // classic and divergence hits are merged; levels differ by price, not span
      if (a !== b && (a.kind === 'classic' || a.kind === 'divergence') && a.name === b.name) expect(overlapRatio(a, b)).toBeLessThan(0.6);
  }
});
it('PATTERN_NAMES covers every emitted name', () => {
  expect(PATTERN_NAMES.candle).toHaveLength(21);
  expect(PATTERN_NAMES.classic).toHaveLength(17);
  const all = Object.values(PATTERN_NAMES).flat();
  expect(new Set(all).size).toBe(all.length);
  const series = [REG_BULL, HS, synth([70, 120, 104, ...osc(104, 20), 120, 116, ...osc(116, 4), 125]), randomWalk(1, 1000), randomWalk(2, 1000)];
  for (const bars of series) for (const h of scanSeries(bars)) expect(PATTERN_NAMES[h.kind], h.name).toContain(h.name);
});
it('PATTERN_NAMES is deep-frozen: a stray write throws', () => {
  expect(() => { PATTERN_NAMES.candle = []; }).toThrow(TypeError);
  expect(() => { (PATTERN_NAMES.classic as string[]).push('triangle'); }).toThrow(TypeError);
  expect(() => { (PATTERN_NAMES.level as string[])[0] = 'floor'; }).toThrow(TypeError);
  expect(PATTERN_NAMES.candle).toHaveLength(21);
  expect(PATTERN_NAMES.classic).toHaveLength(17);
  expect(PATTERN_NAMES.level[0]).toBe('support');
});
it('THIRD_PARTY_NOTICES.md names every ported source', () => {
  const text = readFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
  for (const s of ['TA-Lib', 'cm45t3r/candlestick', 'neurotrader888/TechnicalAnalysisAutomation', 'GregoryMorse/trendln']) expect(text).toContain(s);
});

/**
 * CPU ms of scanSeries(daily, { liveWithin: 20 }) plus scanSeries(weekly, { liveWithin: 20 }), with
 * weekly = aggregate(daily, 'W') built once outside the timing. After one warm-up, each of 5 samples times 10
 * back-to-back D + W runs with process.cpuUsage() (user + system) and divides by 10, because Windows' timer
 * moves in ≈ 15.6 ms ticks; the result is the smallest sample. Every run gets fresh arrays, as real callers pass
 * them (the candle window sums are cached per bars array).
 */
function best(daily: Bar[]): number {
  const weekly = aggregate(daily, 'W'), runs = 10;
  const fresh = () => [[...daily], [...weekly]];
  const scanBoth = ([d, w]: Bar[][]) => { scanSeries(d, { liveWithin: 20 }); scanSeries(w, { liveWithin: 20 }); };
  scanBoth(fresh());
  let min = Infinity;
  for (let s = 0; s < 5; s++) {
    const inputs = Array.from({ length: runs }, fresh), t0 = process.cpuUsage();
    inputs.forEach(scanBoth);
    const { user, system } = process.cpuUsage(t0);
    min = Math.min(min, (user + system) / 1000 / runs);
  }
  return min;
}
// Last in the file: the tests above have already warmed the JIT up. Its 102 D + W scans per series take 2–6 s of
// wall time when the whole suite runs in parallel, so the timeout is raised; the CPU bounds are not.
it('per-ticker D + W scan fits the full-exchange rescan budget (spec §1 criterion 4)', { timeout: 30_000 }, () => {
  // 950 tickers × (D + W) must finish in 120 s. 60 ms CPU per average ticker → 57 s, leaving half for SQLite I/O.
  // A real IDX series has about twice the candle hits of the walk, so SYN1 (1,500 bars) gets a 100 ms ceiling.
  expect(best(randomWalk(7, 2850))).toBeLessThan(60);
  expect(best(toBars(readFixture<{ bars: number[][] }>('talib/SYN1.json').bars))).toBeLessThan(100);
});

describe('the activity gate', () => {
  const hitOf = (kind: PatternHit['kind'], name: string, bias: PatternHit['bias'], startIdx: number, endIdx: number): PatternHit =>
    ({ kind, name, bias, status: 'forming', startIdx, endIdx, points: [{ idx: endIdx, price: 100, role: 'x' }], score: 0.5 });
  const stub = (kind: PatternHit['kind'], hit: PatternHit) => ({ name: hit.name, kind, detect: () => [hit] });
  /** Zero volume on 30% of the bars in [from, to]: the first 3 of every 10. */
  const deaden = (bars: Bar[], from: number, to: number) => bars.map((b, i) => (i >= from && i <= to && (i - from) % 10 < 3 ? { ...b, v: 0 } : b));

  it('drops a real classic hit on a stretch with 30% inactive bars', () => {
    const db = scanSeries(REG_BULL).find(h => h.name === 'double_bottom')!;
    expect(db).toBeDefined();
    const dead = scanSeries(deaden(REG_BULL, db.startIdx, db.endIdx));
    expect(dead.some(h => h.name === 'double_bottom')).toBe(false);
  });
  it('a dropped classic hit gains no confluence and is not returned', () => {
    const classic = hitOf('classic', 'double_bottom', 'bullish', 80, 99);
    const div = hitOf('divergence', 'regular_bullish_rsi', 'bullish', 85, 99);
    const hits = scanWith([stub('classic', classic), stub('divergence', div)], deaden(REG_BULL, 80, 99));
    expect(hits.map(h => h.name)).toEqual(['regular_bullish_rsi']);
    expect(hits[0].confluence).toBeUndefined();
    // the same pair over active bars: the classic hit stays and is confirmed by the divergence
    const live = scanWith([stub('classic', classic), stub('divergence', div)], REG_BULL);
    expect(live.find(h => h.kind === 'classic')!.confluence).toEqual([{ name: 'regular_bullish_rsi', kind: 'divergence' }]);
  });
  it('keeps a candle hit on the same dead stretch', () => {
    const candle = hitOf('candle', 'hammer', 'bullish', 99, 99);
    const hits = scanWith([stub('classic', hitOf('classic', 'double_bottom', 'bullish', 80, 99)), stub('candle', candle)], deaden(REG_BULL, 80, 99));
    expect(hits.map(h => h.name)).toEqual(['hammer']);
  });
  it('honours activity overrides', () => {
    const classic = stub('classic', hitOf('classic', 'double_bottom', 'bullish', 80, 99));
    const bars = deaden(REG_BULL, 80, 99);
    expect(scanWith([classic], bars)).toHaveLength(0);
    expect(scanWith([classic], bars, { cfg: { activity: { maxInactiveShare: 0.5, minDistinctCloses: 8 } } })).toHaveLength(1);
  });
});
