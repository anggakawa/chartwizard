// Market-aware order sizing, unit options and money/quantity formatting for paper trading. Pure.
import { marketOf, type Market } from './markets';
import { currencyForMarket, IDX_LOT_SIZE, type PaperCurrency, type SizeUnit } from './paper';

export type UnitOption = { id: SizeUnit; label: string };

/** The sizing units offered in the quick-order box for a market. */
export function unitOptionsForMarket(market: Market): readonly UnitOption[] {
  if (market === 'IDX') return [{ id: 'notional', label: 'IDR' }, { id: 'lots', label: 'Lots' }];
  if (market === 'US') return [{ id: 'notional', label: 'USD' }, { id: 'units', label: 'Shares' }];
  return [{ id: 'notional', label: 'USD' }, { id: 'units', label: 'Units' }];
}

/** Sensible initial input amount for the quick-order box when switching market or unit. */
export function defaultOrderAmount(market: Market, unit: SizeUnit): number {
  if (market === 'IDX') return unit === 'lots' ? 10 : 10_000_000;
  if (market === 'US') return unit === 'units' ? 10 : 1_000;
  return unit === 'units' ? 1 : 100;
}

export type ResolvedSize =
  | { ok: true; qty: number; notional: number }
  | { ok: false; error: string };

/** Round a positive floating quantity cleanly for the market's precision. */
export function roundQtyForMarket(qty: number, market: Market): number {
  if (market === 'IDX') return Math.floor(qty);
  if (market === 'US') return Math.round(qty * 1e4) / 1e4;
  return Math.round(qty * 1e8) / 1e8;
}

/**
 * Converts a user-typed order amount (`amount` in `unit`) into shares/units at `price`.
 * For IDX notional orders, rounds down to whole 100-share lots so simulated trades match board-lot sizing.
 */
export function resolveOrderSize(code: string, amount: number, unit: SizeUnit, price: number): ResolvedSize {
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Enter a positive amount' };
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: 'No valid market price' };
  const market = marketOf(code);

  if (market === 'IDX') {
    if (unit === 'lots') {
      const lots = Math.floor(amount);
      if (lots < 1) return { ok: false, error: 'Minimum size on IDX is 1 lot (100 shares)' };
      const qty = lots * IDX_LOT_SIZE;
      return { ok: true, qty, notional: qty * price };
    }
    if (unit === 'notional') {
      const lotCost = price * IDX_LOT_SIZE;
      const lots = Math.floor(amount / lotCost);
      if (lots < 1) return { ok: false, error: `Minimum 1 lot costs ${fmtPaperMoney(lotCost, 'IDR')}` };
      const qty = lots * IDX_LOT_SIZE;
      return { ok: true, qty, notional: qty * price };
    }
    const shares = Math.floor(amount);
    if (shares < 1) return { ok: false, error: 'Enter at least 1 share' };
    return { ok: true, qty: shares, notional: shares * price };
  }

  if (unit === 'notional') {
    const qty = roundQtyForMarket(amount / price, market);
    if (qty <= 0) return { ok: false, error: 'Amount is too small for this price' };
    return { ok: true, qty, notional: qty * price };
  }

  const qty = roundQtyForMarket(amount, market);
  if (qty <= 0) return { ok: false, error: 'Enter a positive quantity' };
  return { ok: true, qty, notional: qty * price };
}

/** Compact quantity string for on-chart pills and tables: IDX shows lots when whole, else shares. */
export function fmtPaperQty(qty: number, code: string): string {
  const market = marketOf(code);
  if (market === 'IDX') {
    if (qty >= IDX_LOT_SIZE && qty % IDX_LOT_SIZE === 0) {
      return `${(qty / IDX_LOT_SIZE).toLocaleString('en-US')}L`;
    }
    return Math.round(qty).toLocaleString('en-US');
  }
  const abs = Math.abs(qty);
  const maxDigits = abs >= 100 ? 2 : abs >= 1 ? 4 : 6;
  return qty.toLocaleString('en-US', { maximumFractionDigits: maxDigits });
}

/** Detailed quantity string for tables and tooltips (`10 lots (1,000)` on IDX). */
export function fmtPaperQtyLong(qty: number, code: string): string {
  const market = marketOf(code);
  if (market === 'IDX') {
    if (qty >= IDX_LOT_SIZE && qty % IDX_LOT_SIZE === 0) {
      const lots = qty / IDX_LOT_SIZE;
      return `${lots.toLocaleString('en-US')} ${lots === 1 ? 'lot' : 'lots'}`;
    }
    return `${Math.round(qty).toLocaleString('en-US')} sh`;
  }
  return fmtPaperQty(qty, code);
}

/** Exact money value for account balances and P&L (with sign when `signed` is true). */
export function fmtPaperMoney(amount: number, currency: PaperCurrency, signed = false): string {
  if (!Number.isFinite(amount)) return currency === 'IDR' ? 'Rp0' : '$0.00';
  const sign = amount < 0 ? '−' : signed && amount > 0 ? '+' : '';
  const abs = Math.abs(amount);
  if (currency === 'IDR') {
    return `${sign}Rp${Math.round(abs).toLocaleString('en-US')}`;
  }
  const digits = abs >= 1000 ? 2 : abs >= 1 || abs === 0 ? 2 : 4;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits })}`;
}

/** Compact P&L string for narrow on-chart pills (abbreviates large IDR amounts cleanly). */
export function fmtPillPnl(amount: number, currency: PaperCurrency): string {
  if (!Number.isFinite(amount)) return currency === 'IDR' ? 'Rp0' : '$0.00';
  const sign = amount < 0 ? '−' : amount > 0 ? '+' : '';
  const abs = Math.abs(amount);
  if (currency === 'IDR') {
    if (abs >= 1e9) return `${sign}Rp${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}Rp${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e4) return `${sign}Rp${(abs / 1e3).toFixed(0)}K`;
    return `${sign}Rp${Math.round(abs).toLocaleString('en-US')}`;
  }
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Signed percentage string (`+2.45%`, `−0.74%`). */
export function fmtSignedPct(pct: number): string {
  if (!Number.isFinite(pct)) return '0.00%';
  const sign = pct < 0 ? '−' : pct > 0 ? '+' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/** Currency symbol/prefix for a ticker. */
export function paperCurrencyOf(code: string): PaperCurrency {
  return currencyForMarket(marketOf(code));
}
