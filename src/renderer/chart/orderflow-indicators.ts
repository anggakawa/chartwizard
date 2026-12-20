// What the three order-flow indicators compute from a chart's order flow (spec §4.8 to §4.10): the Delta pane's lines, the
// Order-flow levels' bars and zones, and the Big trades' markers. Pure: no DOM, no lightweight-charts, no window.idx.
import type { Bar } from '../../engine/index';
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { isMinuteKey } from '../../shared/bar-time';
import { NO_CRYPTO_LEVELS, NO_OKX_DELTA } from '../../shared/crypto-live';
import { OF_MAX_TRADES, type ChartOrderflow, type OfChartTrade, type OfLevelRow } from '../../shared/orderflow';
import { against, levelWindow, mergeLevels, tickSize, zones, type LevelBasis, type Zone } from '../../shared/orderflow-math';
import { fmtPrice, ymdToIso } from '../format';

/** Why an order-flow indicator has nothing to draw. */
export const ORDERFLOW_NOTES = {
  off: 'Order flow is off. Turn it on in Settings.',
  notIdx: 'Order flow is for IDX stocks and crypto.',
  noCryptoSides: NO_OKX_DELTA,
  cryptoFailed: 'Binance could not be read for this coin. It is asked again when the chart reloads.',
  none: 'No order flow stored for this stock yet.',
  fetching: 'No order flow stored for this stock yet. Fetching the last 20 sessions…',
  noData: 'Order flow is not loaded.',
  weekly: 'Order-flow levels show on daily and intraday charts.',
} as const;

/** The note for a chart without order flow, or null when it has some. */
export function orderflowNote(of: ChartOrderflow | undefined): string | null {
  if (of === undefined) return ORDERFLOW_NOTES.noData;
  if (of.state === 'ok') return null;
  return of.state === 'none' ? (of.fetching ? ORDERFLOW_NOTES.fetching : ORDERFLOW_NOTES.none) : ORDERFLOW_NOTES[of.state];
}

export const THIN_CAUTION = 'Thin stock: delta is easy to paint.';
export const PARTIAL_CAUTION = 'Partial: some of these sessions were caught live, not read whole.';

/** A pane's info with "Data: Arthara" after it when a drawn session came from the add-on (spec §6.5). */
export function withCredit(info: string, of: Extract<ChartOrderflow, { state: 'ok' }>): string {
  if (!of.arthara) return info;
  return info === '' ? ADDON_ATTRIBUTION : `${info} ${ADDON_ATTRIBUTION}`;
}

const lots = (shares: number): number => shares / 100;
const count = (n: number): string => Math.round(n).toLocaleString('en-US');

export const DELTA_STYLES = ['Delta', 'Cumulative', 'Buy vs sell'] as const;
export type DeltaStyle = (typeof DELTA_STYLES)[number];

/**
 * The Delta pane's series, one value a bar, in lots; NaN on a bar without stored order flow. `delta`: bought at the offer less
 * sold at the bid. `cumulative`: its running total, starting again after a gap. `sell` is negative, so it draws below zero.
 * `covered`: the share of the bar's volume the two sides make up, 0 to 1 (the auctions have no aggressor); NaN without volume.
 */
export function deltaSeries(bars: readonly Bar[], of: Extract<ChartOrderflow, { state: 'ok' }>): {
  delta: number[]; cumulative: number[]; buy: number[]; sell: number[]; covered: number[];
} {
  const by = new Map(of.bars.map((b) => [b.t, b]));
  const delta: number[] = [], cumulative: number[] = [], buy: number[] = [], sell: number[] = [], covered: number[] = [];
  const value = of.crypto ? (x: number): number => x : lots;
  let total = 0, running = false;
  for (const b of bars) {
    const o = by.get(b.t);
    if (!o) {
      delta.push(NaN); cumulative.push(NaN); buy.push(NaN); sell.push(NaN); covered.push(NaN);
      running = false;
      continue;
    }
    total = running ? total + value(o.buy - o.sell) : value(o.buy - o.sell);
    running = true;
    delta.push(value(o.buy - o.sell));
    cumulative.push(total);
    buy.push(value(o.buy));
    sell.push(-value(o.sell));
    covered.push(b.v > 0 ? Math.min(1, (o.buy + o.sell) / b.v) : NaN);
  }
  return { delta, cumulative, buy, sell, covered };
}

