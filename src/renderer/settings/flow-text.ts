// The status line under Settings → Foreign flow.
import type { FlowView } from '../../shared/foreign-flow';
import { wibDateTime } from '../../shared/live';
import { ymdToIso } from '../format';

export function flowStatusText(v: FlowView): string {
  if (!v.enabled) return 'Off. Chartwizard makes no request to idx.co.id.';
  if (v.wanted === 0) return 'On. Waiting for the first sync.';
  const through = v.through === null ? '' : `, through ${ymdToIso(v.through)}`;
  const last = v.lastAttempt === null ? '' : ` Last attempt ${wibDateTime(v.lastAttempt.at)}: ${v.lastAttempt.message}.`;
  return `${v.stored} of ${v.wanted} days${through}.${last}`;
}
