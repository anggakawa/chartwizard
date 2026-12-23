// What a closed trade's chart snippets show: the wave count and Fibonacci levels as they stood at the entry, which of
// them price went on to reach, and where it went after the exit. Pure: TradeSnippets loads the bars and draws the result.
import { dayOf, isMinuteKey } from '../../shared/bar-time';
import { marketOf } from '../../shared/markets';
import type { Bar } from '../../shared/types';
import type { JournalTradeRow } from '../../shared/trading/journal-types';
import type { Drawing } from '../chart/drawings';
import { defaultParams, indicatorDef, parseSaved, type IndicatorOutput, type ParamValues } from '../chart/indicators';
import { levelRows } from '../chart/LevelsPrimitive';
import { visibleIndex } from '../paper/trade-markers';
import { drawnLevels } from './trade-drawings';

/** How many daily bars after the exit the second snippet shows, and how far a level is looked for. */
export const AFTER_BARS = 20;
/** How many of the user's own levels are listed: an extension runs to 4.236, far past what a trade aims for. */
const MAX_DRAWN = 6;
/** The IDX close, as hhmm: a buy from then on saw its whole daily bar. */
const IDX_CLOSE = 1600;

export type SnippetTrade = Pick<JournalTradeRow, 'code' | 'side' | 'avgEntry' | 'avgExit' | 'entryTime' | 'exitTime'>;

/**
 * One level's outcome. `when` is the first bar that touched it: on the entry's own daily bar (`entryDay`, where the touch may
 * have come before the entry), up to the exit (`held`) or after it (`after`); null when none did.
 */
export type LevelOutcome = { label: string; price: number; when: 'entryDay' | 'held' | 'after' | null; t: number | null };

export type TradeSnippet = {
  /** Bars up to the last one shown, on the price basis of the entry day. */
  bars: Bar[];
  entryIdx: number;
  /** Null when the exit is outside the stored history. */
  exitIdx: number | null;
  /** The Auto Elliott drawing from the bars known at the entry; empty of lines when there was no valid count. */
  waves: IndicatorOutput;
  /** The wave count's levels on the trade's profit side, nearest first. */
  targets: LevelOutcome[];
  /** The same for the levels the user drew. */
  drawn: LevelOutcome[];
  /** The level that voids the wave count, when it lies on the losing side. */
  invalidation: LevelOutcome | null;
  /** The wave count's main target when it lies on the losing side: the count pointed the other way. */
  against: number | null;
  /** The move from the exit price to the last close shown; null when no bar follows the exit. */
  after: { bars: number; pct: number } | null;
};

/** Adjusted bars moved to the prices of bar `idx`'s day, which are the prices the trade was filled at. */
export function onEntryBasis(adjusted: readonly Bar[], raw: readonly Bar[], idx: number): Bar[] {
  const rawClose = raw.find(b => b.t === adjusted[idx]?.t)?.c;
  const f = rawClose !== undefined && adjusted[idx].c > 0 ? rawClose / adjusted[idx].c : 1;
  if (!Number.isFinite(f) || Math.abs(f - 1) < 1e-6) return [...adjusted];
  return adjusted.map(b => ({ ...b, o: b.o * f, h: b.h * f, l: b.l * f, c: b.c * f }));
}

/** The user's Auto Elliott settings (its defaults when it was never added), always with its Fibonacci levels. */
export function elliottParams(savedIndicators: string | null): ParamValues {
  const def = indicatorDef('autoElliott')!;
  const mine = parseSaved(savedIndicators).find(i => i.id === 'autoElliott');
  return { ...defaultParams(def), ...mine?.params, showFib: 'On', showAlt: 'Off' };
}

/** Whether the user has Auto Elliott on the chart. */
export function elliottShown(savedIndicators: string | null): boolean {
  return parseSaved(savedIndicators).some(i => i.id === 'autoElliott' && !i.hidden);
}

/** The last bar that was complete when the trade was entered: the entry's own only for an IDX fill at the close or later. */
function lastKnownIdx(trade: SnippetTrade, entryIdx: number): number {
  const closed = marketOf(trade.code) === 'IDX' && isMinuteKey(trade.entryTime) && trade.entryTime % 10000 >= IDX_CLOSE;
  return closed ? entryIdx : entryIdx - 1;
}

/**
 * The trade's snippets from its daily bars, or null when they do not reach back to the entry. `params` null leaves the wave
 * count out.
 */
export function buildTradeSnippet(
  trade: SnippetTrade, adjusted: readonly Bar[], raw: readonly Bar[], params: ParamValues | null, drawings: readonly Drawing[] = [],
): TradeSnippet | null {
  const entryIdx = visibleIndex(adjusted, dayOf(trade.entryTime));
  if (entryIdx === null) return null;
  const exitIdx = trade.exitTime === null ? null : visibleIndex(adjusted, dayOf(trade.exitTime));
  const all = onEntryBasis(adjusted, raw, entryIdx);
  const bars = all.slice(0, (exitIdx ?? all.length - 1) + AFTER_BARS + 1);

  const known = lastKnownIdx(trade, entryIdx);
  const waves: IndicatorOutput = params ? indicatorDef('autoElliott')!.compute(bars.slice(0, known + 1), params) : { lines: [] };
  const up = trade.side === 'long';
  const outcome = (label: string, price: number, above: boolean): LevelOutcome => {
    for (let i = known + 1; i < bars.length; i++) {
      if (above ? bars[i].h < price : bars[i].l > price) continue;
      const when = i === entryIdx ? 'entryDay' : exitIdx !== null && i > exitIdx ? 'after' : 'held';
      return { label, price, when, t: bars[i].t };
    }
    return { label, price, when: null, t: null };
  };
  const rows = levelRows(waves).map(r => ({ label: r.line.label, price: r.price, invalid: r.line.label.startsWith('Invalid') }));
  const beyond = (price: number, above: boolean) => (above ? price > trade.avgEntry : price < trade.avgEntry);
  const goals = (list: readonly { label: string; price: number }[]) => list.filter(r => beyond(r.price, up))
    .sort((a, b) => Math.abs(a.price - trade.avgEntry) - Math.abs(b.price - trade.avgEntry))
    .map(r => outcome(r.label, r.price, up));
  const targets = goals(rows.filter(r => !r.invalid));
  const drawn = goals(drawings.flatMap(drawnLevels)).slice(0, MAX_DRAWN);
  const inv = rows.find(r => r.invalid && beyond(r.price, !up));

  const main = waves.waves?.[0]?.projection?.primaryTarget;
  const against = main !== undefined && beyond(main, !up) ? main : null;

  const last = bars.length - 1;
  const after = exitIdx !== null && trade.avgExit !== null && trade.avgExit > 0 && last > exitIdx
    ? { bars: last - exitIdx, pct: (bars[last].c / trade.avgExit - 1) * 100 } : null;
  return { bars, entryIdx, exitIdx, waves, targets, drawn, invalidation: inv ? outcome(inv.label, inv.price, !up) : null, against, after };
}
