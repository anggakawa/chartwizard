// Shared types and pure chart-bar merge logic for Chartwizard's local HTTP live feed (127.0.0.1).
import { weekKey } from '../engine/aggregate';
import type { Bar } from './types';
import { dayOf, isMinuteKey, minuteKey } from './bar-time';
import { isCryptoVenue, type CryptoLiveState, type CryptoVenue, type LiveCryptoBars } from './crypto-live';
import { INTRADAY, isIntradayTf, type IntradayTf } from './intraday';
import type { ChartPayload } from './ipc';
import { bareCode, marketOf } from './markets';
import type { SignalTechSnapshot } from './signal-check';

export const DEFAULT_LIVE_BRIDGE_PORT = 17845;
export const LIVE_BRIDGE_PORT_MIN = 1024;
export const LIVE_BRIDGE_PORT_MAX = 65535;
/** WIB is UTC+7, no DST. */
export const WIB_OFFSET_S = 7 * 3600;
const IDX_OPEN_MIN = 9 * 60;
const IDX_CLOSE_MIN = 16 * 60 + 30;
/** Max age before an orderbook snapshot is treated as stale in the UI (ms). */
export const LIVE_ORDERBOOK_STALE_MS = 30_000;
/** Max age before the bridge connection is treated as idle (ms). */
export const LIVE_BRIDGE_ACTIVE_MS = 25_000;

export type OrderbookLevel = {
  price: number;
  lot: number;
  freq: number;
  pct: number | null;
};

export type OrderbookStats = {
  open: number;
  high: number;
  low: number;
  prev: number;
  ara: number;
  arb: number;
  lot: number;
  val: number;
  avg: number;
  fBuy: number | null;
  fSell: number | null;
  freq: number;
};

export type OrderbookTotals = {
  bidFreq: number;
  bidLot: number;
  offerLot: number;
  offerFreq: number;
  bidSharePct: number | null;
  offerSharePct: number | null;
};

export type OrderbookEvent = {
  kind: string;
  side: 'BID' | 'OFFER';
  code: string;
  price: number;
  value: number;
  tradedLot: number;
  cancelledLot?: number;
  reloadedLot?: number;
  label: string;
  sentiment: 'bullish' | 'bearish';
  ts: number;
};

export type OrderbookSummary = {
  top3BidShare: number;
  totalBidShare: number;
  pressureLabel: string;
  whaleBidPrices: number[];
  whaleOfferPrices: number[];
  clearBestOfferVal: number;
  clearBestBidVal: number;
  liveTapeMode?: string;
  buyVal60s?: number;
  sellVal60s?: number;
  netVal60s?: number;
  prints60s?: number;
};

export type LiveOrderbook = {
  code: string;
  ts: number;
  lastPrice: number;
  change: number;
  changePct: number | null;
  prevClose: number;
  ara: number;
  arb: number;
  vwap: number;
  stats: OrderbookStats;
  bids: OrderbookLevel[];
  offers: OrderbookLevel[];
  totals: OrderbookTotals;
  summary?: OrderbookSummary;
  events: OrderbookEvent[];
  /** Set on a book that came from the Arthara add-on's stream, or from a crypto exchange's (its lots are then whole coins). */
  source?: 'arthara' | CryptoVenue;
};

export type LiveTick = {
  code: string;
  price: number;
  lot: number;
  value: number;
  side: 'BUY' | 'SELL' | 'UNKNOWN';
  ts: number;
};

/** Chartwizard multi-day context attached to an incoming real-time Radar alert. */
export type AlertConfluence = {
  inWatchlist: boolean;
  pattern?: {
    name: string;
    bias: 'bullish' | 'bearish' | 'neutral';
    status: string;
    score: number;
  };
  /** 5-session net foreign value in rupiah (positive = net buy, negative = net sell). */
  foreign5d?: number;
  /** Real-time trend, chart levels, indicators, and Scalp/Swing setup grades evaluated on arrival. */
  tech?: SignalTechSnapshot;
};

