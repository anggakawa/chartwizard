import { describe, expect, it } from 'vitest';
import {
  analyzeElliott, buildElliottProjection, createIncrementalScanner, DEFAULTS, elliottWaveOscillator, scanSeries,
  type Bar, type WaveCount,
} from '../../src/engine/index';
import { checkImpulseAxioms, checkZigzagAxioms } from '../../src/engine/elliott/rules';
import type { Pivot } from '../../src/engine/pivots/zigzag';
import { defaultParams, indicatorDef, lineTemplates } from '../../src/renderer/chart/indicators';
import { AREA_INDICATOR_IDS } from '../../src/renderer/chart/layers';
import { synth } from '../helpers/synth';

/** Builds a clean synthetic multi-leg price series from explicit `(targetPrice, bars)` segments with warm-up. */
function waveBars(startPrice: number, legs: readonly [number, number][]): Bar[] {
  const out: Bar[] = [];
  let price = startPrice;
  let day = 0;
  const pushBar = (o: number, c: number) => {
    const spread = Math.max(0.8, Math.abs(c - o) * 0.25 + 0.6);
    const h = Math.max(o, c) + spread * 0.5;
    const l = Math.max(1, Math.min(o, c) - spread * 0.5);
    out.push({ t: 20240101 + day++, o, h, l, c, v: 500_000 });
  };
  // 40-bar warm-up so ATR(14) and EWO(5,35) are fully initialized before Wave 0 starts.
  for (let i = 0; i < 40; i++) {
    const wiggle = (i % 2 === 0 ? 0.8 : -0.8);
    pushBar(price, price + wiggle);
    price += wiggle;
  }
  for (const [target, steps] of legs) {
    const from = price;
    for (let s = 1; s <= steps; s++) {
      const next = from + ((target - from) * s) / steps;
      pushBar(price, next);
      price = next;
    }
  }
  return out;
}

describe('elliottWaveOscillator (5/35 EWO)', () => {
  it('is strictly causal and returns NaN during slow warm-up', () => {
    const bars = waveBars(100, [[140, 20], [120, 10], [180, 25]]);
    const full = elliottWaveOscillator(bars, 5, 35);
    expect(full).toHaveLength(bars.length);
    for (let i = 0; i < 34; i++) expect(Number.isNaN(full[i])).toBe(true);
    expect(Number.isFinite(full[34])).toBe(true);

    // Causal check: prefix output must equal full output at every prefix index.
    const prefix = elliottWaveOscillator(bars.slice(0, 65), 5, 35);
    expect(prefix).toEqual(full.slice(0, 65));
  });
});

describe('Elliott hard cardinal axioms', () => {
  const bars = waveBars(100, [[150, 20], [130, 10], [210, 20], [180, 10], [230, 15]]);
  const atr = bars.map(() => 2);
  const cfg = DEFAULTS.elliott;

  const mk = (idx: number, price: number, type: 'H' | 'L'): Pivot => ({ idx, price, type, confirmedAt: idx + 2 });

  it('rejects Wave 2 retracing beyond Wave 1 origin (Rule 1)', () => {
    const pts = [mk(10, 100, 'L'), mk(20, 130, 'H'), mk(30, 99, 'L')];
    expect(checkImpulseAxioms(bars, atr, pts, cfg)).toBeNull();
  });

  it('rejects Wave 3 being the shortest of {W1, W3, W5} (Rule 2)', () => {
    // W1 = 40 (100->140), W2 = 20 (140->120), W3 = 25 (120->145), W4 = 4 (145->141), W5 = 50 (141->191) -> W3 shortest!
    const flatBars: Bar[] = Array.from({ length: 80 }, (_, i) => ({
      t: 20240101 + i, o: 145, h: 146, l: 144, c: 145, v: 100_000,
    }));
    const pts = [
      mk(10, 100, 'L'), mk(20, 140, 'H'), mk(30, 120, 'L'),
      mk(40, 145, 'H'), mk(50, 141, 'L'), mk(60, 191, 'H'),
    ];
    expect(checkImpulseAxioms(flatBars, atr, pts, cfg)).toBeNull();
  });

  it('rejects Wave 4 overlapping Wave 1 territory (Rule 3)', () => {
    const flatBars: Bar[] = Array.from({ length: 80 }, (_, i) => ({
      t: 20240101 + i, o: 135, h: 136, l: 134, c: 135, v: 100_000,
    }));
    // W1 high = 130, W4 low = 129 -> overlap!
    const pts = [mk(10, 100, 'L'), mk(20, 130, 'H'), mk(30, 115, 'L'), mk(40, 170, 'H'), mk(50, 129, 'L')];
    expect(checkImpulseAxioms(flatBars, atr, pts, cfg)).toBeNull();
  });

  it('rejects Zigzag Wave B retracing more than 85% of Wave A', () => {
    const flatBars: Bar[] = Array.from({ length: 60 }, (_, i) => ({
      t: 20240101 + i, o: 150, h: 151, l: 149, c: 150, v: 100_000,
    }));
    // A: 200 -> 100 (len 100), B: 100 -> 190 (90% retrace > 85%)
    const pts = [mk(10, 200, 'H'), mk(20, 100, 'L'), mk(30, 190, 'H')];
    expect(checkZigzagAxioms(flatBars, atr, pts, cfg)).toBeNull();
  });
});

