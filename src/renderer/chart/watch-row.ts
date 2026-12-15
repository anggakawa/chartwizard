// A watchlist row's quote as text with the live price over it, its sparkline as an SVG path, its order book pressure, and the
// list's order by that pressure.
import { isSessionQuote, type LiveTickerQuote } from '../../shared/live-feed';
import type { WatchQuote } from '../../shared/watch-quote';
import { fmtPrice } from '../format';

export type QuoteTone = 'up' | 'down' | 'flat';
export type QuoteCells = { last: string; pct: string; tone: QuoteTone; title: string };

const ymd = (d: number): string => `${Math.floor(d / 10000)}-${String(Math.floor(d / 100) % 100).padStart(2, '0')}-${String(d % 100).padStart(2, '0')}`;
/** A signed number with a true minus sign, so `+` and `−` line up in the column. */
const signed = (x: number, text: string): string => (x > 0 ? `+${text}` : x < 0 ? `−${text}` : text);

export function quoteCells(q: WatchQuote): QuoteCells {
  const last = fmtPrice(q.last);
  const tone: QuoteTone = q.change === null || q.change === 0 ? 'flat' : q.change > 0 ? 'up' : 'down';
  const pct = q.changePct === null ? '—' : signed(q.changePct, `${Math.abs(q.changePct).toFixed(2)}%`);
  const when = `${q.realtime ? 'live price' : q.live ? 'delayed quote' : 'close'} of ${ymd(q.date)}`;
  const move = q.change === null || q.changePct === null ? '' : `, ${signed(q.change, fmtPrice(Math.abs(q.change)))} (${pct}) on the session before`;
  return { last, pct, tone, title: `${q.code} ${last}${move}, ${when}` };
}

/** The row's quote at the live stream's price; as stored when nothing streams, or once the day's final close is stored. */
export function withLiveQuote(q: WatchQuote, live: LiveTickerQuote | undefined, nowMs: number): WatchQuote {
  if (live === undefined || live.lastPrice <= 0 || !isSessionQuote(live, nowMs)) return q;
  if (q.date > live.date || (q.date === live.date && !q.live)) return q;
  const newDay = live.date > q.date;
  const before = live.prevClose ?? (newDay ? q.last : q.change === null ? null : q.last - q.change);
  const last = live.lastPrice;
  return {
    ...q, date: live.date, last, live: true, realtime: true,
    change: before === null ? null : last - before,
    changePct: before === null || before <= 0 ? null : ((last - before) / before) * 100,
    spark: [...(newDay ? q.spark.slice(1) : q.spark.slice(0, -1)), last],
  };
}

export type PressureCells = { text: string; tone: QuoteTone; left: number; width: number; title: string };

/** An order book pressure (−100 to 100) as text and as a bar from the track's middle: `left` and `width` in percent of the track. */
export function pressureCells(p: number): PressureCells {
  const width = Math.min(100, Math.abs(p)) / 2;
  const who = p > 0 ? 'more lots waiting to buy than to sell' : p < 0 ? 'more lots waiting to sell than to buy' : 'as many lots waiting to buy as to sell';
  return {
    text: signed(p, String(Math.abs(p))), tone: p > 0 ? 'up' : p < 0 ? 'down' : 'flat', left: p < 0 ? 50 - width : 50, width,
    title: `Order book pressure ${signed(p, String(Math.abs(p)))}: ${who} near the price, averaged over the last minute`,
  };
}

export type PressureSort = 'off' | 'buyers' | 'sellers';
/** The order the sort button steps to. */
export const nextPressureSort = (s: PressureSort): PressureSort => (s === 'off' ? 'buyers' : s === 'buyers' ? 'sellers' : 'off');

/** The codes with the strongest buyers (or sellers) first; those without a pressure keep their order at the end. */
export function sortByPressure(codes: readonly string[], sort: PressureSort, pressureOf: (code: string) => number | null): readonly string[] {
  if (sort === 'off') return codes;
  const dir = sort === 'buyers' ? -1 : 1;
  const rank = (c: string): number => { const p = pressureOf(c); return p === null ? Infinity : dir * p; };
  const at = new Map(codes.map(c => [c, rank(c)]));
  // Infinity − Infinity is NaN: equal ranks compare as 0.
  return [...codes].sort((a, b) => (at.get(a) === at.get(b) ? 0 : at.get(a)! - at.get(b)!));
}

/** Smooth inline SVG path across `w` × `h` (quadratic midpoint curves for 3+ points); flat line through middle when equal. */
export function sparkPath(closes: readonly number[], w: number, h: number): string {
  if (closes.length < 2) return '';
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const step = w / (closes.length - 1);
  const pts = closes.map((c, i) => ({
    x: +(i * step).toFixed(1),
    y: +(hi === lo ? h / 2 : 1 + ((hi - c) / (hi - lo)) * (h - 2)).toFixed(1),
  }));
  if (pts.length === 2) return `M${pts[0].x},${pts[0].y} L${pts[1].x},${pts[1].y}`;
  const out = [`M${pts[0].x},${pts[0].y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = +((pts[i].x + pts[i + 1].x) / 2).toFixed(1);
    const my = +((pts[i].y + pts[i + 1].y) / 2).toFixed(1);
    out.push(`Q${pts[i].x},${pts[i].y} ${mx},${my}`);
  }
  const last = pts[pts.length - 1];
  out.push(`L${last.x},${last.y}`);
  return out.join(' ');
}
