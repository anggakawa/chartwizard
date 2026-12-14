// Keeps the crosshair in step across the chart panes: matches a date to each chart's bar and passes the date between panes.
// Pure: no DOM, no lightweight-charts.
import { weekKey } from '../../engine/index';
import type { Bar } from '../../engine/index';
import type { ChartTf } from '../../shared/ipc';
import { dayOf, isMinuteKey } from '../../shared/bar-time';

export type CrosshairBus = {
  /** Tells every pane but `source` the date under its crosshair, or null when the crosshair left the chart. */
  publish(source: number, date: number | null): void;
  /** Calls `f` with each date published by another pane; returns the function that unsubscribes. */
  subscribe(pane: number, f: (date: number | null) => void): () => void;
};

/** A bus that shares the crosshair date between panes; a pane never receives its own messages. */
export function createCrosshairBus(): CrosshairBus {
  const subs = new Set<{ pane: number; f: (date: number | null) => void }>();
  return {
    publish(source, date) {
      for (const s of subs) if (s.pane !== source) s.f(date);
    },
    subscribe(pane, f) {
      const sub = { pane, f };
      subs.add(sub);
      return () => { subs.delete(sub); };
    },
  };
}

/** The index of the last bar with `t` at or before `limit`, or -1. */
function lastAtOrBefore(bars: readonly Bar[], limit: number): number {
  let lo = 0, hi = bars.length - 1, last = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= limit) { last = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return last;
}

/**
 * The index of the bar in the same period as `date` (same day on a daily chart, same ISO week on a weekly one), or null
 * when no bar is. `date` is a day or a minute key and the bars are day, week or minute bars, told apart by the bars' own
 * keys. On minute bars a minute key gives the last bar at or before it on its day, and a day key that day's last bar.
 * Otherwise checks the last bar at or before the day and the bar after it, because a weekly bar carries the date of its
 * week's first traded day, which can come after `date` within the same week.
 */
export function syncedIndex(bars: readonly Bar[], tf: ChartTf, date: number): number | null {
  if (bars.length > 0 && isMinuteKey(bars[0].t)) {
    const i = lastAtOrBefore(bars, isMinuteKey(date) ? date : date * 10000 + 2359);
    return i >= 0 && dayOf(bars[i].t) === dayOf(date) ? i : null;
  }
  const day = dayOf(date);
  const periodOf = tf === 'W' ? weekKey : (t: number) => t;
  const last = lastAtOrBefore(bars, day);
  const same = (i: number) => i >= 0 && i < bars.length && periodOf(bars[i].t) === periodOf(day);
  if (same(last)) return last;
  if (same(last + 1)) return last + 1;
  return null;
}

/** The date of bar `idx`, or null when `idx` is null or outside `bars`, as when the crosshair is off the chart. */
export function crosshairDate(bars: readonly Bar[], idx: number | null): number | null {
  return idx === null || idx < 0 || idx >= bars.length ? null : bars[idx].t;
}

// ---- Multi-chart Sync Groups (Crosshair, Time Range, Symbol, Timeframe) ----

export type SyncOptions = {
  crosshair: boolean;
  range: boolean;
  symbol: boolean;
  timeframe: boolean;
};

export const DEFAULT_SYNC_OPTIONS: SyncOptions = {
  crosshair: true,
  range: false,
  symbol: false,
  timeframe: false,
};

export function parseSyncOptions(raw: string | null): SyncOptions {
  if (!raw) return DEFAULT_SYNC_OPTIONS;
  try {
    const p = JSON.parse(raw) as Partial<SyncOptions>;
    return {
      crosshair: typeof p.crosshair === 'boolean' ? p.crosshair : DEFAULT_SYNC_OPTIONS.crosshair,
      range: typeof p.range === 'boolean' ? p.range : DEFAULT_SYNC_OPTIONS.range,
      symbol: typeof p.symbol === 'boolean' ? p.symbol : DEFAULT_SYNC_OPTIONS.symbol,
      timeframe: typeof p.timeframe === 'boolean' ? p.timeframe : DEFAULT_SYNC_OPTIONS.timeframe,
    };
  } catch {
    return DEFAULT_SYNC_OPTIONS;
  }
}

/** A visible time window described in bar timestamps plus fractional edge offsets so panes with different histories align by date. */
export type TimeWindow = { fromT: number; toT: number; rightPad: number; span: number };

export type RangeBus = {
  publish(source: number, win: TimeWindow): void;
  subscribe(pane: number, f: (win: TimeWindow) => void): () => void;
};

export function createRangeBus(): RangeBus {
  const subs = new Set<{ pane: number; f: (win: TimeWindow) => void }>();
  return {
    publish(source, win) {
      for (const s of subs) if (s.pane !== source) s.f(win);
    },
    subscribe(pane, f) {
      const sub = { pane, f };
      subs.add(sub);
      return () => { subs.delete(sub); };
    },
  };
}

/** Converts a logical range `{ from, to }` on `bars` into a date-anchored `TimeWindow`, or null when `bars` is empty. */
export function visibleTimeWindow(bars: readonly Bar[], range: { from: number; to: number }): TimeWindow | null {
  const n = bars.length;
  if (n === 0) return null;
  const fromIdx = Math.max(0, Math.min(n - 1, Math.round(range.from)));
  const toIdx = Math.max(0, Math.min(n - 1, Math.round(range.to)));
  return {
    fromT: bars[fromIdx].t,
    toT: bars[toIdx].t,
    rightPad: Math.max(0, range.to - (n - 1)),
    span: Math.max(5, range.to - range.from),
  };
}

/** Maps a `TimeWindow` onto logical bar coordinates on a target pane's `bars`. */
export function timeWindowToLogical(bars: readonly Bar[], win: TimeWindow): { from: number; to: number } | null {
  const n = bars.length;
  if (n === 0) return null;
  const iFrom = lastAtOrBefore(bars, win.fromT);
  const iTo = lastAtOrBefore(bars, win.toT);
  const to = (iTo < 0 ? 0 : iTo) + win.rightPad;
  const from = iFrom >= 0 && iFrom < to - 2 ? iFrom : to - win.span;
  return { from, to };
}
