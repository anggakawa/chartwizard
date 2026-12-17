// Effective-dated IDX market rules, holidays, sessions and fee presets.
// Pure data module: no DOM, no Node, no wall clock.
//
// Every rule set carries `source`, `verifiedAt` (ISO date) and `notes` metadata.
// Facts below were verified on 2026-12-17. Where the next regime (2027+) has not been
// verified, the data is deliberately absent instead of guessed.
import type { FeeSchedule, IdxBoard, TradingSessionKind } from '../types';
import { TRADING_RULEBOOK_VERSION } from '../types';

export type IdxRuleMeta = {
  /** Primary source URL (or explicit provenance marker for user-defined schedules). */
  source: string;
  /** ISO date (yyyy-mm-dd) on which the rule set was verified. */
  verifiedAt: string;
  notes: string;
};

export const IDX_VERIFIED_AT = '2026-12-17';

export const IDX_SOURCES = Object.freeze({
  /** Peraturan Nomor II-A tentang Perdagangan Efek Bersifat Ekuitas (Okt 2026, includes fraction/lot tables). */
  tradingRules:
    'https://www.idx.co.id/Media/stumk2gi/signed_peraturan_nomor_ii_a_tentang_perdagangan_efek_bersifat_ekuitas-261020.pdf',
  /** IDX press release on the 20 Oct 2026 ARA/ARB adjustment (ARB 7%, Rp11-14 ARB Rp1). */
  priceLimits: 'https://www.idx.co.id/id/berita/siaran-pers/2732',
  /** Minimum price Rp1 effective 28 Sep 2026. */
  minPrice:
    'https://m.antaranews.com/amp/berita/5751471/bei-harga-saham-terendah-rp1-berlaku-efektif-mulai-28-september-2026',
  /** Regular market session timetable (Mon-Thu and Friday, WIB). */
  sessions:
    'https://www.kafsekuritas.co.id/id/post/bursa-saham-buka-jam-berapa-jadwal-lengkap-perdagangan-bei-terbaru-november-2026',
  /** IDX trading-holiday calendar 2025 (24 weekday closures). */
  holidays2025:
    'https://www.cnbcindonesia.com/market/20241017113149-17-580475/investor-wajib-tahu-ini-jadwal-libur-bursa-tahun-2025',
  /** IDX Announcement Peng-00171/BEI.POP/09-2025: Libur Bursa 2026 (22 weekday closures, 239 trading days). */
  holidays2026:
    'https://idx.id/StaticData/NewsAndAnnouncement/ANNOUNCEMENTSTOCK/Exchange/Peng-00171%20Libur%20Bursa%202026-No.%20Peng-00171BEI.POP09-2025.pdf',
  /** Stockbit Sekuritas standard online fee: 0.15% buy / 0.25% sell. */
  fees: 'https://play.google.com/store/apps/details?id=com.stockbit.android',
});

// ---------------------------------------------------------------------------
// Overall rulebook metadata
// ---------------------------------------------------------------------------

export const IDX_RULE_META: Readonly<{
  version: string;
  source: string;
  verifiedAt: string;
  notes: string;
}> = Object.freeze({
  version: TRADING_RULEBOOK_VERSION,
  source: IDX_SOURCES.priceLimits,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'IDX rules verified 2026-12-17. Price limits encode only the transitional regime 2026-10-20..2026-12-31; ' +
    'no limit rule is active before 2026-10-20 or from 2027-01-01 onward because the 2027 ARA/ARB regime ' +
    '(symmetric ARB) is pending/unverified in this rulebook. Holidays cover 2025 and 2026 only; 2027 holidays ' +
    'are not invented. Lot size and tick fractions apply from 2025-01-01 onward; minimum price is Rp50 before ' +
    '2026-09-28 and Rp1 from 2026-09-28.',
});

// ---------------------------------------------------------------------------
// Lot size (regular / cash market)
// ---------------------------------------------------------------------------

export const IDX_LOT_SIZE_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.tradingRules,
  verifiedAt: IDX_VERIFIED_AT,
  notes: 'Regular/cash market lot is 100 shares (1 lot). Unchanged through 2025-01-01..2026-12-17.',
});

export type IdxLotSizeRule = {
  effectiveFrom: number;
  lotSize: number;
  meta: IdxRuleMeta;
};

export const IDX_LOT_SIZE_RULES: readonly IdxLotSizeRule[] = Object.freeze([
  Object.freeze({ effectiveFrom: 20250101, lotSize: 100, meta: IDX_LOT_SIZE_META }),
]);

