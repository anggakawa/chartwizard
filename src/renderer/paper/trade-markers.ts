// Pure conversion of closed paper trades into chart marker specs (entry B/S + exit % markers).
import { dayOf, isMinuteKey } from '../../shared/bar-time';
import type { PaperTrade } from '../../shared/paper';
import { resolveReplayBarIndex } from './replay';

export type TradeMarkerSpec = {
  id: string;
  kind: 'entry' | 'exit';
  idx: number;
  timeKey: number;
  position: 'aboveBar' | 'belowBar';
  shape: 'arrowUp' | 'arrowDown';
  color: 'bull' | 'bear';
  text: string;
};

function exitText(trade: PaperTrade): string {
  const pct = Number.isFinite(trade.returnPct) ? trade.returnPct : 0;
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  const base = `${sign}${Math.abs(pct).toFixed(1)}%`;
  const suffix = trade.exitReason === 'sl' ? ' SL'
    : trade.exitReason === 'tp' ? ' TP'
      : trade.exitReason === 'reverse' ? ' REV' : '';
  return `${base}${suffix}`;
}

/** Finds a visible bar index for a trade time, or null when the bar lies outside the visible range. */
export function visibleIndex(bars: readonly { t: number }[], timeKey: number): number | null {
  if (bars.length === 0) return null;
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (dayOf(timeKey) < dayOf(first.t) || dayOf(timeKey) > dayOf(last.t)) return null;
  if (isMinuteKey(timeKey) && isMinuteKey(first.t) && timeKey < first.t) return null;
  if (isMinuteKey(timeKey) && isMinuteKey(last.t) && timeKey > last.t) return null;
  return resolveReplayBarIndex(bars, timeKey);
}

/**
 * Builds entry (B/S) and exit (% + reason) markers for closed trades whose times fall inside `bars`.
 * Iterates oldest-first (`state.trades` is newest-first) and sorts non-decreasing by bar index (entry before exit
 * on the same bar), matching LWC 5.2.1's non-decreasing marker-time requirement while preserving stacked markers.
 */
export function buildTradeMarkers(trades: readonly PaperTrade[], bars: readonly { t: number }[]): TradeMarkerSpec[] {
  const out: { seq: number; marker: TradeMarkerSpec }[] = [];
  let seq = 0;
  for (let i = trades.length - 1; i >= 0; i--) {
    const trade = trades[i];
    const entryIdx = visibleIndex(bars, trade.entryTime);
    if (entryIdx !== null) {
      const long = trade.side === 'long';
      out.push({
        seq: seq++,
        marker: {
          id: `${trade.id}:entry`,
          kind: 'entry',
          idx: entryIdx,
          timeKey: bars[entryIdx].t,
          position: long ? 'belowBar' : 'aboveBar',
          shape: long ? 'arrowUp' : 'arrowDown',
          color: long ? 'bull' : 'bear',
          text: long ? 'B' : 'S',
        },
      });
    }
    const exitIdx = visibleIndex(bars, trade.exitTime);
    if (exitIdx !== null) {
      const long = trade.side === 'long';
      out.push({
        seq: seq++,
        marker: {
          id: `${trade.id}:exit`,
          kind: 'exit',
          idx: exitIdx,
          timeKey: bars[exitIdx].t,
          position: long ? 'aboveBar' : 'belowBar',
          shape: long ? 'arrowDown' : 'arrowUp',
          color: trade.netPnl >= 0 ? 'bull' : 'bear',
          text: exitText(trade),
        },
      });
    }
  }
  const kindRank = (k: TradeMarkerSpec['kind']): number => (k === 'entry' ? 0 : 1);
  return out
    .sort((a, b) => a.marker.idx - b.marker.idx || kindRank(a.marker.kind) - kindRank(b.marker.kind) || a.seq - b.seq)
    .map(x => x.marker);
}
