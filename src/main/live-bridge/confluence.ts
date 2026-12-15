// Fast local SQLite + live-context confluence lookup for incoming real-time Radar alerts:
// checks Chartwizard's watchlist, daily bars (trend, S/R levels, RSI/Stoch/ADX/MA/ATR/Vol), active patterns,
// 5-day net foreign flow, and live orderbook/VWAP with zero external API calls.
import { top3BidShare } from '../../shared/book-pressure';
import {
  type AlertConfluence,
  type LiveOrderbook,
  type LiveTickerQuote,
  wibDayKey,
} from '../../shared/live-feed';
import {
  analyzeSignalSetup,
  toSignalTechSnapshot,
  type SignalOrderbookInput,
} from '../../shared/signal-check';
import type { Bar } from '../../shared/types';
import { recentAdjustedBars } from '../db/bars';
import { flowRange, newestIndexDates } from '../db/foreign-flow';
import type { Db } from '../db/open';
import { getJson } from '../db/settings';
import { KEYS } from '../settings-keys';

const CACHE_TTL_MS = 45_000;
const FOREIGN_SESSIONS = 5;
const TREND_BAR_LIMIT = 210;

type PatternRow = {
  name: string;
  bias: string;
  status: string;
  score: number;
};

type LevelRow = {
  name: string;
  payload: string;
};

type CachedDbContext = {
  at: number;
  bars: Bar[];
  pattern?: AlertConfluence['pattern'];
  supports: number[];
  resistances: number[];
  foreign5d?: number;
};

export type ConfluenceLiveContext = {
  price?: number;
  sentiment?: 'bullish' | 'bearish' | 'neutral';
  ts?: number;
  quote?: LiveTickerQuote | null;
  orderbook?: LiveOrderbook | null;
};

export type ConfluenceLookupFn = (code: string, live?: ConfluenceLiveContext) => AlertConfluence;

function readWatchlistSet(db: Db): Set<string> {
  try {
    const raw = getJson<unknown>(db, KEYS.watchlist);
    if (Array.isArray(raw)) {
      return new Set(raw.filter((x): x is string => typeof x === 'string').map(s => s.trim().toUpperCase()));
    }
  } catch {
    // Ignore malformed JSON
  }
  return new Set();
}

function mergeLiveIntoDailyBars(baseBars: readonly Bar[], live?: ConfluenceLiveContext): Bar[] {
  if (baseBars.length === 0) return [];
  const bars = baseBars.map(b => ({ ...b }));
  const q = live?.quote;
  const price = (live?.price && live.price > 0 ? live.price : undefined) ?? (q && q.lastPrice > 0 ? q.lastPrice : undefined);
  if (!price) return bars;

  const today = q?.date ?? (live?.ts ? wibDayKey(live.ts) : bars[bars.length - 1].t);
  const last = bars[bars.length - 1];
  const qOpen = q && q.open > 0 ? q.open : price;
  const qHigh = q && q.high > 0 ? Math.max(q.high, price) : price;
  const qLow = q && q.low > 0 ? Math.min(q.low, price) : price;

  if (last.t === today) {
    last.h = Math.max(last.h, qHigh);
    last.l = Math.min(last.l, qLow);
    last.c = price;
    if (q && q.volumeShares > 0) {
      last.v = q.hasSessionVolume ? Math.max(last.v, q.volumeShares) : last.v + q.volumeShares;
    }
  } else if (today > last.t) {
    bars.push({
      t: today,
      o: qOpen,
      h: Math.max(qOpen, qHigh),
      l: Math.min(qOpen, qLow),
      c: price,
      v: q?.volumeShares ?? 0,
    });
  }
  return bars;
}

function toOrderbookInput(book: LiveOrderbook | null | undefined): SignalOrderbookInput | null {
  if (!book) return null;
  return {
    vwap: book.vwap,
    ara: book.ara,
    arb: book.arb,
    top3BidShare: book.summary?.top3BidShare ?? top3BidShare(book) ?? undefined,
    netVal60s: book.summary?.netVal60s,
    buyVal60s: book.summary?.buyVal60s,
    sellVal60s: book.summary?.sellVal60s,
    prints60s: book.summary?.prints60s,
    whaleBidPrices: book.summary?.whaleBidPrices,
    events: book.events,
  };
}