/** Real-time tape ignition alert pushed over the local HTTP live feed. */
export type LiveRadarAlert = {
  id: string;
  code: string;
  rule: string;
  label: string;
  sentiment: 'bullish' | 'bearish' | 'neutral';
  severity: 'high' | 'medium' | 'info';
  price: number;
  value: number;
  lot: number;
  changePct: number | null;
  timeStr: string;
  summary: string;
  ts: number;
  confluenceCount: number;
  araBadge: string | null;
  quiet: boolean;
  cw?: AlertConfluence;
};

/** One 1-minute aggregated intraday candle built from real-time ticks (today's WIB session). */
export type LiveMinuteBar = {
  /** 12-digit WIB minute key yyyymmddHHMM. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Volume in shares (lots * 100). */
  v: number;
};

/** Real-time session state for one IDX ticker, aggregated in the main process and pushed to the renderer. */
export type LiveTickerQuote = {
  code: string;
  /** WIB trading date yyyymmdd. */
  date: number;
  /** Latest update time in Unix seconds. */
  asOf: number;
  lastPrice: number;
  open: number;
  high: number;
  low: number;
  /** Cumulative session volume in shares (authoritative exchange lot*100 when available, else accumulated from ticks). */
  volumeShares: number;
  /** True when `volumeShares` comes from exchange day total (orderbook stats.lot), false when accumulated from partial tape ticks. */
  hasSessionVolume: boolean;
  prevClose: number | null;
  changePct: number | null;
  lastSide: 'BUY' | 'SELL' | null;
  /** Sorted 1-minute bars from live ticks for today's session, used to update intraday charts accurately. */
  minutes: LiveMinuteBar[];
  /** Set on a quote that came from the Arthara add-on's stream, or from a crypto exchange's. */
  source?: 'arthara' | CryptoVenue;
  /** A crypto quote's bars, as the exchange has them now; `date` is then a UTC day and `volumeShares` dollars. */
  bars?: LiveCryptoBars;
};

/** Incoming HTTP POST payload to `/ingest`. */
export type LiveBridgeIngest = {
  source?: string;
  ts?: number;
  orderbooks?: LiveOrderbook[];
  removedBooks?: string[];
  ticks?: LiveTick[];
  alerts?: LiveRadarAlert[];
};

/** Settings + runtime status for Settings -> Local live feed (HTTP). */
export type LiveBridgeView = {
  enabled: boolean;
  port: number;
  token: string;
  listening: boolean;
  error: string | null;
  lastSeenAt: number | null;
  activeOrderbooks: string[];
  ticksReceived: number;
  booksReceived: number;
  alertsReceived: number;
};

/** Snapshot returned on initial renderer mount (`getLiveBridgeSnapshot`). */
export type LiveBridgeSnapshot = {
  view: LiveBridgeView;
  orderbooks: LiveOrderbook[];
  quotes: LiveTickerQuote[];
  alerts: LiveRadarAlert[];
  recentTicks: Record<string, LiveTick[]>;
  crypto?: CryptoLiveState;
};

/** Incremental push event from main -> renderer (`LIVE_BRIDGE_EVENT`). */
export type LiveBridgeUpdate = {
  /** Absent on an update of the crypto exchanges', which the local feed's view says nothing about. */
  view?: LiveBridgeView;
  /** Crypto's live state, whole, when it changed. */
  crypto?: CryptoLiveState;
  orderbooks?: LiveOrderbook[];
  removedBooks?: string[];
  quotes?: LiveTickerQuote[];
  /** Codes whose quote the renderer drops (a source went away and no other source holds one). */
  removedQuotes?: string[];
  /** Codes whose renderer tape is cleared before this update's `ticks` are appended. */
  resetTicks?: string[];
  ticks?: LiveTick[];
  alerts?: LiveRadarAlert[];
};

