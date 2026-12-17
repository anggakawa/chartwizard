import { describe, expect, it } from 'vitest';
import { feeQuote, notionalMinor } from '../../src/shared/trading/money';
import {
  ceilToTick,
  customFeeSchedule,
  floorToTick,
  getFeeSchedule,
  getLotSize,
  IDX_COMPONENT,
  IDX_FEE_PRESETS,
  IDX_HOLIDAYS_2025,
  IDX_HOLIDAYS_2026,
  IDX_ONLINE_STANDARD,
  IDX_RULE_META,
  IDX_RULEBOOK_VERSION,
  IDX_SESSIONS_VERSION,
  isValidLot,
  isValidTick,
  legacyFeeSchedule,
  minPriceFor,
  NONE_FEE_SCHEDULE,
  priceLimitFor,
  tickSizeFor,
} from '../../src/shared/trading/rulebook';
import { TRADING_RULEBOOK_VERSION, type IdxBoard } from '../../src/shared/trading/types';

const D = 20261020; // first day of the verified transitional ARA/ARB regime
const LAST_D = 20261231; // last day of the transitional regime

describe('rulebook metadata', () => {
  it('re-exports the engine rulebook version and metadata verified on 2026-12-17', () => {
    expect(IDX_RULEBOOK_VERSION).toBe(TRADING_RULEBOOK_VERSION);
    expect(IDX_RULE_META.version).toBe(IDX_RULEBOOK_VERSION);
    expect(IDX_RULE_META.verifiedAt).toBe('2026-12-17');
    expect(IDX_RULE_META.source).toMatch(/^https:\/\//);
    expect(IDX_RULE_META.notes).toContain('2027');
    expect(typeof IDX_SESSIONS_VERSION).toBe('string');
    expect(IDX_SESSIONS_VERSION.length).toBeGreaterThan(0);
  });

  it('exports 2025 and 2026 holiday lists with source metadata', () => {
    expect(IDX_HOLIDAYS_2025).toContain(20250101);
    expect(IDX_HOLIDAYS_2025).toContain(20251231);
    expect(IDX_HOLIDAYS_2026).toContain(20260101);
    expect(IDX_HOLIDAYS_2026).toContain(20260817);
    expect(IDX_HOLIDAYS_2026).toHaveLength(22);
    expect(IDX_HOLIDAYS_2025).toHaveLength(24);
    expect(IDX_HOLIDAYS_2026.some((d) => d >= 20270101)).toBe(false);
  });
});

describe('lot size', () => {
  it('is 100 shares per lot from 2025-01-01 onward', () => {
    expect(getLotSize(20250101)).toBe(100);
    expect(getLotSize(20260101)).toBe(100);
    expect(getLotSize(20261231)).toBe(100);
    expect(getLotSize(20270101)).toBe(100); // latest verified lot size continues
  });

  it('validates positive whole-lot quantities', () => {
    expect(isValidLot(100, 20260101)).toBe(true);
    expect(isValidLot(200, 20260101)).toBe(true);
    expect(isValidLot(1500, 20260101)).toBe(true);
    expect(isValidLot(100, 20250101)).toBe(true);
    expect(isValidLot(50, 20260101)).toBe(false);
    expect(isValidLot(150, 20260101)).toBe(false);
    expect(isValidLot(100.5, 20260101)).toBe(false);
    expect(isValidLot(0, 20260101)).toBe(false);
    expect(isValidLot(-100, 20260101)).toBe(false);
    expect(isValidLot(Number.NaN, 20260101)).toBe(false);
    expect(isValidLot(Number.POSITIVE_INFINITY, 20260101)).toBe(false);
  });
});

describe('tick size', () => {
  it.each<[number, number]>([
    [1, 1],
    [50, 1],
    [199, 1],
    [200, 2],
    [202, 2],
    [499, 2],
    [500, 5],
    [995, 5],
    [1999, 5],
    [2000, 10],
    [4990, 10],
    [4999, 10],
    [5000, 25],
  ])('tickSizeFor(%i) = %i', (price, expected) => {
    expect(tickSizeFor(price, 20260101)).toBe(expected);
  });

  it('maps every band boundary correctly', () => {
    expect(tickSizeFor(199, 20260101)).toBe(1);
    expect(tickSizeFor(200, 20260101)).toBe(2);
    expect(tickSizeFor(499, 20260101)).toBe(2);
    expect(tickSizeFor(500, 20260101)).toBe(5);
    expect(tickSizeFor(1999, 20260101)).toBe(5);
    expect(tickSizeFor(2000, 20260101)).toBe(10);
    expect(tickSizeFor(4999, 20260101)).toBe(10);
    expect(tickSizeFor(5000, 20260101)).toBe(25);
    expect(tickSizeFor(10000, 20260101)).toBe(25);
    // Daily price limit is computed on the same reference price, so the regime dates do not change ticks.
    expect(tickSizeFor(200, D)).toBe(2);
    expect(tickSizeFor(5000, LAST_D)).toBe(25);
  });

  it('accepts only positive multiples of the tick size for the price band', () => {
    expect(isValidTick(199, 20260101)).toBe(true);
    expect(isValidTick(200, 20260101)).toBe(true);
    expect(isValidTick(201, 20260101)).toBe(false);
    expect(isValidTick(202, 20260101)).toBe(true);
    expect(isValidTick(498, 20260101)).toBe(true);
    expect(isValidTick(499, 20260101)).toBe(false);
    expect(isValidTick(500, 20260101)).toBe(true);
    expect(isValidTick(501, 20260101)).toBe(false);
    expect(isValidTick(505, 20260101)).toBe(true);
    expect(isValidTick(2000, 20260101)).toBe(true);
    expect(isValidTick(2005, 20260101)).toBe(false);
    expect(isValidTick(2010, 20260101)).toBe(true);
    expect(isValidTick(5000, 20260101)).toBe(true);
    expect(isValidTick(5010, 20260101)).toBe(false);
    expect(isValidTick(5025, 20260101)).toBe(true);
    expect(isValidTick(100, 20260101)).toBe(true);
    expect(isValidTick(100.5, 20260101)).toBe(false);
    expect(isValidTick(0, 20260101)).toBe(false);
    expect(isValidTick(-100, 20260101)).toBe(false);
    expect(isValidTick(Number.NaN, 20260101)).toBe(false);
  });
});

describe('minimum price', () => {
  it('is Rp50 before 2026-09-28 and Rp1 from 2026-09-28', () => {
    expect(minPriceFor(20250101)).toBe(50);
    expect(minPriceFor(20260927)).toBe(50);
    expect(minPriceFor(20260928)).toBe(1);
    expect(minPriceFor(D)).toBe(1);
    expect(minPriceFor(LAST_D)).toBe(1);
    expect(minPriceFor(20270101)).toBe(1);
  });
});

describe('floorToTick / ceilToTick', () => {
  it('rounds to valid tick multiples', () => {
    expect(floorToTick(268.65, 1)).toBe(268);
    expect(ceilToTick(185.07, 1)).toBe(186);
    expect(floorToTick(251.25, 2)).toBe(250);
    expect(ceilToTick(186.93, 2)).toBe(188);
    expect(floorToTick(1250, 5)).toBe(1250);
    expect(ceilToTick(930, 5)).toBe(930);
    expect(ceilToTick(930.01, 5)).toBe(935);
    expect(floorToTick(949.99, 10)).toBe(940);
    expect(ceilToTick(5580, 25)).toBe(5600);
  });

  it('tolerates floating-point noise on exact multiples', () => {
    // 1000 * 0.93 and similar products can land a hair above an exact tick multiple.
    expect(ceilToTick(1000 * 0.93, 5)).toBe(930);
    expect(ceilToTick(1500 * 0.93, 5)).toBe(1395);
    expect(floorToTick(3000 * 1.25, 10)).toBe(3750);
    expect(ceilToTick(3000 * 0.93, 10)).toBe(2790);
  });

  it('rejects invalid tick inputs', () => {
    expect(() => floorToTick(100, 0)).toThrow(RangeError);
    expect(() => ceilToTick(100, -5)).toThrow(RangeError);
    expect(() => ceilToTick(Number.NaN, 5)).toThrow(RangeError);
  });
});

describe('priceLimitFor - regime window', () => {
  const base = { price: 100, board: 'main' as IdxBoard, previousClose: 100 };

  it('returns null before the transitional regime starts', () => {
    expect(priceLimitFor({ ...base, date: 20250101 })).toBeNull();
    expect(priceLimitFor({ ...base, date: 20260928 })).toBeNull();
    expect(priceLimitFor({ ...base, date: 20261019 })).toBeNull();
  });

  it('returns null from 2027-01-01 onward (2027 regime unverified, no guessing)', () => {
    expect(priceLimitFor({ ...base, date: 20270101 })).toBeNull();
    expect(priceLimitFor({ ...base, date: 20270102 })).toBeNull();
    expect(priceLimitFor({ ...base, date: 20271231 })).toBeNull();
    expect(priceLimitFor({ ...base, date: 20280101 })).toBeNull();
  });

  it('is active on the first and last day of the transitional window', () => {
    expect(priceLimitFor({ ...base, date: D })).not.toBeNull();
    expect(priceLimitFor({ ...base, date: LAST_D })).not.toBeNull();
  });

  it('returns source and verified: true', () => {
    const result = priceLimitFor({ ...base, date: D });
    expect(result).not.toBeNull();
    expect(result?.source).toMatch(/^https:\/\//);
    expect(result?.verified).toBe(true);
    expect(result?.upper).toBe(135);
    expect(result?.lower).toBe(93);
  });
});

describe('priceLimitFor - main / development / new-economy boards (transitional 2026-10-20..2026-12-31)', () => {
  const cases: Array<[number, number, number, string]> = [
    // [previousClose, expected upper, expected lower, band note]
    [1, 2, 1, 'Rp1-10 band + Rp1, lower clamped to minimum price Rp1'],
    [5, 6, 4, 'Rp1-10 band +-Rp1'],
    [10, 11, 9, 'top of Rp1-10 band'],
    [11, 14, 10, 'Rp11-14: ARA 35% (14.85 -> 14), ARB Rp1'],
    [14, 18, 13, 'top of Rp11-14 band: ARA 18.9 -> 18, ARB Rp1'],
    [15, 20, 14, 'Rp15-200: ARA 35% (20.25 -> 20), ARB 7% (13.95 -> 14)'],
    [25, 33, 24, 'Rp15-200 low end with tick Rp1'],
    [100, 135, 93, 'ARA 35%, ARB 7%'],
    [150, 202, 140, 'tick Rp1 from prev 150; 202.5 -> 202 and 139.5 -> 140'],
    [199, 268, 186, '268.65 -> 268 and 185.07 -> 186'],
    [200, 270, 186, 'tick Rp2 at prev 200: 270 and 186'],
    [201, 250, 188, '>200-5000: ARA 25% (251.25 -> 250 on tick 2), ARB 7% (186.93 -> 188)'],
    [1000, 1250, 930, 'tick Rp5: 1250 and 930 exactly'],
    [2500, 3120, 2330, 'tick Rp10: 3125 -> 3120 and 2325 -> 2330 (prev tick used for both)'],
    [5000, 6250, 4650, 'top of >200-5000 band, tick Rp25'],
    [5001, 6000, 4675, '>5000: ARA 20% (6001.2 -> 6000), ARB 7% (4650.93 -> 4675), tick 25'],
    [10000, 12000, 9300, '>5000 band: 120% and 93% both land on tick 25'],
  ];

  it.each(cases)('previousClose %i -> upper %i, lower %i (%s)', (previousClose, upper, lower) => {
    const result = priceLimitFor({ price: previousClose, board: 'main', previousClose, date: D });
    expect(result).not.toBeNull();
    expect(result?.upper).toBe(upper);
    expect(result?.lower).toBe(lower);
  });

  it('applies the same regular-board limits to development and new-economy boards', () => {
    for (const board of ['main', 'development', 'new-economy'] as const) {
      expect(priceLimitFor({ price: 100, board, previousClose: 100, date: D })).toMatchObject({
        upper: 135,
        lower: 93,
      });
      expect(priceLimitFor({ price: 11, board, previousClose: 11, date: D })).toMatchObject({
        upper: 14,
        lower: 10,
      });
      expect(priceLimitFor({ price: 10000, board, previousClose: 10000, date: D })).toMatchObject({
        upper: 12000,
        lower: 9300,
      });
    }
  });

  it('keeps upper and lower aligned to the previous close tick size across band edges', () => {
    for (const previousClose of [100, 201, 1000, 2500, 5001, 10000]) {
      const result = priceLimitFor({ price: previousClose, board: 'main', previousClose, date: D });
      expect(result).not.toBeNull();
      const tick = tickSizeFor(previousClose, D);
      expect((result as { upper: number }).upper % tick).toBe(0);
      expect((result as { lower: number }).lower % tick).toBe(0);
    }
  });

  it('uses previousClose (the day reference price) for band and tick selection, not the order price', () => {
    // prev 10 is in the Rp1-10 band even though the order price is 12.
    expect(priceLimitFor({ price: 12, board: 'main', previousClose: 10, date: D })).toMatchObject({
      upper: 11,
      lower: 9,
    });
    // prev 1000 -> tick 5 even though the computed upper (1250) would be tick 10 by its own band.
    const result = priceLimitFor({ price: 1200, board: 'main', previousClose: 1000, date: D });
    expect(result).toMatchObject({ upper: 1250, lower: 930 });
  });

  it('falls back to price as reference only when previousClose is unusable', () => {
    expect(priceLimitFor({ price: 100, board: 'main', previousClose: 0, date: D })).toMatchObject({
      upper: 135,
      lower: 93,
    });
    expect(priceLimitFor({ price: 100, board: 'main', previousClose: Number.NaN, date: D })).toMatchObject({
      upper: 135,
      lower: 93,
    });
  });

  it('returns null for unusable reference prices', () => {
    expect(priceLimitFor({ price: 0, board: 'main', previousClose: 0, date: D })).toBeNull();
    expect(priceLimitFor({ price: Number.NaN, board: 'main', previousClose: Number.NaN, date: D })).toBeNull();
  });
});

describe('priceLimitFor - acceleration / watchlist boards (transitional)', () => {
  it.each<[number, number, number]>([
    [5, 6, 4], // Rp1-10 => +-Rp1
    [10, 11, 9],
    [11, 12, 10], // >Rp10 => +-10% on tick Rp1 (12.1 -> 12, 9.9 -> 10)
    [100, 110, 90],
    [1000, 1100, 900], // tick Rp5
    [2500, 2750, 2250], // tick Rp10
    [5000, 5500, 4500], // tick Rp25
    [5001, 5500, 4525], // tick 25: 5501.1 -> 5500, 4500.9 -> 4525
  ])('previousClose %i -> upper %i, lower %i', (previousClose, upper, lower) => {
    for (const board of ['acceleration', 'watchlist'] as const) {
      expect(priceLimitFor({ price: previousClose, board, previousClose, date: D })).toMatchObject({
        upper,
        lower,
      });
    }
  });

  it('follows the restricted-board bands rather than the regular-board bands', () => {
    // Regular board at 100 gives 135/93; acceleration/watchlist give +-10%.
    expect(priceLimitFor({ price: 100, board: 'main', previousClose: 100, date: D })).toMatchObject({
      upper: 135,
      lower: 93,
    });
    expect(priceLimitFor({ price: 100, board: 'acceleration', previousClose: 100, date: D })).toMatchObject({
      upper: 110,
      lower: 90,
    });
    expect(priceLimitFor({ price: 12, board: 'watchlist', previousClose: 12, date: D })).toMatchObject({
      upper: 13,
      lower: 11,
    });
  });
});

describe('fee schedules', () => {
  it('defines the standard online preset', () => {
    expect(IDX_ONLINE_STANDARD).toMatchObject({
      id: 'idx-online-standard',
      label: 'IDX Online Standard',
      buyBps: 15,
      sellBps: 25,
      statutory: false,
      brokerBuyBps: 15,
      brokerSellBps: 25,
      effectiveFrom: 20250101,
      verifiedAt: '2026-12-17',
    });
    expect(IDX_ONLINE_STANDARD.source).toMatch(/^https:\/\//);
  });

  it('defines the component preset as broker 15/25 bps plus statutory levies', () => {
    expect(IDX_COMPONENT).toMatchObject({
      id: 'idx-component',
      label: 'IDX Component',
      buyBps: 19.33,
      sellBps: 39.33,
      statutory: true,
      brokerBuyBps: 15,
      brokerSellBps: 25,
      effectiveFrom: 20250101,
      verifiedAt: '2026-12-17',
    });
    expect(IDX_COMPONENT.buyBps).toBeCloseTo(15 + 4.33, 10);
    expect(IDX_COMPONENT.sellBps).toBeCloseTo(25 + 14.33, 10);
    expect(IDX_COMPONENT.source).toMatch(/^https:\/\//);
  });

  it('defines the no-fee preset and the preset record', () => {
    expect(NONE_FEE_SCHEDULE).toMatchObject({
      id: 'none',
      label: 'No fees',
      buyBps: 0,
      sellBps: 0,
      statutory: false,
      effectiveFrom: 20250101,
      verifiedAt: '2026-12-17',
    });
    expect(IDX_FEE_PRESETS.standard).toBe(IDX_ONLINE_STANDARD);
    expect(IDX_FEE_PRESETS.component).toBe(IDX_COMPONENT);
    expect(IDX_FEE_PRESETS.none).toBe(NONE_FEE_SCHEDULE);
  });

  it('has source, verifiedAt and effectiveFrom metadata on every schedule', () => {
    const schedules = [
      IDX_ONLINE_STANDARD,
      IDX_COMPONENT,
      NONE_FEE_SCHEDULE,
      customFeeSchedule(10, 20),
      legacyFeeSchedule(18),
    ];
    for (const schedule of schedules) {
      expect(schedule.source.length).toBeGreaterThan(0);
      expect(schedule.verifiedAt).toBe('2026-12-17');
      expect(schedule.effectiveFrom).toBe(20250101);
    }
  });

  it('builds custom fee schedules', () => {
    expect(customFeeSchedule(10, 20)).toMatchObject({
      id: 'custom-bps',
      label: 'Custom 10/20 bps',
      buyBps: 10,
      sellBps: 20,
      statutory: false,
      source: 'user-defined',
    });
    expect(customFeeSchedule(10, 20, 'My Broker').label).toBe('My Broker');
    expect(customFeeSchedule(0, 0)).toMatchObject({ buyBps: 0, sellBps: 0, statutory: false });
    expect(() => customFeeSchedule(-1, 20)).toThrow(RangeError);
    expect(() => customFeeSchedule(10, Number.NaN)).toThrow(RangeError);
    expect(() => customFeeSchedule(Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);
  });

  it('builds legacy fee schedules with the same bps on both sides', () => {
    expect(legacyFeeSchedule(18)).toMatchObject({
      id: 'legacy-bps',
      label: 'Legacy commission',
      buyBps: 18,
      sellBps: 18,
      statutory: false,
    });
    expect(() => legacyFeeSchedule(-0.1)).toThrow(RangeError);
  });

  it('getFeeSchedule resolves presets into fresh copies', () => {
    const standard = getFeeSchedule('idx-online-standard');
    expect(standard).toEqual(IDX_ONLINE_STANDARD);
    expect(standard).not.toBe(IDX_ONLINE_STANDARD);
    standard.buyBps = 999;
    expect(IDX_ONLINE_STANDARD.buyBps).toBe(15);

    const component = getFeeSchedule('idx-component');
    expect(component).toEqual(IDX_COMPONENT);
    expect(component).not.toBe(IDX_COMPONENT);

    // Options do not override built-in presets.
    expect(getFeeSchedule('idx-component', { buyBps: 99, sellBps: 99 })).toEqual(IDX_COMPONENT);

    const none = getFeeSchedule('none');
    expect(none).toEqual(NONE_FEE_SCHEDULE);
    expect(none).not.toBe(NONE_FEE_SCHEDULE);
  });

  it('getFeeSchedule resolves custom-bps and legacy-bps with options', () => {
    expect(getFeeSchedule('custom-bps', { buyBps: 12, sellBps: 22 })).toMatchObject({
      id: 'custom-bps',
      label: 'Custom 12/22 bps',
      buyBps: 12,
      sellBps: 22,
      statutory: false,
    });
    expect(getFeeSchedule('custom-bps', { buyBps: 12 })).toMatchObject({ buyBps: 12, sellBps: 12 });
    expect(getFeeSchedule('custom-bps')).toMatchObject({ buyBps: 0, sellBps: 0 });
    expect(getFeeSchedule('legacy-bps', { feeBps: 18 })).toMatchObject({
      id: 'legacy-bps',
      label: 'Legacy commission',
      buyBps: 18,
      sellBps: 18,
      statutory: false,
    });
  });
});

describe('fee presets integrate with money.feeQuote', () => {
  it('charges 0.15% / 0.25% on Rp10,000,000 with the standard preset', () => {
    const schedule = getFeeSchedule('idx-online-standard');
    expect(notionalMinor(1000, 10000, 'IDR')).toBe(10_000_000);

    const buy = feeQuote({ code: 'BBCA', side: 'buy', qty: 1000, price: 10000, feeSchedule: schedule, currency: 'IDR' });
    expect(buy).toEqual({
      broker: 15_000,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: 15_000,
    });

    const sell = feeQuote({
      code: 'BBCA',
      side: 'sell',
      qty: 1000,
      price: 10000,
      feeSchedule: schedule,
      currency: 'IDR',
    });
    expect(sell).toEqual({
      broker: 25_000,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: 25_000,
    });
  });

  it('itemises statutory components with the component preset', () => {
    const schedule = getFeeSchedule('idx-component');

    const buy = feeQuote({ code: 'BBCA', side: 'buy', qty: 1000, price: 10000, feeSchedule: schedule, currency: 'IDR' });
    expect(buy).toEqual({
      broker: 15_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 0,
      total: 19_330,
    });

    const sell = feeQuote({
      code: 'BBCA',
      side: 'sell',
      qty: 1000,
      price: 10000,
      feeSchedule: schedule,
      currency: 'IDR',
    });
    expect(sell).toEqual({
      broker: 25_000,
      exchange: 1_800,
      clearing: 900,
      ksei: 300,
      guarantee: 1_000,
      vat: 330,
      salesTax: 10_000,
      total: 39_330,
    });
  });

  it('charges nothing with the none preset', () => {
    const schedule = getFeeSchedule('none');
    const quote = feeQuote({ code: 'BBCA', side: 'buy', qty: 1000, price: 10000, feeSchedule: schedule, currency: 'IDR' });
    expect(quote).toEqual({
      broker: 0,
      exchange: 0,
      clearing: 0,
      ksei: 0,
      guarantee: 0,
      vat: 0,
      salesTax: 0,
      total: 0,
    });
  });

  it('uses custom and legacy bps on both sides', () => {
    const custom = getFeeSchedule('custom-bps', { buyBps: 12, sellBps: 22 });
    expect(
      feeQuote({ code: 'BBCA', side: 'buy', qty: 1000, price: 10000, feeSchedule: custom, currency: 'IDR' }).total,
    ).toBe(12_000);
    expect(
      feeQuote({ code: 'BBCA', side: 'sell', qty: 1000, price: 10000, feeSchedule: custom, currency: 'IDR' }).total,
    ).toBe(22_000);

    const legacy = getFeeSchedule('legacy-bps', { feeBps: 18 });
    expect(
      feeQuote({ code: 'BBCA', side: 'buy', qty: 1000, price: 10000, feeSchedule: legacy, currency: 'IDR' }).total,
    ).toBe(18_000);
    expect(
      feeQuote({ code: 'BBCA', side: 'sell', qty: 1000, price: 10000, feeSchedule: legacy, currency: 'IDR' }).total,
    ).toBe(18_000);
  });
});
