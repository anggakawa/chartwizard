import { describe, expect, it } from 'vitest';
import { addonServes, addonStateOf, type AddonState } from '../../src/shared/arthara-addon';

describe('addonStateOf', () => {
  it('maps a linked account by its subscription status', () => {
    expect(addonStateOf({ linked: true, status: 'active' })).toBe('active');
    expect(addonStateOf({ linked: true, status: 'grace' })).toBe('grace');
    expect(addonStateOf({ linked: true, status: 'expired' })).toBe('expired');
    expect(addonStateOf({ linked: true, status: 'none' })).toBe('linked-unpaid');
  });

  it('is none for an account that is not linked, whatever the status', () => {
    for (const status of ['active', 'grace', 'expired', 'none'] as const) {
      expect(addonStateOf({ linked: false, status })).toBe('none');
    }
  });
});

describe('addonServes', () => {
  it('serves live data only while active or in grace', () => {
    const all: AddonState[] = ['none', 'linked-unpaid', 'active', 'grace', 'expired', 'licence_required', 'suspended', 'terms', 'unreachable'];
    expect(all.filter(addonServes)).toEqual(['active', 'grace']);
  });
});
