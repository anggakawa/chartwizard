// Pure formatting, calendar and filtering helpers for the Journal tab. No DOM, no window.idx, no React.
import { dayOf, isMinuteKey } from '../../shared/bar-time';
import type { JournalBookSummary, JournalCalendarDay } from '../../shared/trading/journal-types';
import type { Playbook, ReviewSuggestion, TradeChecklistItem } from '../../shared/trading/journal-v2-types';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const LONG_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** Monday-first weekday headers for the calendar heatmap. */
export const JOURNAL_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Split a yyyymmdd day key (or a bar-time key, whose day part is used) into its parts. */
function dayParts(barTime: number): { y: number; m: number; d: number } | null {
  if (!Number.isFinite(barTime)) return null;
  const day = dayOf(barTime);
  const y = Math.floor(day / 10000);
  const m = Math.floor((day % 10000) / 100);
  const d = day % 100;
  if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

/** `dd MMM yyyy` in WIB wall-clock terms (`20261009` → `09 Oct 2026`); null or invalid → `—`. */
export function formatJournalDate(barTime: number | null): string {
  if (barTime === null) return '—';
  const p = dayParts(barTime);
  if (p === null) return '—';
  return `${pad2(p.d)} ${SHORT_MONTHS[p.m - 1]} ${p.y}`;
}

/** Date, plus `HH:mm` when the key is an intraday minute key; null → `—`. */
export function formatJournalBarTime(barTime: number | null): string {
  if (barTime === null) return '—';
  const date = formatJournalDate(barTime);
  if (date === '—' || !isMinuteKey(barTime)) return date;
  const hhmm = barTime % 10000;
  return `${date} ${pad2(Math.floor(hhmm / 100))}:${pad2(hhmm % 100)}`;
}

export type JournalSideFilter = 'all' | 'long' | 'short';
export type JournalResultFilter = 'all' | 'wins' | 'losses';
export type JournalReviewFilter = 'all' | 'reviewed' | 'unreviewed';

export type JournalTradeFilters = {
  search: string;
  side: JournalSideFilter;
  result: JournalResultFilter;
  review: JournalReviewFilter;
  /** yyyymmdd WIB exit day picked from the calendar, or null for every day. */
  day: number | null;
};

export const DEFAULT_JOURNAL_FILTERS: JournalTradeFilters = {
  search: '', side: 'all', result: 'all', review: 'all', day: null,
};

type FilterableTrade = {
  code: string;
  side: 'long' | 'short';
  netPnl: number;
  /** Bar-time key of the exit; missing/null trades are excluded by a day filter. */
  exitTime?: number | null;
  meta: { reviewStatus: 'unreviewed' | 'reviewed' };
};

/**
 * Client-side trade filters over the already timeframe-filtered closed trades.
 * Search is a case-insensitive ticker substring; wins are netPnl > 0 and losses netPnl < 0
 * (breakeven trades appear only under "All"). Review filters by saved review status.
 * `day` filters to trades whose exit falls on that WIB calendar day (minute keys use their day part).
 */
export function filterJournalTrades<T extends FilterableTrade>(
  trades: readonly T[],
  filters: JournalTradeFilters,
): T[] {
  const q = filters.search.trim().toLowerCase();
  return trades.filter(t => {
    if (q !== '' && !t.code.toLowerCase().includes(q)) return false;
    if (filters.side !== 'all' && t.side !== filters.side) return false;
    if (filters.result === 'wins' && !(t.netPnl > 0)) return false;
    if (filters.result === 'losses' && !(t.netPnl < 0)) return false;
    if (filters.review !== 'all' && t.meta.reviewStatus !== filters.review) return false;
    if (filters.day !== null && (t.exitTime === undefined || t.exitTime === null || dayOf(t.exitTime) !== filters.day)) return false;
    return true;
  });
}

/** `yyyymmdd` → `yyyymm`. */
export function monthKeyOf(dateKey: number): number {
  return Math.floor(dayOf(dateKey) / 100);
}

/** Add (or subtract) whole months on a `yyyymm` key. */
export function addMonths(monthKey: number, delta: number): number {
  const year = Math.floor(monthKey / 100);
  const month = monthKey % 100;
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return nextYear * 100 + nextMonth;
}

/** `202612` → `December 2026`. */
export function formatMonthLabel(monthKey: number): string {
  const year = Math.floor(monthKey / 100);
  const month = monthKey % 100;
  if (month < 1 || month > 12) return String(monthKey);
  return `${LONG_MONTHS[month - 1]} ${year}`;
}

/**
 * Monday-first month grid as `yyyymmdd` date keys, padded with `null` before the 1st and after the last day
 * so the length is always a multiple of 7 (5 or 6 weeks for most months; 4 for a 28-day month starting on Monday).
 */
export function buildMonthGrid(monthKey: number): (number | null)[] {
  const year = Math.floor(monthKey / 100);
  const month = monthKey % 100;
  if (month < 1 || month > 12) return [];
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 = Sunday
  const leading = (firstDow + 6) % 7; // Monday = 0 ... Sunday = 6
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cellCount = Math.ceil((leading + daysInMonth) / 7) * 7;
  const grid: (number | null)[] = Array.from({ length: cellCount }, () => null);
  for (let d = 1; d <= daysInMonth; d++) {
    grid[leading + d - 1] = year * 10000 + month * 100 + d;
  }
  return grid;
}

/** Calendar day totals restricted to one `yyyymm` month, keyed by `yyyymmdd`. */
export function calendarDayTotals(
  monthKey: number,
  days: readonly JournalCalendarDay[],
): Map<number, JournalCalendarDay> {
  const map = new Map<number, JournalCalendarDay>();
  for (const day of days) {
    if (monthKeyOf(day.date) === monthKey) map.set(day.date, day);
  }
  return map;
}

/**
 * Colour intensity bucket 0..4 from a day's net P&L relative to the month's largest absolute P&L.
 * 0 means no magnitude (zero P&L, no trades, or a non-positive scale); 1..4 grow with |netPnl| / maxAbs.
 * The caller applies the sign (`up` for profit, `down` for loss) from the sign of `netPnl`.
 */
export function heatLevel(netPnl: number, maxAbs: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(netPnl) || netPnl === 0 || !Number.isFinite(maxAbs) || maxAbs <= 0) return 0;
  const ratio = Math.min(1, Math.abs(netPnl) / maxAbs);
  if (ratio > 0.75) return 4;
  if (ratio > 0.5) return 3;
  if (ratio > 0.25) return 2;
  return 1;
}

