// The Broker flow tab's words and numbers: how a net, a share and a state are written, the sentences of a broker's summary and of
// a stock's page, and the order of the market list. Pure, so the components only lay them out.
import {
  ROTATION, isHeldBack, type BrokerReport, type EntryRow, type EntryTiming, type ExitTiming, type HeldStatus, type Move, type RotationStock,
  type RotationStockRow, type RotationWindows, type StockState, type Tier, type Trigger, type VolumeState,
} from '../../shared/broker-rotation';

/** A page of the tab another part of the app can ask for: a stock's, or a broker's. */
export type FlowTarget = { kind: 'stock'; code: string } | { kind: 'broker'; broker: string };

const sign = (v: number): string => (v > 0 ? '+' : v < 0 ? '−' : '');
const FIXED_FMT: Intl.NumberFormat[] = Array.from(
  { length: 5 },
  (_, d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
);
const fixed = (v: number, digits: number): string =>
  (FIXED_FMT[digits] ?? new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })).format(v);

/** Rupiah as signed billions: `+26.6`, `−134.0`, `0.0`. The column or sentence names the unit. */
export function fmtBn(v: number, digits = 1): string {
  const text = fixed(Math.abs(v) / 1e9, digits);
  return Number(text.replace(/,/g, '')) === 0 ? text : `${sign(v)}${text}`;
}

/** Rupiah as billions without a sign: a turnover or a gross. */
export const fmtBnPlain = (v: number, digits = 0): string => fixed(v / 1e9, digits);

/** A fraction as a signed percentage: `+5%`, `−37%`, `0%`; a dash for none. */
export function fmtPct(v: number | null, digits = 0): string {
  if (v === null) return '—';
  const text = fixed(Math.abs(v) * 100, digits);
  return `${Number(text.replace(/,/g, '')) === 0 ? '' : sign(v)}${text}%`;
}

/** A plain number with a real minus sign; a dash for none. */
export function fmtNum(v: number | null, digits = 2): string {
  if (v === null) return '—';
  const text = fixed(Math.abs(v), digits);
  return `${v < 0 && Number(text.replace(/,/g, '')) !== 0 ? '−' : ''}${text}`;
}

export const fmtPrice = (v: number): string => FIXED_FMT[0].format(v);

/** `up`, `down` or nothing: the class a signed figure is coloured by. */
export const toneOf = (v: number | null): '' | 'up' | 'down' => (v === null || v === 0 ? '' : v > 0 ? 'up' : 'down');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `20261116` → `16 Nov`. */
export const fmtSession = (ymd: number): string => `${ymd % 100} ${MONTHS[Math.floor(ymd / 100) % 100 - 1] ?? '?'}`;

/** `5 sessions 10 Nov – 16 Nov against the 15 before`, or without the second half while there is no base window. */
export function windowsText(w: RotationWindows): string {
  const recent = `${w.recent.length} session${w.recent.length === 1 ? '' : 's'} ${fmtSession(w.recent[0])} – ${fmtSession(w.recent[w.recent.length - 1])}`;
  return w.base.length > 0 ? `${recent} against the ${w.base.length} before` : `${recent}, no earlier sessions to compare with`;
}

export const STATUS_LABEL: Record<HeldStatus, string> = { bottom: 'At the bottom', basing: 'Basing', held: 'Held back', extended: 'Already ran' };
export const TAG_LABEL: Record<'new' | 'adding', string> = { new: 'New', adding: 'Adding' };
export const ENTRY_TIMING_LABEL: Record<EntryTiming['label'], string> = { early: 'Early', chasing: 'Chasing', noSurge: 'No surge yet' };
export const EXIT_TIMING_LABEL: Record<ExitTiming['label'], string> = { distribution: 'Distribution', weakness: 'Sold into weakness' };
export const VOLUME_LABEL: Record<VolumeState, string> = { quiet: 'quiet', normal: 'normal', present: 'demand', rising: 'rising', euphoric: 'euphoric' };
export const TIER_TEXT: Record<Tier, string> = {
  A: `${ROTATION.tierCobuyers}+ other brokers buying, one-way conviction and volume demand`,
  B: 'Two of the three',
  C: 'One or none of the three',
};

