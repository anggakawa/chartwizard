// Types shared by the main process and the renderer for the paid "Arthara live data" add-on. No imports: the renderer bundles this file.

/** The data relay the add-on talks to. A placeholder; the owner sets the real host. */
export const ADDON_RELAY_URL = 'https://live.codewizard.id';

/** The credit shown wherever add-on data is. */
export const ADDON_ATTRIBUTION = 'Data: Arthara';

export type AddonState = 'none' | 'linked-unpaid' | 'active' | 'grace' | 'expired' | 'licence_required' | 'suspended' | 'terms' | 'unreachable';

/** Why the state is `unreachable`: no answer came, the relay refused this app's sign-in, or the service failed. */
export type AddonFailure = 'network' | 'refused' | 'unavailable';

/** What the renderer shows of the add-on. */
export type AddonView = {
  /** The developer switch. */
  enabled: boolean;
  state: AddonState;
  /** Why the state is `unreachable`; present only then. */
  failure?: AddonFailure;
  currentPeriodEnd: number | null;
  autoRenew: boolean | null;
  /** Whether the user is signed in (an account, or a stored licence token): then the add-on can be linked and renewed. */
  signedIn: boolean;
  /**
   * The closing order-flow snapshot: the last one's date (Unix seconds, WIB midnight of it), and the missed days of the last 30.
   * Null while order flow does not come from the add-on, or the switch is off.
   */
  snapshot: { last: number | null; missed30: number } | null;
};

/** The state a relay `/status` answer means. An account that is not linked is `none` whatever its status. */
export function addonStateOf(status: { linked: boolean; status: 'active' | 'grace' | 'expired' | 'none' }): AddonState {
  if (!status.linked) return 'none';
  return status.status === 'none' ? 'linked-unpaid' : status.status;
}

/** Whether live data is served in the state. */
export function addonServes(state: AddonState): boolean {
  return state === 'active' || state === 'grace';
}