/** Unique non-empty setup labels already used in the given trades, sorted case-insensitively for the datalist. */
export function setupSuggestions(trades: readonly { meta: { setup: string | null } }[]): string[] {
  const seen = new Map<string, string>();
  for (const trade of trades) {
    const setup = trade.meta.setup?.trim() ?? '';
    if (setup === '') continue;
    const key = setup.toLowerCase();
    if (!seen.has(key)) seen.set(key, setup);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/** Lowercase, dash-separated id fragment for chip test ids (`chased entry` → `chased-entry`). */
export function slugifyChip(label: string): string {
  return label.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Default book: active IDR → first active → first archived → first book (or null when the list is empty). */
export function pickDefaultBookId(books: readonly JournalBookSummary[]): string | null {
  const preferred = books.find(b => b.status === 'active' && b.currency === 'IDR')
    ?? books.find(b => b.status === 'active')
    ?? books.find(b => b.status === 'archived')
    ?? books[0];
  return preferred?.id ?? null;
}

/** Percentage with a fixed number of decimals; null/NaN → `—`, infinities → `∞`. */
export function fmtJournalPct(value: number | null, digits = 1): string {
  if (value === null || Number.isNaN(value)) return '—';
  if (value === Infinity) return '∞';
  if (value === -Infinity) return '−∞';
  return `${value.toFixed(digits)}%`;
}

/** Plain ratio (profit factor etc.) with two decimals; null/NaN → `—`, Infinity → `∞`. */
export function fmtJournalRatio(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—';
  if (value === Infinity) return '∞';
  if (value === -Infinity) return '−∞';
  return value.toFixed(2);
}

/** R multiple with a sign and two decimals (`+1.50R`, `−0.75R`, `0.00R`); null → `—`, Infinity → `∞`. */
export function fmtJournalR(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—';
  if (value === Infinity) return '∞';
  if (value === -Infinity) return '−∞';
  const abs = Math.abs(value).toFixed(2);
  if (value > 0) return `+${abs}R`;
  if (value < 0) return `−${abs}R`;
  return '0.00R';
}

/** Snapshot a playbook's checklist as an unchecked per-trade checklist draft. */
export function checklistItemsFromPlaybook(playbook: Pick<Playbook, 'checklist'>): TradeChecklistItem[] {
  return playbook.checklist.map(item => ({ id: item.id, label: item.label, checked: false }));
}

/** Return a new checklist with the item at `index` flipped; out-of-range indexes return a copy unchanged. */
export function toggleChecklistItem(
  items: readonly TradeChecklistItem[],
  index: number,
): TradeChecklistItem[] {
  return items.map((item, i) => (i === index ? { ...item, checked: !item.checked } : { ...item }));
}

/**
 * Add a trimmed value to a metadata string list (tags/mistakes) when it is not already present
 * case-insensitively and the list is below `max`. Never mutates the input; returns a new array.
 */
export function addUniqueValue(list: readonly string[], value: string, max = 20): string[] {
  const trimmed = value.trim();
  if (trimmed === '' || list.length >= max) return [...list];
  if (list.some(v => v.trim().toLowerCase() === trimmed.toLowerCase())) return [...list];
  return [...list, trimmed];
}

/** True when a suggestion's value already appears (trimmed, case-insensitive) in the matching draft array. */
export function isSuggestionApplied(
  suggestion: Pick<ReviewSuggestion, 'kind' | 'value'>,
  mistakes: readonly string[],
  tags: readonly string[],
): boolean {
  const pool = suggestion.kind === 'mistake' ? mistakes : tags;
  const key = suggestion.value.trim().toLowerCase();
  return pool.some(v => v.trim().toLowerCase() === key);
}

/** Suggestions whose value is not already in the review draft, preserving input order. */
export function filterPendingSuggestions(
  suggestions: readonly ReviewSuggestion[],
  mistakes: readonly string[],
  tags: readonly string[],
): ReviewSuggestion[] {
  return suggestions.filter(s => !isSuggestionApplied(s, mistakes, tags));
}

/** Unique mistake labels across trades, trimmed and case-insensitively deduped, sorted A→Z. */
export function uniqueMistakeLabels(
  trades: readonly { meta?: { mistakes?: readonly string[] } }[],
): string[] {
  const seen = new Map<string, string>();
  for (const trade of trades) {
    for (const raw of trade.meta?.mistakes ?? []) {
      if (typeof raw !== 'string') continue;
      const label = raw.trim();
      if (label === '') continue;
      const key = label.toLowerCase();
      if (!seen.has(key)) seen.set(key, label);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}
