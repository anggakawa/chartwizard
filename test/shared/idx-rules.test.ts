import { describe, expect, it } from 'vitest';
import {
  ARB_FLAT_MAX_RET,
  ARA_FLAT_MIN_RET,
  IDX_DEFAULT_BUY_BPS,
  IDX_DEFAULT_SELL_BPS,
  IDX_FEE_PRESETS,
  barLockReason,
  findIdxFeePreset,
  idxTickSize,
  snapToIdxTick,
  stepIdxPrice,
} from '../../src/shared/idx-rules';

describe('idx-rules Fraksi Harga', () => {
  it('returns BEI tick sizes across all five tiers', () => {
    expect(idxTickSize(50)).toBe(1);
    expect(idxTickSize(199)).toBe(1);
    expect(idxTickSize(200)).toBe(2);
    expect(idxTickSize(498)).toBe(2);
    expect(idxTickSize(500)).toBe(5);
    expect(idxTickSize(1995)).toBe(5);
    expect(idxTickSize(2000)).toBe(10);
    expect(idxTickSize(4990)).toBe(10);
    expect(idxTickSize(5000)).toBe(25);
    expect(idxTickSize(10000)).toBe(25);
  });

  it('snaps to nearest, floor, and ceil ticks with floor clamp at 1', () => {
    expect(snapToIdxTick(1)).toBe(1);
    expect(snapToIdxTick(0)).toBe(1);
    expect(snapToIdxTick(-50)).toBe(1);
    expect(snapToIdxTick(202.4)).toBe(202);
    expect(snapToIdxTick(203.6)).toBe(204);
    expect(snapToIdxTick(1003, 'floor')).toBe(1000);
    expect(snapToIdxTick(1003, 'ceil')).toBe(1005);
    expect(snapToIdxTick(0.2, 'ceil')).toBe(1);
  });

  it('steps across tier boundaries one tick at a time', () => {
    expect(stepIdxPrice(200, -1)).toBe(199);
    expect(stepIdxPrice(500, -1)).toBe(498);
    expect(stepIdxPrice(2000, -1)).toBe(1995);
    expect(stepIdxPrice(5000, -1)).toBe(4990);
    expect(stepIdxPrice(199, 1)).toBe(200);
    expect(stepIdxPrice(498, 1)).toBe(500);
    expect(stepIdxPrice(1, -1)).toBe(1);
    expect(stepIdxPrice(1, 1)).toBe(2);
  });
});

describe('idx-rules ARA/ARB and zero-volume lock', () => {
  const flat = (price: number, v = 1000) => ({ o: price, h: price, l: price, c: price, v });

  it('blocks both sides on zero volume', () => {
    expect(barLockReason(flat(1000, 0), 1000, 'buy')).toBe('zero_volume');
    expect(barLockReason(flat(1000, 0), 1000, 'sell')).toBe('zero_volume');
  });

  it('blocks buys on flat ARA bars and allows sells', () => {
    expect(barLockReason(flat(1100), 1000, 'buy')).toBe('ara_locked');
    expect(barLockReason(flat(1250), 1000, 'buy')).toBe('ara_locked');
    expect(barLockReason(flat(1100), 1000, 'sell')).toBeNull();
  });

  it('blocks sells on flat ARB bars and allows buys', () => {
    expect(barLockReason(flat(930), 1000, 'sell')).toBe('arb_locked');
    expect(barLockReason(flat(850), 1000, 'sell')).toBe('arb_locked');
    expect(barLockReason(flat(930), 1000, 'buy')).toBeNull();
  });

  it('allows normal intraday-range bars even when close is down 15%', () => {
    const bar = { o: 1000, h: 1000, l: 850, c: 850, v: 5000 };
    expect(barLockReason(bar, 1000, 'sell')).toBeNull();
  });

  it('is scale invariant on adjusted bars', () => {
    const raw = flat(850);
    const scaled = { o: 850 * 0.37, h: 850 * 0.37, l: 850 * 0.37, c: 850 * 0.37, v: 1000 };
    expect(barLockReason(scaled, 1000 * 0.37, 'sell')).toBe(
      barLockReason(raw, 1000, 'sell'),
    );
    expect(barLockReason(scaled, 1000 * 0.37, 'sell')).toBe('arb_locked');
    expect(ARA_FLAT_MIN_RET).toBeGreaterThanOrEqual(0.095);
    expect(ARB_FLAT_MAX_RET).toBeLessThanOrEqual(-0.065);
  });
});

describe('idx-rules fee presets', () => {
  it('exposes realistic IDX defaults and zero preset', () => {
    expect(IDX_DEFAULT_BUY_BPS).toBe(15);
    expect(IDX_DEFAULT_SELL_BPS).toBe(25);
    expect(findIdxFeePreset('idx-default')).toMatchObject({ buyBps: 15, sellBps: 25 });
    expect(findIdxFeePreset('zero')).toMatchObject({ buyBps: 0, sellBps: 0 });
    expect(IDX_FEE_PRESETS.length).toBeGreaterThanOrEqual(8);
  });

  it('handles non-finite inputs defensively in tick helpers', () => {
    expect(idxTickSize(NaN)).toBe(1);
    expect(idxTickSize(Infinity)).toBe(1);
    expect(snapToIdxTick(Infinity)).toBe(1);
    expect(snapToIdxTick(NaN)).toBe(1);
    expect(stepIdxPrice(1000, Infinity)).toBe(1000);
    expect(stepIdxPrice(1000, NaN)).toBe(1000);
  });
});
