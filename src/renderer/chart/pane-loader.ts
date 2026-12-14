// Loads the chart of each pane: one load per changed pane, numbered per pane, with a late response for an older request dropped.
// Framework-free: the React side is `usePaneLoads`.
import type { ChartPayload, ChartRequest } from '../../shared/ipc';
import { errorText } from '../format';
import { chartKey, type LoadedChart } from './state';

/** What a pane asks for: its request, and `version`, everything else that makes the same request load again. */
export type PaneToken = { req: ChartRequest; version: string };
/** What a pane has: the chart its latest load produced, or why it failed and, as `errorKey`, the `chartKey` of the chart that failed. */
export type PaneLoad = { loaded: LoadedChart | null; error: string | null; errorKey: string | null };
export type PaneLoader = {
  /** One token per pane, null for a pane not shown: panes whose token changed start a load, the others keep theirs. */
  update(tokens: readonly (PaneToken | null)[]): void;
  /** How many loads pane `pane` has started; the first is 1, and 0 means none yet. */
  lastLoad(pane: number): number;
  /** After this, no load reports. */
  dispose(): void;
};

const PANES = 4;
export const NO_LOADS: readonly PaneLoad[] = Array.from({ length: PANES }, () => ({ loaded: null, error: null, errorKey: null }));

/** `fetch` loads one chart; `onChange` gets the panes' loads, a new array, each time a response is applied. */
export function createPaneLoader(fetch: (req: ChartRequest) => Promise<ChartPayload>, onChange: (loads: readonly PaneLoad[]) => void): PaneLoader {
  let loads = NO_LOADS;
  let disposed = false;
  /** What each pane last started loading, to tell a changed token from an unchanged one. */
  const keys: (string | null)[] = Array(PANES).fill(null);
  /** How many loads each pane has started. */
  const counts: number[] = Array(PANES).fill(0);

  function apply(pane: number, next: PaneLoad) {
    loads = loads.map((l, i) => (i === pane ? next : l));
    onChange(loads);
  }

  function start(pane: number, req: ChartRequest) {
    const load = ++counts[pane];
    const key = keys[pane];
    // A newer load of this pane makes this one stale, and so does the pane being hidden or asking for another chart since.
    const current = () => !disposed && counts[pane] === load && keys[pane] === key;
    fetch(req).then(
      payload => { if (current()) apply(pane, { loaded: { payload, load }, error: null, errorKey: null }); },
      e => { if (current()) apply(pane, { loaded: null, error: errorText(e), errorKey: chartKey(req) }); },
    );
  }

  return {
    update(tokens) {
      if (disposed) return;
      for (let pane = 0; pane < PANES; pane++) {
        const token = tokens[pane] ?? null;
        if (token === null) {
          keys[pane] = null;       // forgotten, so showing the pane again loads it again
          continue;
        }
        const key = `${chartKey(token.req)}|${token.version}`;
        if (key === keys[pane]) continue;
        keys[pane] = key;
        start(pane, token.req);
      }
    },
    lastLoad: pane => counts[pane] ?? 0,
    dispose() { disposed = true; },
  };
}
