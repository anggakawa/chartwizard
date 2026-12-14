// Bars → the point lists Lightweight Charts takes. Times are ISO business-day strings ('2026-10-09') for day keys and wall-clock seconds for minute keys; the library's Time type is imported as a type only.
import type { Bar } from '../../engine/index';
import type { Time } from 'lightweight-charts';
import { chartTime } from '../../shared/bar-time';
import { COLORS } from './theme';

type Candle = { time: Time; open: number; high: number; low: number; close: number; color?: string; borderColor?: string; wickColor?: string };
type VolumePoint = { time: Time; value: number; color: string };
export type PricePoint = { time: Time; value: number };

export type ChartType = 'candles' | 'hollow' | 'heikin' | 'line' | 'area' | 'baseline';
export const CHART_TYPES: readonly { id: ChartType; label: string; short: string }[] = [
  { id: 'candles', label: 'Candles', short: 'Candles' },
  { id: 'hollow', label: 'Hollow candles', short: 'Hollow' },
  { id: 'heikin', label: 'Heikin Ashi', short: 'Heikin' },
  { id: 'line', label: 'Line', short: 'Line' },
  { id: 'area', label: 'Area', short: 'Area' },
  { id: 'baseline', label: 'Baseline', short: 'Baseline' },
];
export const isChartType = (v: unknown): v is ChartType =>
  typeof v === 'string' && CHART_TYPES.some(c => c.id === v);

const barColor = (b: Bar): string => (b.c >= b.o ? COLORS.bull : COLORS.bear);

/** Cached Lightweight Charts `Time` values per bar array, shared across candles, volume, and every indicator series. */
const timesCache = new WeakMap<readonly Bar[], readonly Time[]>();

export function barTimes(bars: readonly Bar[]): readonly Time[] {
  let times = timesCache.get(bars);
  if (times === undefined) {
    times = bars.map(b => chartTime(b.t) as Time);
    timesCache.set(bars, times);
  }
  return times;
}

/** Single-bar conversion for O(1) incremental updates (e.g. Bar Replay stepping). */
export function barToCandle(b: Bar, time: Time, isLive = false): Candle {
  if (!isLive) return { time, open: b.o, high: b.h, low: b.l, close: b.c };
  const color = barColor(b);
  return { time, open: b.o, high: b.h, low: b.l, close: b.c, color: 'transparent', borderColor: color, wickColor: color };
}

/** Single-bar volume conversion for O(1) incremental updates. */
export function barToVolume(b: Bar, time: Time, isLive = false): VolumePoint {
  return { time, value: b.v, color: `${barColor(b)}${isLive ? COLORS.liveVolumeAlpha : COLORS.volumeAlpha}` };
}

/** Candles; with `lastIsLive`, the last one (today's live bar, or the week holding it) is hollow, outlined in its direction colour. */
export function toCandles(bars: readonly Bar[], lastIsLive = false): Candle[] {
  const times = barTimes(bars);
  const last = bars.length - 1;
  const out = new Array<Candle>(bars.length);
  for (let i = 0; i < bars.length; i++) out[i] = barToCandle(bars[i], times[i], lastIsLive && i === last);
  return out;
}

/** Hollow candles: bullish candles have a transparent body with a bull border; bearish candles are filled solid. */
export function toHollowCandles(bars: readonly Bar[], lastIsLive = false): Candle[] {
  const times = barTimes(bars);
  const last = bars.length - 1;
  const out = new Array<Candle>(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const up = b.c >= b.o;
    const color = up ? COLORS.bull : COLORS.bear;
    const hollow = up || (lastIsLive && i === last);
    out[i] = hollow
      ? { time: times[i], open: b.o, high: b.h, low: b.l, close: b.c, color: 'transparent', borderColor: color, wickColor: color }
      : { time: times[i], open: b.o, high: b.h, low: b.l, close: b.c };
  }
  return out;
}

/** Heikin Ashi transformed OHLC bars (preserving `t` and `v`). */
export function toHeikinAshiBars(bars: readonly Bar[]): Bar[] {
  const out = new Array<Bar>(bars.length);
  let prevOpen = 0, prevClose = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const haClose = (b.o + b.h + b.l + b.c) / 4;
    const haOpen = i === 0 ? (b.o + b.c) / 2 : (prevOpen + prevClose) / 2;
    const haHigh = Math.max(b.h, haOpen, haClose);
    const haLow = Math.min(b.l, haOpen, haClose);
    out[i] = { t: b.t, o: haOpen, h: haHigh, l: haLow, c: haClose, v: b.v };
    prevOpen = haOpen;
    prevClose = haClose;
  }
  return out;
}

/** Heikin Ashi candles formatted for Lightweight Charts. */
export function toHeikinAshiCandles(bars: readonly Bar[], lastIsLive = false): Candle[] {
  const ha = toHeikinAshiBars(bars);
  const times = barTimes(bars);
  const last = ha.length - 1;
  const out = new Array<Candle>(ha.length);
  for (let i = 0; i < ha.length; i++) out[i] = barToCandle(ha[i], times[i], lastIsLive && i === last);
  return out;
}

/** Close-price line points for Line, Area, and Baseline chart types. */
export function toPricePoints(bars: readonly Bar[]): PricePoint[] {
  const times = barTimes(bars);
  const out = new Array<PricePoint>(bars.length);
  for (let i = 0; i < bars.length; i++) out[i] = { time: times[i], value: bars[i].c };
  return out;
}

/**
 * Volume bars in the candle's colour, faded (the theme's `volumeAlpha`) so they do not compete with the candles, the live
 * bar's fainter still; a bar that closes unchanged counts as up.
 */
export function toVolume(bars: readonly Bar[], lastIsLive = false): VolumePoint[] {
  const times = barTimes(bars);
  const last = bars.length - 1;
  const out = new Array<VolumePoint>(bars.length);
  for (let i = 0; i < bars.length; i++) out[i] = barToVolume(bars[i], times[i], lastIsLive && i === last);
  return out;
}
