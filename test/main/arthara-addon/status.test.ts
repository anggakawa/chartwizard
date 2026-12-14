import { beforeEach, expect, it, vi } from 'vitest';
import { createAddonStatus, type AddonStatusDeps } from '../../../src/main/arthara-addon/status';
import { RelayError, type RelayClient } from '../../../src/main/arthara-addon/relay-client';
import { createAddonStreamController } from '../../../src/main/arthara-addon/stream-controller';
import { createAddonSwitcher } from '../../../src/main/arthara-addon/switch';
import { openDb } from '../../../src/main/db/open';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { KEYS } from '../../../src/main/settings-keys';
import type { AddonView } from '../../../src/shared/arthara-addon';
import { fakeSafe } from '../../helpers/fake-safe';

const URL_WITH_HASH = 'https://arthara.example/partner/link?x=1#one-time-token';
const END = '2026-12-31T00:00:00.000Z';
const ACTIVE = { linked: true, status: 'active', currentPeriodEnd: END, autoRenew: true };
const UNPAID = { linked: true, status: 'none', currentPeriodEnd: null, autoRenew: null };

let relay: { link: ReturnType<typeof vi.fn>; status: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
let timers: { fn: () => void; ms: number }[];
let clock: number;
let signedIn: boolean;
let enabled: boolean;
let opened: string[];
let changes: AddonView[];

beforeEach(() => {
  relay = { link: vi.fn(async () => ({ url: URL_WITH_HASH, expiresAt: '2026-12-04T01:00:00Z' })), status: vi.fn(async () => ACTIVE), get: vi.fn() };
  timers = [];
  clock = Date.UTC(2026, 11, 4);
  signedIn = true;
  enabled = true;
  opened = [];
  changes = [];
});

function deps(): AddonStatusDeps {
  return {
    relay: relay as unknown as RelayClient,
    canLink: () => signedIn,
    enabled: () => enabled,
    now: () => clock,
    setTimer: ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length as unknown as ReturnType<typeof setTimeout>; }) as unknown as typeof setTimeout,
    openExternal: u => { opened.push(u); },
    onChange: v => changes.push(v),
  };
}
function make() {
  return createAddonStatus(deps());
}

/** Fires the newest pending timer and lets its async work finish. */
async function fire(): Promise<number> {
  const t = timers.pop();
  if (!t) throw new Error('no timer pending');
  t.fn();
  await new Promise(r => setImmediate(r));
  return t.ms;
}

it('refresh reads the relay status into the view', async () => {
  const a = make();
  const v = await a.refresh();
  expect(v).toMatchObject({ enabled: true, state: 'active', autoRenew: true, signedIn: true, currentPeriodEnd: Date.parse(END) / 1000, snapshot: null });
  expect(a.serves()).toBe(true);
  expect(changes.length).toBe(1);
});

it('the view carries the order-flow snapshot status, and none while the switch is off', async () => {
  const snap = { last: 1_764_781_200, missed30: 3 };
  const a = createAddonStatus({
    relay: relay as unknown as RelayClient, canLink: () => signedIn, enabled: () => enabled, now: () => clock,
    setTimer: (() => 0) as unknown as typeof setTimeout, openExternal: () => {}, onChange: () => {}, snapshot: () => snap,
  });
  expect(a.view().snapshot).toEqual(snap);
  enabled = false;
  expect(a.view().snapshot).toBeNull();
});

it('maps every relay error to a state', async () => {
  const cases: [RelayError, string][] = [
    [new RelayError('partner_user_not_linked', 404), 'none'],
    [new RelayError('partner_user_not_linked', 403), 'none'],
    [new RelayError('partner_plan_required', 402), 'expired'],
    [new RelayError('licence_required', 0), 'licence_required'],
    [new RelayError('account_suspended', 403), 'suspended'],
    [new RelayError('terms_not_accepted', 403), 'terms'],
    [new RelayError('network_error', 0), 'unreachable'],
    [new RelayError('relay_unavailable', 503), 'unreachable'],
    [new RelayError('unauthorized', 401), 'unreachable'],
    [new RelayError('http_500', 500), 'unreachable'],
    [new RelayError('something_new', 418), 'unreachable'],
  ];
  for (const [err, state] of cases) {
    relay.status.mockRejectedValueOnce(err);
    expect((await make().refresh()).state, `${err.code} ${err.status}`).toBe(state);
  }
});

it('an unreachable view says why: no connection, refused, or the service is down', async () => {
  const cases: [unknown, string][] = [
    [new RelayError('network_error', 0), 'network'],
    [new RelayError('unauthorized', 401), 'refused'],
    [new RelayError('http_401', 401), 'refused'],
    [new RelayError('device_limit', 409), 'unavailable'],
    [new RelayError('relay_unavailable', 503), 'unavailable'],
    [new RelayError('http_500', 500), 'unavailable'],
    [new RelayError('something_new', 418), 'unavailable'],
    [new Error('boom'), 'unavailable'],
  ];
  for (const [err, failure] of cases) {
    relay.status.mockRejectedValueOnce(err);
    expect((await make().refresh()).failure, String(err)).toBe(failure);
  }
});

