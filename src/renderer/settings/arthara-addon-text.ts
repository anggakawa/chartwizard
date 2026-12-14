// The wording of the Settings → Arthara live data block. Pure: no DOM, no window.idx.
import { ADDON_ATTRIBUTION, type AddonView } from '../../shared/arthara-addon';
import { unixToIso } from './license-text';

export type AddonText = {
  headline: string; detail: string; button: 'Activate Arthara data' | 'Renew Arthara data' | null;
  /** The closing order-flow snapshot's line; null while order flow does not come from the add-on. */
  snapshot: string | null;
};

const PRICE = 'Rp 250,000 a month, paid to Arthara; payment-method fee extra';
/** What the add-on gives (spec §1 and §6.7), shown while it is not active. */
const GIVES = 'Live chart, order book, tape and quotes, broker summary, exact foreign flow and order flow, with no API key.';

/** The unreachable headline for each reason; `default` when the view carries none. */
const UNREACHABLE = {
  network: 'Could not reach the data service. Check your internet connection and try again.',
  refused: 'The data service did not accept this app\'s sign-in. Sign in again, or contact support if it keeps happening.',
  unavailable: 'The data service is not available right now. Try again later.',
  default: 'Could not reach the data service. Try again later.',
} as const;

/** The headline and detail for the add-on's view, the button it offers (none when the user is not signed in), and the snapshot line. */
export function addonText(v: AddonView): AddonText {
  const s = v.snapshot;
  const missed = `${s?.missed30} missed ${s?.missed30 === 1 ? 'day' : 'days'}`;
  const snapshot = s === null ? null : `Order flow: last snapshot ${s.last === null ? 'none' : unixToIso(s.last)}, ${missed} in the last 30`;
  return { ...stateText(v), snapshot };
}

/** The view with the snapshot status the pushed app status carries, which follows each pass; the view as it is while it carries none. */
export function withStatusSnapshot(v: AddonView, status: { addonSnapshot?: AddonView['snapshot'] } | null | undefined): AddonView {
  return status?.addonSnapshot === undefined ? v : { ...v, snapshot: status.addonSnapshot };
}

function stateText(v: AddonView): Omit<AddonText, 'snapshot'> {
  const until = v.currentPeriodEnd === null ? null : unixToIso(v.currentPeriodEnd);
  const done = (headline: string, detail: string, button: AddonText['button']): Omit<AddonText, 'snapshot'> => ({
    headline,
    detail: detail === '' ? ADDON_ATTRIBUTION : `${detail} ${ADDON_ATTRIBUTION}`,
    button: v.signedIn ? button : null,
  });
  switch (v.state) {
    case 'active': {
      if (!v.signedIn) {
        return { headline: `Arthara data stays on until ${until ?? '?'}.`, detail: ADDON_ATTRIBUTION, button: null };
      }
      const renew = v.autoRenew === null ? '' : v.autoRenew ? 'Renews automatically. ' : 'Renewal off. ';
      return done(`Active until ${until ?? '?'}`, `${renew}Manage in your Arthara account.`, null);
    }
    case 'grace':
      return done('Your Arthara data plan is unpaid — renew to keep it', '', 'Renew Arthara data');
    case 'expired':
      return done('Your Arthara data plan has ended', '', 'Renew Arthara data');
    case 'terms':
      return done('Finish activation on Arthara', '', 'Activate Arthara data');
    case 'suspended':
      return done('Arthara has paused this account. Contact support', '', null);
    case 'licence_required':
      return done('Sign in to use Arthara Live data', '', null);
    case 'unreachable':
      return done(UNREACHABLE[v.failure ?? 'default'], '', null);
    case 'none':
    case 'linked-unpaid':
      return done(PRICE, GIVES, 'Activate Arthara data');
  }
}
