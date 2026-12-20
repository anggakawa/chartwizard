// Overlays a crypto exchange's live bars onto a crypto chart's stored bars: intraday and daily replace the newest bar or
// append later ones, and weekly merges the newest UTC day into the current week. Pure.
import { weekKey } from '../engine/aggregate';
import { dayOf } from './bar-time';
import { isCryptoVenue, type CryptoBarTf, type CryptoVenue } from './crypto-live';
import { isIntradayTf } from './intraday';
import type { ChartPayload } from './ipc';
import { tagTailBars, type LiveTickerQuote } from './live-feed';
import { bareCode, marketOf } from './markets';
import type { ChartOrderflow, OfBar } from './orderflow';
import type { Bar } from './types';

export type CleanCryptoBar = Bar & { buy?: number; sell?: number };
type SidedBar = Bar & { buy: number; sell: number };

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPrice = (x: unknown): x is number => isNum(x) && x > 0;
const isAmount = (x: unknown): x is number => isNum(x) && x >= 0;

/** One exchange bar with the fields the chart uses, or null when any price, time or volume is unusable. */
function cleanBar(raw: unknown): CleanCryptoBar | null {
  if (raw === null || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  if (!isNum(b.t) || !Number.isInteger(b.t) || b.t <= 0) return null;
  if (!isPrice(b.o) || !isPrice(b.h) || !isPrice(b.l) || !isPrice(b.c) || !isAmount(b.v)) return null;
  const bar: CleanCryptoBar = { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
  if (isAmount(b.buy) && isAmount(b.sell)) { bar.buy = b.buy; bar.sell = b.sell; }
  return bar;
}

const hasSides = (b: CleanCryptoBar): b is SidedBar => b.buy !== undefined && b.sell !== undefined;

/** `yyyymmdd` of the calendar day `days` after `ymd`, on the UTC calendar. */
function addDaysYmd(ymd: number, days: number): number {
  const y = Math.floor(ymd / 10000);
  const m = Math.floor(ymd / 100) % 100;
  const d = ymd % 100;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate();
}

/** A quote bar's OHLCV without its taker sides. */
const barOf = (b: CleanCryptoBar): Bar => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });

function liveOf(bar: Bar, quote: LiveTickerQuote, venue: CryptoVenue): NonNullable<ChartPayload['live']> {
  return { date: dayOf(bar.t), asOf: quote.asOf, source: 'realtime', venue };
}

/** Replaces or appends order-flow entries for the changed bars, in bar order. */
function mergeSideBars(base: Extract<ChartOrderflow, { state: 'ok' }>, changed: readonly SidedBar[]): OfBar[] {
  const out = base.bars.slice();
  for (const b of changed) {
    const at = out.findIndex(x => x.t === b.t);
    const entry = { t: b.t, buy: b.buy, sell: b.sell };
    if (at >= 0) out[at] = entry;
    else out.push(entry);
  }
  return out;
}

/**
 * Applies a crypto quote to a `.CC` chart. Returns the same `payload` when the quote does not apply: another market or coin,
 * a non-crypto source, a different exchange than the chart's bars came from, no bars for the chart's timeframe, an empty chart,
 * or (weekly) a day outside the chart's current or next week. Never mutates the payload or its arrays.
 */
