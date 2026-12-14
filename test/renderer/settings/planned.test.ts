import { expect, it } from 'vitest';
import {
  askBefore, financialsNeed, overBudget, overFinancials, planned, plannedFinancials, spendable, spendableFinancials,
} from '../../../src/renderer/settings/planned';
import { settingsView as parts } from '../../helpers/settings-view';

it('plans Arthara only while it is the source', () => {
  expect(planned(parts({ extraSource: 'arthara' }), 'arthara')).toEqual({ monthly: 1500, once: 0 });
  expect(planned(parts(), 'arthara')).toEqual({ monthly: 0, once: 0 });
  expect(planned(parts({ extraSource: 'arthara', arthara: null }), 'arthara')).toEqual({ monthly: 0, once: 0 });
});

it('plans Invezgo from broker summary and order flow, each only when on', () => {
  expect(planned(parts(), 'invezgo')).toEqual({ monthly: 3990 + 11466, once: 570 + 43000 });
  expect(planned(parts({ extraSource: 'arthara' }), 'invezgo')).toEqual({ monthly: 11466, once: 43000 });
  expect(planned(parts({ orderflowMode: 'off', invezgoMode: 'off' }), 'invezgo')).toEqual({ monthly: 0, once: 0 });
  expect(planned(parts({ invezgo: null, orderflow: null }), 'invezgo')).toEqual({ monthly: 0, once: 0 });
});

it('plans no Invezgo order flow while the add-on collects it, and asks before moving it back to Invezgo', () => {
  const addon = parts({ orderflowSource: 'artharaAddon', invezgoMode: 'off' });
  expect(planned(addon, 'invezgo')).toEqual({ monthly: 0, once: 0 });
  expect(askBefore(addon, { kind: 'orderflowCount', to: 300 })).toBeNull();
  expect(askBefore(addon, { kind: 'orderflowMode', to: 'daily' })).toEqual({
    provider: 'invezgo', after: { monthly: 11466, once: 43000 }, left: 8000, reserve: 2000 });
});

it('counts what is left above the reserve, and nothing known before the account is read', () => {
  expect(spendable(parts(), 'invezgo')).toBe(8000);
  expect(spendable(parts({ extraSource: 'arthara' }), 'arthara')).toBe(3500);
  expect(spendable(parts({ invezgoAccount: null }), 'invezgo')).toBeNull();
  expect(spendable(parts({ invezgoRemaining: 500 }), 'invezgo')).toBe(0);
  expect(overBudget({ monthly: 5000, once: 3000 }, 8000)).toBe(false);
  expect(overBudget({ monthly: 5000, once: 3001 }, 8000)).toBe(true);
  expect(overBudget({ monthly: 0, once: 0 }, null)).toBe(true);
});

it('asks before a priced change that goes past what is left, and not within it', () => {
  const off = parts({ orderflowMode: 'off', invezgoMode: 'off' });
  expect(askBefore(off, { kind: 'invezgoMode', to: 'daily' })).toBeNull();                       // 3,990 + 570 of 8,000
  expect(askBefore(off, { kind: 'orderflowMode', to: 'daily' })).toEqual({
    provider: 'invezgo', after: { monthly: 11466, once: 43000 }, left: 8000, reserve: 2000 });
  expect(askBefore(parts({ orderflowMode: 'off' }), { kind: 'invezgoHistory', to: 60 }))
    .toMatchObject({ after: { monthly: 3990, once: 11400 } });
});

it('asks when the account was not read yet', () => {
  const s = parts({ orderflowMode: 'off', invezgoMode: 'off', invezgoAccount: null });
  expect(askBefore(s, { kind: 'invezgoMode', to: 'daily' })).toMatchObject({ provider: 'invezgo', left: null });
});

