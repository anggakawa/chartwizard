// Formatting for the crypto order book desk: prices that line up in a column, coin amounts that never read 0 or an
// exponent, and the buy/sell totals of the trades on the tape. Pure.
import type { LiveTick } from '../../shared/live-feed';
import { fmtVolume } from '../format';

const MAX_DECIMALS = 10;
/** The newest trades the desk shows, and the only ones its buy share counts. */
const MAX_TAPE_TICKS = 40;

const BOOK_FMT: Intl.NumberFormat[] = Array.from(
  { length: MAX_DECIMALS + 1 },
  (_, d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
);
const INT_FMT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const COINS_INT_FMT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

/** The most decimals any of these prices needs, from 0 to 10, so a book or tape column lines up. */
export function bookDecimals(prices: readonly number[]): number {
  if (!Array.isArray(prices)) return 0;
  let most = 0;
  for (const price of prices) {
    if (typeof price !== 'number' || !Number.isFinite(price)) continue;
    const text = Math.abs(price).toString().toLowerCase();
    let decimals: number;
    const e = text.indexOf('e');
    if (e >= 0) {
      const mantissa = text.slice(0, e);
      const exponent = Number(text.slice(e + 1));
      const dot = mantissa.indexOf('.');
      const digits = dot >= 0 ? mantissa.length - dot - 1 : 0;
      decimals = Number.isFinite(exponent) ? digits - exponent : 0;
    } else {
      const dot = text.indexOf('.');
      decimals = dot >= 0 ? text.length - dot - 1 : 0;
    }
    if (decimals > most) most = decimals;
  }
  return Math.max(0, Math.min(MAX_DECIMALS, most));
}

/** A price with thousands separators and exactly `decimals` decimals, at most 10. */
export function fmtBookPrice(x: number, decimals: number): string {
  const d = typeof decimals === 'number' && Number.isFinite(decimals)
    ? Math.max(0, Math.min(MAX_DECIMALS, Math.trunc(decimals)))
    : 0;
  return BOOK_FMT[d].format(x);
}

/** Positive `abs` as decimal digits (never an exponent) with at most `sig` significant digits, trailing zeros trimmed. */
function decimalOf(abs: number, sig: number): string {
  const [mantissa, expText] = abs.toExponential(sig - 1).split('e');
  const exponent = Number(expText);
  const digits = mantissa.replace('.', '');
  const point = 1 + exponent;
  let text: string;
  if (point <= 0) text = `0.${'0'.repeat(-point)}${digits}`;
  else if (point >= digits.length) text = `${digits}${'0'.repeat(point - digits.length)}`;
  else text = `${digits.slice(0, point)}.${digits.slice(point)}`;
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return text;
}

/**
 * A coin amount: from 100,000 up `fmtVolume`, from 1,000 whole with separators, from 1 up to three decimals, and
 * below 1 up to four significant digits without an exponent (never `0` for a positive amount).
 */
export function fmtCoins(x: number): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? '∞' : '-∞';
  if (x === 0) return '0';
  const abs = Math.abs(x);
  const sign = x < 0 ? '-' : '';
  if (abs >= 100_000) return fmtVolume(x);
  if (abs >= 1_000) return `${sign}${INT_FMT.format(Math.round(abs))}`;
  if (abs >= 1) return `${sign}${COINS_INT_FMT.format(abs)}`;
  return `${sign}${decimalOf(abs, 4)}`;
}

export type TapeTotals = { buy: number; sell: number; buyPct: number | null };

/** The dollars started by buyers and sellers over the trades shown; `buyPct` is null without trades. */
export function tapeTotals(ticks: readonly LiveTick[]): TapeTotals {
  let buy = 0;
  let sell = 0;
  const list = Array.isArray(ticks) ? ticks.slice(-MAX_TAPE_TICKS) : [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const value = t.value;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    if (t.side === 'BUY') {
      if (Number.isFinite(buy + value)) buy += value;
    } else if (t.side === 'SELL') {
      if (Number.isFinite(sell + value)) sell += value;
    }
  }
  const total = buy + sell;
  return {
    buy,
    sell,
    buyPct: Number.isFinite(total) && total > 0 ? Math.round((buy / total) * 100) : null,
  };
}
