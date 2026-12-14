// A watchlist row's quote as text, and its sparkline as an SVG path.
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
  const when = `${q.live ? 'delayed quote' : 'close'} of ${ymd(q.date)}`;
  const move = q.change === null || q.changePct === null ? '' : `, ${signed(q.change, fmtPrice(Math.abs(q.change)))} (${pct}) on the session before`;
  return { last, pct, tone, title: `${q.code} ${last}${move}, ${when}` };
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
