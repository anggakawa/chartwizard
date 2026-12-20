// Sandboxed compute module for Squeeze Momentum Suite (`community.squeeze-momentum`).
// Runs inside Chartwizard's isolated VM compute sandbox with zero network/FS access.

function linregLast(values, length, endIdx) {
  if (endIdx < length - 1) return Number.NaN;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < length; i++) {
    const y = values[endIdx - length + 1 + i];
    if (!Number.isFinite(y)) return Number.NaN;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = length * sumXX - sumX * sumX;
  if (denom === 0) return Number.NaN;
  const slope = (length * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / length;
  return intercept + slope * (length - 1);
}

function computeSeries(bars, opts, helpers) {
  const n = bars.length;
  const bbLen = Math.max(5, Math.round(Number(opts.bbLength ?? 20)));
  const bbMult = Math.max(0.5, Number(opts.bbMult ?? 2.0));
  const kcLen = Math.max(5, Math.round(Number(opts.kcLength ?? 20)));
  const kcMult = Math.max(0.5, Number(opts.kcMult ?? 1.5));

  const closes = bars.map(b => b.c);
  const highs = bars.map(b => b.h);
  const lows = bars.map(b => b.l);

  const bbBasis = helpers.sma(closes, bbLen);
  const bbDev = helpers.stdev(closes, bbLen);
  const kcBasis = helpers.sma(closes, kcLen);
  const kcAtr = helpers.atr(bars, kcLen);
  const highestH = helpers.rollMax(highs, kcLen);
  const lowestL = helpers.rollMin(lows, kcLen);

  const delta = new Array(n).fill(Number.NaN);
  const sqzOn = new Array(n).fill(false);
  const compressionPct = new Array(n).fill(Number.NaN);

  for (let i = 0; i < n; i++) {
    const midDonchian = (highestH[i] + lowestL[i]) / 2;
    const meanLine = (midDonchian + kcBasis[i]) / 2;
    if (Number.isFinite(meanLine)) {
      delta[i] = closes[i] - meanLine;
    }
    if (Number.isFinite(bbBasis[i]) && Number.isFinite(bbDev[i]) && Number.isFinite(kcBasis[i]) && Number.isFinite(kcAtr[i]) && kcAtr[i] > 0) {
      const bbHalf = bbMult * bbDev[i];
      const kcHalf = kcMult * kcAtr[i];
      sqzOn[i] = bbHalf < kcHalf;
      compressionPct[i] = ((bbHalf - kcHalf) / kcHalf) * 100;
    }
  }

  const momentum = new Array(n).fill(Number.NaN);
  for (let i = 0; i < n; i++) {
    momentum[i] = linregLast(delta, kcLen, i);
  }

  return { momentum, sqzOn, compressionPct, kcAtr };
}

export const indicators = {
  squeeze_momentum(bars, params, helpers) {
    const { momentum, sqzOn } = computeSeries(bars, params, helpers);
    const n = bars.length;
    const histColors = new Array(n).fill('#94a3b8');
    const zeroLine = new Array(n).fill(0);
    const dotColors = new Array(n).fill('#64748b');

    for (let i = 0; i < n; i++) {
      const v = momentum[i];
      const prev = i > 0 ? momentum[i - 1] : Number.NaN;
      if (Number.isFinite(v)) {
        if (v >= 0) {
          histColors[i] = Number.isFinite(prev) && v >= prev ? '#22c55e' : '#15803d';
        } else {
          histColors[i] = Number.isFinite(prev) && v <= prev ? '#ef4444' : '#991b1b';
        }
      }
      dotColors[i] = sqzOn[i] ? '#f59e0b' : '#475569';
    }

    const lastIdx = n - 1;
    const inSqueeze = lastIdx >= 0 && sqzOn[lastIdx];
    return {
      lines: [
        { label: 'Momentum', values: momentum, color: '#22c55e', kind: 'histogram', colors: histColors },
        { label: 'Squeeze State', values: zeroLine, color: '#f59e0b', kind: 'line', width: 2, colors: dotColors },
      ],
      levels: [0],
      note: inSqueeze ? 'Squeeze ON (amber)' : 'Squeeze OFF',
    };
  },
};

export const detectors = {
  squeeze_breakout(bars, helpers) {
    if (bars.length < 30) return [];
    const { momentum, sqzOn, kcAtr } = computeSeries(bars, {}, helpers);
    const hits = [];
    const startScan = Math.max(25, bars.length - 40);

    for (let i = startScan; i < bars.length; i++) {
      // Look for the exact bar where a >= 5-bar squeeze releases.
      if (sqzOn[i] || !sqzOn[i - 1]) continue;
      let run = 0;
      let j = i - 1;
      while (j >= 0 && sqzOn[j]) {
        run += 1;
        j -= 1;
      }
      if (run < 5) continue;
      const mom = momentum[i];
      const atrVal = kcAtr[i];
      if (!Number.isFinite(mom) || !Number.isFinite(atrVal) || atrVal <= 0 || mom === 0) continue;

      const bullish = mom > 0;
      const close = bars[i].c;
      const score = Math.min(0.95, 0.55 + Math.min(run, 15) * 0.02 + Math.min(Math.abs(mom) / atrVal, 2) * 0.05);
      hits.push({
        kind: 'classic',
        name: bullish ? 'Squeeze Breakout (Bull)' : 'Squeeze Breakdown (Bear)',
        bias: bullish ? 'bullish' : 'bearish',
        status: i >= bars.length - 3 ? 'breakout' : 'confirmed',
        startIdx: Math.max(0, i - run),
        endIdx: i,
        score,
        points: [
          { idx: Math.max(0, i - run), price: bars[Math.max(0, i - run)].c, role: 'squeeze_start' },
          { idx: i, price: close, role: 'release' },
        ],
        target: bullish ? close + 2.5 * atrVal : Math.max(1, close - 2.5 * atrVal),
        invalidation: bullish ? Math.max(1, close - 1.2 * atrVal) : close + 1.2 * atrVal,
      });
    }
    return hits;
  },
};

export const screenerMetrics = {
  compression_pct({ bars }, helpers) {
    if (bars.length < 25) return null;
    const { compressionPct } = computeSeries(bars, {}, helpers);
    const v = compressionPct[compressionPct.length - 1];
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  },

  momentum_score({ bars }, helpers) {
    if (bars.length < 25) return null;
    const { momentum, kcAtr } = computeSeries(bars, {}, helpers);
    const last = bars.length - 1;
    const mom = momentum[last];
    const atrVal = kcAtr[last];
    if (!Number.isFinite(mom) || !Number.isFinite(atrVal) || atrVal <= 0) return null;
    return Math.round((mom / atrVal) * 100) / 100;
  },
};
