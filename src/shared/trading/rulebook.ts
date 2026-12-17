// IDX rulebook lookups. Pure functions over the effective-dated data in ./rules/idx.
import type { FeePresetKind, FeeSchedule, IdxBoard } from './types';
import { TRADING_RULEBOOK_VERSION } from './types';
import {
  IDX_COMPONENT,
  IDX_LOT_SIZE_RULES,
  IDX_MIN_PRICE_RULES,
  IDX_ONLINE_STANDARD,
  IDX_PRICE_LIMIT_REGIMES,
  IDX_TICK_SIZE_RULES,
  IDX_VERIFIED_AT,
  NONE_FEE_SCHEDULE,
  type IdxPriceLimitRegime,
} from './rules/idx';

export {
  IDX_COMPONENT,
  IDX_FEE_META,
  IDX_FEE_PRESETS,
  IDX_HOLIDAYS,
  IDX_HOLIDAYS_2025,
  IDX_HOLIDAYS_2026,
  IDX_HOLIDAYS_META,
  IDX_LOT_SIZE_META,
  IDX_MIN_PRICE_META,
  IDX_ONLINE_STANDARD,
  IDX_PRICE_LIMIT_META,
  IDX_RULE_META,
  IDX_SESSIONS_META,
  IDX_SESSIONS_VERSION,
  IDX_SOURCES,
  IDX_TICK_SIZE_META,
  IDX_VERIFIED_AT,
  NONE_FEE_SCHEDULE,
} from './rules/idx';

export const IDX_RULEBOOK_VERSION = TRADING_RULEBOOK_VERSION;

// ---------------------------------------------------------------------------
// Effective-dated lookup helpers
// ---------------------------------------------------------------------------

/** Latest rule with effectiveFrom <= date; falls back to the earliest known rule. */
function pickEffective<T extends { effectiveFrom: number }>(rules: readonly T[], date: number): T {
  let selected: T | undefined;
  for (const rule of rules) {
    if (rule.effectiveFrom <= date) selected = rule;
    else break;
  }
  const first = rules[0];
  if (!first) throw new Error('IDX rulebook: empty rule set');
  return selected ?? first;
}

// ---------------------------------------------------------------------------
// Lot size
// ---------------------------------------------------------------------------

/** Regular/cash market lot size in shares on `date` (100 shares per lot). */
export function getLotSize(date: number): number {
  return pickEffective(IDX_LOT_SIZE_RULES, date).lotSize;
}

/** True when `qty` is a positive whole number of lots on `date`. */
export function isValidLot(qty: number, date: number): boolean {
  if (!Number.isInteger(qty) || qty <= 0) return false;
  return qty % getLotSize(date) === 0;
}

// ---------------------------------------------------------------------------
// Tick size
// ---------------------------------------------------------------------------

/**
 * Tick size (price fraction) for a share price on `date`.
 * Bands: <200 => 1; 200..<500 => 2; 500..<2000 => 5; 2000..<5000 => 10; >=5000 => 25.
 */
export function tickSizeFor(price: number, date: number): number {
  const rule = pickEffective(IDX_TICK_SIZE_RULES, date);
  const lookup = Number.isFinite(price) ? price : 0;
  for (const band of rule.bands) {
    if (lookup >= band.minPrice && (band.maxPriceExclusive === null || lookup < band.maxPriceExclusive)) {
      return band.tick;
    }
  }
  return rule.bands[0].tick;
}

/** True when `price` is positive and an exact multiple of the tick size for its own band on `date`. */
export function isValidTick(price: number, date: number): boolean {
  if (!Number.isFinite(price) || price <= 0) return false;
  const tick = tickSizeFor(price, date);
  const steps = price / tick;
  const tolerance = 1e-9 * Math.max(1, Math.abs(steps));
  return Math.abs(steps - Math.round(steps)) <= tolerance;
}

/** Round a price down to a valid tick multiple, tolerating floating-point noise in `value / tick`. */
export function floorToTick(value: number, tick: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(tick) || tick <= 0) {
    throw new RangeError(`floorToTick requires finite value and positive tick (got ${value}, ${tick})`);
  }
  const units = value / tick;
  const tolerance = 1e-9 * Math.max(1, Math.abs(units));
  return Math.floor(units + tolerance) * tick;
}

/** Round a price up to a valid tick multiple, tolerating floating-point noise in `value / tick`. */
export function ceilToTick(value: number, tick: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(tick) || tick <= 0) {
    throw new RangeError(`ceilToTick requires finite value and positive tick (got ${value}, ${tick})`);
  }
  const units = value / tick;
  const tolerance = 1e-9 * Math.max(1, Math.abs(units));
  return Math.ceil(units - tolerance) * tick;
}

// ---------------------------------------------------------------------------
// Minimum price
// ---------------------------------------------------------------------------

/** Minimum tradable share price on `date`: Rp50 before 2026-09-28, Rp1 from 2026-09-28. */
export function minPriceFor(date: number): number {
  return pickEffective(IDX_MIN_PRICE_RULES, date).minPrice;
}

// ---------------------------------------------------------------------------
// ARA / ARB price limits
// ---------------------------------------------------------------------------