/** What must be seen for `broker`'s buying of a held-back stock to count for more. */
export function triggerText(t: Trigger, broker: string): string {
  switch (t.kind) {
    case 'volume': return `volume above ${ROTATION.volumeDemand}× its 20-day average two sessions running`;
    case 'volumeCools': return `volume back under ${ROTATION.volumeEuphoria}× without the price giving way`;
    case 'reclaimMa20': return `a close back above the 20-day average (about ${fmtPrice(t.price)})`;
    case 'sellerStops': return `the largest seller ${t.broker} stops (its 5-session net at zero or above)`;
    case 'cobuyers': return `${ROTATION.tierCobuyers} or more other brokers net buying above Rp${ROTATION.cobuyerNet / 1e9} bn (now ${t.now})`;
    case 'conviction': return `${broker}'s conviction at ${ROTATION.oneWay} or above (now ${fmtNum(t.now)})`;
  }
}

const names = (moves: readonly { code: string; net5: number }[], n = 4): string => moves.slice(0, n).map(m => `${m.code} ${fmtBn(m.net5)}`).join(', ');
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * A broker's rotation in three sentences: what it is leaving, what it is entering, and the risk. `states` are the price states
 * of the stocks the report names (a stock without one is left out of the MA200 count).
 */
export function summaryLines(r: BrokerReport, states: ReadonlyMap<string, StockState>, w: RotationWindows): [string, string, string] {
  const held = r.entries.filter(e => isHeldBack(e.status));
  const leaving = r.exits.length === 0 ? 'Leaving: nothing sold into strength above Rp1 bn.'
    : `Leaving: ${names(r.exits)} (5-session net, Rp bn; ${plural(r.exits.length, 'stock')} sold while the price was strong).`;
  const entering = r.entries.length === 0 ? 'Entering: no net buying above Rp1 bn.'
    : `Entering: ${names(r.entries)}; ${held.length} of ${r.entries.length} ${r.entries.length === 1 ? 'is' : 'are'} still held back.`;
  const risks: string[] = [];
  if (r.overhang.length > 0) risks.push(`seller overhang from ${r.overhang.slice(0, 3).map(o => `${o.broker} (${plural(o.codes.length, 'target')})`).join(', ')}`);
  if (held.length > 0) {
    const below = held.filter(e => (states.get(e.code)?.vs200 ?? 0) < 0).length;
    risks.push(`${below} of ${held.length} held-back ${held.length === 1 ? 'target is' : 'targets are'} below the 200-day average, where a fall is not yet a bargain`);
  }
  if (r.entries.some(e => e.timing !== null)) {
    const chasing = r.entries.filter(e => e.timing?.label === 'chasing').length;
    risks.push(`${chasing} of ${r.entries.length} ${r.entries.length === 1 ? 'buy' : 'buys'} came on or after the stock's best day (chasing)`);
  }
  if (w.base.length === 0) risks.push('only one window is stored, so early buying cannot be told from chasing');
  return [leaving, entering, risks.length > 0 ? `Risk: ${risks.join('; ')}.` : 'Risk: no target to judge.'];
}

/** Where the close stands against its 200-day average. */
export function trendText(s: StockState): string {
  return s.vs200 === null ? 'no 200-day average yet' : s.vs200 < 0 ? 'below its 200-day average (a downtrend: lower is not yet cheap)' : 'above its 200-day average';
}

const VOLUME_NOTE: Record<VolumeState, string> = { quiet: ', quiet', normal: '', present: ', demand is there', rising: ', demand is rising', euphoric: ', already euphoric' };