export function createConfluenceLookup(db: Db, now: () => number = Date.now): ConfluenceLookupFn {
  const cache = new Map<string, CachedDbContext>();
  let watchlistCache: { at: number; set: Set<string> } | null = null;
  let foreignFromCache: { at: number; from: number | null } | null = null;

  const patternStmt = db.prepare(
    `SELECT name, bias, status, score
     FROM patterns
     WHERE code = ? AND tf = 'D' AND kind != 'level'
     ORDER BY CASE status WHEN 'breakout' THEN 0 WHEN 'forming' THEN 1 ELSE 2 END, score DESC, end_date DESC
     LIMIT 1`,
  );

  const levelStmt = db.prepare(
    `SELECT name, payload
     FROM patterns
     WHERE code = ? AND tf = 'D' AND kind = 'level'
     ORDER BY score DESC
     LIMIT 8`,
  );

  function getWatchlist(t: number): Set<string> {
    if (!watchlistCache || t - watchlistCache.at > 5_000) {
      watchlistCache = { at: t, set: readWatchlistSet(db) };
    }
    return watchlistCache.set;
  }

  function getForeignFrom(t: number): number | null {
    if (!foreignFromCache || t - foreignFromCache.at > CACHE_TTL_MS) {
      const dates = newestIndexDates(db, FOREIGN_SESSIONS);
      foreignFromCache = { at: t, from: dates.length > 0 ? dates[0] : null };
    }
    return foreignFromCache.from;
  }

  function getDbContext(code: string, t: number): CachedDbContext {
    const hit = cache.get(code);
    if (hit && t - hit.at < CACHE_TTL_MS) return hit;

    let bars: Bar[] = [];
    try {
      bars = recentAdjustedBars(db, [code], TREND_BAR_LIMIT).get(code) ?? [];
    } catch {
      // bars_daily may be empty or uninitialized
    }

    let pattern: AlertConfluence['pattern'];
    try {
      const row = patternStmt.get(code) as PatternRow | undefined;
      if (row) {
        const bias = row.bias === 'bullish' || row.bias === 'bearish' ? row.bias : 'neutral';
        pattern = { name: row.name, bias, status: row.status, score: row.score };
      }
    } catch {
      // patterns table may not be populated yet
    }

    const supports: number[] = [];
    const resistances: number[] = [];
    try {
      const lvlRows = levelStmt.all(code) as LevelRow[];
      for (const r of lvlRows) {
        const parsed = JSON.parse(r.payload) as { lines?: { from?: { price?: number } }[] };
        const px = parsed.lines?.[0]?.from?.price;
        if (typeof px !== 'number' || !Number.isFinite(px) || px <= 0) continue;
        if (r.name === 'support') supports.push(px);
        else if (r.name === 'resistance') resistances.push(px);
      }
    } catch {
      // Ignore malformed level payload
    }

    let foreign5d: number | undefined;
    try {
      const from = getForeignFrom(t);
      if (from !== null) {
        const rows = flowRange(db, code, from);
        if (rows.length > 0) {
          let net = 0;
          for (const r of rows) net += (r.buy - r.sell) * r.avgPrice;
          if (Number.isFinite(net) && net !== 0) foreign5d = net;
        }
      }
    } catch {
      // foreign_flow may be empty or disabled
    }

    const entry: CachedDbContext = { at: t, bars, pattern, supports, resistances, foreign5d };
    cache.set(code, entry);
    if (cache.size > 600) {
      const oldest = cache.keys().next().value as string | undefined;
      if (oldest) cache.delete(oldest);
    }
    return entry;
  }

  return (rawCode: string, live?: ConfluenceLiveContext): AlertConfluence => {
    const code = rawCode.trim().toUpperCase();
    const t = now();
    const wl = getWatchlist(t);
    const inWatchlist = wl.has(code);
    const ctx = getDbContext(code, t);

    let tech: AlertConfluence['tech'];
    if (ctx.bars.length > 0) {
      const mergedBars = mergeLiveIntoDailyBars(ctx.bars, live);
      const analysis = analyzeSignalSetup({
        code,
        bars: mergedBars,
        sentiment: live?.sentiment,
        livePrice: live?.price,
        topPattern: ctx.pattern ?? null,
        knownSupports: ctx.supports,
        knownResistances: ctx.resistances,
        foreign5d: ctx.foreign5d ?? null,
        orderbook: toOrderbookInput(live?.orderbook),
      });
      if (analysis) tech = toSignalTechSnapshot(analysis);
    }

    return {
      inWatchlist,
      ...(ctx.pattern ? { pattern: ctx.pattern } : {}),
      ...(ctx.foreign5d !== undefined ? { foreign5d: ctx.foreign5d } : {}),
      ...(tech ? { tech } : {}),
    };
  };
}