export function applyCryptoQuote(payload: ChartPayload, quote: LiveTickerQuote | null | undefined): ChartPayload {
  if (quote === null || quote === undefined || typeof quote !== 'object') return payload;
  if (marketOf(payload.code) !== 'CC') return payload;
  if (typeof quote.code !== 'string' || bareCode(payload.code).toUpperCase() !== bareCode(quote.code).toUpperCase()) return payload;
  const venue = quote.source;
  if (!isCryptoVenue(venue)) return payload;
  if (!isNum(quote.asOf) || quote.asOf <= 0 || !isPrice(quote.lastPrice)) return payload;
  if (payload.bars.length === 0) return payload;
  if (payload.venue !== undefined && payload.venue !== venue) return payload;

  const barsByTf = quote.bars;
  if (barsByTf === null || typeof barsByTf !== 'object') return payload;
  const tf = payload.tf;
  const barTf: CryptoBarTf = tf === 'W' ? 'D' : tf;
  const sourceBars: unknown = barsByTf[barTf];
  if (!Array.isArray(sourceBars) || sourceBars.length === 0) return payload;

  if (tf === 'W') {
    const newest = cleanBar(sourceBars[sourceBars.length - 1]);
    if (newest === null) return payload;
    const last = payload.bars[payload.bars.length - 1]!;
    const wk = weekKey(newest.t);
    const merged = last.t === wk;
    const nextWeek = !merged && addDaysYmd(last.t, 7) === wk;
    if (!merged && !nextWeek) return payload;

    const nextLast: Bar = merged
      ? {
          t: last.t,
          o: last.o,
          h: Math.max(last.h, newest.h),
          l: Math.min(last.l, newest.l),
          c: newest.c,
          v: last.v + newest.v,
        }
      : { t: wk, o: newest.o, h: newest.h, l: newest.l, c: newest.c, v: newest.v };
    const nextBars = merged ? [...payload.bars.slice(0, -1), nextLast] : [...payload.bars, nextLast];
    const changedFrom = merged ? payload.bars.length - 1 : payload.bars.length;

    const orderflow = payload.orderflow;
    let nextOrderflow: ChartOrderflow | undefined;
    if (orderflow.state === 'ok' && orderflow.crypto && hasSides(newest)) {
      const at = orderflow.bars.findIndex(b => b.t === wk);
      if (at >= 0) {
        nextOrderflow = {
          ...orderflow,
          bars: orderflow.bars.map((b, i) => (i === at ? { t: wk, buy: b.buy + newest.buy, sell: b.sell + newest.sell } : b)),
        };
      } else if (!merged) {
        nextOrderflow = { ...orderflow, bars: [...orderflow.bars, { t: wk, buy: newest.buy, sell: newest.sell }] };
      }
    }

    return {
      ...payload,
      bars: tagTailBars(nextBars, payload.bars, changedFrom),
      live: liveOf(nextLast, quote, venue),
      ...(nextOrderflow === undefined ? {} : { orderflow: nextOrderflow }),
    };
  }

  const quoteBars: CleanCryptoBar[] = [];
  for (const raw of sourceBars) {
    const b = cleanBar(raw);
    if (b !== null) quoteBars.push(b);
  }
  if (quoteBars.length === 0) return payload;

  let bars: Bar[] | null = null;
  let changedFrom = Infinity;
  const changed: CleanCryptoBar[] = [];
  let last = payload.bars[payload.bars.length - 1]!;
  for (const b of quoteBars) {
    if (b.t < last.t) continue;
    // A daily bar more than one calendar day beyond the chart's last would leave a hole; stop before it.
    if (tf === 'D' && b.t > addDaysYmd(last.t, 1)) break;
    const bar = barOf(b);
    if (b.t === last.t) {
      if (bars === null) { bars = payload.bars.slice(); changedFrom = payload.bars.length - 1; }
      bars[bars.length - 1] = bar;
    } else {
      if (bars === null) { bars = payload.bars.slice(); changedFrom = payload.bars.length; }
      bars.push(bar);
    }
    changed.push(b);
    last = bar;
  }
  if (bars === null) return payload;

  const finalBar = bars[bars.length - 1]!;
  const orderflow = payload.orderflow;
  let nextOrderflow: ChartOrderflow | undefined;
  if (orderflow.state === 'ok' && orderflow.crypto && changed.some(hasSides)) {
    nextOrderflow = { ...orderflow, bars: mergeSideBars(orderflow, changed.filter(hasSides)) };
  }

  return {
    ...payload,
    bars: tagTailBars(bars, payload.bars, changedFrom),
    live: liveOf(finalBar, quote, venue),
    ...(nextOrderflow === undefined ? {} : { orderflow: nextOrderflow }),
  };
}
