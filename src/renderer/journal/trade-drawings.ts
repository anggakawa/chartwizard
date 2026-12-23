// The user's own drawings as they stood when a trade was opened. The chart keeps drawings per ticker, and they are moved
// and deleted afterwards, so a copy is saved for each position the moment it opens; a trade older than these copies falls
// back to the drawings still on the ticker that were made by its entry day. Pure: callers do the storage.
import { dayOf } from '../../shared/bar-time';
import { marketOf } from '../../shared/markets';
import type { PaperPosition } from '../../shared/paper';
import type { JournalTradeRow } from '../../shared/trading/journal-types';
import { FIB_LEVELS, parseSavedDrawings, type Drawing } from '../chart/drawings';

/** Where the copies are kept, by trade id. */
export const TRADE_DRAWINGS_KEY = 'idx-chart.trade-drawings.v1';
/** The most trades that keep their copy: the oldest go first. */
const MAX_TRADES = 1000;

export type SavedTradeDrawings = Record<string, Drawing[]>;

/** The saved copies, valid drawings only. A trade opened with none keeps its empty list, unlike `parseSavedDrawings`. */
export function parseTradeDrawings(text: string | null): SavedTradeDrawings {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const valid = parseSavedDrawings(text);
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => Array.isArray(v)).map(([id]) => [id, valid[id] ?? []]));
}

/** The day a drawing was made, in the ticker's market time as near as its trades are dated, or null for an id without a time. */
function madeOn(d: Drawing, code: string): number | null {
  const ms = parseInt(d.id.split('-')[0], 36);
  if (!(ms > 1.5e12 && ms < 1e13)) return null;
  const at = new Date(ms + (marketOf(code) === 'IDX' ? 7 * 3600_000 : 0));
  return at.getUTCFullYear() * 10000 + (at.getUTCMonth() + 1) * 100 + at.getUTCDate();
}

/** The drawings of `list` made by the day of bar-time key `entry`. */
export function madeBy(list: readonly Drawing[], code: string, entry: number): Drawing[] {
  return list.filter(d => {
    const day = madeOn(d, code);
    return day !== null && day <= dayOf(entry);
  });
}

/**
 * `saved` with a copy of the ticker's visible drawings for each open position that has none yet, or null when nothing is new.
 * `late`: the positions may have been open for a while (the first run with this feature), so only drawings made by their
 * entry day count.
 */
export function captureDrawings(
  saved: SavedTradeDrawings, positions: readonly PaperPosition[], drawings: Record<string, readonly Drawing[]>, late: boolean,
): SavedTradeDrawings | null {
  const fresh = positions.filter(p => p.tradeId !== undefined && saved[p.tradeId] === undefined);
  if (fresh.length === 0) return null;
  const added = fresh.map(p => {
    const shown = (drawings[p.code] ?? []).filter(d => !d.hidden);
    return [p.tradeId!, late ? madeBy(shown, p.code, p.openedAt) : shown] as const;
  });
  return Object.fromEntries([...Object.entries(saved), ...added].slice(-MAX_TRADES));
}

/** A trade's drawings: its copy from the entry (`kept`), else those still on the ticker that were made by its entry day. */
export function drawingsOfTrade(
  trade: Pick<JournalTradeRow, 'id' | 'code' | 'entryTime'>, saved: SavedTradeDrawings, drawings: Record<string, readonly Drawing[]>,
): { drawings: Drawing[]; kept: boolean } {
  const copy = saved[trade.id];
  if (copy !== undefined) return { drawings: copy, kept: true };
  return { drawings: madeBy((drawings[trade.code] ?? []).filter(d => !d.hidden), trade.code, trade.entryTime), kept: false };
}

/** The price levels a drawing stands for: a Fibonacci tool's levels and a horizontal line's price; none for other tools. */
export function drawnLevels(d: Drawing): { label: string; price: number }[] {
  const [a, b, c] = d.points;
  switch (d.tool) {
    case 'fib': return FIB_LEVELS.map(l => ({ label: `Your fib ${l}`, price: b.price + (a.price - b.price) * l }));
    case 'fibext': return FIB_LEVELS.map(l => ({ label: `Your fib ext ${l}`, price: c.price + (b.price - a.price) * l }));
    case 'hline':
    case 'hray': return [{ label: 'Your line', price: a.price }];
    default: return [];
  }
}
