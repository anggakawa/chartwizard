import { expect, it } from 'vitest';
import { addonText, withStatusSnapshot } from '../../../src/renderer/settings/arthara-addon-text';
import { ADDON_ATTRIBUTION, type AddonState, type AddonView } from '../../../src/shared/arthara-addon';

// 2026-12-31 00:00 UTC is 07:00 WIB that day.
const END = Date.UTC(2026, 11, 31) / 1000;
const view = (o: Partial<AddonView>): AddonView => ({ enabled: true, state: 'none', currentPeriodEnd: null, autoRenew: null, signedIn: true, snapshot: null, ...o });
const STATES: AddonState[] = ['none', 'linked-unpaid', 'active', 'grace', 'expired', 'licence_required', 'suspended', 'terms', 'unreachable'];

it('not active: what it gives, the price and the Activate button', () => {
  for (const state of ['none', 'linked-unpaid'] as const) {
    const t = addonText(view({ state }));
    expect(t.headline).toBe('Rp 250,000 a month, paid to Arthara; payment-method fee extra');
    expect(t.detail).toContain('Live chart, order book, tape and quotes, broker summary, exact foreign flow and order flow, with no API key.');
    expect(t.detail).not.toContain('ChartWizard Pro');
    expect(t.button).toBe('Activate Arthara data');
  }
});

it('not active without a sign-in has no button', () => {
  expect(addonText(view({ state: 'none', signedIn: false })).button).toBeNull();
});

it('active: the date, renewal and where to manage it', () => {
  const t = addonText(view({ state: 'active', currentPeriodEnd: END, autoRenew: true }));
  expect(t.headline).toBe('Active until 2026-12-31');
  expect(t.detail).toContain('Renews automatically');
  expect(t.detail).toContain('Manage in your Arthara account');
  expect(t.button).toBeNull();
  expect(addonText(view({ state: 'active', currentPeriodEnd: END, autoRenew: false })).detail).toContain('Renewal off');
});

it('lapsed sign-in with the add-on active', () => {
  const t = addonText(view({ state: 'active', currentPeriodEnd: END, signedIn: false }));
  expect(t.headline).toBe('Arthara data stays on until 2026-12-31.');
  expect(t.button).toBeNull();
});

it('grace and expired offer Renew', () => {
  expect(addonText(view({ state: 'grace' }))).toMatchObject({ headline: 'Your Arthara data plan is unpaid — renew to keep it', button: 'Renew Arthara data' });
  expect(addonText(view({ state: 'expired' }))).toMatchObject({ headline: 'Your Arthara data plan has ended', button: 'Renew Arthara data' });
  expect(addonText(view({ state: 'expired', signedIn: false })).button).toBeNull();
});

it('says sign in, not Pro', () => {
  const t = addonText(view({ state: 'licence_required', signedIn: false }));
  expect(t.headline).toBe('Sign in to use Arthara Live data');
  expect(t.detail).toBe(ADDON_ATTRIBUTION);
  expect(t.button).toBeNull();
});

it('errors in plain words', () => {
  expect(addonText(view({ state: 'terms' })).headline).toBe('Finish activation on Arthara');
  expect(addonText(view({ state: 'suspended' })).headline).toBe('Arthara has paused this account. Contact support');
  expect(addonText(view({ state: 'licence_required' })).headline).toBe('Sign in to use Arthara Live data');
  expect(addonText(view({ state: 'unreachable' })).headline).toMatch(/reach/i);
});

it('an unreachable card says why, and never "could not reach" when the service refused', () => {
  expect(addonText(view({ state: 'unreachable', failure: 'network' })).headline)
    .toBe('Could not reach the data service. Check your internet connection and try again.');
  const refused = addonText(view({ state: 'unreachable', failure: 'refused' })).headline;
  expect(refused).toBe('The data service did not accept this app\'s sign-in. Sign in again, or contact support if it keeps happening.');
  expect(refused).not.toMatch(/reach/i);
  expect(addonText(view({ state: 'unreachable', failure: 'unavailable' })).headline)
    .toBe('The data service is not available right now. Try again later.');
});

it('the order-flow snapshot line, only while order flow comes from the add-on', () => {
  // 2026-12-04 00:00 WIB.
  const last = Date.UTC(2026, 11, 3, 17) / 1000;
  expect(addonText(view({ state: 'active', snapshot: { last, missed30: 2 } })).snapshot)
    .toBe('Order flow: last snapshot 2026-12-04, 2 missed days in the last 30');
  expect(addonText(view({ state: 'active', snapshot: { last: null, missed30: 0 } })).snapshot)
    .toBe('Order flow: last snapshot none, 0 missed days in the last 30');
  expect(addonText(view({ state: 'active', snapshot: { last, missed30: 1 } })).snapshot)
    .toBe('Order flow: last snapshot 2026-12-04, 1 missed day in the last 30');
  expect(addonText(view({ state: 'active', snapshot: null })).snapshot).toBeNull();
});

it('the snapshot line follows the pushed status once it carries one', () => {
  const v = view({ state: 'active', snapshot: { last: null, missed30: 0 } });
  expect(withStatusSnapshot(v, undefined)).toBe(v);
  expect(withStatusSnapshot(v, {})).toBe(v);
  expect(withStatusSnapshot(v, { addonSnapshot: { last: 5, missed30: 1 } }).snapshot).toEqual({ last: 5, missed30: 1 });
  expect(withStatusSnapshot(v, { addonSnapshot: null }).snapshot).toBeNull();
});

it('every view carries the attribution and no Pro wording', () => {
  for (const state of STATES) {
    for (const signedIn of [true, false]) {
      const t = addonText(view({ state, signedIn, currentPeriodEnd: END }));
      const text = `${t.headline} ${t.detail}`;
      expect(text, `${state} signedIn=${signedIn}`).toContain(ADDON_ATTRIBUTION);
      expect(text, `${state} signedIn=${signedIn}`).not.toContain('ChartWizard Pro');
    }
  }
});
