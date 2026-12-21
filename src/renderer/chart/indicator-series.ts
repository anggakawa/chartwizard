// What the chart has to do to its indicator series when the indicators change: which to add, remove, update in place or
// rebuild. Pure: the chart view applies the plan to lightweight-charts, so one indicator's edit leaves the others alone.
import { barTailUnchangedBefore } from '../../shared/live-feed';
import type { IndicatorLine, Placement } from './indicators';

/** Strictly causal indicator IDs whose values at index `i` depend only on `bars[0..i]` (never on `bars.length` or future bars). */
const CAUSAL_INDICATORS: ReadonlySet<string> = new Set([
  'sma', 'ema', 'mma', 'vwma', 'hma', 'supertrend', 'psar', 'adx',
  'bb', 'kc', 'donchian', 'atr', 'macd', 'rsi', 'stoch', 'stochRsi',
  'cci', 'willr', 'roc', 'ewo', 'volma', 'obv', 'ad', 'cmf', 'mfi',
]);

/** What an indicator's series look like to the chart: where they go and what kind each is. Fibonacci levels are not series. */
export function seriesSignature(placement: Placement, lines: readonly IndicatorLine[]): string {
  return `${placement}|${lines.filter(l => l.kind !== 'level').map(l => l.kind).join(',')}`;
}

/** Indicator uids by what happens to their series; `add` and `update` keep the order of the new list. */
export type IndicatorPlan = { remove: string[]; add: string[]; update: string[]; rebuild: string[] };

/**
 * From the series on the chart (`prev`, uid → signature) to the indicators now asked for: a gone uid is removed, a new one
 * added, one with the same signature updated in place, and one whose signature changed rebuilt in its pane.
 */
export function planIndicatorUpdate(prev: ReadonlyMap<string, string>, next: readonly { uid: string; signature: string }[]): IndicatorPlan {
  const plan: IndicatorPlan = { remove: [], add: [], update: [], rebuild: [] };
  const wanted = new Set(next.map(n => n.uid));
  for (const uid of prev.keys()) if (!wanted.has(uid)) plan.remove.push(uid);
  for (const { uid, signature } of next) {
    const was = prev.get(uid);
    if (was === undefined) plan.add.push(uid);
    else if (was === signature) plan.update.push(uid);
    else plan.rebuild.push(uid);
  }
  return plan;
}

/**
 * Where an indicator's series need new points when its bars and lines changed from `prev`, or null when they need all of
 * them. A live quote changes the last bar and a new minute adds one: when every line's values (and colours) before the
 * previous last bar are unchanged, only the points from that bar on are sent. Lines are compared without levels, which
 * are not series.
 */
export function tailFrom(
  prevBars: readonly { t: number }[], prevLines: readonly IndicatorLine[], bars: readonly { t: number }[], lines: readonly IndicatorLine[],
  indicatorId?: string,
): number | null {
  const m = prevBars.length, n = bars.length;
  if (m < 2 || (n !== m && n !== m + 1)) return null;
  const from = m - 1;
  // lightweight-charts' `series.update()` only accepts timestamps >= the series's last bar (`prevBars[m - 1]`).
  // Replacing the last bar with a different timestamp or updating an earlier bar requires a full `setData`.
  if (bars[0].t !== prevBars[0].t || bars[m - 2].t !== prevBars[m - 2].t || bars[from].t !== prevBars[from].t) return null;
  if (n === m + 1 && bars[m].t <= bars[from].t) return null;
  if (prevLines.length !== lines.length) return null;
  for (let k = 0; k < lines.length; k++) {
    const a = prevLines[k], b = lines[k];
    if (a.kind !== b.kind || a.color !== b.color || (a.colors === undefined) !== (b.colors === undefined)) return null;
    if (a.values.length < from || b.values.length < from) return null;
  }
  // O(1) fast path: when live quotes only mutated/appended the tail bar(s) of the same base array and the indicator is
  // strictly causal, indices `< unchangedBefore` are guaranteed identical without scanning all 20,000 points.
  // Any bars in `[unchangedBefore, from)` still have to be checked because `series.update()` cannot touch indices `< from`.
  let scanFrom = 0;
  if (prevBars !== bars && indicatorId !== undefined && CAUSAL_INDICATORS.has(indicatorId)) {
    const unchangedBefore = barTailUnchangedBefore(prevBars, bars);
    if (unchangedBefore !== null) {
      if (unchangedBefore >= from) return from;
      if (unchangedBefore > 0) scanFrom = unchangedBefore;
    }
  }
  for (let k = 0; k < lines.length; k++) {
    const a = prevLines[k], b = lines[k];
    for (let i = scanFrom; i < from; i++) {
      if (!Object.is(a.values[i], b.values[i])) return null;
      if (a.colors !== undefined && a.colors[i] !== b.colors![i]) return null;
    }
  }
  return from;
}