// ---------------------------------------------------------------------------
// Tick size (price fraction)
// ---------------------------------------------------------------------------

export const IDX_TICK_SIZE_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.tradingRules,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'Price fractions: <200 => Rp1; 200..<500 => Rp2; 500..<2000 => Rp5; 2000..<5000 => Rp10; ' +
    '>=5000 => Rp25. Bands are keyed on the price being quoted (or, for ARA/ARB, the day reference price).',
});

export type IdxTickBand = {
  /** Inclusive lower bound (rupiah). */
  minPrice: number;
  /** Exclusive upper bound (rupiah); null = unbounded above. */
  maxPriceExclusive: number | null;
  tick: number;
};

export type IdxTickSizeRule = {
  effectiveFrom: number;
  bands: readonly IdxTickBand[];
  meta: IdxRuleMeta;
};

export const IDX_TICK_SIZE_BANDS: readonly IdxTickBand[] = Object.freeze([
  Object.freeze({ minPrice: 0, maxPriceExclusive: 200, tick: 1 }),
  Object.freeze({ minPrice: 200, maxPriceExclusive: 500, tick: 2 }),
  Object.freeze({ minPrice: 500, maxPriceExclusive: 2000, tick: 5 }),
  Object.freeze({ minPrice: 2000, maxPriceExclusive: 5000, tick: 10 }),
  Object.freeze({ minPrice: 5000, maxPriceExclusive: null, tick: 25 }),
]);

export const IDX_TICK_SIZE_RULES: readonly IdxTickSizeRule[] = Object.freeze([
  Object.freeze({ effectiveFrom: 20250101, bands: IDX_TICK_SIZE_BANDS, meta: IDX_TICK_SIZE_META }),
]);

// ---------------------------------------------------------------------------
// Minimum price
// ---------------------------------------------------------------------------

export const IDX_MIN_PRICE_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.minPrice,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'Minimum price Rp50 under the prior regime; lowered to Rp1 effective 2026-09-28 (SK Direksi BEI, 21 Sep 2026).',
});

export type IdxMinPriceRule = {
  effectiveFrom: number;
  minPrice: number;
  meta: IdxRuleMeta;
};

export const IDX_MIN_PRICE_RULES: readonly IdxMinPriceRule[] = Object.freeze([
  Object.freeze({
    effectiveFrom: 20250101,
    minPrice: 50,
    meta: Object.freeze({
      source: IDX_SOURCES.minPrice,
      verifiedAt: IDX_VERIFIED_AT,
      notes: 'Minimum price Rp50 in force before 2026-09-28 (rulebook coverage starts 2025-01-01).',
    }),
  }),
  Object.freeze({
    effectiveFrom: 20260928,
    minPrice: 1,
    meta: Object.freeze({
      source: IDX_SOURCES.minPrice,
      verifiedAt: IDX_VERIFIED_AT,
      notes: 'Minimum price Rp1 effective 2026-09-28; still in force on 2026-12-17.',
    }),
  }),
]);

// ---------------------------------------------------------------------------
// Auto Rejection Atas / Bawah (ARA / ARB) - transitional regime only
// ---------------------------------------------------------------------------

/**
 * ARA/ARB bound: a fixed rupiah amount or a percentage of the previous close.
 */
export type IdxPriceLimitBound =
  | { kind: 'pct'; pct: number }
  | { kind: 'amount'; amount: number /** rupiah */ };

/**
 * A reference-price band. Bands are evaluated in order against the previous close and the
 * first band whose `maxPrice` is >= the reference price (or null) applies.
 */
export type IdxPriceLimitBand = {
  /** Inclusive upper bound of the reference price in rupiah; null = unbounded above. */
  maxPrice: number | null;
  upper: IdxPriceLimitBound;
  lower: IdxPriceLimitBound;
};

export type IdxPriceLimitBoardGroup = 'regular' | 'restricted';

export type IdxPriceLimitRegime = {
  id: string;
  /** Inclusive first date (yyyymmdd) on which the regime applies. */
  effectiveFrom: number;
  /** Inclusive last date (yyyymmdd); null when open-ended. */
  effectiveThrough: number | null;
  boardGroups: Readonly<Record<IdxBoard, IdxPriceLimitBoardGroup>>;
  bands: Readonly<Record<IdxPriceLimitBoardGroup, readonly IdxPriceLimitBand[]>>;
  meta: IdxRuleMeta;
};

