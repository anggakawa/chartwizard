// The React side of `createPaneLoader`: the panes' loads as state, and the loader kept in step with the tokens.
// Keeps a small LRU cache keyed by `(chartKey, version)` so switching back to recently viewed tickers is instant
// without repeating IPC, SQLite reads, and worker pattern scans while data/engine/tick versions are unchanged.
import { useEffect, useRef, useState } from 'react';
import type { ChartPayload, ChartRequest } from '../../shared/ipc';
import { api } from '../api';
import { NO_LOADS, createPaneLoader, type PaneLoad, type PaneLoader, type PaneToken } from './pane-loader';
import { chartKey } from './state';

const MAX_PAYLOAD_CACHE = 16;
const payloadCache = new Map<string, ChartPayload>();

function cacheGet(key: string): ChartPayload | undefined {
  const hit = payloadCache.get(key);
  if (hit === undefined) return undefined;
  // Refresh LRU recency.
  payloadCache.delete(key);
  payloadCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, payload: ChartPayload): void {
  if (payloadCache.has(key)) payloadCache.delete(key);
  else if (payloadCache.size >= MAX_PAYLOAD_CACHE) {
    const oldest = payloadCache.keys().next().value;
    if (oldest !== undefined) payloadCache.delete(oldest);
  }
  payloadCache.set(key, payload);
}

/** The loads of the four panes, and `lastLoad`, how many loads a pane has started. `tokens` has one entry per pane, null if not shown. */
export function usePaneLoads(tokens: readonly (PaneToken | null)[]): { loads: readonly PaneLoad[]; lastLoad(pane: number): number } {
  const [loads, setLoads] = useState<readonly PaneLoad[]>(NO_LOADS);
  const loader = useRef<PaneLoader | null>(null);
  const tokensRef = useRef(tokens);
  tokensRef.current = tokens;
  // Created and disposed with the mount, so StrictMode's second run gets a fresh loader rather than a disposed one.
  useEffect(() => {
    const fetchCached = (req: ChartRequest): Promise<ChartPayload> => {
      const ck = chartKey(req);
      const tok = tokensRef.current.find(t => t !== null && chartKey(t.req) === ck);
      const cacheKey = tok ? `${ck}|${tok.version}` : null;
      if (cacheKey !== null) {
        const hit = cacheGet(cacheKey);
        if (hit !== undefined) return Promise.resolve(hit);
      }
      return api.loadChart(req).then(payload => {
        if (cacheKey !== null && payload.bars.length > 0 && payload.notice === null) cacheSet(cacheKey, payload);
        return payload;
      });
    };
    const l = createPaneLoader(fetchCached, setLoads);
    loader.current = l;
    return () => { l.dispose(); loader.current = null; };
  }, []);
  // Declared after the mount effect, so on the first render the loader exists by the time it runs.
  const joined = tokens.map(t => (t === null ? '-' : `${chartKey(t.req)}|${t.version}`)).join('\n');
  useEffect(() => loader.current?.update(tokens), [joined]);
  return { loads, lastLoad: pane => loader.current?.lastLoad(pane) ?? 0 };
}