/** A stock's page in four sentences: the move, the volume, how much the largest sides took, and how many brokers are on each. */
export function stockLines(s: RotationStock, volume: VolumeState | null): string[] {
  const st = s.state;
  const total = (xs: readonly { net5: number }[]): number => xs.slice(0, 3).reduce((t, x) => t + Math.abs(x.net5), 0);
  const who = (xs: readonly { broker: string }[]): string => xs.slice(0, 3).map(x => x.broker).join(', ');
  const share = s.turnover5 > 0 ? fmtPct(total(s.sell) / s.turnover5, 1).replace('+', '') : '—';
  return [
    `Price ${fmtPct(st.r1, 1)} on the last session, ${fmtPct(st.r5)} over 5 sessions and ${fmtPct(st.r20)} over 20; RSI ${fmtNum(st.rsi14, 0)}, 52-week position ${fmtNum(st.pos52)}, ${trendText(st)}.`,
    `Last volume ${st.volRatio === null ? 'has no 20-day average to compare with' : `${fmtNum(st.volRatio)}× its 20-day average${volume ? VOLUME_NOTE[volume] : ''}`}.`,
    s.sell.length === 0 ? 'No broker is a net seller.'
      : `The largest sellers (${who(s.sell)}) let go of Rp${fmtBnPlain(total(s.sell), 1)} bn, ${share} of the 5-session turnover; the largest buyers (${who(s.buy)}) took Rp${fmtBnPlain(total(s.buy), 1)} bn.`,
    `${plural(s.nBuy, 'broker')} net bought and ${s.nSell} net sold. A net is zero-sum: what one side bought is what the other sold, not new money.`,
  ];
}

/** The moves of a broker besides `code`, as `BBRI +301.0`. */
export const moveText = (m: Move): string => `${m.code} ${fmtBn(m.net)}`;

export type StockSortKey = 'code' | 'close' | 'r1' | 'r5' | 'r20' | 'rsi14' | 'pos52' | 'volRatio' | 'vs200' | 'turnover5' | 'buyer' | 'seller';
export type StockSort = { key: StockSortKey; dir: 'asc' | 'desc' };

/** What a stock is ordered by under `key`; the two sides order by their largest broker's share of the turnover. */
function sortValue(r: RotationStockRow, key: StockSortKey): number | string | null {
  switch (key) {
    case 'code': return r.code;
    case 'turnover5': return r.turnover5;
    case 'buyer': return r.buyers[0] ? r.buyers[0].net / r.turnover5 : null;
    case 'seller': return r.sellers[0] ? -r.sellers[0].net / r.turnover5 : null;
    default: return r.state[key];
  }
}

/** The stocks whose code or name holds `query`, ordered by `sort`; a stock without the figure goes last either way, ties by code. */
export function sortStocks(rows: readonly RotationStockRow[], sort: StockSort, query: string): RotationStockRow[] {
  const q = query.trim().toUpperCase();
  const shown = q === '' ? [...rows] : rows.filter(r => r.code.includes(q) || r.name.toUpperCase().includes(q));
  const dir = sort.dir === 'asc' ? 1 : -1;
  return shown.sort((a, b) => {
    const x = sortValue(a, sort.key), y = sortValue(b, sort.key);
    if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0) || (a.code < b.code ? -1 : 1);
    return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  });
}

/** A held-back entry's line under its tier. */
export function tierLine(e: EntryRow, broker: string, volRatio: number | null): string {
  const triggers = e.triggers.map(t => triggerText(t, broker));
  return `${plural(e.cobuyers, 'other broker')} buying (${fmtBn(e.cobuyersNet)}), conviction ${fmtNum(e.conviction)}, volume ${fmtNum(volRatio)}×${e.volume ? ` (${VOLUME_LABEL[e.volume]})` : ''}. `
    + (triggers.length > 0 ? `Watch for: ${triggers.join('; ')}.` : 'All three conditions are met.');
}