it('a decisive answer drops the reason', async () => {
  const s = make();
  relay.status.mockRejectedValueOnce(new RelayError('unauthorized', 401));
  expect((await s.refresh()).failure).toBe('refused');
  relay.status.mockRejectedValueOnce(new RelayError('partner_plan_required', 402));
  const v = await s.refresh();
  expect(v.state).toBe('expired');
  expect(v.failure).toBeUndefined();
});

it('a failed link that is refused says so', async () => {
  relay.link.mockRejectedValueOnce(new RelayError('unauthorized', 401));
  const v = await make().activate();
  expect(v.state).toBe('unreachable');
  expect(v.failure).toBe('refused');
});

it('an unknown status string is unreachable', async () => {
  relay.status.mockResolvedValueOnce({ linked: true, status: 'weird', currentPeriodEnd: null, autoRenew: null });
  expect((await make().refresh()).state).toBe('unreachable');
});

it('linked-unpaid and a bad period end', async () => {
  relay.status.mockResolvedValueOnce({ linked: true, status: 'none', currentPeriodEnd: 'not a date', autoRenew: null });
  expect(await make().refresh()).toMatchObject({ state: 'linked-unpaid', currentPeriodEnd: null });
});

it('no relay call when the developer switch is off', async () => {
  enabled = false;
  const a = make();
  a.start();
  expect((await a.refresh()).enabled).toBe(false);
  expect((await a.activate()).enabled).toBe(false);
  expect(a.serves()).toBe(false);
  expect(relay.status).not.toHaveBeenCalled();
  expect(relay.link).not.toHaveBeenCalled();
  expect(opened).toEqual([]);
});

it('activate opens the link URL unchanged including the # part', async () => {
  await make().activate();
  expect(opened).toEqual([URL_WITH_HASH]);
});

it('links for a signed-in account without Pro', async () => {
  const s = createAddonStatus({ ...deps(), canLink: () => true });
  await s.activate();
  expect(relay.link).toHaveBeenCalled();
});

it('asks to sign in when there is no account and no licence', async () => {
  const s = createAddonStatus({ ...deps(), canLink: () => false });
  expect((await s.activate()).state).toBe('licence_required');
});

it('activate without a sign-in answers licence_required without a relay call', async () => {
  signedIn = false;
  const v = await make().activate();
  expect(v.state).toBe('licence_required');
  expect(relay.link).not.toHaveBeenCalled();
  expect(opened).toEqual([]);
});

it('a failed link maps its error and opens nothing', async () => {
  relay.link.mockRejectedValueOnce(new RelayError('account_suspended', 403));
  expect((await make().activate()).state).toBe('suspended');
  expect(opened).toEqual([]);
});

it('polls every 10 s up to 30 min and stops on active', async () => {
  relay.status.mockResolvedValue(UNPAID);
  const a = make();
  await a.activate();
  expect(timers.map(t => t.ms)).toEqual([10_000]);
  clock += 10_000;
  expect(await fire()).toBe(10_000);
  expect(relay.status).toHaveBeenCalledTimes(1);
  expect(timers.map(t => t.ms)).toEqual([10_000]);

  relay.status.mockResolvedValue(ACTIVE);
  clock += 10_000;
  await fire();
  expect(a.view().state).toBe('active');
  expect(timers.length).toBe(0);
});

it('stops polling after 30 minutes', async () => {
  relay.status.mockResolvedValue(UNPAID);
  const a = make();
  await a.activate();
  clock += 30 * 60_000;
  await fire();
  expect(timers.length).toBe(0);
});

it('plan ended does not loop', async () => {
  relay.status.mockRejectedValue(new RelayError('partner_plan_required', 402));
  const a = make();
  a.start();
  await vi.waitFor(() => expect(a.view().state).toBe('expired'));
  expect(relay.status).toHaveBeenCalledTimes(1);
  // Only the 6 h refresh is pending.
  expect(timers.map(t => t.ms)).toEqual([6 * 3600_000]);
  expect(relay.status).toHaveBeenCalledTimes(1);
  await fire();
  expect(relay.status).toHaveBeenCalledTimes(2);
});

it('start refreshes, then every 6 h; stop ends it', async () => {
  const a = make();
  a.start();
  await vi.waitFor(() => expect(a.view().state).toBe('active'));
  expect(timers.map(t => t.ms)).toEqual([6 * 3600_000]);
  a.stop();
  await fire();
  expect(relay.status).toHaveBeenCalledTimes(1);
});

it('view follows the switch and the sign-in live', async () => {
  const a = make();
  await a.refresh();
  signedIn = false;
  expect(a.view().signedIn).toBe(false);
  enabled = false;
  expect(a.view().enabled).toBe(false);
  expect(a.serves()).toBe(false);
});