export const IDX_PRICE_LIMIT_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.priceLimits,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'Transitional ARA/ARB regime effective 2026-10-20 through 2026-12-31 only (SK Direksi BEI Okt 2026: ' +
    'ARB asymmetric 7%; Rp11-14 ARB Rp1). Main/Development/New Economy boards: Rp1-10 => +-Rp1; ' +
    'Rp11-14 => ARA 35%, ARB Rp1; Rp15-200 => ARA 35%, ARB 7%; >200-5000 => ARA 25%, ARB 7%; ' +
    '>5000 => ARA 20%, ARB 7%. Acceleration and Watchlist boards keep their own rules: Rp1-10 => +-Rp1; ' +
    '>Rp10 => +-10%. No rule is encoded for dates before 2026-10-20 or from 2027-01-01: the 2027 regime ' +
    'is pending/unverified and callers receive null rather than a guess.',
});

export const IDX_PRICE_LIMIT_REGIMES: readonly IdxPriceLimitRegime[] = Object.freeze([
  Object.freeze({
    id: 'idx-ara-arb-transitional-2026-10-20',
    effectiveFrom: 20261020,
    effectiveThrough: 20261231,
    boardGroups: Object.freeze({
      main: 'regular',
      development: 'regular',
      'new-economy': 'regular',
      acceleration: 'restricted',
      watchlist: 'restricted',
    }),
    bands: Object.freeze({
      regular: Object.freeze([
        Object.freeze({
          maxPrice: 10,
          upper: Object.freeze({ kind: 'amount', amount: 1 }),
          lower: Object.freeze({ kind: 'amount', amount: 1 }),
        }),
        Object.freeze({
          maxPrice: 14,
          upper: Object.freeze({ kind: 'pct', pct: 0.35 }),
          lower: Object.freeze({ kind: 'amount', amount: 1 }),
        }),
        Object.freeze({
          maxPrice: 200,
          upper: Object.freeze({ kind: 'pct', pct: 0.35 }),
          lower: Object.freeze({ kind: 'pct', pct: 0.07 }),
        }),
        Object.freeze({
          maxPrice: 5000,
          upper: Object.freeze({ kind: 'pct', pct: 0.25 }),
          lower: Object.freeze({ kind: 'pct', pct: 0.07 }),
        }),
        Object.freeze({
          maxPrice: null,
          upper: Object.freeze({ kind: 'pct', pct: 0.2 }),
          lower: Object.freeze({ kind: 'pct', pct: 0.07 }),
        }),
      ]),
      restricted: Object.freeze([
        Object.freeze({
          maxPrice: 10,
          upper: Object.freeze({ kind: 'amount', amount: 1 }),
          lower: Object.freeze({ kind: 'amount', amount: 1 }),
        }),
        Object.freeze({
          maxPrice: null,
          upper: Object.freeze({ kind: 'pct', pct: 0.1 }),
          lower: Object.freeze({ kind: 'pct', pct: 0.1 }),
        }),
      ]),
    }),
    meta: IDX_PRICE_LIMIT_META,
  }),
]);

// ---------------------------------------------------------------------------
// Trading session timetable (WIB, UTC+7)
// ---------------------------------------------------------------------------

export const IDX_SESSIONS_VERSION = 'idx-sessions-2026-01-01';

export const IDX_SESSIONS_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.sessions,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'Regular market sessions effective 2026-01-01. Window startMinute is inclusive and endMinute is exclusive ' +
    '(minute buckets WIB). Pre-open 08:45-08:59; Session 1 Mon-Thu 09:00-12:00 (12:00 closed), Fri 09:00-11:30 ' +
    '(11:30 closed); Session 2 Mon-Thu 13:30-15:49, Fri 14:00-15:49; pre-closing 15:50-16:01; post-trading ' +
    '16:02-16:15:00 (so 16:15 is closed); otherwise closed.',
});

export type IdxSessionWindow = {
  /** Session phase; never 'closed' (closed is the fallthrough outside all windows). */
  session: Exclude<TradingSessionKind, 'closed'>;
  /** Inclusive first minute of day (WIB, 0..1439). */
  startMinute: number;
  /** Exclusive end minute of day (WIB, 0..1440). */
  endMinute: number;
};

export type IdxSessionRule = {
  effectiveFrom: number;
  version: string;
  meta: IdxRuleMeta;
  monThu: readonly IdxSessionWindow[];
  friday: readonly IdxSessionWindow[];
};

const min = (hours: number, minutes: number): number => hours * 60 + minutes;

