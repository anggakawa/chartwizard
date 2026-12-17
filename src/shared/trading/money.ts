// Money helpers for the v2 trading engine. Pure: no DOM, no Electron, no wall clock.
// Amounts are integer minor units (IDR rupiah, USD cents); prices are major units per share.
import type {
  Currency,
  FeeBreakdown,
  FeeQuoteInput,
  FeeSchedule,
  TradingOrderSide,
} from './types';

/** Number of decimal digits in the minor unit of each supported currency. */
export function currencyScale(currency: Currency): number {
  // Guard against runtime values outside the Currency union (e.g. hydrated data).
  if (currency === 'IDR') return 0;
  if (currency === 'USD') return 2;
  throw new RangeError(`Unsupported currency: ${String(currency)}`);
}

/** Convert a major-unit amount (rupiah / dollars) to rounded integer minor units. */
export function toMinor(major: number, currency: Currency): number {
  return Math.round(major * 10 ** currencyScale(currency));
}

/** Convert integer minor units back to a major-unit amount. */
export function fromMinor(minor: number, currency: Currency): number {
  return minor / 10 ** currencyScale(currency);
}

/** Trade notional (qty * price in major units) expressed as rounded integer minor units. */
export function notionalMinor(qty: number, price: number, currency: Currency): number {
  return toMinor(qty * price, currency);
}

/** Fee for a notional in minor units at a basis-point rate (100 bps = 1%), rounded to whole minor units. */
export function feeAmount(notionalMinor: number, bps: number): number {
  return Math.round((notionalMinor * bps) / 10000);
}

// Statutory IDX/KPEI/KSEI/VAT/PPh-final rates in basis points of notional.
// Buy side: 1.8 + 0.9 + 0.3 + 1.0 + 0.33 = 4.33 bps.
// Sell side: the same 4.33 bps plus 10 bps final sales tax (PPh) = 14.33 bps.
export const IDX_STATUTORY_BPS = Object.freeze({
  exchange: 1.8,
  clearing: 0.9,
  ksei: 0.3,
  guarantee: 1.0,
  vat: 0.33,
  salesTax: 10,
});

/**
 * Compute the full IDX fee breakdown for a notional in minor units.
 *
 * - Each component is rounded individually to whole minor units; `total` is the sum of the
 *   rounded components (so it may differ by a unit or two from applying `buyBps`/`sellBps`
 *   to the notional in one step).
 * - With `statutory: true`, the statutory IDX components are added to the broker commission
 *   (`brokerBuyBps ?? buyBps` on buys, `brokerSellBps ?? sellBps` on sells).
 * - With `statutory: false`, only the broker commission applies, using `buyBps`/`sellBps`.
 * - Inputs are never mutated; a fresh breakdown object is always returned.
 */
export function calculateFeeBreakdown(
  notionalMinor: number,
  side: TradingOrderSide,
  schedule: FeeSchedule,
): FeeBreakdown {
  const isBuy = side === 'buy';

  if (!schedule.statutory) {
    const brokerBps = isBuy ? schedule.buyBps : schedule.sellBps;
    const broker = feeAmount(notionalMinor, brokerBps);
    return {
      broker,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: broker,
    };
  }

  const brokerBps = isBuy
    ? schedule.brokerBuyBps ?? schedule.buyBps
    : schedule.brokerSellBps ?? schedule.sellBps;

  const broker = feeAmount(notionalMinor, brokerBps);
  const exchange = feeAmount(notionalMinor, IDX_STATUTORY_BPS.exchange);
  const clearing = feeAmount(notionalMinor, IDX_STATUTORY_BPS.clearing);
  const ksei = feeAmount(notionalMinor, IDX_STATUTORY_BPS.ksei);
  const guarantee = feeAmount(notionalMinor, IDX_STATUTORY_BPS.guarantee);
  const vat = feeAmount(notionalMinor, IDX_STATUTORY_BPS.vat);
  const salesTax = isBuy ? 0 : feeAmount(notionalMinor, IDX_STATUTORY_BPS.salesTax);
  const total = broker + exchange + clearing + ksei + guarantee + vat + salesTax;

  return { broker, exchange, clearing, ksei, guarantee, vat, salesTax, total };
}

/** Quote fees for an order: convert qty/price to notional in minor units, then break it down. */
export function feeQuote(input: FeeQuoteInput): FeeBreakdown {
  const notional = notionalMinor(input.qty, input.price, input.currency);
  return calculateFeeBreakdown(notional, input.side, input.feeSchedule);
}

const MINUS = '\u2212'; // U+2212 MINUS SIGN, matching the app's P&L formatting.

function groupDigits(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

/**
 * Format integer minor units for display.
 * IDR: `Rp1.234` (dot thousands separator, no decimals).
 * USD: `$1,234.56` (comma thousands separator, always two decimals).
 * Negatives use U+2212; `signed` adds `+` to strictly positive amounts.
 */
export function formatMinor(minor: number, currency: Currency, signed = false): string {
  if (!Number.isFinite(minor)) return currency === 'IDR' ? 'Rp0' : '$0.00';
  const value = Object.is(minor, -0) ? 0 : minor;
  const sign = value < 0 ? MINUS : signed && value > 0 ? '+' : '';
  const abs = Math.abs(value);

  if (currency === 'IDR') {
    return `${sign}Rp${groupDigits(String(Math.round(abs)), '.')}`;
  }
  const fixed = (Math.round(abs) / 100).toFixed(2);
  const [whole, frac] = fixed.split('.');
  return `${sign}$${groupDigits(whole, ',')}.${frac}`;
}
