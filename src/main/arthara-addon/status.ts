// The add-on's state, as the app knows it: read from the relay at start, every 6 hours and whenever Settings looks, and
// every 10 seconds for up to 30 minutes after Activate or Renew opened the browser. Every relay answer maps to a state, so
// a failure never throws at a caller. With the developer switch off nothing here calls the relay.
import { addonServes, addonStateOf, type AddonFailure, type AddonState, type AddonView } from '../../shared/arthara-addon';
import { RelayError, type RelayClient } from './relay-client';

const REFRESH_MS = 6 * 3600_000;
/** After an `unreachable` answer the relay is asked again after these waits, the last repeated, until a decisive answer comes. */
const BACKOFF_MS = [60_000, 120_000, 300_000, 900_000];
const POLL_MS = 10_000;
const POLL_FOR_MS = 30 * 60_000;

/** The states a stored decisive state may be: any but `unreachable`. */
const DECISIVE: readonly AddonState[] = ['none', 'linked-unpaid', 'active', 'grace', 'expired', 'licence_required', 'suspended', 'terms'];
const isDecisive = (v: unknown): v is AddonState => (DECISIVE as readonly unknown[]).includes(v);

export type AddonStatus = {
  view(): AddonView;
  /** Whether live data may be served now: the switch is on and the last state that was not `unreachable` is `active` or `grace`. */
  serves(): boolean;
  /**
   * The last state that was not `unreachable` (kept across restarts); `none` while the switch is off. The picks follow this one, so
   * a relay blip or a failed link never moves them, and turning the switch off puts them back.
   */
  decisive(): AddonState;
  refresh(): Promise<AddonView>;
  /** Asks the relay for a checkout link, opens it unchanged, and polls the status until it turns active. */
  activate(): Promise<AddonView>;
  start(): void;
  stop(): void;
};

export type AddonStatusDeps = {
  relay: RelayClient;
  /** Whether the user may link to Arthara: signed in to an account, or holding a stored licence token. */
  canLink: () => boolean;
  enabled: () => boolean;
  now: () => number;
  setTimer: typeof setTimeout;
  openExternal: (url: string) => void;
  onChange: (v: AddonView) => void;
  /** The closing snapshot's status; null while order flow does not come from the add-on. */
  snapshot?: () => AddonView['snapshot'];
  /**
   * Where the last decisive state is kept, so a restart during a relay outage serves as before it. `load` may return anything; what
   * is not a decisive state reads as `none`.
   */
  persist?: { load: () => unknown; save: (s: AddonState) => void };
};

/** The state a relay failure means. Anything the app cannot read is `unreachable`. */
function stateOfError(e: unknown): AddonState {
  if (!(e instanceof RelayError)) return 'unreachable';
  switch (e.code) {
    case 'partner_user_not_linked': return 'none';
    case 'partner_plan_required': return 'expired';
    case 'licence_required': return 'licence_required';
    case 'account_suspended': return 'suspended';
    case 'terms_not_accepted': return 'terms';
    default: return 'unreachable';
  }
}

/** The relay codes that mean it was reached and refused this app's sign-in. */
const REFUSED = new Set(['unauthorized', 'auth', 'http_401', 'http_403']);

/** Why a failure that maps to `unreachable` happened. */
function failureOf(e: unknown): AddonFailure {
  if (!(e instanceof RelayError)) return 'unavailable';
  if (e.code === 'network_error') return 'network';
  return REFUSED.has(e.code) ? 'refused' : 'unavailable';
}

const isPlanStatus = (s: unknown): s is 'active' | 'grace' | 'expired' | 'none' => s === 'active' || s === 'grace' || s === 'expired' || s === 'none';