/** WIB trading date `yyyymmdd` for a Unix timestamp in milliseconds. */
export function wibDayKey(ms: number): number {
  const d = new Date(ms + WIB_OFFSET_S * 1000);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

function wibClockParts(ms: number): { day: number; weekday: number; minutes: number } {
  const d = new Date(ms + WIB_OFFSET_S * 1000);
  return {
    day: d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(),
    weekday: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

/** How old a crypto quote may be and still count as live, in milliseconds. */
const CRYPTO_LIVE_MAX_AGE_MS = 120_000;
/**
 * Whether a quote is today's live price: not a replayed prior session, not from a day already gone, and not before the open or
 * on a weekend. Crypto trades around the clock, so a crypto quote is live whenever it is at most 120 s old.
 * Without `nowMs` only the replay is checked (and a crypto quote is live).
 */
export function isSessionQuote(quote: Pick<LiveTickerQuote, 'asOf' | 'date' | 'source'>, nowMs?: number): boolean {
  if (isCryptoVenue(quote.source)) {
    if (!Number.isFinite(quote.asOf) || quote.asOf <= 0) return false;
    if (nowMs === undefined) return true;
    return Number.isFinite(nowMs) && nowMs - quote.asOf * 1000 <= CRYPTO_LIVE_MAX_AGE_MS;
  }
  // A quote stamped on a later WIB day than its session date is a replayed prior session, never a live forming bar.
  if (quote.asOf > 0 && wibDayKey(quote.asOf * 1000) > quote.date) return false;
  if (nowMs === undefined) return true;
  const clk = wibClockParts(nowMs);
  // Yesterday's (or older) session is closed; never mark it as a live forming candle on a later WIB day.
  if (quote.date < clk.day) return false;
  // Before 09:00 WIB or on weekends, today's IDX session has not opened yet.
  return clk.weekday !== 0 && clk.weekday !== 6 && clk.minutes >= IDX_OPEN_MIN;
}

/**
 * Maps a 12-digit WIB minute key `yyyymmddHHMM` to its intraday timeframe bucket start key.
 * When `anchorMinute` is provided (from the chart's last bar on the same day), bucket boundaries stay aligned
 * to that chart's grid (important for 4h bars which start at 09:00 WIB on IDX).
 */
export function bucketMinuteKey(minKey: number, tf: IntradayTf, anchorMinKey?: number): number {
  const tfMin = INTRADAY[tf].seconds / 60;
  const day = dayOf(minKey);
  const hhmm = minKey % 10000;
  const minsFromMidnight = Math.floor(hhmm / 100) * 60 + (hhmm % 100);

  let anchorOffset = 0;
  if (anchorMinKey !== undefined && isMinuteKey(anchorMinKey) && dayOf(anchorMinKey) === day) {
    const aHhmm = anchorMinKey % 10000;
    anchorOffset = (Math.floor(aHhmm / 100) * 60 + (aHhmm % 100)) % tfMin;
  } else if (tf === '4h') {
    // IDX opens at 09:00 WIB -> 4h bars start at 09:00 and 13:00 WIB (540 % 240 = 60).
    anchorOffset = 60;
  }

  const shifted = minsFromMidnight - anchorOffset;
  const bucketMins = Math.floor(shifted / tfMin) * tfMin + anchorOffset;
  const clamped = Math.max(0, bucketMins);
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return day * 10000 + h * 100 + m;
}

/** Tracks bar arrays produced by tail-only live quote updates so indicator series skip O(N) full-history diff scans. */
const TAIL_ORIGIN = new WeakMap<readonly Bar[], { base: readonly Bar[]; unchangedBefore: number }>();

export function tagTailBars(next: Bar[], base: readonly Bar[], unchangedBefore: number): Bar[] {
  TAIL_ORIGIN.set(next, { base, unchangedBefore });
  return next;
}

/**
 * Returns the index `from` before which `prevBars` and `bars` are guaranteed element-identical via `applyLiveQuoteToPayload`
 * (or null when they do not share a known live-quote tail origin).
 */
export function barTailUnchangedBefore(prevBars: readonly { t: number }[], bars: readonly { t: number }[]): number | null {
  const m = prevBars.length, n = bars.length;
  if (m < 2 || (n !== m && n !== m + 1)) return null;
  const a = TAIL_ORIGIN.get(prevBars as readonly Bar[]);
  const b = TAIL_ORIGIN.get(bars as readonly Bar[]);
  if (b && b.base === (prevBars as readonly Bar[])) return b.unchangedBefore;
  if (a && b && a.base === b.base) return Math.min(a.unchangedBefore, b.unchangedBefore);
  return null;
}

/** The live marker of a bar the real-time quote updated; it names the add-on when the quote came from it. */
function realtimeLive(date: number, quote: LiveTickerQuote): NonNullable<ChartPayload['live']> {
  return { date, asOf: quote.asOf, source: 'realtime', ...(quote.source === 'arthara' ? { vendor: 'arthara' as const } : {}) };
}

/**
 * Overlays a real-time `LiveTickerQuote` onto a `ChartPayload`, updating the latest bar or appending a new bar
 * for Daily (`D`), Weekly (`W`), and Intraday (`1m`, `5m`, `15m`, `30m`, `1h`, `4h`) IDX charts.
 * Returns the original `payload` untouched if the quote does not apply (including prior-day replays, pre-open/weekend
 * frames before the IDX session starts, and post-close frames for a day already finalized in SQLite).
 */
export function applyLiveQuoteToPayload(payload: ChartPayload, quote: LiveTickerQuote | null | undefined, nowMs?: number): ChartPayload {
  if (!quote || quote.lastPrice <= 0) return payload;
  if (marketOf(payload.code) !== 'IDX') return payload;
  if (bareCode(payload.code).toUpperCase() !== quote.code.toUpperCase()) return payload;
  if (!isSessionQuote(quote, nowMs)) return payload;
  const canBootstrapLive1m = payload.tf === '1m' && quote.source === 'arthara';
  if (payload.bars.length === 0 && !canBootstrapLive1m) return payload;

  const last = payload.bars[payload.bars.length - 1];
  if (nowMs !== undefined) {
    const clk = wibClockParts(nowMs);
    // After 16:30 WIB close, if SQLite already has the finalized bar for this session (live === null), keep it solid/final.
    if (clk.minutes >= IDX_CLOSE_MIN && payload.live === null && last !== undefined) {
      if (payload.tf === 'D' && last.t >= quote.date) return payload;
      if (payload.tf === 'W' && last.t >= weekKey(quote.date)) return payload;
      if (isIntradayTf(payload.tf) && dayOf(last.t) >= quote.date) return payload;
    }
  }
  const price = quote.lastPrice;

  if (payload.tf === 'D') {
    const today = quote.date;
    if (last.t > today) return payload;
    const qOpen = quote.open > 0 ? quote.open : price;
    const qHigh = quote.high > 0 ? Math.max(quote.high, price) : price;
    const qLow = quote.low > 0 ? Math.min(quote.low, price) : price;

    if (last.t === today) {
      const nextBar: Bar = {
        t: last.t,
        o: last.o > 0 ? last.o : qOpen,
        h: Math.max(last.h, qHigh),
        l: Math.min(last.l, qLow),
        c: price,
        v: quote.hasSessionVolume ? Math.max(last.v, quote.volumeShares) : last.v + quote.volumeShares,
      };
      const bars = payload.bars.slice();
      bars[bars.length - 1] = nextBar;
      return { ...payload, bars: tagTailBars(bars, payload.bars, payload.bars.length - 1), live: realtimeLive(today, quote) };
    }

    // New trading day not yet present in SQLite bars.
    const nextBar: Bar = {
      t: today,
      o: qOpen,
      h: Math.max(qOpen, qHigh),
      l: Math.min(qOpen, qLow),
      c: price,
      v: quote.volumeShares,
    };
    return { ...payload, bars: tagTailBars([...payload.bars, nextBar], payload.bars, payload.bars.length), live: realtimeLive(today, quote) };
  }

  if (payload.tf === 'W') {
    const wk = weekKey(quote.date);
    if (last.t > wk) return payload;
    const qOpen = quote.open > 0 ? quote.open : price;
    const qHigh = quote.high > 0 ? Math.max(quote.high, price) : price;
    const qLow = quote.low > 0 ? Math.min(quote.low, price) : price;

    if (last.t === wk) {
      const nextBar: Bar = {
        t: last.t,
        o: last.o,
        h: Math.max(last.h, qHigh),
        l: Math.min(last.l, qLow),
        c: price,
        v: Math.max(last.v, quote.volumeShares),
      };
      const bars = payload.bars.slice();
      bars[bars.length - 1] = nextBar;
      return { ...payload, bars: tagTailBars(bars, payload.bars, payload.bars.length - 1), live: realtimeLive(quote.date, quote) };
    }

    const nextBar: Bar = {
      t: wk,
      o: qOpen,
      h: Math.max(qOpen, qHigh),
      l: Math.min(qOpen, qLow),
      c: price,
      v: quote.volumeShares,
    };
    return { ...payload, bars: tagTailBars([...payload.bars, nextBar], payload.bars, payload.bars.length), live: realtimeLive(quote.date, quote) };
  }

  if (isIntradayTf(payload.tf)) {
    const tf = payload.tf;
    if (last !== undefined && !isMinuteKey(last.t)) return payload;

    // Build synthetic 1m bars from quote.minutes; if none yet (e.g. only orderbook snapshot arrived), use a single point at quote.asOf.
    const mins: LiveMinuteBar[] = quote.minutes.length > 0
      ? quote.minutes
      : [{ t: minuteKey(quote.asOf, WIB_OFFSET_S), o: price, h: price, l: price, c: price, v: 0 }];

    // Only apply minute bars at or after the chart's last bar timestamp (and on quote.date).
    const anchor = last !== undefined && dayOf(last.t) === quote.date ? last.t : undefined;
    const providerCoveredMin = payload.live?.asOf !== undefined ? minuteKey(payload.live.asOf, WIB_OFFSET_S) : null;

    const bars = payload.bars.slice();
    let changed = false;

    for (const mb of mins) {
      if (dayOf(mb.t) !== quote.date) continue;
      const bKey = bucketMinuteKey(mb.t, tf, anchor);
      const curLast = bars[bars.length - 1];

      if (curLast === undefined) {
        bars.push({ t: bKey, o: mb.o, h: mb.h, l: mb.l, c: mb.c, v: mb.v });
        changed = true;
        continue;
      }
      if (bKey < curLast.t) continue;
      if (bKey === curLast.t) {
        // Merge into the latest bucket. Avoid double-counting volume if the provider already covered earlier minutes,
        // or if an Arthara stream bar repeats the same bucket timestamp as the latest bar.
        const alreadyCovered = providerCoveredMin !== null && mb.t <= providerCoveredMin;
        const sameArtharaBar = quote.source === 'arthara' && mb.t === curLast.t;
        bars[bars.length - 1] = {
          t: curLast.t,
          o: curLast.o,
          h: Math.max(curLast.h, mb.h),
          l: Math.min(curLast.l, mb.l),
          c: mb.c,
          v: alreadyCovered ? curLast.v : sameArtharaBar ? Math.max(curLast.v, mb.v) : curLast.v + mb.v,
        };
        changed = true;
      } else {
        bars.push({ t: bKey, o: mb.o, h: mb.h, l: mb.l, c: mb.c, v: mb.v });
        changed = true;
      }
    }

    // Ensure the very latest quote price is reflected even if the last tick was only an orderbook snapshot.
    const finalLast = bars[bars.length - 1];
    const nowMin = minuteKey(quote.asOf, WIB_OFFSET_S);
    if (dayOf(nowMin) === quote.date) {
      const nowBucket = bucketMinuteKey(nowMin, tf, anchor);
      if (finalLast === undefined) {
        bars.push({ t: nowBucket, o: price, h: price, l: price, c: price, v: 0 });
        changed = true;
      } else if (nowBucket === finalLast.t && finalLast.c !== price) {
        bars[bars.length - 1] = {
          ...finalLast,
          h: Math.max(finalLast.h, price),
          l: Math.min(finalLast.l, price),
          c: price,
        };
        changed = true;
      } else if (nowBucket > finalLast.t) {
        bars.push({ t: nowBucket, o: price, h: price, l: price, c: price, v: 0 });
        changed = true;
      }
    }

    if (!changed) return payload;
    const unchangedBefore = Math.max(0, payload.bars.length - 1);
    return { ...payload, bars: tagTailBars(bars, payload.bars, unchangedBefore), live: realtimeLive(quote.date, quote) };
  }

  return payload;
}