describe('Context-aware Auto-Fibonacci price projections', () => {
  const mkCount = (stage: WaveCount['stage'], dir: 1 | -1, prices: number[], kind: 'impulse' | 'zigzag' = 'impulse'): WaveCount => ({
    kind,
    dir,
    degree: 3.5,
    degreeLabel: 'Intermediate',
    stage,
    points: prices.map((price, i) => ({ idx: i * 10, price, label: String(i), confirmed: true, confirmedAt: i * 10 + 1 })),
    score: 0.85,
    breakdown: { total: 0.85, fib: 0.9, ewo: 0.8, fractal: 0.8, geom: 0.85 },
    invalidation: prices[0],
    invalidated: false,
  });

  it('computes exact Wave 2 retracement (0.500 - 0.618) and Wave 1 origin invalidation (linear & log)', () => {
    // Bullish W1: 100 -> 200 (L1 = 100)
    const lin = buildElliottProjection(mkCount('forming_w2', 1, [100, 200, 160]), 'linear')!;
    expect(lin.mode).toBe('retracement');
    expect(lin.targetLow).toBeCloseTo(138.2, 5);
    expect(lin.targetHigh).toBeCloseTo(150, 5);
    expect(lin.invalidation).toBe(100);

    const log = buildElliottProjection(mkCount('forming_w2', 1, [100, 200, 160]), 'log')!;
    expect(log.targetHigh).toBeCloseTo(200 * (100 / 200) ** 0.5, 5);
    expect(log.targetLow).toBeCloseTo(200 * (100 / 200) ** 0.618, 5);
  });

  it('computes exact Wave 3 extension (1.618 - 2.618 of W1 from W2)', () => {
    // Bullish W1: 100 -> 200 (L1 = 100), W2: 140
    const proj = buildElliottProjection(mkCount('forming_w3', 1, [100, 200, 140]), 'linear')!;
    expect(proj.mode).toBe('extension');
    expect(proj.targetLow).toBeCloseTo(301.8, 5);
    expect(proj.targetHigh).toBeCloseTo(401.8, 5);
    expect(proj.primaryTarget).toBeCloseTo(301.8, 5);
    expect(proj.invalidation).toBe(100);
  });

  it('computes exact Wave 4 retracement (0.236 - 0.382 of W3) with Wave 1 overlap invalidation', () => {
    // Bullish W1: 100->200, W2: 140, W3: 340 (L3 = 200)
    const proj = buildElliottProjection(mkCount('forming_w4', 1, [100, 200, 140, 340]), 'linear')!;
    expect(proj.mode).toBe('retracement');
    expect(proj.targetLow).toBeCloseTo(340 - 200 * 0.382, 5);
    expect(proj.targetHigh).toBeCloseTo(340 - 200 * 0.236, 5);
    expect(proj.invalidation).toBe(200);
  });

  it('computes Wave 5 projection from W4 (1.000×W1 and 0.618×(0-3))', () => {
    // W0=100, W1=200 (L1=100), W2=140, W3=340 (net03=240), W4=260
    const proj = buildElliottProjection(mkCount('forming_w5', 1, [100, 200, 140, 340, 260]), 'linear')!;
    expect(proj.mode).toBe('extension');
    expect(proj.primaryTarget).toBeCloseTo(360, 5);
    expect(proj.targetLow).toBeCloseTo(360, 5);
    expect(proj.targetHigh).toBeCloseTo(260 + 240 * 0.618, 5);
    expect(proj.invalidation).toBe(200);
  });

  it('computes post-impulse ABC retracement (0.382 - 0.618 of 0 -> 5)', () => {
    // W0=100, W5=400 (total=300)
    const proj = buildElliottProjection(mkCount('complete_impulse', 1, [100, 180, 140, 320, 250, 400]), 'linear')!;
    expect(proj.mode).toBe('retracement');
    expect(proj.targetLow).toBeCloseTo(400 - 300 * 0.618, 5);
    expect(proj.targetHigh).toBeCloseTo(400 - 300 * 0.382, 5);
  });

  it('computes Zigzag Wave B retracement and Wave C extension (log scale stays realistic on deep drops)', () => {
    // Downward Wave A: 300 -> 200 (LA = 100), Wave B: 250
    const projB = buildElliottProjection(mkCount('forming_b', -1, [300, 200, 250], 'zigzag'), 'linear')!;
    expect(projB.targetLow).toBeCloseTo(250, 5);
    expect(projB.targetHigh).toBeCloseTo(261.8, 5);
    expect(projB.invalidation).toBe(300);

    const projC = buildElliottProjection(mkCount('forming_c', -1, [300, 200, 250], 'zigzag'), 'linear')!;
    expect(projC.primaryTarget).toBeCloseTo(150, 5);
    expect(projC.targetLow).toBeCloseTo(88.2, 5);
    expect(projC.targetHigh).toBeCloseTo(150, 5);
    expect(projC.invalidation).toBe(250);

    // Deep ~50% stock drop (DKHH-like: 154 -> 79 -> 123): log-scale WC 1.000 ≈ 63.1, WC 1.618 ≈ 41.7 (never crashes to Rp 1)
    const deepLog = buildElliottProjection(mkCount('forming_c', -1, [154, 79, 123], 'zigzag'), 'log')!;
    expect(deepLog.primaryTarget).toBeCloseTo(123 * (79 / 154), 3);
    expect(deepLog.targetLow).toBeCloseTo(123 * (79 / 154) ** 1.618, 3);
    expect(deepLog.targetLow).toBeGreaterThan(40);
  });
});

