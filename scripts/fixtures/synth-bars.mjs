// Synthetic daily bars for the public TA-Lib parity fixtures. The walk is seeded (mulberry32) and never reads the
// clock or Math.random; regime changes and injected candlestick shapes make every ported CDL* function fire.
// The CLI adds TA-Lib's own signals; the test only checks generateBars, so it needs no WASM module.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32, pick, round } from './prng.mjs';

const BARS = 1500;
const START = 20180102;
/** Ticker → seed, the two fixtures the parity and detector tests read. */
export const TICKERS = { SYN1: 1, SYN2: 2 };
const FUNCS = { CDLDOJI: [], CDLDRAGONFLYDOJI: [], CDLGRAVESTONEDOJI: [], CDLHAMMER: [], CDLINVERTEDHAMMER: [], CDLHANGINGMAN: [],
  CDLSHOOTINGSTAR: [], CDLENGULFING: [], CDLHARAMI: [], CDLPIERCING: [], CDLDARKCLOUDCOVER: [0.5], CDLMORNINGSTAR: [0.3],
  CDLEVENINGSTAR: [0.3], CDL3WHITESOLDIERS: [], CDL3BLACKCROWS: [], CDLMARUBOZU: [] };
const MIN_HITS = 5;

/** `n` consecutive Monday–Friday dates as yyyymmdd, from `start`. */
function weekdays(start, n) {
  const d = new Date(Date.UTC(Math.floor(start / 10000), (Math.floor(start / 100) % 100) - 1, start % 100));
  const out = [];
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const realBody = b => Math.abs(b[4] - b[1]);
const highLow = b => b[2] - b[3];

/** TA_CANDLEAVERAGE's mean, over the `period` bars before bar `idx` of `bars`. */
function meanBefore(bars, idx, period, measure) {
  if (idx - period < 0) return NaN;
  let sum = 0;
  for (let k = idx - period; k < idx; k++) sum += measure(bars[k]);
  return sum / period;
}

/** A rounded OHLC candle with `up`/`down` shadow lengths beyond the body. */
function candle(o, c, up = 0, down = 0) {
  return {
    o: round(o, 2), c: round(c, 2),
    h: round(Math.max(o, c) + Math.max(0, up), 2), l: round(Math.min(o, c) - Math.max(0, down), 2),
  };
}

/** Thresholds shared by the injected shapes, read from the bars already emitted. */
function thresholds(out) {
  const i = out.length, row = out.at(-1), prev = { o: row[1], h: row[2], l: row[3], c: row[4] };
  const avgBody = meanBefore(out, i, 10, realBody);
  const avgHighLow = meanBefore(out, i, 10, highLow);
  const u = Math.max(avgHighLow, prev.c * 0.002);
  return {
    prev, avgBody, u,
    shortBody: Math.max(avgBody * 0.5, u * 0.002),
    near: Math.max(meanBefore(out, i - 1, 5, highLow) * 0.2, u * 0.1),
  };
}

/** Appends the long/short pair of a harami, `longBody` on the first bar and an inside body on the second. */
function harami(out, rand) {
  const t = thresholds(out), p = t.prev.c, longBody = Math.max(t.avgBody * 2.5, t.u * 0.5);
  const a = rand() < 0.5 ? candle(p, p + longBody, t.u * 0.1, t.u * 0.1) : candle(p, p - longBody, t.u * 0.1, t.u * 0.1);
  const history = [...out, [0, a.o, a.h, a.l, a.c, 0]], i = history.length;
  const short = Math.max(meanBefore(history, i, 10, realBody) * 0.4, t.u * 0.02);
  if (a.c > a.o) {
    const bottom = Math.min(a.o, a.c), o = bottom + (a.c - a.o) * 0.2;
    return [a, candle(o, o + short, t.u * 0.05, t.u * 0.05)];
  }
  const top = Math.max(a.o, a.c), o = top - (a.o - a.c) * 0.2;
  return [a, candle(o, o - short, t.u * 0.05, t.u * 0.05)];
}

/** A piercing pair: a long black bar, then a white bar opening under it and closing above its midpoint. */
function piercing(out) {
  const t = thresholds(out), p = t.prev.c, longBody = Math.max(t.avgBody * 2.5, t.u * 0.5);
  const a = candle(p + longBody * 0.5, p - longBody * 0.5, t.u * 0.1, t.u * 0.1);
  const b = candle(a.l - t.u * 0.2, a.c + longBody * 0.7, t.u * 0.1, t.u * 0.1);
  return [a, b];
}

/** A dark-cloud pair: a long white bar, then a black bar gapping above it and closing inside it. */
function darkCloud(out) {
  const t = thresholds(out), p = t.prev.c, longBody = Math.max(t.avgBody * 2.5, t.u * 0.5);
  const a = candle(p - longBody * 0.5, p + longBody * 0.5, t.u * 0.1, t.u * 0.1);
  const b = candle(a.h + t.u * 0.3, a.c - longBody * 0.75, t.u * 0.1, t.u * 0.1);
  return [a, b];
}

/** Morning star: long black, short gap-down star, long white closing above the first body's midpoint. */
function morningStar(out) {
  const t = thresholds(out), p = t.prev.c, longBody = Math.max(t.avgBody * 2.5, t.u * 0.5);
  const a = candle(p + longBody * 0.5, p - longBody * 0.5, t.u * 0.1, t.u * 0.1);
  const history = [...out, [0, a.o, a.h, a.l, a.c, 0]];
  const short = Math.max(meanBefore(history, history.length, 10, realBody) * 0.4, t.u * 0.02);
  const s = candle(a.c - t.u * 0.5 - short, a.c - t.u * 0.5, t.u * 0.05, t.u * 0.05);
  const b = candle(s.c + t.u * 0.1, a.c + longBody * 0.8, t.u * 0.1, t.u * 0.1);
  return [a, s, b];
}

/** Evening star: long white, short gap-up star, long black closing below the first body's midpoint. */
function eveningStar(out) {
  const t = thresholds(out), p = t.prev.c, longBody = Math.max(t.avgBody * 2.5, t.u * 0.5);
  const a = candle(p - longBody * 0.5, p + longBody * 0.5, t.u * 0.1, t.u * 0.1);
  const history = [...out, [0, a.o, a.h, a.l, a.c, 0]];
  const short = Math.max(meanBefore(history, history.length, 10, realBody) * 0.4, t.u * 0.02);
  const s = candle(a.c + t.u * 0.5 + short, a.c + t.u * 0.5, t.u * 0.05, t.u * 0.05);
  const b = candle(s.c - t.u * 0.1, a.c - longBody * 0.8, t.u * 0.1, t.u * 0.1);
  return [a, s, b];
}

/** Three white soldiers: three rising white bars with almost no upper shadows, each opening at the prior close. */
function threeWhiteSoldiers(out) {
  const t = thresholds(out), body = Math.max(t.avgBody * 1.5, t.u * 0.3), p = t.prev.c;
  const a = candle(p, p + body, t.u * 0.02, t.u * 0.05);
  const s = candle(a.c, a.c + body, t.u * 0.02, t.u * 0.05);
  const b = candle(s.c, s.c + body, t.u * 0.02, t.u * 0.05);
  return [a, s, b];
}

/** Three black crows: one white bar, then three falling black bars with almost no lower shadows. */
function threeBlackCrows(out) {
  const t = thresholds(out), body = Math.max(t.avgBody * 1.5, t.u * 0.3), p = t.prev.c;
  const w = candle(p, p + body, t.u * 0.4, t.u * 0.1);
  const a = candle(w.c - t.u * 0.2, w.c - t.u * 0.2 - body, t.u * 0.02, t.u * 0.02);
  const s = candle(a.c + body * 0.4, a.c + body * 0.4 - body, t.u * 0.02, t.u * 0.02);
  const b = candle(s.c + body * 0.4, s.c + body * 0.4 - body, t.u * 0.02, t.u * 0.02);
  return [w, a, s, b];
}

/** One injected shape per CDL function, built from the bars already emitted so its thresholds hold. */
const SHAPES = {
  CDLDOJI: out => { const { u, prev } = thresholds(out); return [candle(prev.c, prev.c + u * 0.02, u * 0.8, u * 0.8)]; },
  CDLDRAGONFLYDOJI: out => { const { u, prev } = thresholds(out); return [candle(prev.c, prev.c + u * 0.02, u * 0.02, u * 1.2)]; },
  CDLGRAVESTONEDOJI: out => { const { u, prev } = thresholds(out); return [candle(prev.c, prev.c - u * 0.02, u * 1.2, u * 0.02)]; },
  CDLHAMMER: out => {
    const t = thresholds(out), body = t.shortBody, o = t.prev.l + t.near * 0.25;
    return [candle(o, o + body, 0, body * 1.5)];
  },
  CDLHANGINGMAN: out => {
    const t = thresholds(out), body = t.shortBody, o = t.prev.h - t.near * 0.25;
    return [candle(o, o + body, 0, body * 1.5)];
  },
  CDLINVERTEDHAMMER: out => {
    const t = thresholds(out), body = t.shortBody, c = Math.min(t.prev.o, t.prev.c) - t.u * 0.3;
    return [candle(c - body, c, body * 2, t.u * 0.02)];
  },
  CDLSHOOTINGSTAR: out => {
    const t = thresholds(out), body = t.shortBody, o = Math.max(t.prev.o, t.prev.c) + t.u * 0.3;
    return [candle(o, o + body, body * 2, t.u * 0.02)];
  },
  CDLENGULFING: out => {
    const t = thresholds(out), { prev } = t;
    return prev.c < prev.o
      ? [candle(prev.c - t.avgBody * 0.5, prev.o + t.avgBody * 0.5, t.u * 0.1, t.u * 0.1)]
      : [candle(prev.c + t.avgBody * 0.5, prev.o - t.avgBody * 0.5, t.u * 0.1, t.u * 0.1)];
  },
  CDLHARAMI: (out, rand) => harami(out, rand),
  CDLPIERCING: out => piercing(out),
  CDLDARKCLOUDCOVER: out => darkCloud(out),
  CDLMORNINGSTAR: out => morningStar(out),
  CDLEVENINGSTAR: out => eveningStar(out),
  CDL3WHITESOLDIERS: out => threeWhiteSoldiers(out),
  CDL3BLACKCROWS: out => threeBlackCrows(out),
  CDLMARUBOZU: (out, rand) => {
    const t = thresholds(out), body = Math.max(t.avgBody * 2.5, t.u * 0.5), p = t.prev.c;
    return [rand() < 0.5 ? candle(p, p + body, t.u * 0.02, t.u * 0.02) : candle(p, p - body, t.u * 0.02, t.u * 0.02)];
  },
};

/** A seeded random bar that continues the walk from `price`. */
function randomBar(rand, price, regime) {
  const gap = rand() < 0.07 ? (rand() * 2 - 1) * 0.012 : (rand() * 2 - 1) * 0.003;
  const o = Math.max(1, price * (1 + gap));
  const shock = rand() + rand() + rand() - 1.5;
  let c = Math.max(1, o * (1 + regime.drift + shock * regime.vol));
  if (rand() < 0.03) c = Math.max(1, o * (1 + (rand() * 2 - 1) * 0.0005));       // an occasional natural doji
  const body = Math.abs(c - o);
  let up = (0.2 + rand() * 0.8) * body + o * 0.001, down = (0.2 + rand() * 0.8) * body + o * 0.001;
  if (rand() < 0.05) {                                                             // a long wick
    if (rand() < 0.5) up += o * 0.012 * rand(); else down += o * 0.012 * rand();
  }
  return candle(o, c, up, down);
}

/**
 * 1,500 deterministic daily rows `[t, o, h, l, c, v]` for `seed`: a regime-switching random walk with 96 injected
 * candlestick shapes (six per CDL function) so real TA-Lib finds every function at least five times.
 */
export function generateBars(seed) {
  const rand = mulberry32(seed), dates = weekdays(START, BARS), out = [];
  const targets = Object.keys(SHAPES).flatMap(name => Array.from({ length: 6 }, () => name));
  for (let k = targets.length - 1; k > 0; k--) {                                   // deterministic Fisher–Yates
    const j = Math.floor(rand() * (k + 1));
    [targets[k], targets[j]] = [targets[j], targets[k]];
  }
  let target = 0, nextInjection = 30, nextRegime = 0;
  let regime = { drift: 0, vol: 0.012 }, price = 1000;
  while (out.length < BARS) {
    if (out.length >= nextRegime) {
      regime = { drift: pick(rand, [-1, 0, 0, 1]) * (0.0002 + rand() * 0.0008), vol: 0.008 + rand() * 0.015 };
      nextRegime = out.length + 100 + Math.floor(rand() * 120);
    }
    const inside = out.length >= nextInjection && target < targets.length;
    const shape = inside ? SHAPES[targets[target++]] (out, rand) : null;
    const batch = shape ?? [randomBar(rand, price, regime)];
    for (const bar of batch) {
      if (out.length >= BARS) break;
      const h = Math.max(bar.h, bar.o, bar.c), l = Math.min(bar.l, bar.o, bar.c);
      out.push([dates[out.length], bar.o, h === l ? round(h + 0.01, 2) : h, l, bar.c, Math.round(400000 + rand() * 1600000)]);
    }
    price = out.at(-1)[4];
    if (inside) nextInjection += 12;
  }
  return out;
}

/** Throws unless every CDL function found at least MIN_HITS non-zero signals. */
export function assertCoverage(signals) {
  const short = Object.entries(FUNCS).filter(([name]) => (signals[name]?.length ?? 0) < MIN_HITS)
    .map(([name]) => `${name}: ${signals[name]?.length ?? 0}`);
  if (short.length > 0) throw new Error(`TA-Lib coverage below ${MIN_HITS} hits: ${short.join(', ')}`);
}

/** Runs TA_<name> over the whole series and returns its non-zero outputs as [bar index, value]. */
function call(M, name, opts, o, h, l, c) {
  const n = o.length, put = a => { const p = M._malloc(n * 8); M.HEAPF64.set(Float64Array.from(a), p / 8); return p; };
  const ins = [put(o), put(h), put(l), put(c)], beg = M._malloc(4), nb = M._malloc(4), out = M._malloc(n * 4);
  const args = [0, n - 1, ...ins, ...opts, beg, nb, out];   // endIdx is inclusive
  if (M.ccall(`TA_${name}`, 'number', args.map(() => 'number'), args) !== 0) throw new Error(name);
  const b0 = M.HEAP32[beg / 4], k = M.HEAP32[nb / 4], hits = [];
  for (let j = 0; j < k; j++) { const v = M.HEAP32[out / 4 + j]; if (v !== 0) hits.push([b0 + j, v]); }
  [...ins, beg, nb, out].forEach(p => M._free(p));
  return hits;
}

async function main() {
  const dir = process.env.TALIB_WASM_DIR;
  const req = dir ? createRequire(join(dir, 'node_modules', 'index.js')) : createRequire(import.meta.url);
  let factory;
  try {
    factory = req('talib-wasm/build/talib.wrapped.js');
  } catch {
    console.error('Install talib-wasm first: npm i --prefix <dir> talib-wasm@3.0.1, then set TALIB_WASM_DIR=<dir>');
    process.exit(1);
  }
  const M = await factory();
  M._TA_Initialize();                                       // without this every CandleSetting is 0
  const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/talib');
  mkdirSync(outDir, { recursive: true });
  for (const [ticker, seed] of Object.entries(TICKERS)) {
    const bars = generateBars(seed);
    const col = k => bars.map(row => row[k]);
    const signals = Object.fromEntries(Object.entries(FUNCS).map(([name, opts]) =>
      [name, call(M, name, opts, col(1), col(2), col(3), col(4))]));
    assertCoverage(signals);
    const fx = { ticker, source: 'TA-Lib 0.4.0 via talib-wasm@3.0.1', bars, signals };
    writeFileSync(resolve(outDir, `${ticker}.json`), `${JSON.stringify(fx, null, 2)}\n`);
    console.log(`${ticker}: ${bars.length} bars, ${bars[0][0]}..${bars[bars.length - 1][0]}`);
    console.log(`  ${Object.entries(signals).map(([name, hits]) => `${name}: ${hits.length}`).join(', ')}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
