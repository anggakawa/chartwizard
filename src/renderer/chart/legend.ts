// The chart's top-left legend, TradingView style: the bar under the crosshair (or the last bar) as formatted text.
// Pure: no DOM, no lightweight-charts.
import type { Bar } from '../../engine/index';
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { barLabel } from '../../shared/bar-time';
import type { ChartPayload } from '../../shared/ipc';
import { fmtChange, fmtPrice, fmtVolume } from '../format';

export type Legend = {
  date: string; o: string; h: string; l: string; c: string;
  /** The close against the previous bar's close: `+25 (+0.41%)`; against the bar's own open on the first bar. */
  change: string;
  /** Whether the bar closed at or above its open: the colour of its OHLC values, as of its candle. */
  barUp: boolean;
  /** Whether the change is zero or more: the colour of the change. */
  changeUp: boolean;
  vol: string;
};

/**
 * The credit an intraday chart's bars from the add-on owe (spec §6.5); null when its bars are not the add-on's, or when the add-on's
 * own live bar is shown, which credits it already.
 */
export function historyCredit(p: Pick<ChartPayload, 'historyVendor' | 'live'>): string | null {
  if (p.historyVendor !== 'arthara') return null;
  return p.live?.source === 'realtime' && p.live.vendor === 'arthara' ? null : ADDON_ATTRIBUTION;
}

/** Whether the legend's first row credits Arthara: the add-on's own live bar, or intraday history from it (`historyCredit`). */
export function headerCredits(p: Pick<ChartPayload, 'historyVendor' | 'live'>): boolean {
  return (p.live?.source === 'realtime' && p.live.vendor === 'arthara') || historyCredit(p) !== null;
}

/**
 * An indicator row's note or info as the legend prints it: without its trailing "Data: Arthara" while the first row carries the
 * credit (`headerCredits`), so the legend says it once rather than on every order-flow row. Without that, the row keeps its own.
 */
export function rowText(text: string, headerCredited: boolean): string {
  if (!headerCredited) return text;
  if (text === ADDON_ATTRIBUTION) return '';
  return text.endsWith(` ${ADDON_ATTRIBUTION}`) ? text.slice(0, -ADDON_ATTRIBUTION.length - 1) : text;
}

/** The bar the legend shows: `idx`, or the last of `count` bars when `idx` is null or outside them. */
export function legendIndex(count: number, idx: number | null): number {
  return idx === null || idx < 0 || idx >= count ? count - 1 : idx;
}

/** The legend for bar `idx`, or for the last bar when `idx` is null or outside `bars`; null when there are no bars. */
export function legendAt(bars: readonly Bar[], idx: number | null): Legend | null {
  if (bars.length === 0) return null;
  const i = legendIndex(bars.length, idx);
  const b = bars[i];
  const base = i > 0 ? bars[i - 1].c : b.o;
  const diff = b.c - base;
  const pct = base === 0 ? 0 : (diff / base) * 100;
  return {
    date: barLabel(b.t), o: fmtPrice(b.o), h: fmtPrice(b.h), l: fmtPrice(b.l), c: fmtPrice(b.c),
    change: fmtChange(diff, pct), barUp: b.c >= b.o, changeUp: diff >= 0, vol: fmtVolume(b.v),
  };
}

/** A legend row with its index in the whole indicator list, which is what a move is made in. */
export type PlacedRow<T> = { row: T; index: number };

/**
 * The legend rows by where they show. A pane indicator whose pane has been measured (`paneTops`, uid → its pane's top in px)
 * shows at the top of that pane, so the price pane's legend holds only what is drawn there; the rest show top-left, in order.
 */
export function splitLegendRows<T extends { inst: { uid: string }; def: { placement: string } }>(
  rows: readonly T[], paneTops: ReadonlyMap<string, number>,
): { main: PlacedRow<T>[]; panes: (PlacedRow<T> & { top: number })[] } {
  const main: PlacedRow<T>[] = [], panes: (PlacedRow<T> & { top: number })[] = [];
  rows.forEach((row, index) => {
    const top = row.def.placement === 'pane' ? paneTops.get(row.inst.uid) : undefined;
    if (top === undefined) main.push({ row, index });
    else panes.push({ row, index, top });
  });
  panes.sort((a, b) => a.top - b.top);
  return { main, panes };
}

/**
 * Where in the whole list (`all`, uids) a row of `group` goes when dragged from group position `from` into gap `slot`: the
 * index of the group row it lands beside, so the group takes the order the drag shows. Null when it does not move.
 */
export function groupMoveTo(group: readonly string[], all: readonly string[], from: number, slot: number): number | null {
  const at = slot > from ? slot - 1 : slot;
  if (at === from || at < 0 || at >= group.length) return null;
  return all.indexOf(group[at]);
}

/**
 * Compact summary for the top-left collapsible Indicators pill, e.g. `MA (5), Channel` or `MA (4), BB, Compare`.
 * Counts individual moving-average lines (including MMA's multiple lines) under a single `MA (N)` group.
 */
export function indicatorSummary(
  rows: readonly { inst: { id: string; hidden: boolean }; def: { short: string; category?: string }; out?: { lines: readonly { ma?: unknown }[] } | null }[],
  compareCount = 0,
): string {
  const maIds = new Set(['sma', 'ema', 'wma', 'mma', 'vwma', 'hma']);
  let maCount = 0;
  const names: string[] = [];
  for (const r of rows) {
    const maLines = r.out?.lines.filter(l => l.ma !== undefined).length ?? 0;
    if (maLines > 0) {
      maCount += maLines;
    } else if (maIds.has(r.inst.id)) {
      maCount += 1;
    } else if (r.inst.id === 'autoChannel') {
      if (!names.includes('Channel')) names.push('Channel');
    } else if (r.inst.id === 'autoTrendline') {
      if (!names.includes('Trendlines')) names.push('Trendlines');
    } else {
      const label = r.def.short;
      if (!names.includes(label)) names.push(label);
    }
  }
  const parts: string[] = [];
  if (maCount > 0) parts.push(`MA (${maCount})`);
  for (const n of names.slice(0, 3)) parts.push(n);
  if (names.length > 3) parts.push(`+${names.length - 3}`);
  if (compareCount > 0) parts.push(compareCount === 1 ? 'Compare' : `Compare (${compareCount})`);
  return parts.length > 0 ? parts.join(', ') : 'None';
}
