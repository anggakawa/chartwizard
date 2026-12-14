// What the choices made in Settings ask of a provider that charges, and whether a change is asked about before it is saved
// (docs/superpowers/specs/2026-11-22-data-sources-settings-design.md §4.4, §4.5). Figures come from the views as they are: nothing
// here makes a request.
import type { ArtharaMode, BrokerHistory } from '../../shared/arthara';
import { FUNDAMENTALS_RESERVE, type FundamentalsSource } from '../../shared/fundamentals';
import type { ExtraSource, InvezgoHistory, InvezgoMode } from '../../shared/invezgo';
import type { SettingsView } from '../../shared/ipc';
import type { OrderflowLiquidCount, OrderflowMode } from '../../shared/orderflow';

export type PaidProvider = 'arthara' | 'invezgo';
/** Requests: a month of the choices made, and what is still to read once. */
export type Planned = { monthly: number; once: number };
export type Parts = Pick<SettingsView, 'extraSource' | 'arthara' | 'invezgo' | 'orderflow' | 'fundamentals'>;

const NOTHING: Planned = { monthly: 0, once: 0 };
const sum = (a: Planned, b: Planned): Planned => ({ monthly: a.monthly + b.monthly, once: a.once + b.once });

/** Invezgo's broker summary: a month of daily sessions, and the sessions of the history still missing. */
function invezgoBrokers(s: Parts): Planned {
  const v = s.invezgo;
  if (v === null || s.extraSource !== 'invezgo' || v.settings.mode === 'off') return NOTHING;
  return { monthly: v.monthly, once: v.stored.missing * v.perSession };
}

/** Order flow: a month of daily sessions, and the history still to read. The add-on's order flow asks Invezgo for nothing. */
function orderflowPart(s: Parts): Planned {
  const v = s.orderflow;
  if (v === null || s.invezgo === null || v.settings.mode === 'off' || v.source === 'artharaAddon') return NOTHING;
  return { monthly: v.monthly, once: v.historyCost };
}

/** What the provider is asked for with the settings as they are. A provider that is not collecting is asked for nothing. */
export function planned(s: Parts, provider: PaidProvider): Planned {
  if (provider === 'invezgo') return sum(invezgoBrokers(s), orderflowPart(s));
  const v = s.arthara;
  if (v === null || s.extraSource !== 'arthara') return NOTHING;
  return { monthly: v.estimates[v.settings.brokersMode] + v.estimates[v.settings.flowMode], once: 0 };
}

/** Fundamentals from Arthara: a month of refreshes every `FUNDAMENTALS_DAYS` days, and what the stocks due now cost at the next sync. Charged to Financials, not Market. */
export function plannedFinancials(s: Pick<SettingsView, 'fundamentals'>): Planned {
  const v = s.fundamentals;
  if (v === null || v.source !== 'arthara') return NOTHING;
  return { monthly: v.monthly, once: v.dueCalls };
}


/** Financials requests left above the fundamentals reserve, never below 0; null when the account was not read yet. */
export function spendableFinancials(s: Pick<SettingsView, 'arthara'>): number | null {
  const account = s.arthara?.account;
  return account === null || account === undefined ? null : Math.max(0, account.financials.remaining - FUNDAMENTALS_RESERVE);
}

/**
 * Whether fundamentals from Arthara need more of Financials before the reset than is left above the reserve. An account that was
 * not read counts as over: nothing says it fits.
 */
export function overFinancials(s: Pick<SettingsView, 'fundamentals' | 'arthara'>): boolean {
  const left = spendableFinancials(s);
  return left === null || financialsNeed(s) > left;
}

/**
 * Financials requests fundamentals from Arthara need until the reset: the view's `toReset`, every read that comes due before it
 * (what is due now among them), counted stock by stock from the read stamps. Without a reset date, what is due now and a month.
 */
export function financialsNeed(s: Pick<SettingsView, 'fundamentals'>): number {
  const v = s.fundamentals;
  if (v === null || v.source !== 'arthara') return 0;
  return v.toReset ?? v.dueCalls + v.monthly;
}

const reserveOf = (s: Parts, provider: PaidProvider): number => (provider === 'arthara' ? s.arthara : s.invezgo)?.settings.reserve ?? 0;

/** Requests left above the provider's reserve, never below 0; null when its account was not read yet. */
export function spendable(s: Parts, provider: PaidProvider): number | null {
  const remaining = provider === 'arthara' ? s.arthara?.account?.market.remaining : s.invezgo?.account?.remaining;
  return remaining === undefined ? null : Math.max(0, remaining - reserveOf(s, provider));
}

/** Whether what is planned is more than what is left. An account that was not read counts as over: nothing says it fits. */
export function overBudget(p: Planned, left: number | null): boolean {
  return left === null || p.monthly + p.once > left;
}

