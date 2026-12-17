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
function visibleIndex(bars: readonly { t: number }[], timeKey: number): number | null {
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
 * Markers are sorted by bar index and deduplicated per bar (later/exit marker wins), ensuring LWC's
 * strictly ascending marker-time requirement when merged with pattern markers.
 */
export function buildTradeMarkers(trades: readonly PaperTrade[], bars: readonly { t: number }[]): TradeMarkerSpec[] {
  const byIdx = new Map<number, TradeMarkerSpec>();
  const put = (marker: TradeMarkerSpec): void => { byIdx.set(marker.idx, marker); };
  for (const trade of trades) {
    const entryIdx = visibleIndex(bars, trade.entryTime);
    if (entryIdx !== null) {
      const long = trade.side === 'long';
      put({
        id: `${trade.id}:entry`,
        kind: 'entry',
        idx: entryIdx,
        timeKey: bars[entryIdx].t,
        position: long ? 'belowBar' : 'aboveBar',
        shape: long ? 'arrowUp' : 'arrowDown',
        color: long ? 'bull' : 'bear',
        text: long ? 'B' : 'S',
      });
    }
    const exitIdx = visibleIndex(bars, trade.exitTime);
    if (exitIdx !== null) {
      const long = trade.side === 'long';
      put({
        id: `${trade.id}:exit`,
        kind: 'exit',
        idx: exitIdx,
        timeKey: bars[exitIdx].t,
        position: long ? 'aboveBar' : 'belowBar',
        shape: long ? 'arrowDown' : 'arrowUp',
        color: trade.netPnl >= 0 ? 'bull' : 'bear',
        text: exitText(trade),
      });
    }
  }
  return [...byIdx.values()].sort((a, b) => a.idx - b.idx || a.timeKey - b.timeKey);
}