/**
 * 'Last bar: 62% of volume had an aggressor.', with the thin-stock and partial cautions after it; '' when there is nothing to say.
 * `partial`: some drawn bar belongs to a session that was not read whole (an intraday chart's bars carry the flag). A crypto
 * coin's delta is in dollars, from Binance, and its bars have no aggressor share to print.
 */
export function deltaInfo(covered: readonly number[], thin: boolean, partial = false, crypto = false): string {
  if (crypto) return 'In dollars, from Binance.';
  let last = NaN;
  for (let i = covered.length - 1; i >= 0 && Number.isNaN(last); i--) last = covered[i];
  const parts = [Number.isNaN(last) ? '' : `Last bar: ${Math.round(last * 100)}% of volume had an aggressor.`, thin ? THIN_CAUTION : '', partial ? PARTIAL_CAUTION : ''];
  return parts.filter((x) => x !== '').join(' ');
}

/** Why order-flow levels and big trades are unavailable to a crypto chart, or null when the flow is not crypto's. */
export function cryptoLevelsNote(of: ChartOrderflow | undefined): string | null {
  return of?.state === 'noCryptoSides' || of?.state === 'cryptoFailed' || (of?.state === 'ok' && of.crypto === true)
    ? NO_CRYPTO_LEVELS : null;
}

/** The levels as the chart draws them: one row a price, the two zones, and how many sessions they are made of. */
export type FlowProfile = { rows: OfLevelRow[]; buyers: Zone | null; sellers: Zone | null; sessions: number; through: number };

/**
 * The order-flow levels of the newest `n` stored sessions. `adjusted`: the chart is on the adjusted basis, so prices are scaled by
 * each session's adjustment; the window never reaches across a session whose adjustment differs from the newest one's. Null
 * without a stored session.
 */
export function flowProfile(of: Extract<ChartOrderflow, { state: 'ok' }>, n: number, basis: LevelBasis, adjusted: boolean): FlowProfile | null {
  const window = levelWindow(of.levels, n);
  const newest = window.at(-1);
  if (newest === undefined) return null;
  // Scaled prices leave the exchange's grid; unscaled ones (and an adjustment of 1) stay on it.
  const scale = adjusted && Math.abs(newest.factor - 1) > 1e-9;
  const rows = mergeLevels(window, basis, scale);
  return { rows, ...zones(rows, !scale), sessions: window.length, through: newest.date };
}

const zoneText = (name: string, last: number, zone: Zone | null): string =>
  (zone === null ? `no ${name} zone` : `${against(last, zone)} the ${name} zone ${fmtPrice(zone.low)}–${fmtPrice(zone.high)}`);

/** '5 sessions through 2026-11-19 · last 1,005 is above the buyers’ zone 990–1,000, below the sellers’ zone 1,020–1,030' */
export function profileInfo(p: FlowProfile, asked: number, last: number): string {
  const sessions = p.sessions < asked ? `${p.sessions} of ${asked} sessions` : `${p.sessions} ${p.sessions === 1 ? 'session' : 'sessions'}`;
  return `${sessions} through ${ymdToIso(p.through)} · last ${fmtPrice(last)} is ${zoneText('buyers’', last, p.buyers)}, ${zoneText('sellers’', last, p.sellers)}`;
}

/**
 * A zone's name on the chart: its role against the last price first, as a trader reads a level, and the flow that made it
 * second, 'Support · sell flow 5,950–6,000'. A sellers' zone under the price is support, not resistance: naming it by side alone
 * read it the wrong way. The price inside the zone, both ends included, is 'At price'. Without a last price, the flow alone.
 */
export function zoneLabel(side: 'buy' | 'sell', zone: Zone, last: number): string {
  const range = `${fmtPrice(zone.low)}–${fmtPrice(zone.high)}`;
  if (!Number.isFinite(last)) return `${side === 'buy' ? 'Buy' : 'Sell'} flow ${range}`;
  const role = zone.high < last ? 'Support' : zone.low > last ? 'Resistance' : 'At price';
  return `${role} · ${side} flow ${range}`;
}

/** A painted row of the Order-flow levels histogram: one price tick when zoomed in, or a group of neighbouring ticks when zoomed out. */
export type FlowBar = {
  /** Lowest and highest traded price inside this bar (`low === high` for a single tick). */
  low: number;
  high: number;
  /** Continuous non-overlapping price span `[spanLow, spanHigh]` the bar covers vertically. */
  spanLow: number;
  spanHigh: number;
  /** Shares bought at the offer and sold at the bid. */
  buy: number;
  sell: number;
  /** How many distinct traded price levels were combined into this bar. */
  ticks: number;
};