it('never asks about a change that lowers the cost or changes nothing', () => {
  const poor = parts({ invezgoRemaining: 500 });
  expect(askBefore(poor, { kind: 'orderflowMode', to: 'off' })).toBeNull();
  expect(askBefore(poor, { kind: 'orderflowMode', to: 'daily' })).toBeNull();
  expect(askBefore(poor, { kind: 'invezgoMode', to: 'off' })).toBeNull();
  expect(askBefore(poor, { kind: 'invezgoHistory', to: 20 })).toBeNull();
  expect(askBefore(poor, { kind: 'orderflowCount', to: 50 })).toBeNull();
  expect(askBefore(poor, { kind: 'source', to: 'invezgo' })).toBeNull();
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'artharaMode', field: 'flowMode', to: 'open' })).toBeNull();
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'artharaHistory', to: 60 })).toBeNull();
});

it('always asks about a change the views cannot price', () => {
  expect(askBefore(parts({ orderflowLiquidCount: 50 }), { kind: 'orderflowCount', to: 300 }))
    .toEqual({ provider: 'invezgo', after: null, left: 8000, reserve: 2000 });
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'artharaHistory', to: 250 }))
    .toEqual({ provider: 'arthara', after: null, left: 3500, reserve: 500 });
});

it('prices a switch of source by the provider switched to', () => {
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'source', to: 'invezgo' }))
    .toMatchObject({ provider: 'invezgo', after: { monthly: 3990 + 11466, once: 570 + 43000 } });
  expect(askBefore(parts(), { kind: 'source', to: 'arthara' })).toBeNull();                      // 1,500 of 3,500
});

it('does not ask about a setting of a provider that is not collecting', () => {
  expect(askBefore(parts(), { kind: 'artharaMode', field: 'brokersMode', to: 'daily' })).toBeNull();
  expect(askBefore(parts(), { kind: 'artharaHistory', to: 250 })).toBeNull();
  expect(askBefore(parts({ extraSource: 'arthara', invezgoMode: 'off' }), { kind: 'invezgoMode', to: 'daily' })).toBeNull();
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'invezgoHistory', to: 480 })).toBeNull();
  expect(askBefore(parts({ orderflowMode: 'off', orderflowLiquidCount: 50 }), { kind: 'orderflowCount', to: 300 })).toBeNull();
});

it('does not ask about a change that plans nothing, or a provider without a key', () => {
  const idle = parts({ extraSource: 'arthara', invezgoMode: 'off', orderflowMode: 'off', invezgoAccount: null });
  expect(askBefore(idle, { kind: 'source', to: 'invezgo' })).toBeNull();
  const noKey = parts({ extraSource: 'arthara', invezgoHasKey: false });
  expect(askBefore(noKey, { kind: 'source', to: 'invezgo' })).toBeNull();
  expect(askBefore(parts({ artharaHasKey: false }), { kind: 'source', to: 'arthara' })).toBeNull();
});

it('asks about an Arthara mode that costs more than is left', () => {
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'artharaMode', field: 'brokersMode', to: 'daily' }))
    .toEqual({ provider: 'arthara', after: { monthly: 13000 + 1200, once: 0 }, left: 3500, reserve: 500 });
  expect(askBefore(parts({ extraSource: 'arthara' }), { kind: 'artharaMode', field: 'brokersMode', to: 'weekly' })).toBeNull();
});

// Fundamentals from Arthara: the Financials budget, apart from the Market one. `toReset`: the view's requests until the reset,
// what is due now included (null: the reset date is not known).
const fund = (source: 'prices' | 'arthara' = 'arthara', dueCalls = 281, toReset: number | null = 562) =>
  ({ source, perRefresh: 281, dueCalls, monthly: 602, toReset, stored: 0, lastAttempt: null }) as const;