export type PriceLimitInput = {
  /** Order price (rupiah per share). Only used as a fallback reference if previousClose is invalid. */
  price: number;
  board: IdxBoard;
  /** Previous session close = the day's reference price used for band selection and tick size. */
  previousClose: number;
  /** Trade date yyyymmdd. */
  date: number;
};

export type PriceLimitResult = {
  upper: number;
  lower: number;
  source: string;
  verified: true;
};

/**
 * ARA/ARB limits for an order on `date`, or null when no verified regime covers the date.
 *
 * Only the transitional regime 2026-10-20..2026-12-31 (inclusive) is encoded. Dates before
 * 2026-10-20 and dates on/after 2027-01-01 return null: the 2027 regime is pending and is
 * deliberately not guessed.
 *
 * Computation:
 * - The price band and tick size come from `previousClose` (the day's reference price), not
 *   from the order price. IDX selects the tick from the reference price and applies that same
 *   tick to both limits even when a limit lands in a neighbouring tick band.
 * - Percentage bounds: upper = floorToTick(prev * (1 + pct), tick), never below prev;
 *   lower = ceilToTick(prev * (1 - pct), tick), clamped to at least the minimum price.
 * - Fixed-rupiah bounds: upper = prev + amount, lower = prev - amount (clamped to min price).
 *   For Rp1-10 bands the tick is Rp1 so the fixed amounts stay on tick.
 */
export function priceLimitFor(input: PriceLimitInput): PriceLimitResult | null {
  const { price, board, previousClose, date } = input;

  let regime: IdxPriceLimitRegime | undefined;
  for (const candidate of IDX_PRICE_LIMIT_REGIMES) {
    if (date < candidate.effectiveFrom) continue;
    if (candidate.effectiveThrough !== null && date > candidate.effectiveThrough) continue;
    regime = candidate;
    break;
  }
  if (!regime) return null;

  // Previous close is the reference price for the day. Fall back to `price` only when the
  // caller could not supply a usable previousClose.
  const reference = Number.isFinite(previousClose) && previousClose > 0 ? previousClose : price;
  if (!Number.isFinite(reference) || reference < 1) return null;

  const group = regime.boardGroups[board];
  if (!group) return null;
  const band = regime.bands[group].find((b) => b.maxPrice === null || reference <= b.maxPrice);
  if (!band) return null;

  const tick = tickSizeFor(reference, date);

  const rawUpper =
    band.upper.kind === 'amount'
      ? reference + band.upper.amount
      : floorToTick(reference * (1 + band.upper.pct), tick);
  const rawLower =
    band.lower.kind === 'amount'
      ? reference - band.lower.amount
      : ceilToTick(reference * (1 - band.lower.pct), tick);

  const upper = Math.max(reference, rawUpper);
  const lower = Math.max(minPriceFor(date), rawLower);

  return { upper, lower, source: regime.meta.source, verified: true };
}

// ---------------------------------------------------------------------------
// Fee schedules
// ---------------------------------------------------------------------------

function assertBps(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number of basis points (got ${String(value)})`);
  }
}

/** Custom flat commission schedule (statutory false): buyBps on buys, sellBps on sells. */
export function customFeeSchedule(buyBps: number, sellBps: number, label?: string): FeeSchedule {
  assertBps(buyBps, 'buyBps');
  assertBps(sellBps, 'sellBps');
  return {
    id: 'custom-bps',
    label: label ?? `Custom ${buyBps}/${sellBps} bps`,
    buyBps,
    sellBps,
    statutory: false,
    effectiveFrom: 20250101,
    source: 'user-defined',
    verifiedAt: IDX_VERIFIED_AT,
  };
}

/** Legacy v1 commission setting: the same bps on both buy and sell, no statutory breakdown. */
export function legacyFeeSchedule(feeBps: number): FeeSchedule {
  assertBps(feeBps, 'feeBps');
  return {
    id: 'legacy-bps',
    label: 'Legacy commission',
    buyBps: feeBps,
    sellBps: feeBps,
    statutory: false,
    effectiveFrom: 20250101,
    source: 'chartwizard-v1 commission setting',
    verifiedAt: IDX_VERIFIED_AT,
  };
}

/**
 * Resolve a fee preset (or custom/legacy schedule) into a fresh FeeSchedule object.
 * Preset schedules are returned as copies so callers may safely attach them to a book/order.
 */
export function getFeeSchedule(
  preset: FeePresetKind | 'idx-online-standard' | 'idx-component' | 'custom-bps' | 'legacy-bps' | 'none',
  opts: { buyBps?: number; sellBps?: number; feeBps?: number } = {},
): FeeSchedule {
  switch (preset) {
    case 'idx-online-standard':
      return { ...IDX_ONLINE_STANDARD };
    case 'idx-component':
      return { ...IDX_COMPONENT };
    case 'none':
      return { ...NONE_FEE_SCHEDULE };
    case 'custom-bps': {
      const buyBps = opts.buyBps ?? 0;
      const sellBps = opts.sellBps ?? buyBps;
      return customFeeSchedule(buyBps, sellBps);
    }
    case 'legacy-bps':
      return legacyFeeSchedule(opts.feeBps ?? opts.buyBps ?? 0);
    default: {
      const exhaustive: never = preset;
      throw new Error(`Unknown fee preset: ${String(exhaustive)}`);
    }
  }
}
