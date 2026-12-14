// Display formatting shared by the chart, scanner and settings views. Pure: no DOM, no window.idx.
import type { Market } from '../shared/markets';

/** `20261009` → `'2026-10-09'`. */
export function ymdToIso(t: number): string {
  const s = String(t);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** The most decimals a price shows: enough for a crypto pair at 0.00001. */
const MAX_PRICE_DECIMALS = 10;

// Cached Intl.NumberFormat instances avoid constructing a new formatter on every table cell / crosshair move / canvas frame.
const MAX_DIGITS_FMT: Intl.NumberFormat[] = Array.from(
  { length: MAX_PRICE_DECIMALS + 1 },
  (_, d) => new Intl.NumberFormat('en-US', { maximumFractionDigits: d }),
);
const FIXED_DIGITS_FMT: Intl.NumberFormat[] = Array.from(
  { length: MAX_PRICE_DECIMALS + 1 },
  (_, d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
);
const INT_FMT = MAX_DIGITS_FMT[0];

/** Decimals that show 4 significant digits of a price below 1 (`0.5` → 4, `0.00001234` → 8), at most `MAX_PRICE_DECIMALS`. */
function smallPriceDecimals(abs: number): number {
  return Math.min(MAX_PRICE_DECIMALS, 3 - Math.floor(Math.log10(abs)));
}

/** Whether `abs` is a positive price below 1, the range that needs more than two decimals (zero and non-finite values are not). */
const isSmallPrice = (abs: number): boolean => abs > 0 && abs < 1;

/**
 * A price with thousands separators: whole rupiah from 1,000 up (IDX ticks are whole there), at most two decimals from 1,
 * and below 1 as many as show 4 significant digits (up to 10), so a crypto pair at 0.00001234 does not read 0.
 */
export function fmtPrice(x: number): string {
  const abs = Math.abs(x);
  const digits = abs >= 1000 ? 0 : isSmallPrice(abs) ? smallPriceDecimals(abs) : 2;
  return MAX_DIGITS_FMT[digits].format(x);
}

/** A price-axis label: like `fmtPrice`, but with a fixed number of decimals so the labels of one axis line up. */
export function fmtAxisPrice(x: number): string {
  const abs = Math.abs(x);
  const digits = abs >= 1000 ? 0 : isSmallPrice(abs) ? smallPriceDecimals(abs) : 2;
  return FIXED_DIGITS_FMT[digits].format(x);
}

/** The chart's smallest price step for a series closing at `close`: 0.01 from 1 up, else the place value of its 4th significant digit. */
export function priceMinMove(close: number): number {
  if (!Number.isFinite(close) || close <= 0 || close >= 1) return 0.01;
  return 10 ** (Math.floor(Math.log10(close)) - 3);
}

/** `n` of some unit with three significant digits where it has them: `1.23`, `456.7`. */
const short = (n: number): string => MAX_DIGITS_FMT[Math.abs(n) >= 100 ? 1 : 2].format(n);

/** A share volume: `1.23B`, `456.7M`, `12.35K`, whole shares below a thousand. */
export function fmtVolume(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${short(v / 1e9)}B`;
  if (abs >= 1e6) return `${short(v / 1e6)}M`;
  if (abs >= 1e3) return `${short(v / 1e3)}K`;
  return INT_FMT.format(Math.round(v));
}

/** A multiple, two decimals with thousands separators: `2.53×`, `1,234.50×`; a dash for none. */
export function fmtRatio(x: number | null): string {
  if (x === null || !Number.isFinite(x)) return '—';
  return `${FIXED_DIGITS_FMT[2].format(x)}×`;
}

/** A signed change and its percentage: `+25 (+0.41%)`, `−1,250 (−2.10%)`. */
export function fmtChange(change: number, pct: number): string {
  const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '');
  return `${sign(change)}${fmtPrice(Math.abs(change))} (${sign(pct)}${Math.abs(pct).toFixed(2)}%)`;
}

/** Rupiah: `Rp1.23 bn` from a billion up (`m` from a million, `T` from a trillion), whole rupiah below that; a negative leads with `−`. */
export function fmtRp(v: number): string {
  const abs = Math.abs(v);
  const text = abs >= 1e12 ? `Rp${fmtPrice(abs / 1e12)} T` : abs >= 1e9 ? `Rp${fmtPrice(abs / 1e9)} bn`
    : abs >= 1e6 ? `Rp${fmtPrice(abs / 1e6)} m` : `Rp${fmtPrice(Math.round(abs))}`;
  return v < 0 && text !== 'Rp0' ? `−${text}` : text;
}

/** Dollars: `$1.23 B`, `$456.7 M`, `$12.35 K`, whole dollars below a thousand. */
function fmtUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${short(v / 1e9)} B`;
  if (abs >= 1e6) return `$${short(v / 1e6)} M`;
  if (abs >= 1e3) return `$${short(v / 1e3)} K`;
  return `$${INT_FMT.format(Math.round(v))}`;
}

/** A traded value in the market's own money: rupiah for IDX (`fmtRp`), dollars for US and crypto. */
export function fmtMoney(v: number, market: Market): string {
  return market === 'IDX' ? fmtRp(v) : fmtUsd(v);
}

/** The unit a market's traded-value box is typed in: billions of rupiah, or millions of dollars. */
export function moneyUnit(market: Market): 'Rp bn' | '$ M' {
  return market === 'IDX' ? 'Rp bn' : '$ M';
}

/** How much money one of the box's units is: 1e9 rupiah or 1e6 dollars. */
export function moneyScale(market: Market): number {
  return market === 'IDX' ? 1e9 : 1e6;
}

/** `'regular_bullish_rsi'` → `'Regular bullish RSI'`. */
export function humanName(name: string): string {
  const text = name.split('_').map(word => (word === 'rsi' ? 'RSI' : word)).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `'three_white_soldiers'` → `'3WS'`: the first letter of each word, `three` as 3. */
export function abbrev(name: string): string {
  return name.split('_').map(word => (word === 'three' ? '3' : word.charAt(0).toUpperCase())).join('');
}

/** What Electron puts in front of the main process's own message when an `ipcRenderer.invoke` call rejects. */
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:Error: )?/;

/** The text of a rejected `window.idx` call: the main process's message without Electron's wrapper. */
export function errorText(e: unknown): string {
  // An error that crossed the context bridge may not be `instanceof Error` here, so read `message` from any object.
  const message = typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : String(e);
  return message.replace(IPC_PREFIX, '');
}
