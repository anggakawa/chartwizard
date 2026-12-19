// Exact incremental walk-forward pattern scanner: advances one bar at a time via `step(i)` and caches
// immutable historical formations per detector, producing bit-for-bit identical hits to `scanSeries(bars.slice(0, i + 1))`.
import type { Bar, PatternHit, PatternStatus } from '../shared/types';
import { candleDetector } from './candles/detector';
import { checkCupBowl, finalizeCup, type CupBowl } from './classic/cup';
import { buildDouble, checkDoubleShape, finalizeDouble, type DoubleShape } from './classic/double';
import { prepareFlagData, scanFlagPole } from './classic/flags';
import { buildHeadShoulders, checkHeadShouldersShape, finalizeHeadShoulders, type HsShape } from './classic/headShoulders';
import { buildLines, checkLinesShape, finalizeLines, type LinesShape } from './classic/lines';
import { resolveConfig, type EngineConfig } from './config';
import { applyConfluence } from './confluence';
import type { SeriesContext } from './context';
import {
  buildDivergence, checkDivergenceShape, extremeIdx, finalizeDivergence, type DivergenceShape, type Oscillator,
} from './divergence/divergence';
import {
  buildElliott, checkElliottShape, ELLIOTT_VARIANTS, evalElliottBar, finalizeElliott, type ElliottHitVariant, type ElliottShape,
} from './elliott/detector';
import { elliottWaveOscillator } from './elliott/ewo';
import { sma } from './indicators/ma';
import { rsi as calcRsi } from './indicators/rsi';
import { atr as calcAtr } from './indicators/volatility';
import { srDetector } from './levels/supportResistance';
import { createIncrementalZigzag, type IncrementalZigzag, type Pivot } from './pivots/zigzag';
import { assertAscending } from './util/bars';
import { beyond, lineAt } from './util/geometry';
import { resolveStatus } from './util/lifecycle';
import { mergeDuplicates } from './util/merge';
import { activityOk, WICK_RADIUS } from './util/quality';

const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const sortHits = (hits: PatternHit[]): PatternHit[] =>
  hits.sort((a, b) => a.endIdx - b.endIdx || a.startIdx - b.startIdx || byString(a.kind, b.kind) || byString(a.name, b.name));

type OrderedHit = { key: number; hit: PatternHit };

/** Merges ascending-keyed immutable and active lists in exact original key order into `out`. */
function pushMergedByKey(out: PatternHit[], imm: readonly OrderedHit[], act: readonly OrderedHit[]): void {
  let a = 0, b = 0;
  while (a < imm.length && b < act.length) {
    if (imm[a].key < act[b].key) out.push(imm[a++].hit);
    else out.push(act[b++].hit);
  }
  while (a < imm.length) out.push(imm[a++].hit);
  while (b < act.length) out.push(act[b++].hit);
}

/** Inserts `{ key, hit }` into an ascending-keyed array (usually at or near the tail). */
function insertByKey(arr: OrderedHit[], item: OrderedHit): void {
  let idx = arr.length;
  while (idx > 0 && arr[idx - 1].key > item.key) idx--;
  arr.splice(idx, 0, item);
}

export type IncrementalScanner = {
  /** Advances the scanner by one bar (`i` must be called sequentially: 0, 1, 2, ...). */
  step(i: number): void;
  /** Exact equivalent of `scanSeries(bars.slice(0, i + 1), { cfg, kinds: ['classic', 'divergence'], liveWithin })`. */
  scanClassicAndDivergence(liveWithin: number): PatternHit[];
  /**
   * Exact confluence-scored classic & divergence hits equivalent to `scanSeries(bars.slice(0, i + 1), { cfg, liveWithin })`
   * for all classic and divergence hits (including candle & S/R confluence).
   */
  scanEveryForClassicDiv(liveWithin: number): PatternHit[];
  /** Full-series candle detector hits, computed lazily once and cached. */
  allCandles(): PatternHit[];
};

