import { INDEX_CODE } from '../../shared/data-types';
import type { ChartTf } from '../../shared/ipc';
import { marketOf } from '../../shared/markets';

/**
 * How long the chart tab waits after its code list last changed before it asks for the codes' exact flow, so arrowing through a
 * list asks only for the stocks it stops on: each ask is a metered Market request that cannot be taken back.
 */
export const FLOW_ENSURE_DEBOUNCE_MS = 400;

/** The codes whose exact foreign flow the chart tab should ask for: the IDX stocks (not the index) on a `D` or `W` pane, when a visible Net Foreign indicator is on. No duplicates, pane order. */
export function flowCodes(panes: readonly { code: string; tf: ChartTf }[], indicators: readonly { id: string; hidden?: boolean }[]): string[] {
  if (!indicators.some(i => i.id === 'netForeign' && !i.hidden)) return [];
  const codes = panes.filter(p => (p.tf === 'D' || p.tf === 'W') && marketOf(p.code) === 'IDX' && p.code !== INDEX_CODE).map(p => p.code);
  return [...new Set(codes)];
}
