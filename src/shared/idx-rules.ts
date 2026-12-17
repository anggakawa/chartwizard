/**
 * Shared IDX market-microstructure realism rules.
 * Pure TypeScript (no DOM, Electron, or SQLite) so both core/ and
 * addons-pro/pro-research/ can consume it across the open-core boundary.
 */

/* ----------------------------------------------------------------------------
 * Fraksi Harga (BEI tick size — Kep-00136/BEI/09-2026)
 * ------------------------------------------------------------------------- */

export type TickSnapMode = 'nearest' | 'floor' | 'ceil';

export function idxTickSize(price: number): number {
  if (!Number.isFinite(price) || price < 200) return 1;
  if (price < 500) return 2;
  if (price < 2000) return 5;
  if (price < 5000) return 10;
  return 25;
}

export function snapToIdxTick(price: number, mode: TickSnapMode = 'nearest'): number {
  if (!Number.isFinite(price) || !(price > 1)) return 1;
  const tick = idxTickSize(price);
  const units = price / tick;
  const snapped =
    mode === 'floor'
      ? Math.floor(units + 1e-9)
      : mode === 'ceil'
        ? Math.ceil(units - 1e-9)
        : Math.round(units);
  return Math.max(1, snapped * tick);
}

export function stepIdxPrice(price: number, ticks: number): number {
  let cur = Number.isFinite(price) ? Math.max(1, price) : 1;
  if (!Number.isFinite(ticks)) return cur;
  const steps = Math.trunc(ticks);
  if (steps > 0) {
    for (let i = 0; i < steps; i++) cur += idxTickSize(cur);
  } else if (steps < 0) {
    for (let i = 0; i < -steps; i++) {
      if (cur <= 1) return 1;
      // Step using the tier of the price just below the current one so that
      // crossing 200 / 500 / 2,000 / 5,000 steps by the lower tier's tick.
      const tick = idxTickSize(Math.max(1, cur - 1e-9));
      cur = Math.max(1, cur - tick);
    }
  }
  return cur;
}

/* ----------------------------------------------------------------------------
 * Asymmetric IDX fees & broker presets
 * ------------------------------------------------------------------------- */

export type IdxFeePresetId =
  | 'idx-default'
  | 'stockbit'
  | 'ajaib'
  | 'mirae'
  | 'ipot'
  | 'mandiri'
  | 'bca'
  | 'zero';

export type FeePreset = {
  id: IdxFeePresetId;
  label: string;
  buyBps: number;
  sellBps: number;
  note: string;
};

export const IDX_DEFAULT_BUY_BPS = 15; // 0.15%
export const IDX_DEFAULT_SELL_BPS = 25; // 0.25% (0.15% broker + 0.10% PPh Final)

export const IDX_FEE_PRESETS: readonly FeePreset[] = [
  { id: 'idx-default', label: 'IDX Standard (0.15% / 0.25%)', buyBps: 15, sellBps: 25, note: 'Typical online broker + 0.10% PPh Final' },
  { id: 'stockbit', label: 'Stockbit / Bibit (0.15% / 0.25%)', buyBps: 15, sellBps: 25, note: '0.15% buy · 0.25% sell' },
  { id: 'ajaib', label: 'Ajaib (0.15% / 0.25%)', buyBps: 15, sellBps: 25, note: '0.15% buy · 0.25% sell' },
  { id: 'mirae', label: 'Mirae Asset (0.15% / 0.25%)', buyBps: 15, sellBps: 25, note: '0.15% buy · 0.25% sell' },
  { id: 'ipot', label: 'IPOT (0.19% / 0.29%)', buyBps: 19, sellBps: 29, note: '0.19% buy · 0.29% sell' },
  { id: 'mandiri', label: 'Mandiri Sekuritas (0.18% / 0.28%)', buyBps: 18, sellBps: 28, note: '0.18% buy · 0.28% sell' },
  { id: 'bca', label: 'BCA Sekuritas (0.18% / 0.28%)', buyBps: 18, sellBps: 28, note: '0.18% buy · 0.28% sell' },
  { id: 'zero', label: 'Zero Fees (0% / 0%)', buyBps: 0, sellBps: 0, note: 'No commission or tax (raw)' },
];

export function findIdxFeePreset(id: string): FeePreset | undefined {
  return IDX_FEE_PRESETS.find((p) => p.id === id);
}

/* ----------------------------------------------------------------------------
 * Scale-invariant ARA/ARB limit-lock & zero-volume fill guard
 * ------------------------------------------------------------------------- */

export type LimitLockReason = 'zero_volume' | 'ara_locked' | 'arb_locked';

export type LimitBar = { o: number; h: number; l: number; c: number; v?: number };

/** Flat candle tolerance: relative range <= 1e-6 (covers float scaling noise). */
const FLAT_TOL = 1e-6;
/** Flat-bar up move threshold catching FCA (10%) and Regular ARA (20/25/35%). */
export const ARA_FLAT_MIN_RET = 0.095;
/** Flat-bar down move threshold catching historical COVID ARB (-7%), FCA (-10%), and current ARB (-15%). */
export const ARB_FLAT_MAX_RET = -0.065;

/**
 * Returns why a bar cannot be filled for `orderSide` ('buy' | 'sell'), or null if tradeable.
 * - Zero volume (`v <= 0`): blocks both buy and sell (suspended / no trades).
 * - Flat bar (`H ≈ L`) up >= +9.5% vs `prevClose`: blocks 'buy' (locked ARA, no offer queue).
 * - Flat bar (`H ≈ L`) down <= -6.5% vs `prevClose`: blocks 'sell' (locked ARB, no bid queue / "nyangkut ARB").
 */
export function barLockReason(
  bar: LimitBar,
  prevClose: number | null,
  orderSide: 'buy' | 'sell',
): LimitLockReason | null {
  if (bar.v !== undefined && bar.v !== null && bar.v <= 0) return 'zero_volume';
  if (prevClose === null || !Number.isFinite(prevClose) || prevClose <= 0) return null;

  const hi = Math.abs(bar.h);
  const lo = Math.abs(bar.l);
  const denom = Math.max(hi, lo);
  const range = Math.abs(bar.h - bar.l);
  const isFlat = denom <= 0 ? range === 0 : range / denom <= FLAT_TOL;
  if (!isFlat) return null;

  const ret = bar.c / prevClose - 1;
  if (ret >= ARA_FLAT_MIN_RET && orderSide === 'buy') return 'ara_locked';
  if (ret <= ARB_FLAT_MAX_RET && orderSide === 'sell') return 'arb_locked';
  return null;
}