export function createIncrementalScanner(bars: readonly Bar[], cfg?: Partial<EngineConfig>): IncrementalScanner {
  assertAscending(bars as Bar[]);
  const c = resolveConfig(cfg);
  const fullBars = bars as Bar[];
  const close = fullBars.map(b => b.c);
  const atr = calcAtr(fullBars, c.atrPeriod);
  const rsi = calcRsi(close, c.rsiPeriod);
  const smaFast = sma(close, c.smaFast);
  const smaSlow = sma(close, c.smaSlow);
  const volAvg = sma(fullBars.map(b => b.v), c.volAvgPeriod);
  const ewo = elliottWaveOscillator(fullBars, c.elliott.ewoFast, c.elliott.ewoSlow);

  const zigzags: IncrementalZigzag[] = c.pivotScales.map(k => createIncrementalZigzag(fullBars, atr, k));
  const prefixBars: Bar[] = [];
  const ctx: SeriesContext = {
    cfg: c, atr, rsi, smaFast, smaSlow, volAvg,
    pivots: zigzags.map(z => ({ k: z.k, pivots: z.pivots })),
  };
  const numScales = zigzags.length;

  // --- Lazily computed full-series candles ---
  let cachedCandles: { hits: PatternHit[]; barIdx: Int32Array } | null = null;
  const ensureCandles = (): { hits: PatternHit[]; barIdx: Int32Array } => {
    if (!cachedCandles) {
      const fullCtx: SeriesContext = {
        cfg: c, atr, rsi, smaFast, smaSlow, volAvg, pivots: [],
      };
      const hits = candleDetector.detect([...fullBars], fullCtx);
      const barIdx = new Int32Array(hits.length);
      for (let k = 0; k < hits.length; k++) {
        const pts = hits[k].points;
        barIdx[k] = pts[pts.length - 1].idx;
      }
      cachedCandles = { hits, barIdx };
    }
    return cachedCandles;
  };

  const candlesUpTo = (day: number): PatternHit[] => {
    const { hits, barIdx } = ensureCandles();
    // Upper bound binary search for barIdx[k] <= day
    let lo = 0, hi = hits.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (barIdx[mid] <= day) lo = mid + 1;
      else hi = mid;
    }
    const out: PatternHit[] = new Array(lo);
    for (let k = 0; k < lo; k++) {
      const h = hits[k];
      if (barIdx[k] === day && h.status === 'breakout') {
        out[k] = { ...h, status: 'confirmed', endIdx: day };
      } else {
        out[k] = h;
      }
    }
    return out;
  };

  // --- Tracker 1: Double Top / Double Bottom ---
  type DoubleActive = { key: number; p1: Pivot; m: Pivot; p2: Pivot; shape: DoubleShape; hit: PatternHit };
  const dblNext = new Int32Array(numScales);
  const dblPending: { key: number; p1: Pivot; m: Pivot; p2: Pivot }[][] = Array.from({ length: numScales }, () => []);
  const dblActive: DoubleActive[][] = Array.from({ length: numScales }, () => []);
  const dblImm: OrderedHit[][] = Array.from({ length: numScales }, () => []);
  const dblCand: (PatternHit | null)[] = new Array(numScales).fill(null);
  let dblMaxImmEnd = -1;
  let dblMergedDay = -1;
  let dblMergedCache: PatternHit[] = [];

  const stepDouble = (day: number): void => {
    const bar = prefixBars[day];
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      const pend = dblPending[s];
      const act = dblActive[s];
      const imm = dblImm[s];

      // 1. Advance existing active confirmed patterns by 1 bar (`day`).
      for (let idx = act.length - 1; idx >= 0; idx--) {
        const a = act[idx];
        const fails = a.shape.top ? bar.c > a.shape.invalidation : bar.c < a.shape.invalidation;
        const breaks = !fails && (a.shape.top ? bar.c < a.shape.neck : bar.c > a.shape.neck);
        if (fails || breaks) {
          const hit = finalizeDouble(prefixBars, ctx, a.p1, a.m, a.p2, a.shape, fails ? 'failed' : 'breakout', day);
          insertByKey(imm, { key: a.key, hit });
          if (hit.endIdx > dblMaxImmEnd) dblMaxImmEnd = hit.endIdx;
          act.splice(idx, 1);
        }
      }

      // 2. Register newly confirmed triples (p2 just confirmed).
      while (dblNext[s] + 2 < conf.length) {
        const pIdx = dblNext[s]++;
        pend.push({ key: pIdx, p1: conf[pIdx], m: conf[pIdx + 1], p2: conf[pIdx + 2] });
      }

      // 3. Graduate pending triples whose WICK_RADIUS window is now complete (`day >= p2.idx + WICK_RADIUS`).
      for (let idx = pend.length - 1; idx >= 0; idx--) {
        const item = pend[idx];
        if (day < item.p2.idx + WICK_RADIUS) continue;
        pend.splice(idx, 1);
        const shape = checkDoubleShape(prefixBars, ctx, item.p1, item.m, item.p2);
        if (!shape) continue;
        const { status, endIdx } = resolveStatus(prefixBars, {
          forming: false, from: item.p2.idx + 1, baseEnd: item.p2.idx,
          fails: j => (shape.top ? prefixBars[j].c > shape.invalidation : prefixBars[j].c < shape.invalidation),
          breaks: j => (shape.top ? prefixBars[j].c < shape.neck : prefixBars[j].c > shape.neck),
        });
        const hit = finalizeDouble(prefixBars, ctx, item.p1, item.m, item.p2, shape, status, endIdx);
        if (status === 'confirmed') {
          insertByKey(act as unknown as OrderedHit[], { ...item, shape, hit } as unknown as OrderedHit);
        } else {
          insertByKey(imm, { key: item.key, hit });
          if (hit.endIdx > dblMaxImmEnd) dblMaxImmEnd = hit.endIdx;
        }
      }

      // 4. Trailing candidate triple.
      const piv = zigzags[s].pivots;
      dblCand[s] = piv.length >= 3 ? buildDouble(prefixBars, ctx, piv[piv.length - 3], piv[piv.length - 2], piv[piv.length - 1]) : null;
    }
  };

  const doubleHasLive = (liveFrom: number): boolean => {
    if (dblMaxImmEnd >= liveFrom) return true;
    for (let s = 0; s < numScales; s++) {
      const cHit = dblCand[s];
      if (cHit && cHit.endIdx >= liveFrom) return true;
      for (const a of dblActive[s]) if (a.hit.endIdx >= liveFrom) return true;
      for (const p of dblPending[s]) if (p.p2.idx >= liveFrom || prefixBars.length - 1 >= liveFrom) return true;
    }
    return false;
  };

  const doubleMerged = (day: number): PatternHit[] => {
    if (dblMergedDay === day) return dblMergedCache;
    const raw: PatternHit[] = [];
    for (let s = 0; s < numScales; s++) {
      const actOrdered: OrderedHit[] = dblActive[s].map(a => ({ key: a.key, hit: a.hit }));
      for (const p of dblPending[s]) {
        const hit = buildDouble(prefixBars, ctx, p.p1, p.m, p.p2);
        if (hit) insertByKey(actOrdered, { key: p.key, hit });
      }
      pushMergedByKey(raw, dblImm[s], actOrdered);
      if (dblCand[s]) raw.push(dblCand[s]!);
    }
    dblMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    dblMergedDay = day;
    return dblMergedCache;
  };

  // --- Tracker 2: Head & Shoulders ---
  type HsActive = { key: number; s1: Pivot; t1: Pivot; h: Pivot; t2: Pivot; s2: Pivot; shape: HsShape; hit: PatternHit };
  const hsNext = new Int32Array(numScales);
  const hsPending: { key: number; s1: Pivot; t1: Pivot; h: Pivot; t2: Pivot; s2: Pivot }[][] = Array.from({ length: numScales }, () => []);
  const hsActive: HsActive[][] = Array.from({ length: numScales }, () => []);
  const hsImm: OrderedHit[][] = Array.from({ length: numScales }, () => []);
  const hsCand: (PatternHit | null)[] = new Array(numScales).fill(null);
  let hsMaxImmEnd = -1;
  let hsMergedDay = -1;
  let hsMergedCache: PatternHit[] = [];

  const stepHs = (day: number): void => {
    const bar = prefixBars[day];
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      const pend = hsPending[s];
      const act = hsActive[s];
      const imm = hsImm[s];

      for (let idx = act.length - 1; idx >= 0; idx--) {
        const a = act[idx];
        const fails = a.shape.top ? bar.c > a.h.price : bar.c < a.h.price;
        const breaks = !fails && beyond(bar.c, lineAt(a.shape.neck, day), a.shape.top ? -1 : 1);
        if (fails || breaks) {
          const hit = finalizeHeadShoulders(prefixBars, ctx, a.s1, a.t1, a.h, a.t2, a.s2, a.shape, fails ? 'failed' : 'breakout', day);
          insertByKey(imm, { key: a.key, hit });
          if (hit.endIdx > hsMaxImmEnd) hsMaxImmEnd = hit.endIdx;
          act.splice(idx, 1);
        }
      }

      while (hsNext[s] + 4 < conf.length) {
        const pIdx = hsNext[s]++;
        pend.push({ key: pIdx, s1: conf[pIdx], t1: conf[pIdx + 1], h: conf[pIdx + 2], t2: conf[pIdx + 3], s2: conf[pIdx + 4] });
      }

      for (let idx = pend.length - 1; idx >= 0; idx--) {
        const item = pend[idx];
        if (day < item.s2.idx + WICK_RADIUS) continue;
        pend.splice(idx, 1);
        const shape = checkHeadShouldersShape(prefixBars, ctx, item.s1, item.t1, item.h, item.t2, item.s2);
        if (!shape) continue;
        const { status, endIdx } = resolveStatus(prefixBars, {
          forming: false, from: item.s2.idx + 1, baseEnd: item.s2.idx,
          fails: j => (shape.top ? prefixBars[j].c > item.h.price : prefixBars[j].c < item.h.price),
          breaks: j => beyond(prefixBars[j].c, lineAt(shape.neck, j), shape.top ? -1 : 1),
        });
        const hit = finalizeHeadShoulders(prefixBars, ctx, item.s1, item.t1, item.h, item.t2, item.s2, shape, status, endIdx);
        if (status === 'confirmed') {
          insertByKey(act as unknown as OrderedHit[], { ...item, shape, hit } as unknown as OrderedHit);
        } else {
          insertByKey(imm, { key: item.key, hit });
          if (hit.endIdx > hsMaxImmEnd) hsMaxImmEnd = hit.endIdx;
        }
      }

      const piv = zigzags[s].pivots;
      hsCand[s] = piv.length >= 5
        ? buildHeadShoulders(prefixBars, ctx, piv[piv.length - 5], piv[piv.length - 4], piv[piv.length - 3], piv[piv.length - 2], piv[piv.length - 1])
        : null;
    }
  };

  const hsHasLive = (liveFrom: number): boolean => {
    if (hsMaxImmEnd >= liveFrom) return true;
    for (let s = 0; s < numScales; s++) {
      const cHit = hsCand[s];
      if (cHit && cHit.endIdx >= liveFrom) return true;
      for (const a of hsActive[s]) if (a.hit.endIdx >= liveFrom) return true;
      if (hsPending[s].length > 0) return true;
    }
    return false;
  };

  const hsMerged = (day: number): PatternHit[] => {
    if (hsMergedDay === day) return hsMergedCache;
    const raw: PatternHit[] = [];
    for (let s = 0; s < numScales; s++) {
      const actOrdered: OrderedHit[] = hsActive[s].map(a => ({ key: a.key, hit: a.hit }));
      for (const p of hsPending[s]) {
        const hit = buildHeadShoulders(prefixBars, ctx, p.s1, p.t1, p.h, p.t2, p.s2);
        if (hit) insertByKey(actOrdered, { key: p.key, hit });
      }
      pushMergedByKey(raw, hsImm[s], actOrdered);
      if (hsCand[s]) raw.push(hsCand[s]!);
    }
    hsMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    hsMergedDay = day;
    return hsMergedCache;
  };

  // --- Tracker 3: Lines (Triangles, Wedges, Rectangles, Channels) ---
  type LinesActive = { key: number; win: Pivot[]; shape: LinesShape; hit: PatternHit };
  const windowSizes = c.lines.windowSizes;
  const numWin = windowSizes.length;
  const linesNextE = new Int32Array(numScales).fill(4);
  const linesActive: LinesActive[][] = Array.from({ length: numScales }, () => []);
  const linesImm: OrderedHit[][] = Array.from({ length: numScales }, () => []);
  const linesCand: PatternHit[][] = Array.from({ length: numScales }, () => []);
  let linesMaxImmEnd = -1;
  let linesMergedDay = -1;
  let linesMergedCache: PatternHit[] = [];

  const stepLines = (day: number): void => {
    const bar = prefixBars[day];
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      const act = linesActive[s];
      const imm = linesImm[s];

      for (let idx = act.length - 1; idx >= 0; idx--) {
        const a = act[idx];
        const b = a.shape.baseBias;
        const fails = (b === 'bullish' && bar.c < a.shape.lowInv) || (b === 'bearish' && bar.c > a.shape.highInv);
        const breaks = !fails && (
          (b !== 'bearish' && beyond(bar.c, lineAt(a.shape.U, day), 1))
          || (b !== 'bullish' && beyond(bar.c, lineAt(a.shape.L, day), -1))
        );
        if (fails || breaks) {
          const hit = finalizeLines(prefixBars, ctx, a.win, a.shape, fails ? 'failed' : 'breakout', day);
          insertByKey(imm, { key: a.key, hit });
          if (hit.endIdx > linesMaxImmEnd) linesMaxImmEnd = hit.endIdx;
          act.splice(idx, 1);
        }
      }

      while (linesNextE[s] < conf.length) {
        const e = linesNextE[s]++;
        for (let wi = 0; wi < numWin; wi++) {
          const w = windowSizes[wi];
          if (e - w + 1 < 0) continue;
          const win = conf.slice(e - w + 1, e + 1);
          const shape = checkLinesShape(prefixBars, ctx, win);
          if (!shape) continue;
          const last = win[win.length - 1], b = shape.baseBias;
          const { status, endIdx } = resolveStatus(prefixBars, {
            forming: false, from: last.idx + 1, baseEnd: last.idx,
            fails: j => (b === 'bullish' && prefixBars[j].c < shape.lowInv) || (b === 'bearish' && prefixBars[j].c > shape.highInv),
            breaks: j => (b !== 'bearish' && beyond(prefixBars[j].c, lineAt(shape.U, j), 1))
              || (b !== 'bullish' && beyond(prefixBars[j].c, lineAt(shape.L, j), -1)),
          });
          const key = e * numWin + wi;
          const hit = finalizeLines(prefixBars, ctx, win, shape, status, endIdx);
          if (status === 'confirmed') {
            act.push({ key, win, shape, hit });
          } else {
            insertByKey(imm, { key, hit });
            if (hit.endIdx > linesMaxImmEnd) linesMaxImmEnd = hit.endIdx;
          }
        }
      }

      const piv = zigzags[s].pivots;
      const candOut = linesCand[s];
      candOut.length = 0;
      const lastE = piv.length - 1;
      if (lastE >= 4) {
        for (let wi = 0; wi < numWin; wi++) {
          const w = windowSizes[wi];
          if (lastE - w + 1 < 0) continue;
          const hit = buildLines(prefixBars, ctx, piv.slice(lastE - w + 1, lastE + 1));
          if (hit) candOut.push(hit);
        }
      }
    }
  };

  const linesHasLive = (liveFrom: number): boolean => {
    if (linesMaxImmEnd >= liveFrom) return true;
    for (let s = 0; s < numScales; s++) {
      for (const h of linesCand[s]) if (h.endIdx >= liveFrom) return true;
      for (const a of linesActive[s]) if (a.hit.endIdx >= liveFrom) return true;
    }
    return false;
  };

  const linesMerged = (day: number): PatternHit[] => {
    if (linesMergedDay === day) return linesMergedCache;
    const raw: PatternHit[] = [];
    for (let s = 0; s < numScales; s++) {
      const actOrdered: OrderedHit[] = linesActive[s].map(a => ({ key: a.key, hit: a.hit }));
      pushMergedByKey(raw, linesImm[s], actOrdered);
      for (const h of linesCand[s]) raw.push(h);
    }
    linesMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    linesMergedDay = day;
    return linesMergedCache;
  };

  // --- Tracker 4: Divergence (RSI) ---
  const osc: Oscillator = {
    id: 'rsi', values: rsi,
    minDiff: c.divergence.minDiff, bullZoneMax: c.divergence.bullZoneMax,
    bearZoneMin: c.divergence.bearZoneMin, midline: c.divergence.midline,
  };
  type DivActive = { key: number; p1: Pivot; p2: Pivot; shape: DivergenceShape; hit: PatternHit };
  const divMinBars = c.divergence.minBars, divMaxBars = c.divergence.maxBars, divExtW = c.divergence.extremeWindow;
  const divNext = new Int32Array(numScales).fill(2);
  const divPending: { key: number; p1: Pivot; p2: Pivot }[][] = Array.from({ length: numScales }, () => []);
  const divActive: DivActive[][] = Array.from({ length: numScales }, () => []);
  const divImm: OrderedHit[][] = Array.from({ length: numScales }, () => []);
  const divCand: (PatternHit | null)[] = new Array(numScales).fill(null);
  let divMaxImmEnd = -1;
  let divMergedDay = -1;
  let divMergedCache: PatternHit[] = [];

  const stepDiv = (day: number): void => {
    const bar = prefixBars[day], mid = osc.midline;
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      const pend = divPending[s];
      const act = divActive[s];
      const imm = divImm[s];

      for (let idx = act.length - 1; idx >= 0; idx--) {
        const a = act[idx];
        const fails = a.shape.top ? bar.c > a.p2.price : bar.c < a.p2.price;
        const breaks = !fails && (a.shape.top
          ? bar.c < a.shape.opp || (rsi[day - 1] >= mid && mid > rsi[day])
          : bar.c > a.shape.opp || (rsi[day - 1] <= mid && mid < rsi[day]));
        if (fails || breaks) {
          const hit = finalizeDivergence(osc, a.p1, a.p2, a.shape, fails ? 'failed' : 'breakout', day);
          insertByKey(imm, { key: a.key, hit });
          if (hit.endIdx > divMaxImmEnd) divMaxImmEnd = hit.endIdx;
          act.splice(idx, 1);
        }
      }

      while (divNext[s] < conf.length) {
        const k = divNext[s]++;
        const p1 = conf[k - 2], p2 = conf[k], gap = p2.idx - p1.idx;
        if (gap < divMinBars || gap > divMaxBars) continue;
        pend.push({ key: k, p1, p2 });
      }

      for (let idx = pend.length - 1; idx >= 0; idx--) {
        const item = pend[idx];
        if (day < item.p2.idx + divExtW) continue;
        pend.splice(idx, 1);
        const max = item.p1.type === 'H';
        const i1 = extremeIdx(rsi, item.p1.idx, divExtW, max, day);
        const i2 = extremeIdx(rsi, item.p2.idx, divExtW, max, day);
        if (i1 < 0 || i2 < 0 || i1 >= i2) continue;
        const shape = checkDivergenceShape(prefixBars, ctx, osc, item.p1, item.p2, i1, i2);
        if (!shape) continue;
        const { status, endIdx } = resolveStatus(prefixBars, {
          forming: false, from: item.p2.idx + 1, baseEnd: item.p2.idx,
          fails: j => (shape.top ? prefixBars[j].c > item.p2.price : prefixBars[j].c < item.p2.price),
          breaks: j => (shape.top
            ? prefixBars[j].c < shape.opp || (rsi[j - 1] >= mid && mid > rsi[j])
            : prefixBars[j].c > shape.opp || (rsi[j - 1] <= mid && mid < rsi[j])),
        });
        const hit = finalizeDivergence(osc, item.p1, item.p2, shape, status, endIdx);
        if (status === 'confirmed') {
          insertByKey(act as unknown as OrderedHit[], { ...item, shape, hit } as unknown as OrderedHit);
        } else {
          insertByKey(imm, { key: item.key, hit });
          if (hit.endIdx > divMaxImmEnd) divMaxImmEnd = hit.endIdx;
        }
      }

      const piv = zigzags[s].pivots;
      if (piv.length >= 3) {
        const p1 = piv[piv.length - 3], p2 = piv[piv.length - 1], gap = p2.idx - p1.idx;
        if (gap >= divMinBars && gap <= divMaxBars) {
          const max = p1.type === 'H';
          const i1 = extremeIdx(rsi, p1.idx, divExtW, max, day);
          const i2 = extremeIdx(rsi, p2.idx, divExtW, max, day);
          divCand[s] = i1 >= 0 && i2 >= 0 && i1 < i2 ? buildDivergence(prefixBars, ctx, osc, p1, p2, i1, i2) : null;
        } else {
          divCand[s] = null;
        }
      } else {
        divCand[s] = null;
      }
    }
  };

  const divHasLive = (liveFrom: number): boolean => {
    if (divMaxImmEnd >= liveFrom) return true;
    for (let s = 0; s < numScales; s++) {
      const cHit = divCand[s];
      if (cHit && cHit.endIdx >= liveFrom) return true;
      for (const a of divActive[s]) if (a.hit.endIdx >= liveFrom) return true;
      if (divPending[s].length > 0) return true;
    }
    return false;
  };

  const divMerged = (day: number): PatternHit[] => {
    if (divMergedDay === day) return divMergedCache;
    const raw: PatternHit[] = [];
    for (let s = 0; s < numScales; s++) {
      const actOrdered: OrderedHit[] = divActive[s].map(a => ({ key: a.key, hit: a.hit }));
      for (const p of divPending[s]) {
        const max = p.p1.type === 'H';
        const i1 = extremeIdx(rsi, p.p1.idx, divExtW, max, day);
        const i2 = extremeIdx(rsi, p.p2.idx, divExtW, max, day);
        if (i1 >= 0 && i2 >= 0 && i1 < i2) {
          const hit = buildDivergence(prefixBars, ctx, osc, p.p1, p.p2, i1, i2);
          if (hit) insertByKey(actOrdered, { key: p.key, hit });
        }
      }
      pushMergedByKey(raw, divImm[s], actOrdered);
      if (divCand[s]) raw.push(divCand[s]!);
    }
    divMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    divMergedDay = day;
    return divMergedCache;
  };

  // --- Tracker 5: Flags & Pennants ---
  const flagData = prepareFlagData(fullBars, c.flag.poleMaxBars);
  const flagMinBars = c.flag.minBars, flagMaxBars = c.flag.maxBars;
  const flagImmBull: PatternHit[] = [];
  const flagImmBear: PatternHit[] = [];
  const flagActBull: PatternHit[] = [];
  const flagActBear: PatternHit[] = [];
  let flagMaxImmEnd = -1;
  let flagActMaxEnd = -1;
  let flagMergedDay = -1;
  let flagMergedCache: PatternHit[] = [];

  const stepFlags = (day: number): void => {
    const n = day + 1;
    // Pole top retiring into immutable state on day `day`: `t + maxBars + 1 === day < n`.
    const tRetire = day - flagMaxBars - 1;
    if (tRetire >= 1) {
      const bh = scanFlagPole(prefixBars, ctx, flagData.bull, flagData.lowArg, flagData.highArg, flagData.cumVol, tRetire, n);
      if (bh) { flagImmBull.push(bh); if (bh.endIdx > flagMaxImmEnd) flagMaxImmEnd = bh.endIdx; }
      const rh = scanFlagPole(prefixBars, ctx, flagData.bear, flagData.highArg, flagData.lowArg, flagData.cumVol, tRetire, n);
      if (rh) { flagImmBear.push(rh); if (rh.endIdx > flagMaxImmEnd) flagMaxImmEnd = rh.endIdx; }
    }
    flagActBull.length = 0;
    flagActBear.length = 0;
    flagActMaxEnd = -1;
    const tStart = Math.max(1, day - flagMaxBars);
    const tEnd = n - flagMinBars - 1;
    for (let t = tStart; t <= tEnd; t++) {
      const bh = scanFlagPole(prefixBars, ctx, flagData.bull, flagData.lowArg, flagData.highArg, flagData.cumVol, t, n);
      if (bh) { flagActBull.push(bh); if (bh.endIdx > flagActMaxEnd) flagActMaxEnd = bh.endIdx; }
      const rh = scanFlagPole(prefixBars, ctx, flagData.bear, flagData.highArg, flagData.lowArg, flagData.cumVol, t, n);
      if (rh) { flagActBear.push(rh); if (rh.endIdx > flagActMaxEnd) flagActMaxEnd = rh.endIdx; }
    }
  };

  const flagsHasLive = (liveFrom: number): boolean => flagMaxImmEnd >= liveFrom || flagActMaxEnd >= liveFrom;

  const flagsMerged = (day: number): PatternHit[] => {
    if (flagMergedDay === day) return flagMergedCache;
    const raw: PatternHit[] = [];
    for (const h of flagImmBull) raw.push(h);
    for (const h of flagActBull) raw.push(h);
    for (const h of flagImmBear) raw.push(h);
    for (const h of flagActBear) raw.push(h);
    flagMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    flagMergedDay = day;
    return flagMergedCache;
  };

  // --- Tracker 6: Cup & Handle ---
  type CupEntry =
    | { phase: 'seeking'; left: Pivot; ceiling: number; floor: number; minDepth: number; lowest: number }
    | { phase: 'climbing'; left: Pivot; rimIdx: number; liveHit: PatternHit | null }
    | { phase: 'handle'; left: Pivot; bowl: CupBowl; lowest: number; liveHit: PatternHit | null };
  const cupCfg = c.cup;
  const cupSeenLeft = new Set<number>();
  const cupNextConf = new Int32Array(numScales);
  const cupActive: CupEntry[] = [];
  const cupImm: OrderedHit[] = [];
  let cupMaxImmEnd = -1;
  let cupMergedDay = -1;
  let cupMergedCache: PatternHit[] = [];

  /** Advances a single cup entry through bar `x`, returning false if dead or moved to `cupImm`. */
  const advanceCupBar = (entry: CupEntry, x: number, isCurrentDay: boolean): CupEntry | null => {
    const bx = prefixBars[x];
    if (entry.phase === 'seeking') {
      if (bx.h > entry.ceiling) return null;
      if (bx.l < entry.lowest) entry.lowest = bx.l;
      if (entry.left.price - entry.lowest >= entry.minDepth && bx.h >= entry.floor) {
        const climbing: CupEntry = { phase: 'climbing', left: entry.left, rimIdx: x, liveHit: null };
        if (isCurrentDay) {
          const bowl = checkCupBowl(prefixBars, ctx, entry.left, x);
          climbing.liveHit = bowl ? finalizeCup(prefixBars, ctx, bowl, 'forming', x, Infinity) : null;
        }
        return climbing;
      }
      return entry;
    }
    if (entry.phase === 'climbing') {
      if (bx.h > prefixBars[entry.rimIdx].h) {
        entry.rimIdx = x;
        if (isCurrentDay) {
          const bowl = checkCupBowl(prefixBars, ctx, entry.left, x);
          entry.liveHit = bowl ? finalizeCup(prefixBars, ctx, bowl, 'forming', x, Infinity) : null;
        }
        return entry;
      }
      // Rim is locked at `entry.rimIdx`; validate bowl once and process bar `x` as handle bar 1.
      const bowl = checkCupBowl(prefixBars, ctx, entry.left, entry.rimIdx);
      if (!bowl) return null;
      return advanceCupBar({ phase: 'handle', left: entry.left, bowl, lowest: Infinity, liveHit: null }, x, isCurrentDay);
    }
    // phase === 'handle'
    const { bowl } = entry;
    const handleBars = x - 1 - bowl.rimIdx;
    if (bx.l < bowl.invalidation) {
      if (handleBars >= cupCfg.handleMinBars) {
        const hit = finalizeCup(prefixBars, ctx, bowl, 'failed', x, entry.lowest);
        insertByKey(cupImm, { key: entry.left.idx, hit });
        if (hit.endIdx > cupMaxImmEnd) cupMaxImmEnd = hit.endIdx;
      }
      return null;
    }
    if (bx.c > bowl.rim) {
      if (handleBars >= cupCfg.handleMinBars) {
        const hit = finalizeCup(prefixBars, ctx, bowl, 'breakout', x, entry.lowest);
        insertByKey(cupImm, { key: entry.left.idx, hit });
        if (hit.endIdx > cupMaxImmEnd) cupMaxImmEnd = hit.endIdx;
      }
      return null;
    }
    if (x - bowl.rimIdx > cupCfg.handleMaxBars) return null;
    if (bx.l < entry.lowest) entry.lowest = bx.l;
    if (isCurrentDay) {
      const status: PatternStatus = x - bowl.rimIdx >= cupCfg.handleMinBars ? 'confirmed' : 'forming';
      entry.liveHit = finalizeCup(prefixBars, ctx, bowl, status, x, entry.lowest);
    }
    return entry;
  };

  const stepCup = (day: number): void => {
    // 1. Advance existing active cups by 1 bar (`day`).
    for (let idx = cupActive.length - 1; idx >= 0; idx--) {
      const next = advanceCupBar(cupActive[idx], day, true);
      if (next === null) cupActive.splice(idx, 1);
      else cupActive[idx] = next;
    }
    // 2. Register newly confirmed H pivots across all scales and catch them up to `day`.
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      while (cupNextConf[s] < conf.length) {
        const p = conf[cupNextConf[s]++];
        if (p.type !== 'H' || cupSeenLeft.has(p.idx)) continue;
        cupSeenLeft.add(p.idx);
        const a = atr[p.idx];
        if (!(a > 0)) continue;
        let state: CupEntry | null = {
          phase: 'seeking', left: p,
          ceiling: p.price + cupCfg.rimTolAtr * a,
          floor: p.price - cupCfg.rimTolAtr * a,
          minDepth: cupCfg.minDepthAtr * a,
          lowest: Infinity,
        };
        for (let x = p.idx + 1; x <= day && state !== null; x++) {
          state = advanceCupBar(state, x, x === day);
        }
        if (state !== null) cupActive.push(state);
      }
    }
  };

  const cupHasLive = (liveFrom: number): boolean => {
    if (cupMaxImmEnd >= liveFrom) return true;
    for (const e of cupActive) {
      if (e.phase !== 'seeking' && e.liveHit && e.liveHit.endIdx >= liveFrom) return true;
    }
    return false;
  };

  const cupMerged = (day: number): PatternHit[] => {
    if (cupMergedDay === day) return cupMergedCache;
    const actOrdered: OrderedHit[] = [];
    for (const e of cupActive) {
      if (e.phase !== 'seeking' && e.liveHit) insertByKey(actOrdered, { key: e.left.idx, hit: e.liveHit });
    }
    const raw: PatternHit[] = [];
    pushMergedByKey(raw, cupImm, actOrdered);
    cupMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    cupMergedDay = day;
    return cupMergedCache;
  };

  // --- Tracker 7: Elliott Waves (Impulse & Zigzag) ---
  type EwActive = { key: number; pts: Pivot[]; shape: ElliottShape; hit: PatternHit };
  type EwPending = { key: number; pts: Pivot[] };
  const numEwVar = ELLIOTT_VARIANTS.length;
  const ewNext: Int32Array[] = Array.from({ length: numScales }, () => new Int32Array(numEwVar));
  const ewPending: EwPending[][][] = Array.from({ length: numScales }, () => Array.from({ length: numEwVar }, () => []));
  const ewActive: EwActive[][][] = Array.from({ length: numScales }, () => Array.from({ length: numEwVar }, () => []));
  const ewImm: OrderedHit[][][] = Array.from({ length: numScales }, () => Array.from({ length: numEwVar }, () => []));
  const ewCand: (PatternHit | null)[][] = Array.from({ length: numScales }, () => new Array(numEwVar).fill(null));
  let ewMaxImmEnd = -1;
  let ewMergedDay = -1;
  let ewMergedCache: PatternHit[] = [];

  const stepElliott = (day: number): void => {
    const bar = prefixBars[day];
    for (let s = 0; s < numScales; s++) {
      const conf = zigzags[s].confirmed;
      const piv = zigzags[s].pivots;
      const scaleK = zigzags[s].k;
      for (let v = 0; v < numEwVar; v++) {
        const { variant, len } = ELLIOTT_VARIANTS[v];
        const pend = ewPending[s][v];
        const act = ewActive[s][v];
        const imm = ewImm[s][v];

        // 1. Advance existing active confirmed patterns by 1 bar (`day`).
        for (let idx = act.length - 1; idx >= 0; idx--) {
          const a = act[idx];
          const { fails, breaks } = evalElliottBar(bar, a.shape);
          if (fails || breaks) {
            const hit = finalizeElliott(prefixBars, ctx, a.pts, a.shape, fails ? 'failed' : 'breakout', day);
            insertByKey(imm, { key: a.key, hit });
            if (hit.endIdx > ewMaxImmEnd) ewMaxImmEnd = hit.endIdx;
            act.splice(idx, 1);
          }
        }

        // 2. Register newly confirmed tuples (last pivot just confirmed).
        while (ewNext[s][v] + len - 1 < conf.length) {
          const pIdx = ewNext[s][v]++;
          pend.push({ key: pIdx, pts: conf.slice(pIdx, pIdx + len) });
        }

        // 3. Graduate pending tuples once their WICK_RADIUS window is complete (`day >= last.idx + WICK_RADIUS`).
        for (let idx = pend.length - 1; idx >= 0; idx--) {
          const item = pend[idx];
          const last = item.pts[item.pts.length - 1];
          if (day < last.idx + WICK_RADIUS) continue;
          pend.splice(idx, 1);
          const shape = checkElliottShape(prefixBars, ctx, ewo, scaleK, variant as ElliottHitVariant, item.pts);
          if (!shape) continue;
          const { status, endIdx } = resolveStatus(prefixBars, {
            forming: false,
            from: last.idx + 1,
            baseEnd: last.idx,
            fails: j => evalElliottBar(prefixBars[j], shape).fails,
            breaks: j => evalElliottBar(prefixBars[j], shape).breaks,
          });
          const hit = finalizeElliott(prefixBars, ctx, item.pts, shape, status, endIdx);
          if (status === 'confirmed') {
            insertByKey(act as unknown as OrderedHit[], { ...item, shape, hit } as unknown as OrderedHit);
          } else {
            insertByKey(imm, { key: item.key, hit });
            if (hit.endIdx > ewMaxImmEnd) ewMaxImmEnd = hit.endIdx;
          }
        }

        // 4. Trailing candidate tuple ending on the unconfirmed running extreme.
        ewCand[s][v] = piv.length >= len
          ? buildElliott(prefixBars, ctx, ewo, scaleK, variant, piv.slice(piv.length - len))
          : null;
      }
    }
  };

  const ewHasLive = (liveFrom: number): boolean => {
    if (ewMaxImmEnd >= liveFrom) return true;
    for (let s = 0; s < numScales; s++) {
      for (let v = 0; v < numEwVar; v++) {
        const cHit = ewCand[s][v];
        if (cHit && cHit.endIdx >= liveFrom) return true;
        for (const a of ewActive[s][v]) if (a.hit.endIdx >= liveFrom) return true;
        if (ewPending[s][v].length > 0) return true;
      }
    }
    return false;
  };

  const ewMerged = (day: number): PatternHit[] => {
    if (ewMergedDay === day) return ewMergedCache;
    const raw: PatternHit[] = [];
    for (let s = 0; s < numScales; s++) {
      const scaleK = zigzags[s].k;
      for (let v = 0; v < numEwVar; v++) {
        const { variant } = ELLIOTT_VARIANTS[v];
        const actOrdered: OrderedHit[] = ewActive[s][v].map(a => ({ key: a.key, hit: a.hit }));
        for (const p of ewPending[s][v]) {
          const hit = buildElliott(prefixBars, ctx, ewo, scaleK, variant, p.pts);
          if (hit) insertByKey(actOrdered, { key: p.key, hit });
        }
        pushMergedByKey(raw, ewImm[s][v], actOrdered);
        if (ewCand[s][v]) raw.push(ewCand[s][v]!);
      }
    }
    ewMergedCache = mergeDuplicates(raw, c.mergeOverlap);
    ewMergedDay = day;
    return ewMergedCache;
  };

  // --- Stepping & Scanning ---
  let currentDay = -1;

  const collectLiveClassic = (day: number, liveFrom: number): PatternHit[] => {
    const out: PatternHit[] = [];
    if (doubleHasLive(liveFrom)) for (const h of doubleMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    if (hsHasLive(liveFrom)) for (const h of hsMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    if (linesHasLive(liveFrom)) for (const h of linesMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    if (flagsHasLive(liveFrom)) for (const h of flagsMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    if (cupHasLive(liveFrom)) for (const h of cupMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    if (ewHasLive(liveFrom)) for (const h of ewMerged(day)) if (h.endIdx >= liveFrom && activityOk(prefixBars, h, c)) out.push(h);
    return out;
  };

  return {
    step(i: number): void {
      currentDay = i;
      prefixBars.push(fullBars[i]);
      for (let s = 0; s < numScales; s++) zigzags[s].step(i);
      stepDouble(i);
      stepHs(i);
      stepLines(i);
      stepFlags(i);
      stepCup(i);
      stepElliott(i);
      stepDiv(i);
    },

    scanClassicAndDivergence(liveWithin: number): PatternHit[] {
      const liveFrom = prefixBars.length - liveWithin;
      const classics = collectLiveClassic(currentDay, liveFrom);
      const hasDiv = divHasLive(liveFrom);
      if (classics.length === 0 && !hasDiv) return [];
      const divs = divMerged(currentDay);
      if (classics.length === 0) {
        // Divergences do not confirm each other in applyConfluence; only filter live ones.
        const liveDivs: PatternHit[] = [];
        for (const h of divs) if (h.endIdx >= liveFrom) liveDivs.push({ ...h });
        return sortHits(liveDivs);
      }
      const all: PatternHit[] = [...classics, ...divs];
      const withConf = applyConfluence(all, prefixBars, ctx);
      return sortHits(withConf.filter(h => h.endIdx >= liveFrom));
    },

    scanEveryForClassicDiv(liveWithin: number): PatternHit[] {
      const liveFrom = prefixBars.length - liveWithin;
      const classics = collectLiveClassic(currentDay, liveFrom);
      const divs = divMerged(currentDay);
      const candles = candlesUpTo(currentDay);
      const sr = srDetector.detect(prefixBars, ctx);
      // Matches DETECTORS order: candle, classic, sr (level), divergence.
      const all: PatternHit[] = [...candles, ...classics, ...sr, ...divs];
      const withConf = applyConfluence(all, prefixBars, ctx);
      return sortHits(withConf.filter(h => (h.kind === 'classic' || h.kind === 'divergence') && h.endIdx >= liveFrom));
    },

    allCandles(): PatternHit[] {
      return ensureCandles().hits;
    },
  };
}