export const IDX_SESSION_RULES: readonly IdxSessionRule[] = Object.freeze([
  Object.freeze({
    effectiveFrom: 20260101,
    version: IDX_SESSIONS_VERSION,
    meta: IDX_SESSIONS_META,
    // Monday-Thursday:
    //   pre-open    08:45-08:59 (through 08:59:59)  => [525, 540)
    //   session-1   09:00-12:00:00                  => [540, 720)  (12:00 closed)
    //   session-2   13:30-15:49:59                  => [810, 950)
    //   pre-closing 15:50-16:01:59                  => [950, 962)
    //   post-trading 16:02-16:15:00                 => [962, 975)  (16:15 closed)
    monThu: Object.freeze([
      Object.freeze({ session: 'pre-open', startMinute: min(8, 45), endMinute: min(9, 0) }),
      Object.freeze({ session: 'session-1', startMinute: min(9, 0), endMinute: min(12, 0) }),
      Object.freeze({ session: 'session-2', startMinute: min(13, 30), endMinute: min(15, 50) }),
      Object.freeze({ session: 'pre-closing', startMinute: min(15, 50), endMinute: min(16, 2) }),
      Object.freeze({ session: 'post-trading', startMinute: min(16, 2), endMinute: min(16, 15) }),
    ]),
    // Friday:
    //   pre-open    08:45-08:59                     => [525, 540)
    //   session-1   09:00-11:30:00                  => [540, 690)  (11:30 closed)
    //   session-2   14:00-15:49:59                  => [840, 950)
    //   pre-closing 15:50-16:01:59                  => [950, 962)
    //   post-trading 16:02-16:15:00                 => [962, 975)
    friday: Object.freeze([
      Object.freeze({ session: 'pre-open', startMinute: min(8, 45), endMinute: min(9, 0) }),
      Object.freeze({ session: 'session-1', startMinute: min(9, 0), endMinute: min(11, 30) }),
      Object.freeze({ session: 'session-2', startMinute: min(14, 0), endMinute: min(15, 50) }),
      Object.freeze({ session: 'pre-closing', startMinute: min(15, 50), endMinute: min(16, 2) }),
      Object.freeze({ session: 'post-trading', startMinute: min(16, 2), endMinute: min(16, 15) }),
    ]),
  }),
]);

// ---------------------------------------------------------------------------
// IDX trading holidays (weekday closures)
// ---------------------------------------------------------------------------

export const IDX_HOLIDAYS_META: Readonly<{
  source: string;
  sources: Readonly<{ y2025: string; y2026: string }>;
  verifiedAt: string;
  notes: string;
}> = Object.freeze({
  source: IDX_SOURCES.holidays2026,
  sources: Object.freeze({ y2025: IDX_SOURCES.holidays2025, y2026: IDX_SOURCES.holidays2026 }),
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'IDX trading holidays (weekday exchange closures following the government holiday and joint-leave calendar) ' +
    'for 2025 (24 days) and 2026 (22 days; official IDX calendar reports 239 trading days in 2026). ' +
    '2027 holidays are intentionally not included: the 2027 IDX calendar has not been verified for this rulebook, ' +
    'so weekdays in 2027 are treated as trading days until holiday data is added.',
});

/** 2025 IDX trading holidays (yyyymmdd, ascending). */
export const IDX_HOLIDAYS_2025: readonly number[] = Object.freeze([
  20250101, // New Year's Day (Wed)
  20250127, // Isra Mi'raj (Mon)
  20250128, // Joint leave: Lunar New Year (Tue)
  20250129, // Lunar New Year 2576 (Wed)
  20250328, // Joint leave: Nyepi (Fri)
  20250331, // Eid al-Fitr 1446 (Mon)
  20250401, // Eid al-Fitr 1446 (Tue)
  20250402, // Joint leave: Eid al-Fitr (Wed)
  20250403, // Joint leave: Eid al-Fitr (Thu)
  20250404, // Joint leave: Eid al-Fitr (Fri)
  20250407, // Joint leave: Eid al-Fitr (Mon)
  20250418, // Good Friday (Fri)
  20250501, // Labour Day (Thu)
  20250512, // Vesak 2569 (Mon)
  20250513, // Joint leave: Vesak (Tue)
  20250529, // Ascension Day (Thu)
  20250530, // Joint leave: Ascension Day (Fri)
  20250606, // Eid al-Adha 1446 (Fri)
  20250609, // Joint leave: Eid al-Adha (Mon)
  20250627, // Islamic New Year 1447 (Fri)
  20250905, // Prophet's Birthday (Fri)
  20251225, // Christmas Day (Thu)
  20251226, // Joint leave: Christmas (Fri)
  20251231, // Exchange holiday: year-end (Wed)
]);