/**
 * Groups `rows` (sorted ascending by price) into readable horizontal bars for the current vertical scale (`yOf`).
 * When a single price step is at least `minRowPx` tall, every price stays its own row with tick-accurate bounds (never
 * expanding across empty gaps). When zoomed out, neighbouring ticks are summed into uniform-height price buckets.
 */
export function binFlowRows(
  rows: readonly OfLevelRow[],
  yOf: (price: number) => number | null,
  paneHeight: number,
  minRowPx = 9,
): FlowBar[] {
  if (rows.length === 0) return [];
  // Measure pixel density at the median visible row (falling back to the overall median) so binning matches the visible scale.
  const visible: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const y = yOf(rows[i][0]);
    if (y !== null && y >= -40 && y <= paneHeight + 40) visible.push(rows[i][0]);
  }
  const ref = visible.length > 0 ? visible[Math.floor(visible.length / 2)] : rows[Math.floor(rows.length / 2)][0];
  // Detect corporate-action-adjusted charts whose price steps sit finer than the exchange's raw tick grid.
  let scaledStep = Infinity;
  for (let i = 1; i < rows.length; i++) {
    const d = rows[i][0] - rows[i - 1][0];
    if (d > 1e-9 && d < tickSize(rows[i - 1][0]) - 1e-9 && d < scaledStep) scaledStep = d;
  }
  const hasScaledStep = Number.isFinite(scaledStep);
  const baseStep = hasScaledStep ? scaledStep : tickSize(ref);
  const y0 = yOf(ref), y1 = yOf(ref + baseStep);
  const pxPerStep = y0 !== null && y1 !== null ? Math.abs(y1 - y0) : minRowPx;

  let mult = 1;
  if (pxPerStep > 0 && Number.isFinite(pxPerStep) && pxPerStep < minRowPx) {
    const raw = Math.ceil(minRowPx / pxPerStep);
    mult = raw <= 5 ? raw : raw <= 10 ? Math.ceil(raw / 2) * 2 : Math.ceil(raw / 5) * 5;
  }

  if (mult === 1) {
    return rows.map(([price, buy, sell]) => {
      const lowHalf = hasScaledStep ? scaledStep / 2 : tickSize(Math.max(1, price - 1)) / 2;
      const highHalf = hasScaledStep ? scaledStep / 2 : tickSize(price) / 2;
      return { low: price, high: price, spanLow: price - lowHalf, spanHigh: price + highHalf, buy, sell, ticks: 1 };
    });
  }

  const binStep = baseStep * mult;
  const half = baseStep / 2;
  const out: FlowBar[] = [];
  let curKey = Number.NaN;
  let cur: FlowBar | null = null;
  for (const [price, buy, sell] of rows) {
    const k = Math.floor((price + 1e-9) / binStep);
    if (cur !== null && k === curKey) {
      cur.high = price;
      cur.buy += buy;
      cur.sell += sell;
      cur.ticks += 1;
    } else {
      curKey = k;
      cur = {
        low: price,
        high: price,
        spanLow: k * binStep - half,
        spanHigh: (k + 1) * binStep - half,
        buy,
        sell,
        ticks: 1,
      };
      out.push(cur);
    }
  }
  return out;
}

/**
 * Width exponent `gamma` in `(total / maxTotal) ** gamma`. Stays strictly linear (`1`) for balanced profiles, and gently
 * compresses widths (down to `0.45`) when a single outlier level is far larger than the rest so other bars stay readable.
 */
export function flowBarGamma(bars: readonly Pick<FlowBar, 'buy' | 'sell'>[]): number {
  if (bars.length < 3) return 1;
  const totals = bars.map(b => b.buy + b.sell).filter(v => v > 0).sort((a, b) => b - a);
  if (totals.length < 3) return 1;
  const maxTotal = totals[0];
  const ref = totals[Math.min(totals.length - 1, Math.max(1, Math.floor(totals.length * 0.2)))];
  if (!(ref > 0) || maxTotal / ref <= 2.2) return 1;
  return Math.max(0.45, Math.min(1, Math.log(0.45) / Math.log(ref / maxTotal)));
}

