import { expect, it } from 'vitest';
import type { SyncRunRow, SyncStatus } from '../../src/main/db/sync-runs';
import { bannerFor, noTokenText } from '../../src/main/status';
import type { LicenseStatus } from '../../src/shared/license';

const ISO = '2026-10-12T11:00:00.000Z';
const ACTIVE: LicenseStatus = { state: 'active', paidUntil: null };
const run = (status: SyncStatus): SyncRunRow => ({ id: 1, kind: 'daily', started: ISO, finished: ISO, apiCalls: 1, status, message: 'm' });

it('a data notice not agreed to comes before everything else', () => {
  expect(bannerFor({ providerName: 'Yahoo Finance', needsToken: false, hasToken: true, noticeAccepted: false, lastRun: run('auth_error'), latestDate: 20261009, license: ACTIVE }))
    .toEqual({ kind: 'notice', text: 'Agree to the Yahoo Finance data notice in Settings to download data.' });
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, noticeAccepted: false, lastRun: null, latestDate: null, license: ACTIVE })?.kind).toBe('notice');
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, noticeAccepted: true, lastRun: null, latestDate: null, license: ACTIVE })?.kind).toBe('no_token');
});
it('a missing token comes first', () => {
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, lastRun: run('auth_error'), latestDate: 20261009, license: ACTIVE }))
    .toEqual({ kind: 'no_token', text: 'Add your EODHD API token in Settings to download data.' });
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, lastRun: run('network_error'), latestDate: 20261009, license: ACTIVE })?.kind).toBe('no_token');
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, lastRun: null, latestDate: null, license: ACTIVE })?.kind).toBe('no_token');
});
it('the no-token text is exported once for the controller to reuse, named after the provider', () => {
  expect(noTokenText('Acme')).toBe('Add your Acme API token in Settings to download data.');
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, lastRun: null, latestDate: null, license: ACTIVE })?.text).toBe(noTokenText('EODHD'));
});
it('401/403 shows the token banner', () => {
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run('auth_error'), latestDate: 20261009, license: ACTIVE })).toEqual({ kind: 'auth',
    text: 'EODHD rejected the API token, or your plan does not include this endpoint. Update the token in Settings.' });
});
it('a network error shows the offline banner with the stored date', () => {
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run('network_error'), latestDate: 20261009, license: ACTIVE })).toEqual({ kind: 'offline', text: 'Offline — data up to 2026-10-09.' });
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run('network_error'), latestDate: null, license: ACTIVE })?.text).toBe('Offline — no data stored yet.');
});
it('any other outcome shows no banner', () => {
  for (const s of ['ok', 'partial', 'failed', 'running', 'interrupted'] as const) expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run(s), latestDate: 20261009, license: ACTIVE })).toBeNull();
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: null, latestDate: null, license: ACTIVE })).toBeNull();
});
// 12:00 WIB on 2026-11-23 (05:00 UTC), as Unix seconds.
const GRACE: LicenseStatus = { state: 'grace', paidUntil: Date.UTC(2026, 10, 23, 5) / 1000 };
it('a Pro plan past its paid date shows the grace banner', () => {
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: null, latestDate: 20261009, license: GRACE }))
    .toEqual({ kind: 'grace', text: 'Your Pro plan ended on 2026-11-23. Renew to keep it.' });
});
it('the other problems outrank the grace banner', () => {
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: false, lastRun: null, latestDate: null, license: GRACE })?.kind).toBe('no_token');
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run('auth_error'), latestDate: 20261009, license: GRACE })?.kind).toBe('auth');
  expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: run('network_error'), latestDate: 20261009, license: GRACE })?.kind).toBe('offline');
});
it('no grace banner without a grace state or a paid date', () => {
  for (const license of [ACTIVE, { state: 'expired', paidUntil: 1 }, { state: 'grace', paidUntil: null }] as LicenseStatus[]) {
    expect(bannerFor({ providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: null, latestDate: 20261009, license })).toBeNull();
  }
});
it('a provider that needs no token never asks for one, and its 401/403 banner does not blame a token', () => {
  expect(bannerFor({ providerName: 'Yahoo Finance', needsToken: false, hasToken: true, lastRun: run('auth_error'), latestDate: 20261009, license: ACTIVE })).toEqual({ kind: 'auth',
    text: 'Yahoo Finance refused the requests. Try Sync now again later, or switch the data provider in Settings.' });
});

const BASE = { providerName: 'EODHD', needsToken: true, hasToken: true, lastRun: null, latestDate: 20261009 } as const;
it('the add-on banner shows for grace and expired only', () => {
  expect(bannerFor({ ...BASE, license: ACTIVE, addon: 'grace' })).toEqual({ kind: 'addon', text: 'Your Arthara data plan is unpaid — renew to keep it' });
  expect(bannerFor({ ...BASE, license: ACTIVE, addon: 'expired' })).toEqual({ kind: 'addon', text: 'Your Arthara data plan has ended' });
  for (const addon of [null, 'none', 'linked-unpaid', 'active', 'licence_required', 'suspended', 'terms', 'unreachable'] as const) {
    expect(bannerFor({ ...BASE, license: ACTIVE, addon })).toBeNull();
  }
  expect(bannerFor({ ...BASE, license: ACTIVE })).toBeNull();
});
it('the add-on banner is below every other banner', () => {
  const addon = 'expired';
  expect(bannerFor({ ...BASE, license: ACTIVE, noticeAccepted: false, addon })?.kind).toBe('notice');
  expect(bannerFor({ ...BASE, license: ACTIVE, hasToken: false, addon })?.kind).toBe('no_token');
  expect(bannerFor({ ...BASE, license: ACTIVE, lastRun: run('auth_error'), addon })?.kind).toBe('auth');
  expect(bannerFor({ ...BASE, license: ACTIVE, lastRun: run('network_error'), addon })?.kind).toBe('offline');
  expect(bannerFor({ ...BASE, license: GRACE, addon })?.kind).toBe('grace');
});
