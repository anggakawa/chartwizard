import { describe, expect, it } from 'vitest';
import type { LicenseError, LicenseResult, LicenseState, LicenseView } from '../../../src/shared/license';
import { errorLine, stateLine, unixToIso } from '../../../src/renderer/settings/license-text';

const at = (iso: string) => Date.parse(iso) / 1000;

const view = (over: Partial<LicenseView>): LicenseView =>
  ({ state: 'none', email: null, plan: null, paidUntil: null, validUntil: null, deviceId: 'dev-1', key: null, ...over });

type Failure = Extract<LicenseResult, { ok: false }>;
const failure = (error: LicenseError, over: Partial<Failure> = {}): Failure => ({ ok: false, error, license: view({}), ...over });

describe('unixToIso', () => {
  it('formats the WIB date', () => {
    expect(unixToIso(at('2026-11-23T20:00:00Z'))).toBe('2026-11-24');
  });

  it('stays on the same WIB day up to 16:59 UTC', () => {
    expect(unixToIso(at('2026-11-23T16:59:59Z'))).toBe('2026-11-23');
    expect(unixToIso(at('2026-11-23T17:00:00Z'))).toBe('2026-11-24');
  });

  it('pads the month and day', () => {
    expect(unixToIso(at('2026-01-05T00:00:00Z'))).toBe('2026-01-05');
  });
});

describe('stateLine', () => {
  const paid = at('2026-11-23T20:00:00Z');
  const valid = at('2026-11-30T20:00:00Z');

  it('describes the free tier for none and invalid', () => {
    const free = 'Free: charts, the daily and weekly Scanner, Screener, Sectors and Broker flow.';
    expect(stateLine(view({ state: 'none' }))).toBe(free);
    expect(stateLine(view({ state: 'invalid' }))).toBe(free);
  });

  it('names the plan and paid date when active', () => {
    expect(stateLine(view({ state: 'active', plan: 'yearly', paidUntil: paid }))).toBe('Pro (yearly) until 2026-11-24.');
    expect(stateLine(view({ state: 'active', plan: 'monthly', paidUntil: paid }))).toBe('Pro (monthly) until 2026-11-24.');
  });

  it('gives the renew-by date in grace', () => {
    expect(stateLine(view({ state: 'grace', plan: 'monthly', paidUntil: paid, validUntil: valid })))
      .toBe('Pro ended on 2026-11-24. Renew before 2026-12-01 to keep it.');
  });

  it('says when Pro ended once expired', () => {
    expect(stateLine(view({ state: 'expired', plan: 'monthly', paidUntil: paid, validUntil: valid }))).toBe('Pro ended on 2026-11-24.');
  });

  it('asks for a clock fix', () => {
    expect(stateLine(view({ state: 'clock' }))).toBe("Your PC's clock looks wrong. Correct it, then choose Refresh.");
  });

  it('falls back to the free line when a needed date is missing', () => {
    const free = 'Free: charts, the daily and weekly Scanner, Screener, Sectors and Broker flow.';
    const needing: LicenseState[] = ['active', 'grace', 'expired'];
    for (const state of needing) expect(stateLine(view({ state, plan: 'monthly', paidUntil: null, validUntil: valid }))).toBe(free);
    expect(stateLine(view({ state: 'grace', plan: 'monthly', paidUntil: paid, validUntil: null }))).toBe(free);
  });
});

describe('errorLine', () => {
  it('words each server error', () => {
    expect(errorLine(failure('key_not_found')))
      .toBe("That licence key wasn't found. Check it, or activate with the email and order ID from your Lynk receipt.");
    expect(errorLine(failure('order_not_found'))).toBe(
      "No paid order matches that email and order ID. Copy both from your Lynk receipt; if you've just paid, wait a minute and try again.",
    );
    expect(errorLine(failure('revoked'))).toBe('This licence has been cancelled. Contact support.');
    expect(errorLine(failure('device_limit'))).toBe('This licence is active on 3 PCs. Release one to use it here.');
    expect(errorLine(failure('unknown_device'))).toBe('This device is no longer on the licence. Activate this PC again.');
    expect(errorLine(failure('rate_limited'))).toBe('Too many attempts. Wait a few minutes and try again.');
    expect(errorLine(failure('bad_request'))).toBe('Enter the email and order ID from your Lynk receipt, or a licence key.');
    expect(errorLine(failure('bad_token'))).toBe("The licence server sent a licence this app can't verify. Update Chartwizard or contact support.");
  });

  it('gives the retry date for the swap limit, or a general wording without one', () => {
    expect(errorLine(failure('swap_limit', { retryAt: at('2026-11-23T20:00:00Z') }))).toBe('Swap limit reached. Try again on 2026-11-24.');
    expect(errorLine(failure('swap_limit'))).toBe('Swap limit reached. Try again later.');
  });

  it('says Pro keeps working offline only while the licence is Pro and has a valid-until date', () => {
    const valid = at('2026-11-30T20:00:00Z');
    const withPro = (state: LicenseState, validUntil: number | null) => failure('network_error', { license: view({ state, validUntil }) });
    expect(errorLine(withPro('active', valid))).toBe("Can't reach the licence server. Pro keeps working until 2026-12-01.");
    expect(errorLine(withPro('grace', valid))).toBe("Can't reach the licence server. Pro keeps working until 2026-12-01.");
    const without = "Can't reach the licence server. Check your internet connection and try again.";
    expect(errorLine(withPro('active', null))).toBe(without);
    expect(errorLine(withPro('expired', valid))).toBe(without);
    expect(errorLine(withPro('none', null))).toBe(without);
  });
});

describe('developer wording', () => {
  const paid = at('2026-11-23T20:00:00Z');

  it('names the developer plan when it is active', () => {
    expect(stateLine(view({ state: 'active', plan: 'developer', paidUntil: paid })))
      .toBe('Developer plan: every Pro feature until 2026-11-24.');
  });

  it('explains a closed developer plan', () => {
    expect(errorLine(failure('developer_closed'))).toBe('The developer plan is closed right now. Buy a licence, or ask for a key.');
  });
});