/** The tooltip of a hovered Order-flow levels bar, a line an entry. */
export function flowBarTooltip(bar: Pick<FlowBar, 'low' | 'high' | 'buy' | 'sell' | 'ticks'>): string[] {
  const totalShares = bar.buy + bar.sell;
  const buyLots = Math.round(lots(bar.buy));
  const sellLots = Math.round(lots(bar.sell));
  const totalLots = buyLots + sellLots;
  const netLots = buyLots - sellLots;
  const buyPct = totalShares > 0 ? Math.round((bar.buy / totalShares) * 100) : 0;
  const price = bar.low === bar.high ? fmtPrice(bar.low) : `${fmtPrice(bar.low)}–${fmtPrice(bar.high)}`;
  const levels = bar.ticks > 1 ? ` (${bar.ticks} levels)` : '';
  const sign = netLots > 0 ? '+' : netLots < 0 ? '−' : '';
  return [
    `${price}${levels} · ${buyPct}% buy`,
    `Buy ${count(buyLots)} lots · Sell ${count(sellLots)} lots`,
    `Total ${count(totalLots)} lots · Net ${sign}${count(Math.abs(netLots))} lots`,
  ];
}

/** A large trade as drawn: the bar it sits on, its side, its size step (1 to 3) and, for the largest ten, the aggressor's broker. */
export type TradeMark = { idx: number; trade: OfChartTrade; step: 1 | 2 | 3; label: string | null };

/** How many of the largest marks carry the aggressor's broker code. */
const LABELLED = 10;

/**
 * The markers of an intraday chart: the stored trades of at least `minLots`, each on its bar. The size step follows the trade
 * against the smallest size: under twice it, under five times it, or more. The ten largest carry the aggressor's broker code
 * (the buyer of a trade that bought at the offer, the seller of one that sold at the bid).
 */
export function tradeMarks(bars: readonly Bar[], trades: readonly OfChartTrade[], minLots: number): TradeMark[] {
  const index = new Map(bars.map((b, i) => [b.t, i]));
  const shown = trades.filter((t) => t.lots >= minLots && index.has(t.t));
  const labelled = new Set([...shown].sort((a, b) => b.lots - a.lots).slice(0, LABELLED));
  return shown.map((trade) => ({
    idx: index.get(trade.t) as number, trade,
    step: trade.lots < 2 * minLots ? 1 : trade.lots < 5 * minLots ? 2 : 3,
    label: labelled.has(trade) ? (trade.side === 1 ? trade.buyer : trade.seller) : null,
  }));
}

/** What the legend says under Big trades: the count, the limits of what is stored, and, on a daily chart, the newest session's tally. */
export function tradesInfo(bars: readonly Bar[], of: Extract<ChartOrderflow, { state: 'ok' }>, minLots: number, marks: number): string {
  const parts: string[] = [];
  const intraday = bars.length > 0 && isMinuteKey(bars[0].t);
  if (intraday) parts.push(`${count(marks)} ${marks === 1 ? 'trade' : 'trades'} of ${count(minLots)} lots or more.`);
  else {
    const d = of.daily.at(-1);
    parts.push(d === undefined ? 'Markers show on intraday charts.'
      : `${ymdToIso(d.t)}: ${count(d.count)} large ${d.count === 1 ? 'trade' : 'trades'}, net ${d.netLots > 0 ? '+' : ''}${count(d.netLots)} lots. Markers show on intraday charts.`);
  }
  if (of.minLots !== null && minLots < of.minLots) parts.push(`The smallest size stored is ${count(of.minLots)} lots.`);
  if (of.cut) parts.push(`A session here holds only its ${count(OF_MAX_TRADES)} largest trades.`);
  return parts.join(' ');
}

/** The tooltip of a marker, a line an entry. */
export function markTooltip(m: TradeMark): string[] {
  const t = m.trade;
  const hh = String(Math.floor(t.second / 3600)).padStart(2, '0'), mm = String(Math.floor(t.second / 60) % 60).padStart(2, '0'), ss = String(t.second % 60).padStart(2, '0');
  const who = (broker: string, foreign: boolean): string => `${broker} (${foreign ? 'foreign' : 'domestic'})`;
  const value = t.price * t.lots * 100;
  const rp = value >= 1e9 ? `Rp ${(value / 1e9).toFixed(2)} bn` : `Rp ${(value / 1e6).toFixed(0)} mn`;
  return [
    `${ymdToIso(t.date)} ${hh}:${mm}:${ss} · ${t.side === 1 ? 'bought at the offer' : 'sold at the bid'}`,
    `${count(t.lots)} lots at ${fmtPrice(t.price)} · ${rp}`,
    `Buyer ${who(t.buyer, t.buyerForeign)} · Seller ${who(t.seller, t.sellerForeign)}`,
  ];
}