it('serves() stays true through an unreachable refresh after active', async () => {
  const a = make();
  await a.refresh();
  relay.status.mockRejectedValue(new RelayError('network_error', 0));
  const v = await a.refresh();
  expect(v.state).toBe('unreachable');
  expect(a.serves()).toBe(true);
});

it('serves() stays false through an unreachable refresh after expired', async () => {
  const a = make();
  relay.status.mockResolvedValue({ linked: true, status: 'expired', currentPeriodEnd: null, autoRenew: null });
  await a.refresh();
  relay.status.mockRejectedValue(new RelayError('network_error', 0));
  const v = await a.refresh();
  expect(v.state).toBe('unreachable');
  expect(a.serves()).toBe(false);
});

it('serves() after restart during an outage uses the persisted decisive state', async () => {
  let saved: string | null = null;
  const persist = { load: () => saved, save: (s: string) => { saved = s; } };
  const first = createAddonStatus({ ...deps(), persist });
  await first.refresh();
  expect(saved).toBe('active');
  // The app restarts while the relay is down.
  relay.status.mockRejectedValue(new RelayError('network_error', 0));
  const second = createAddonStatus({ ...deps(), persist });
  expect(second.serves()).toBe(true);
  expect((await second.refresh()).state).toBe('unreachable');
  expect(second.serves()).toBe(true);
  expect(saved).toBe('active');
  // An unreadable stored value is no state.
  saved = 'unreachable';
  expect(createAddonStatus({ ...deps(), persist }).serves()).toBe(false);
  saved = 'nonsense';
  expect(createAddonStatus({ ...deps(), persist }).serves()).toBe(false);
});

it('unreachable re-checks on the short backoff', async () => {
  relay.status.mockRejectedValue(new RelayError('network_error', 0));
  const a = make();
  a.start();
  await vi.waitFor(() => expect(a.view().state).toBe('unreachable'));
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) waits.push(await fire());
  expect(waits).toEqual([60_000, 120_000, 300_000, 900_000, 900_000]);
  // A decisive answer goes back to the 6 h cadence.
  relay.status.mockResolvedValue(ACTIVE);
  await fire();
  expect(a.view().state).toBe('active');
  expect(timers.map(t => t.ms)).toEqual([6 * 3600_000]);
  // An unreachable answer from a refresh of its own (Settings looking) brings the short re-check in.
  relay.status.mockRejectedValue(new RelayError('network_error', 0));
  await a.refresh();
  expect(timers.at(-1)?.ms).toBe(60_000);
  expect(await fire()).toBe(60_000);
  expect(timers.at(-1)?.ms).toBe(120_000);
  a.stop();
});

it('switch off restores the picks and stops the stream', async () => {
  const db = openDb(':memory:');
  setSetting(db, KEYS.extraSource, 'invezgo');
  const switchPicks = createAddonSwitcher(db, fakeSafe, 'none');
  let streams = 0, open = false;
  const stream = createAddonStreamController({
    serves: () => a.serves(),
    open: () => { streams++; open = true; return { want: () => {}, close: () => { open = false; }, connected: () => open }; },
    feed: { frame: () => {}, keep: () => [], reset: () => {} },
    clearStore: () => {}, beforeStop: () => {}, onEnded: () => {},
  });
  const a = createAddonStatus({ ...deps(), onChange: () => { switchPicks(a.decisive()); stream.sync(); } });
  await a.refresh();
  expect(getSetting(db, KEYS.extraSource)).toBe('artharaAddon');
  expect(open).toBe(true);
  // The developer switch goes off while the app runs: the next refresh puts the picks back and the stream goes.
  enabled = false;
  await a.refresh();
  expect(getSetting(db, KEYS.extraSource)).toBe('invezgo');
  expect(getSetting(db, KEYS.artharaAddonPrevious)).toBeNull();
  expect(open).toBe(false);
  expect(relay.status).toHaveBeenCalledTimes(1);
  // Idempotent: with no record nothing more happens.
  await a.refresh();
  expect(getSetting(db, KEYS.extraSource)).toBe('invezgo');
  // On again, and then a fresh start with the switch off restores the same way.
  enabled = true;
  await a.refresh();
  expect(getSetting(db, KEYS.extraSource)).toBe('artharaAddon');
  expect(streams).toBe(2);
  enabled = false;
  const restarted = createAddonSwitcher(db, fakeSafe, 'none');
  const b = createAddonStatus({ ...deps(), onChange: () => restarted(b.decisive()) });
  b.start();
  await vi.waitFor(() => expect(getSetting(db, KEYS.extraSource)).toBe('invezgo'));
  b.stop();
});

it('a failed link changes what is shown, never what serves', async () => {
  const a = make();
  await a.refresh();
  relay.link.mockRejectedValueOnce(new RelayError('licence_required', 0));
  expect((await a.activate()).state).toBe('licence_required');
  expect(a.serves()).toBe(true);
  expect(a.decisive()).toBe('active');
  relay.link.mockRejectedValueOnce(new RelayError('partner_plan_required', 402));
  await a.activate();
  expect(a.serves()).toBe(true);
});