/** An ISO time as Unix seconds; null when it is not one. */
function isoToUnix(iso: string | null): number | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function createAddonStatus(d: AddonStatusDeps): AddonStatus {
  let state: AddonState = 'none';
  /** The last state that was not `unreachable`: a relay blip, or a restart during one, never takes the data away from a paying user. */
  let decisive: AddonState = 'none';
  try {
    const stored = d.persist?.load();
    if (isDecisive(stored)) decisive = stored;
  } catch {
    // Nothing stored that can be read: `none`.
  }
  /** Why the state is `unreachable`; null in any other state. */
  let failure: AddonFailure | null = null;
  let currentPeriodEnd: number | null = null;
  let autoRenew: boolean | null = null;
  let announced = '';
  /** Bumped by start/stop, each reschedule and each poll, so a timer from before them does nothing. */
  let refreshGen = 0;
  let pollGen = 0;
  /** Whether the refresh timer runs (between start and stop), and the `unreachable` answers in a row since the last decisive one. */
  let looping = false;
  let misses = 0;

  function setDecisive(s: AddonState): void {
    if (s === decisive) return;
    decisive = s;
    try {
      d.persist?.save(s);
    } catch {
      // Kept in memory; the next decisive answer tries to store it again.
    }
  }

  function view(): AddonView {
    const enabled = d.enabled();
    return {
      enabled,
      state: enabled ? state : 'none',
      ...(enabled && state === 'unreachable' && failure !== null ? { failure } : {}),
      currentPeriodEnd: enabled ? currentPeriodEnd : null,
      autoRenew: enabled ? autoRenew : null,
      signedIn: d.canLink(),
      snapshot: enabled ? d.snapshot?.() ?? null : null,
    };
  }

  function changed(): AddonView {
    const v = view();
    const key = JSON.stringify(v);
    if (key !== announced) {
      announced = key;
      d.onChange(v);
    }
    return v;
  }

  function fail(e: unknown): void {
    state = stateOfError(e);
    failure = state === 'unreachable' ? failureOf(e) : null;
    if (state !== 'unreachable') setDecisive(state);
    currentPeriodEnd = null;
    autoRenew = null;
  }

  /**
   * Reads the relay's status. With the switch off it calls nothing, but still tells `onChange` (once per change of the view), so the
   * picks go back and the stream stops (`decisive()` is `none` then).
   */
  async function refresh(): Promise<AddonView> {
    if (!d.enabled()) {
      misses = 0;
      return changed();
    }
    try {
      const s = await d.relay.status();
      if (!isPlanStatus(s.status)) {
        fail(null);
      } else {
        state = addonStateOf({ linked: s.linked === true, status: s.status });
        failure = null;
        setDecisive(state);
        currentPeriodEnd = isoToUnix(s.currentPeriodEnd);
        autoRenew = typeof s.autoRenew === 'boolean' ? s.autoRenew : null;
      }
    } catch (e) {
      fail(e);
    }
    const before = misses;
    misses = state === 'unreachable' ? misses + 1 : 0;
    // The first `unreachable` answer, or the first decisive one after them, sets the wait anew whoever asked.
    if (looping && (before === 0) !== (misses === 0)) scheduleRefresh();
    return changed();
  }

  function schedulePoll(until: number, gen: number): void {
    d.setTimer(() => {
      if (gen !== pollGen) return;
      void refresh().then(v => {
        if (gen !== pollGen) return;
        // Active is done. A state the user must fix elsewhere will not change by waiting.
        if (v.state === 'active' || v.state === 'licence_required' || v.state === 'suspended' || !v.enabled) return;
        if (d.now() < until) schedulePoll(until, gen);
      });
    }, POLL_MS);
  }

  async function activate(): Promise<AddonView> {
    if (!d.enabled()) return view();
    // Said, not stored: a link failure must never take the data away from a user whose plan is paid.
    if (!d.canLink()) return { ...view(), state: 'licence_required' };
    try {
      const { url } = await d.relay.link();
      d.openExternal(url);
    } catch (e) {
      // Shown, never decisive: only the status says whether the add-on serves.
      state = stateOfError(e);
      failure = state === 'unreachable' ? failureOf(e) : null;
      return changed();
    }
    const gen = ++pollGen;
    schedulePoll(d.now() + POLL_FOR_MS, gen);
    return view();
  }

  /** The next refresh: 6 h on, or the backoff while the relay is unreachable. Any timer set before does nothing. */
  function scheduleRefresh(): void {
    const gen = ++refreshGen;
    const wait = misses === 0 ? REFRESH_MS : BACKOFF_MS[Math.min(misses, BACKOFF_MS.length) - 1];
    d.setTimer(() => {
      if (gen !== refreshGen) return;
      void refresh().then(() => { if (gen === refreshGen) scheduleRefresh(); });
    }, wait);
  }

  const decisiveNow = (): AddonState => (d.enabled() ? decisive : 'none');

  return {
    view,
    serves: () => addonServes(decisiveNow()),
    decisive: decisiveNow,
    refresh,
    activate,
    start() {
      looping = true;
      const gen = ++refreshGen;
      void refresh().then(() => { if (gen === refreshGen) scheduleRefresh(); });
    },
    stop() {
      looping = false;
      refreshGen++;
      pollGen++;
    },
  };
}