/** 2026 IDX trading holidays (yyyymmdd, ascending) per IDX Peng-00171/BEI.POP/09-2025. */
export const IDX_HOLIDAYS_2026: readonly number[] = Object.freeze([
  20260101, // New Year's Day 2026 (Thu)
  20260116, // Isra Mi'raj (Fri)
  20260216, // Joint leave: Lunar New Year 2577 (Mon)
  20260217, // Lunar New Year 2577 (Tue)
  20260318, // Joint leave: Nyepi 1948 (Wed)
  20260319, // Nyepi 1948 (Thu)
  20260320, // Joint leave: Eid al-Fitr 1447 (Fri)
  20260323, // Joint leave: Eid al-Fitr 1447 (Mon)
  20260324, // Joint leave: Eid al-Fitr 1447 (Tue)
  20260403, // Good Friday (Fri)
  20260501, // Labour Day (Fri)
  20260514, // Ascension Day (Thu)
  20260515, // Joint leave: Ascension Day (Fri)
  20260527, // Eid al-Adha 1447 (Wed)
  20260528, // Joint leave: Eid al-Adha 1447 (Thu)
  20260601, // Pancasila Day (Mon)
  20260616, // Islamic New Year 1448 (Tue)
  20260817, // Independence Day (Mon)
  20260825, // Prophet's Birthday (Tue)
  20261224, // Joint leave: Christmas (Thu)
  20261225, // Christmas Day (Fri)
  20261231, // Exchange holiday: year-end (Thu)
]);

export const IDX_HOLIDAYS: readonly number[] = Object.freeze([
  ...IDX_HOLIDAYS_2025,
  ...IDX_HOLIDAYS_2026,
]);

/** Fast lookup set used by the calendar helpers. */
export const IDX_HOLIDAY_SET: ReadonlySet<number> = new Set<number>(IDX_HOLIDAYS);

// ---------------------------------------------------------------------------
// Fee schedules
// ---------------------------------------------------------------------------

export const IDX_FEE_META: IdxRuleMeta = Object.freeze({
  source: IDX_SOURCES.fees,
  verifiedAt: IDX_VERIFIED_AT,
  notes:
    'Online brokerage standard 0.15% buy / 0.25% sell (sell includes 0.1% final PPh). ' +
    'Component schedule: broker 15/25 bps + statutory 4.33 bps buy (exchange 1.8, clearing 0.9, KSEI 0.3, ' +
    'guarantee 1.0, VAT 0.33) and 14.33 bps sell (same + 10 bps sales tax).',
});

/** Standard online broker fee: 15 bps buy / 25 bps sell, all-in (statutory costs bundled). */
export const IDX_ONLINE_STANDARD: FeeSchedule = Object.freeze({
  id: 'idx-online-standard',
  label: 'IDX Online Standard',
  buyBps: 15,
  sellBps: 25,
  statutory: false,
  brokerBuyBps: 15,
  brokerSellBps: 25,
  effectiveFrom: 20250101,
  source: IDX_SOURCES.fees,
  verifiedAt: IDX_VERIFIED_AT,
});

/** Component view: broker 15/25 bps plus itemised statutory IDX levies and sales tax. */
export const IDX_COMPONENT: FeeSchedule = Object.freeze({
  id: 'idx-component',
  label: 'IDX Component',
  buyBps: 19.33, // 15 broker + 4.33 statutory
  sellBps: 39.33, // 25 broker + 14.33 statutory (incl. 10 bps sales tax)
  statutory: true,
  brokerBuyBps: 15,
  brokerSellBps: 25,
  effectiveFrom: 20250101,
  source: IDX_SOURCES.fees,
  verifiedAt: IDX_VERIFIED_AT,
});

/** No fees at all. */
export const NONE_FEE_SCHEDULE: FeeSchedule = Object.freeze({
  id: 'none',
  label: 'No fees',
  buyBps: 0,
  sellBps: 0,
  statutory: false,
  effectiveFrom: 20250101,
  source: 'chartwizard: fee-free schedule',
  verifiedAt: IDX_VERIFIED_AT,
});

/** Read-only presets keyed by short name. Use `getFeeSchedule` to obtain a mutable copy. */
export const IDX_FEE_PRESETS: Readonly<{
  standard: FeeSchedule;
  component: FeeSchedule;
  none: FeeSchedule;
}> = Object.freeze({
  standard: IDX_ONLINE_STANDARD,
  component: IDX_COMPONENT,
  none: NONE_FEE_SCHEDULE,
});
