// One scan of a series: build the shared context, run the detectors, link confirmations, then filter and sort.
import type { Bar, PatternHit, PatternKind } from '../shared/types';
import { candleDetector } from './candles/detector';
import { cupDetector } from './classic/cup';
import { doubleDetector } from './classic/double';
import { flagsDetector } from './classic/flags';
import { headShouldersDetector } from './classic/headShoulders';
import { linesDetector } from './classic/lines';
import type { EngineConfig } from './config';
import { applyConfluence } from './confluence';
import { buildContext, type Detector } from './context';
import { divergenceDetector } from './divergence/divergence';
import { elliottDetector } from './elliott/detector';
import { srDetector } from './levels/supportResistance';
import { trendlineDetector } from './levels/trendlines';
import { activityOk } from './util/quality';

export type ScanOptions = {
  cfg?: Partial<EngineConfig>; kinds?: PatternKind[]; liveWithin?: number;
  onError?: (detector: string, err: unknown) => void;
};

export const DETECTORS: readonly Detector[] = [
  candleDetector, doubleDetector, headShouldersDetector, linesDetector, flagsDetector, cupDetector,
  elliottDetector, srDetector, trendlineDetector, divergenceDetector,
];

const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * Runs `detectors` (those of `opts.kinds` only, when given) over one shared context. A detector that throws is
 * reported to `opts.onError` and skipped, or rethrown without it. No merge runs here: the classic and divergence
 * detectors merge their own duplicates, and levels are capped by construction (a span merge would collapse
 * same-name levels at different prices). Then the activity gate (a classic hit over a dead stretch goes before it can
 * confirm or be confirmed), confluence over the rest, the `liveWithin` filter
 * (`endIdx ≥ bars.length − liveWithin`) and a sort by endIdx, startIdx, kind, name.
 * Throws `/ascending/` from buildContext, before any detector runs, whether or not `onError` is given.
 */
export function scanWith(detectors: readonly Detector[], bars: Bar[], opts: ScanOptions = {}): PatternHit[] {
  const ctx = buildContext(bars, opts.cfg);
  const kinds = opts.kinds === undefined ? undefined : new Set(opts.kinds);
  const all: PatternHit[] = [];
  for (const d of detectors) {
    if (kinds && !kinds.has(d.kind)) continue;
    let found: PatternHit[];
    try {
      found = d.detect(bars, ctx);
    } catch (err) {
      if (!opts.onError) throw err;
      opts.onError(d.name, err);
      continue;
    }
    for (const h of found) all.push(h);
  }
  let hits = applyConfluence(all.filter(h => activityOk(bars, h, ctx.cfg)), bars, ctx);
  if (opts.liveWithin !== undefined) {
    const from = bars.length - opts.liveWithin;
    hits = hits.filter(h => h.endIdx >= from);
  }
  return hits.sort((a, b) => a.endIdx - b.endIdx || a.startIdx - b.startIdx || byString(a.kind, b.kind) || byString(a.name, b.name));
}

/** Every detector over `bars`: the engine's scan (see scanWith). */
export function scanSeries(bars: Bar[], opts?: ScanOptions): PatternHit[] {
  return scanWith(DETECTORS, bars, opts);
}