describe('analyzeElliott & Pattern Engine end-to-end', () => {
  // Textbook bullish 5-wave impulse after a prior down-swing into 100 (Wave 0):
  // 130 -> 100 (W0) -> 150 (W1) -> 122 (W2, 56%) -> 205 (W3, 1.66×W1) -> 175 (W4, 36% of W3, > 150) -> 225 (W5, 1.0×W1) -> pullback 202
  const BULL_IMPULSE = waveBars(130, [
    [100, 14],
    [150, 14],
    [122, 10],
    [205, 18],
    [175, 10],
    [225, 14],
    [202, 8],
  ]);

  // Textbook downward A-B-C Zigzag after a rally: 100 -> 200 -> 145 (A) -> 175 (B, 55%) -> 118 (C, 1.04×A) -> bounce 135
  const BEAR_ZIGZAG = waveBars(100, [
    [200, 20],
    [145, 14],
    [175, 10],
    [118, 14],
    [138, 8],
  ]);

  it('detects a textbook bullish Impulse with Auto-Fibonacci projection', () => {
    const analysis = analyzeElliott(BULL_IMPULSE);
    expect(analysis.primary).not.toBeNull();
    expect(analysis.primary!.kind).toBe('impulse');
    expect(analysis.primary!.dir).toBe(1);
    expect(analysis.primary!.score).toBeGreaterThan(0.55);
    expect(analysis.projection).not.toBeNull();
    expect(analysis.projection!.levels.length).toBeGreaterThanOrEqual(4);
  });

  it('emits causal Elliott PatternHits in scanSeries and matches incremental scanner bit-for-bit', () => {
    const hits = scanSeries(BULL_IMPULSE, { kinds: ['classic'] });
    const ewHits = hits.filter(h => h.name.startsWith('elliott_'));
    expect(ewHits.length).toBeGreaterThan(0);
    expect(ewHits.some(h => h.name === 'elliott_impulse_bull' || h.name === 'elliott_wave5_setup_bull')).toBe(true);

    // Exact bar-by-bar walk-forward parity with incremental scanner!
    const scanner = createIncrementalScanner(BULL_IMPULSE);
    for (let i = 0; i < BULL_IMPULSE.length; i++) {
      scanner.step(i);
      const inc = scanner.scanClassicAndDivergence(20);
      const ref = scanSeries(BULL_IMPULSE.slice(0, i + 1), { kinds: ['classic', 'divergence'], liveWithin: 20 });
      expect(inc).toEqual(ref);
    }
  });

  it('detects a textbook Zigzag A-B-C correction', () => {
    const hits = scanSeries(BEAR_ZIGZAG, { kinds: ['classic'] });
    expect(hits.some(h => h.name === 'elliott_zigzag_bull')).toBe(true);
  });

  it('keeps a completed zigzag valid while price resumes, and invalidates it once price closes past Wave C', () => {
    const zigzagOf = (bars: Bar[]) => {
      const { primary, alternate } = analyzeElliott(bars, { scales: [2] });
      return [primary, alternate].find(c => c?.stage === 'complete_zigzag' && c.dir === -1) ?? null;
    };
    // The bounce has just confirmed Wave C: the completed count is still the freshest one.
    const bounced = BEAR_ZIGZAG.slice(0, 103);
    const held = zigzagOf(bounced);
    expect(held).not.toBeNull();
    expect(held!.invalidated).toBe(false);

    // Out-ranked once it has failed, so it may be gone altogether; what it must not do is stand as valid.
    const last = bounced[bounced.length - 1];
    const broken = zigzagOf([...bounced, { ...last, t: last.t + 1, l: held!.invalidation - 1, c: held!.invalidation - 0.5 }]);
    expect(broken === null || broken.invalidated).toBe(true);
  });

  it('wires autoElliott and ewo chart indicators cleanly with LevelsPrimitive & layer order', () => {
    const ewDef = indicatorDef('autoElliott')!;
    const ewoDef = indicatorDef('ewo')!;
    expect(ewDef).toBeDefined();
    expect(ewoDef).toBeDefined();
    expect(AREA_INDICATOR_IDS.has('autoElliott')).toBe(true);

    // Empty bars return template lines for Style tab without throwing
    expect(lineTemplates(ewDef, defaultParams(ewDef)).length).toBeGreaterThan(0);

    // Live bars return wave overlay + Auto-Fibonacci target zone + projection arrow + summary info
    const out = ewDef.compute(BULL_IMPULSE, defaultParams(ewDef));
    expect(out.waves?.length).toBeGreaterThanOrEqual(1);
    expect(out.waves![0].projection).toBeDefined();
    expect(out.lines.some(l => l.kind === 'level' && l.fill !== undefined)).toBe(true);
    expect(out.info).toContain('Target');

    // Turning off Auto-Fib still renders wave paths without level lines
    const noFib = ewDef.compute(BULL_IMPULSE, { ...defaultParams(ewDef), showFib: 'Off' });
    expect(noFib.waves?.length).toBeGreaterThanOrEqual(1);
    expect(noFib.lines).toHaveLength(0);

    // EWO indicator produces finite histogram values after warm-up
    const ewoOut = ewoDef.compute(BULL_IMPULSE, defaultParams(ewoDef));
    expect(ewoOut.lines[0].kind).toBe('histogram');
    expect(Number.isFinite(ewoOut.lines[0].values.at(-1)!)).toBe(true);

    // Very short series handled gracefully without throwing
    const shortOut = ewDef.compute(synth([100, 105]).slice(0, 3), defaultParams(ewDef));
    expect(shortOut.note).toBeTruthy();
  });
});
