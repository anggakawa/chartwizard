// Bar helpers for the intraday store: which stored timeframe a chart timeframe is built from, building larger bars from
// smaller ones, and dropping the bar that is still forming.
import { wallSeconds } from '../../shared/bar-time';
import { INTRADAY, type IntradayTf, type StoredTf } from '../../shared/intraday';
import { bucketMinuteKey } from '../../shared/live-feed';
import type { Bar } from '../../shared/types';

/** The stored timeframe a chart timeframe is built from; null for 1m, which the store does not keep. */
export function storedBaseOf(tf: IntradayTf): StoredTf | null {
  switch (tf) {
    case '1m': return null;
    case '5m': case '15m': case '30m': return '5m';
    case '1h': case '4h': return '1h';
  }
}

/**
 * Builds bars of `tf` from smaller bars: each bar joins the bucket `bucketMinuteKey` gives it, with the first open, the
 * highest high, the lowest low, the last close and the summed volume; oldest first. For a stored timeframe the bars are
 * already that size, so copies come back as they are (sorted ascending).
 */
export function aggregateBars(bars: readonly Bar[], tf: IntradayTf): Bar[] {
  const sorted = [...bars].sort((a, b) => a.t - b.t);
  if (tf === '5m' || tf === '1h') return sorted.map((b) => ({ ...b }));
  const out = new Map<number, Bar>();
  for (const b of sorted) {
    const t = bucketMinuteKey(b.t, tf);
    const g = out.get(t);
    if (g === undefined) out.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    else out.set(t, { t, o: g.o, h: Math.max(g.h, b.h), l: Math.min(g.l, b.l), c: b.c, v: g.v + b.v });
  }
  return [...out.values()];
}

/** The bars that are complete at `now`: `wallSeconds(t) + INTRADAY[tf].seconds <=` the current WIB wall-clock seconds. */
export function completedBars(bars: readonly Bar[], tf: IntradayTf, now: Date): Bar[] {
  const nowWibSeconds = Math.floor(now.getTime() / 1000) + 7 * 3600;
  return bars.filter((b) => wallSeconds(b.t) + INTRADAY[tf].seconds <= nowWibSeconds);
}

/** The bars of `tf` from bars stored at `storedBaseOf(tf)`: copies when `tf` is stored itself, built when larger, none for 1m. */
export function fromStore(stored: readonly Bar[], tf: IntradayTf): Bar[] {
  const base = storedBaseOf(tf);
  if (base === null) return [];
  if (base === tf) return stored.map((b) => ({ ...b }));
  return aggregateBars(stored, tf);
}
