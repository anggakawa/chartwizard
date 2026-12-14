// Why the Broker flow tab has nothing to show. Pure: no DOM, no window.idx.
import type { RotationUnavailable } from '../../shared/broker-rotation';
import { EXTRA_SOURCE_NAMES, extraSourceCredit, type ExtraSource } from '../../shared/invezgo';

/** The credit under the tab's figures: Arthara's data says so, by either path. Empty for Invezgo's. */
export const rotationCredit = (source: ExtraSource | undefined): string => extraSourceCredit(source);

/** Why the tab has nothing to show, naming the active extra-data source. */
export function unavailableText(state: RotationUnavailable['state'], source: ExtraSource = 'arthara'): string {
  const name = EXTRA_SOURCE_NAMES[source];
  if (source === 'artharaAddon') {
    return state === 'noKey' ? 'Broker flow reads the broker summary the Arthara add-on serves. Activate the add-on in Settings.'
      : 'No broker rows are stored yet. The add-on fills them as it serves.';
  }
  if (state === 'noKey') return `Broker flow reads the broker summary ${name} publishes. Add your ${name} key to collect it.`;
  if (source === 'invezgo') {
    return state === 'off' ? 'Broker data is switched off. Turn on daily collection under Invezgo to collect it.'
      : 'No broker rows are stored yet. They arrive with the next Invezgo run.';
  }
  return state === 'off' ? 'Broker data is switched off. Choose a Brokers mode under Arthara to collect it.'
    : 'No broker rows are stored yet. They arrive with the next Arthara run; a mode that sweeps the market (Weekly, Liquid daily or Daily) is what fills this tab.';
}
