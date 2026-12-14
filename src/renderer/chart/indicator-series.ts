// What the chart has to do to its indicator series when the indicators change: which to add, remove, update in place or
// rebuild. Pure: the chart view applies the plan to lightweight-charts, so one indicator's edit leaves the others alone.
import type { IndicatorLine, Placement } from './indicators';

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