export type CostChange =
  | { kind: 'source'; to: ExtraSource }
  | { kind: 'fundamentalsSource'; to: FundamentalsSource }
  | { kind: 'artharaMode'; field: 'brokersMode' | 'flowMode'; to: ArtharaMode }
  | { kind: 'artharaHistory'; to: BrokerHistory }
  | { kind: 'invezgoMode'; to: InvezgoMode }
  | { kind: 'invezgoHistory'; to: InvezgoHistory }
  | { kind: 'orderflowMode'; to: OrderflowMode }
  | { kind: 'orderflowCount'; to: OrderflowLiquidCount };

/** `after`: what the provider would be asked for after the change; null when the views cannot price it. `left`: as `spendable`. */
export type Ask = { provider: PaidProvider; after: Planned | null; left: number | null; reserve: number; quota?: 'financials' };

/** What a change that raises the cost would ask of its provider: `priced` with the figures, `unpriced` without; null when it raises nothing. */
function raised(s: Parts, c: Exclude<CostChange, { kind: 'fundamentalsSource' }>): { provider: PaidProvider; after: Planned | null } | null {
  const { arthara, invezgo, orderflow } = s;
  switch (c.kind) {
    case 'source': {
      // The add-on is not paid per request: moving to it raises nothing.
      if (c.to === 'artharaAddon' || c.to === s.extraSource || (c.to === 'arthara' ? arthara : invezgo) === null) return null;
      return { provider: c.to, after: planned({ ...s, extraSource: c.to }, c.to) };
    }
    case 'artharaMode': {
      if (arthara === null || s.extraSource !== 'arthara') return null;
      if (arthara.estimates[c.to] <= arthara.estimates[arthara.settings[c.field]]) return null;
      const after = { ...arthara, settings: { ...arthara.settings, [c.field]: c.to } };
      return { provider: 'arthara', after: planned({ ...s, arthara: after }, 'arthara') };
    }
    case 'artharaHistory':
      if (arthara === null || s.extraSource !== 'arthara' || c.to <= arthara.settings.history) return null;
      return { provider: 'arthara', after: null };
    case 'invezgoMode': {
      if (invezgo === null || s.extraSource !== 'invezgo' || c.to === 'off' || c.to === invezgo.settings.mode) return null;
      const after = { ...invezgo, settings: { ...invezgo.settings, mode: c.to } };
      return { provider: 'invezgo', after: planned({ ...s, invezgo: after }, 'invezgo') };
    }
    case 'invezgoHistory': {
      if (invezgo === null || s.extraSource !== 'invezgo' || invezgo.settings.mode === 'off' || c.to <= invezgo.settings.history) return null;
      // The whole fill of the longer history: an upper bound, since the view counts what is missing of the current one only.
      const brokers: Planned = { monthly: invezgo.monthly, once: invezgo.historyCost[c.to] };
      return { provider: 'invezgo', after: sum(brokers, orderflowPart(s)) };
    }
    case 'orderflowMode': {
      // Invezgo collecting order flow in that mode: a change when the mode or the source differs.
      if (orderflow === null || invezgo === null || c.to === 'off' || (c.to === orderflow.settings.mode && orderflow.source === 'invezgo')) return null;
      const after = { ...orderflow, source: 'invezgo' as const, settings: { ...orderflow.settings, mode: c.to } };
      return { provider: 'invezgo', after: planned({ ...s, orderflow: after }, 'invezgo') };
    }
    case 'orderflowCount':
      if (orderflow === null || invezgo === null || orderflow.settings.mode === 'off' || orderflow.source === 'artharaAddon' || c.to <= orderflow.settings.liquidCount) return null;
      return { provider: 'invezgo', after: null };
  }
}

/**
 * Fundamentals moving to Arthara are checked against the Financials budget until the reset, as it would be after the change: the
 * view prices the read stamps as they are, whatever the source, so its figures are what the change would ask.
 */
function askFundamentals(s: Parts, to: FundamentalsSource): Ask | null {
  const v = s.fundamentals;
  if (v === null || to === v.source || to === 'prices' || !(s.arthara?.hasKey ?? false)) return null;
  const changed = { ...s, fundamentals: { ...v, source: to } };
  if (!overFinancials(changed)) return null;
  return { provider: 'arthara', after: plannedFinancials(changed), left: spendableFinancials(s), reserve: FUNDAMENTALS_RESERVE, quota: 'financials' };
}

/**
 * Whether a change is asked about before it is saved. Null: save at once (it raises nothing, or what it raises fits what is
 * left above the reserve). Otherwise what the dialog says: a change the views cannot price is always asked about, and so is a
 * priced one while the account was not read.
 */
export function askBefore(s: Parts, change: CostChange): Ask | null {
  if (change.kind === 'fundamentalsSource') return askFundamentals(s, change.to);
  const r = raised(s, change);
  if (r === null) return null;
  // Nothing runs without the provider's key, and a change that leaves nothing planned costs nothing.
  if (!((r.provider === 'arthara' ? s.arthara : s.invezgo)?.hasKey ?? false)) return null;
  if (r.after !== null && r.after.monthly === 0 && r.after.once === 0) return null;
  const left = spendable(s, r.provider);
  if (r.after !== null && !overBudget(r.after, left)) return null;
  return { provider: r.provider, after: r.after, left, reserve: reserveOf(s, r.provider) };
}