it('plans Financials only while fundamentals come from Arthara, what is due now as the next sync', () => {
  expect(plannedFinancials(parts({ fundamentals: fund() }))).toEqual({ monthly: 602, once: 281 });
  expect(plannedFinancials(parts({ fundamentals: fund('arthara', 0) }))).toEqual({ monthly: 602, once: 0 });
  expect(plannedFinancials(parts({ fundamentals: fund('prices') }))).toEqual({ monthly: 0, once: 0 });
  expect(plannedFinancials(parts())).toEqual({ monthly: 0, once: 0 });
});

it('needs what the view counts until the reset, what is due now not counted twice; without a reset date, what is due and a month', () => {
  // Day 14 of the cycle, 16 days to the reset: the whole market due now (281) and again on day 28 (281): 562, not 281 + 562.
  expect(financialsNeed(parts({ fundamentals: fund('arthara', 281, 562) }))).toBe(562);
  expect(financialsNeed(parts({ fundamentals: fund('arthara', 281, null) }))).toBe(281 + 602);
  expect(financialsNeed(parts({ fundamentals: fund('prices') }))).toBe(0);
});

it('is not short on day 14 of a cycle that is on plan, and is when genuinely short', () => {
  // The owner's 1,000: day 0 spent 281, 719 left, 619 spendable. Day 14: 281 due now and 281 on day 28 fit.
  expect(overFinancials(parts({ fundamentals: fund('arthara', 281, 562), artharaFinancialsRemaining: 719 }))).toBe(false);
  // Genuinely short: 600 left, 500 spendable, 562 until the reset.
  expect(overFinancials(parts({ fundamentals: fund('arthara', 281, 562), artharaFinancialsRemaining: 600 }))).toBe(true);
  // The account was not read: nothing says it fits.
  expect(overFinancials(parts({ fundamentals: fund('arthara', 0, null), artharaAccount: null }))).toBe(true);
});

it('counts the Financials left above the reserve of 100, and nothing known before the account is read', () => {
  expect(spendableFinancials(parts())).toBe(900);
  expect(spendableFinancials(parts({ artharaFinancialsRemaining: 60 }))).toBe(0);
  expect(spendableFinancials(parts({ artharaAccount: null }))).toBeNull();
  expect(spendableFinancials(parts({ arthara: null }))).toBeNull();
});

it('asks before fundamentals move to Arthara when what they need until the reset is more than is spendable', () => {
  const to = { kind: 'fundamentalsSource', to: 'arthara' } as const;
  // 562 until the reset: more than the 500 above the reserve.
  expect(askBefore(parts({ fundamentals: fund('prices'), artharaFinancialsRemaining: 600 }), to))
    .toEqual({ provider: 'arthara', after: { monthly: 602, once: 281 }, left: 500, reserve: 100, quota: 'financials' });
  // The same 562 fit the 619 of day 14: 281 due now is not counted again as a refresh to come.
  expect(askBefore(parts({ fundamentals: fund('prices'), artharaFinancialsRemaining: 719 }), to)).toBeNull();
  // A few days before the reset, the view counts only what is due now.
  expect(askBefore(parts({ fundamentals: fund('prices', 281, 281), artharaFinancialsRemaining: 400 }), to)).toBeNull();
  expect(askBefore(parts({ fundamentals: fund('prices'), artharaAccount: null }), to)).toMatchObject({ left: null });
});

it('saves at once going back to prices, with no key, or with no change', () => {
  expect(askBefore(parts({ fundamentals: fund('arthara') }), { kind: 'fundamentalsSource', to: 'prices' })).toBeNull();
  expect(askBefore(parts({ fundamentals: fund('arthara') }), { kind: 'fundamentalsSource', to: 'arthara' })).toBeNull();
  expect(askBefore(parts({ fundamentals: fund('prices'), artharaHasKey: false }), { kind: 'fundamentalsSource', to: 'arthara' })).toBeNull();
});

it('keeps the Financials plan out of the Market plan', () => {
  expect(planned(parts({ extraSource: 'arthara', fundamentals: fund() }), 'arthara')).toEqual({ monthly: 1500, once: 0 });
});
